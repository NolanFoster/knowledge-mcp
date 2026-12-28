/**
 * Local filesystem BundleStore for Node stdio entry point.
 * Resolves symlinks and rejects targets that escape the bundle root.
 */

import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  lstat,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import { guardBundlePath, PathGuardError } from "../okf/paths.js";
import {
  PreconditionFailedError,
  DRAFT_BASE_META_FILENAME,
  PROPOSAL_META_FILENAME,
  guardOpaqueId,
  isDraftContentPath,
  normalizePutDraftOpts,
  type BundleStore,
  type DraftBaseManifest,
  type DraftBaseMeta,
  type FileContent,
  type FileHead,
  type OpenProposalOptions,
  type ProposalHandle,
  type ProposalMeta,
  type ProposalSummary,
  type PutResult,
  type DeleteResult,
  type WatchHandle,
  type FeedbackRecord,
  type FeedbackListFilter,
  type FeedbackListResult,
} from "./types.js";

export interface FsStoreOptions {
  /** Map of bundleId → absolute root directory. */
  bundles: Record<string, string>;
  /** Root for draft proposals (outside bundle roots). */
  draftsRoot?: string;
  /** Root for feedback records (outside bundle roots). */
  feedbackRoot?: string;
}

export class FsBundleStore implements BundleStore {
  private readonly bundles: Record<string, string>;
  private readonly draftsRoot: string;
  private readonly feedbackRoot: string;
  private readonly cursors = new Map<string, string>();
  private readonly changes = new Map<string, Array<{ path: string; etag?: string; deleted?: boolean; cursor: string }>>();

  constructor(opts: FsStoreOptions) {
    this.bundles = { ...opts.bundles };
    const sibling =
      Object.values(opts.bundles)[0]
        ? path.dirname(Object.values(opts.bundles)[0]!)
        : process.cwd();
    this.draftsRoot = opts.draftsRoot ?? path.join(sibling, ".okf-drafts");
    this.feedbackRoot =
      opts.feedbackRoot ?? path.join(sibling, ".okf-feedback");
  }

  async listBundles(): Promise<string[]> {
    return Object.keys(this.bundles).sort();
  }

  async listFiles(bundleId: string, prefix = ""): Promise<string[]> {
    const root = this.root(bundleId);
    const out: string[] = [];
    await walk(root, root, out, prefix);
    return out.sort();
  }

  async headFile(bundleId: string, rawPath: string): Promise<FileHead | null> {
    const rel = guardBundlePath(rawPath);
    const abs = await this.resolveInside(bundleId, rel);
    try {
      const st = await stat(abs);
      if (!st.isFile()) return null;
      const body = await readFile(abs);
      return {
        path: rel,
        size: st.size,
        etag: etagOf(body),
        updatedAt: st.mtime.toISOString(),
      };
    } catch {
      return null;
    }
  }

  async getFile(bundleId: string, rawPath: string): Promise<FileContent | null> {
    const rel = guardBundlePath(rawPath);
    const abs = await this.resolveInside(bundleId, rel);
    try {
      const st = await stat(abs);
      if (!st.isFile()) return null;
      const body = await readFile(abs);
      return {
        path: rel,
        size: st.size,
        etag: etagOf(body),
        updatedAt: st.mtime.toISOString(),
        body,
        text: new TextDecoder().decode(body),
      };
    } catch {
      return null;
    }
  }

  async putFile(
    bundleId: string,
    rawPath: string,
    body: Uint8Array,
    opts?: { ifMatch?: string | null; contentType?: string },
  ): Promise<PutResult> {
    const rel = guardBundlePath(rawPath);
    const abs = await this.resolveInside(bundleId, rel, { mkdir: true });
    const existing = await this.headFile(bundleId, rel);
    if (opts?.ifMatch != null) {
      if (!existing || existing.etag !== opts.ifMatch) {
        throw new PreconditionFailedError();
      }
    }
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, body);
    const etag = etagOf(body);
    this.recordChange(bundleId, rel, etag, false);
    return { path: rel, etag, created: !existing };
  }

  async deleteFile(
    bundleId: string,
    rawPath: string,
    opts?: { ifMatch?: string | null },
  ): Promise<DeleteResult> {
    const rel = guardBundlePath(rawPath);
    const existing = await this.headFile(bundleId, rel);
    if (!existing) return { path: rel, deleted: false };
    if (opts?.ifMatch != null && existing.etag !== opts.ifMatch) {
      throw new PreconditionFailedError();
    }
    const abs = await this.resolveInside(bundleId, rel);
    await rm(abs, { force: true });
    this.recordChange(bundleId, rel, undefined, true);
    return { path: rel, deleted: true };
  }

  async getRevision(bundleId: string): Promise<string> {
    const files = await this.listFiles(bundleId);
    const hash = createHash("sha256");
    for (const f of files) {
      const h = await this.headFile(bundleId, f);
      hash.update(f);
      hash.update(h?.etag ?? "");
    }
    return hash.digest("hex").slice(0, 16);
  }

  async getCursor(bundleId: string): Promise<string> {
    return this.cursors.get(bundleId) ?? "0";
  }

  async watchChanges(bundleId: string, cursor?: string): Promise<WatchHandle> {
    const all = this.changes.get(bundleId) ?? [];
    const start = cursor ?? "0";
    const changes = all.filter((c) => c.cursor > start);
    const next = this.cursors.get(bundleId) ?? start;
    return { cursor: next, changes };
  }

  async openProposal(
    bundleId: string,
    opts?: OpenProposalOptions,
  ): Promise<ProposalHandle> {
    this.root(bundleId);
    const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (opts?.createdBy) {
      const draftPrefix = path.join(this.draftsRoot, bundleId, proposalId);
      await mkdir(draftPrefix, { recursive: true });
      const rootReal = await ensureRootReal(draftPrefix);
      await writeProposalMeta(rootReal, { createdBy: opts.createdBy });
    }
    return this.makeProposalHandle(bundleId, proposalId, true);
  }

  async listProposals(bundleId: string): Promise<ProposalSummary[]> {
    this.root(bundleId);
    const base = path.join(this.draftsRoot, bundleId);
    let entries;
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: ProposalSummary[] = [];
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      let proposalId: string;
      try {
        proposalId = guardOpaqueId(ent.name, "proposal_id");
      } catch {
        continue;
      }
      const draftPrefix = path.join(base, proposalId);
      const rawPaths: string[] = [];
      await walk(draftPrefix, draftPrefix, rawPaths, "");
      const paths = rawPaths.filter(isDraftContentPath);
      let updatedAt = new Date(0).toISOString();
      for (const rel of paths) {
        try {
          const st = await stat(path.join(draftPrefix, rel));
          const iso = st.mtime.toISOString();
          if (iso > updatedAt) updatedAt = iso;
        } catch {
          /* skip */
        }
      }
      let createdBy: string | undefined;
      try {
        const rootReal = await ensureRootReal(draftPrefix);
        createdBy = (await readProposalMeta(rootReal)).createdBy;
      } catch {
        /* skip */
      }
      out.push({ proposalId, paths: paths.sort(), updatedAt, createdBy });
    }
    return out.sort((a, b) => a.proposalId.localeCompare(b.proposalId));
  }

  async openProposalById(
    bundleId: string,
    proposalId: string,
  ): Promise<ProposalHandle | null> {
    this.root(bundleId);
    const id = guardOpaqueId(proposalId, "proposal_id");
    const draftPrefix = path.join(this.draftsRoot, bundleId, id);
    try {
      const st = await stat(draftPrefix);
      if (!st.isDirectory()) return null;
    } catch {
      return null;
    }
    return this.makeProposalHandle(bundleId, id, false);
  }

  async deleteProposal(
    bundleId: string,
    proposalId: string,
    rawPath?: string,
  ): Promise<{ deleted: string[] }> {
    this.root(bundleId);
    const id = guardOpaqueId(proposalId, "proposal_id");
    const draftPrefix = path.join(this.draftsRoot, bundleId, id);
    const rootReal = await ensureRootReal(draftPrefix);
    if (rawPath != null) {
      const rel = guardBundlePath(rawPath);
      const abs = await resolveUnderRoot(rootReal, rel);
      try {
        await rm(abs, { force: true });
        await removeDraftBaseEntry(rootReal, rel);
        const remaining: string[] = [];
        await walk(draftPrefix, draftPrefix, remaining, "");
        if (remaining.filter(isDraftContentPath).length === 0) {
          // Drop leftover meta once the last content path is gone.
          await rm(draftPrefix, { recursive: true, force: true });
        }
        return { deleted: [rel] };
      } catch {
        return { deleted: [] };
      }
    }
    const rawPaths: string[] = [];
    await walk(draftPrefix, draftPrefix, rawPaths, "");
    const paths = rawPaths.filter(isDraftContentPath);
    await rm(draftPrefix, { recursive: true, force: true });
    return { deleted: paths.sort() };
  }

  async putFeedback(bundleId: string, record: FeedbackRecord): Promise<void> {
    this.root(bundleId);
    const id = guardOpaqueId(record.id, "feedback_id");
    const dir = path.join(this.feedbackRoot, bundleId);
    await mkdir(dir, { recursive: true });
    const rootReal = await ensureRootReal(dir);
    const abs = await resolveUnderRoot(rootReal, `${id}.json`);
    const body = new TextEncoder().encode(
      JSON.stringify({ ...record, id, bundle: bundleId }, null, 2),
    );
    await writeFile(abs, body);
  }

  async getFeedback(
    bundleId: string,
    feedbackId: string,
  ): Promise<FeedbackRecord | null> {
    this.root(bundleId);
    const id = guardOpaqueId(feedbackId, "feedback_id");
    const dir = path.join(this.feedbackRoot, bundleId);
    let rootReal: string;
    try {
      rootReal = await ensureRootReal(dir);
    } catch {
      return null;
    }
    const abs = await resolveUnderRoot(rootReal, `${id}.json`);
    try {
      const text = await readFile(abs, "utf8");
      return JSON.parse(text) as FeedbackRecord;
    } catch {
      return null;
    }
  }

  async listFeedback(
    bundleId: string,
    filter: FeedbackListFilter = {},
  ): Promise<FeedbackListResult> {
    this.root(bundleId);
    const dir = path.join(this.feedbackRoot, bundleId);
    let entries;
    try {
      entries = await readdir(dir);
    } catch {
      return { items: [], next_cursor: null, total: 0 };
    }
    const items: FeedbackRecord[] = [];
    for (const name of entries) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const id = name.slice(0, -".json".length);
      try {
        guardOpaqueId(id, "feedback_id");
      } catch {
        continue;
      }
      const record = await this.getFeedback(bundleId, id);
      if (record) items.push(record);
    }
    return paginateFeedback(items, filter);
  }

  private makeProposalHandle(
    bundleId: string,
    proposalId: string,
    create: boolean,
  ): ProposalHandle {
    const draftPrefix = path.join(this.draftsRoot, bundleId, proposalId);
    return {
      proposalId,
      draftPrefix: `.okf-drafts/${bundleId}/${proposalId}`,
      putDraft: async (rawPath, body, opts) => {
        if (create) await mkdir(draftPrefix, { recursive: true });
        const rel = guardBundlePath(rawPath);
        const normalized = normalizePutDraftOpts(opts);
        const rootReal = await ensureRootReal(draftPrefix);
        const abs = await resolveUnderRoot(rootReal, rel, { mkdir: true });
        await mkdir(path.dirname(abs), { recursive: true });
        // Re-check after mkdir: ancestors must still resolve under draftPrefix.
        await resolveUnderRoot(rootReal, rel);
        await writeFile(abs, body);
        if (normalized.baseEtag !== undefined) {
          await upsertDraftBaseEntry(rootReal, rel, {
            baseEtag: normalized.baseEtag,
          });
        }
        return { path: rel, etag: etagOf(body), created: true };
      },
      getDraft: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        let rootReal: string;
        try {
          rootReal = await ensureRootReal(draftPrefix);
        } catch {
          return null;
        }
        const abs = await resolveUnderRoot(rootReal, rel);
        try {
          const body = await readFile(abs);
          const st = await stat(abs);
          return {
            path: rel,
            size: body.byteLength,
            etag: etagOf(body),
            body,
            text: new TextDecoder().decode(body),
            updatedAt: st.mtime.toISOString(),
          };
        } catch {
          return null;
        }
      },
      listDrafts: async () => {
        const out: string[] = [];
        await walk(draftPrefix, draftPrefix, out, "");
        return out.filter(isDraftContentPath);
      },
      getDraftBase: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        let rootReal: string;
        try {
          rootReal = await ensureRootReal(draftPrefix);
        } catch {
          return null;
        }
        const manifest = await readDraftBaseManifest(rootReal);
        return manifest[rel] ?? null;
      },
    };
  }

  private root(bundleId: string): string {
    const root = this.bundles[bundleId];
    if (!root) throw new Error(`unknown bundle: ${bundleId}`);
    return root;
  }

  /**
   * Resolve a bundle-relative path to an absolute one. Every existing component,
   * including ancestors of a file that does not exist yet, must resolve inside
   * the bundle root, so a symlinked directory cannot redirect reads or writes.
   */
  private async resolveInside(
    bundleId: string,
    rel: string,
    opts?: { mkdir?: boolean },
  ): Promise<string> {
    const root = this.root(bundleId);
    const rootReal = await realpath(root).catch(async () => {
      if (opts?.mkdir) {
        await mkdir(root, { recursive: true });
        return realpath(root);
      }
      throw new PathGuardError(`bundle root missing: ${bundleId}`);
    });
    return resolveUnderRoot(rootReal, rel, opts);
  }

  private recordChange(
    bundleId: string,
    filePath: string,
    etag: string | undefined,
    deleted: boolean,
  ): void {
    const prev = Number(this.cursors.get(bundleId) ?? "0");
    const cursor = String(prev + 1);
    this.cursors.set(bundleId, cursor);
    const list = this.changes.get(bundleId) ?? [];
    list.push({ path: filePath, etag, deleted, cursor });
    this.changes.set(bundleId, list);
  }
}

/**
 * Walk every existing path segment under `rootReal` with realpath, so a symlink
 * ancestor cannot redirect reads or writes outside the allowed root.
 */
async function resolveUnderRoot(
  rootReal: string,
  rel: string,
  opts?: { mkdir?: boolean },
): Promise<string> {
  let cur = rootReal;
  const segments = rel.split("/").filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    cur = path.join(cur, seg);
    let real: string;
    try {
      real = await realpath(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        try {
          await lstat(cur);
        } catch {
          // Missing path: remaining segments are created later when mkdir is set.
          if (opts?.mkdir) {
            return path.join(rootReal, ...segments);
          }
          break;
        }
        throw new PathGuardError("dangling symlink in path");
      }
      throw e;
    }
    if (!isInside(rootReal, real)) {
      throw new PathGuardError("symlink or path escapes allowed root");
    }
  }
  return path.join(rootReal, ...segments);
}

async function ensureRootReal(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  return realpath(dir);
}

async function readProposalMeta(rootReal: string): Promise<ProposalMeta> {
  const abs = path.join(rootReal, PROPOSAL_META_FILENAME);
  try {
    const text = await readFile(abs, "utf8");
    const parsed = JSON.parse(text) as ProposalMeta;
    if (!parsed || typeof parsed !== "object") return {};
    const createdBy =
      typeof parsed.createdBy === "string" && parsed.createdBy
        ? parsed.createdBy
        : undefined;
    return createdBy ? { createdBy } : {};
  } catch {
    return {};
  }
}

async function writeProposalMeta(
  rootReal: string,
  meta: ProposalMeta,
): Promise<void> {
  const abs = path.join(rootReal, PROPOSAL_META_FILENAME);
  if (!meta.createdBy) {
    await rm(abs, { force: true });
    return;
  }
  await writeFile(
    abs,
    JSON.stringify({ createdBy: meta.createdBy }, null, 2),
  );
}

async function readDraftBaseManifest(
  rootReal: string,
): Promise<DraftBaseManifest> {
  const abs = path.join(rootReal, DRAFT_BASE_META_FILENAME);
  try {
    const text = await readFile(abs, "utf8");
    const parsed = JSON.parse(text) as DraftBaseManifest;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeDraftBaseManifest(
  rootReal: string,
  manifest: DraftBaseManifest,
): Promise<void> {
  const abs = path.join(rootReal, DRAFT_BASE_META_FILENAME);
  if (Object.keys(manifest).length === 0) {
    await rm(abs, { force: true });
    return;
  }
  await writeFile(abs, JSON.stringify(manifest, null, 2));
}

async function upsertDraftBaseEntry(
  rootReal: string,
  rel: string,
  meta: DraftBaseMeta,
): Promise<void> {
  const manifest = await readDraftBaseManifest(rootReal);
  manifest[rel] = meta;
  await writeDraftBaseManifest(rootReal, manifest);
}

async function removeDraftBaseEntry(
  rootReal: string,
  rel: string,
): Promise<void> {
  const manifest = await readDraftBaseManifest(rootReal);
  if (!(rel in manifest)) return;
  delete manifest[rel];
  await writeDraftBaseManifest(rootReal, manifest);
}

function paginateFeedback(
  items: FeedbackRecord[],
  filter: FeedbackListFilter,
): FeedbackListResult {
  let filtered = items;
  const status = filter.status ?? "open";
  if (status !== "all") {
    filtered = filtered.filter((f) => f.status === status);
  }
  if (filter.concept_id) {
    filtered = filtered.filter((f) => f.concept_id === filter.concept_id);
  }
  if (filter.kind) {
    filtered = filtered.filter((f) => f.kind === filter.kind);
  }
  if (filter.submitted_by) {
    filtered = filtered.filter((f) => f.submitted_by === filter.submitted_by);
  }
  filtered.sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  );
  const limit = filter.limit ?? 50;
  const offset = filter.cursor ? Number(filter.cursor) || 0 : 0;
  const page = filtered.slice(offset, offset + limit);
  const next =
    offset + limit < filtered.length ? String(offset + limit) : null;
  return { items: page, next_cursor: next, total: filtered.length };
}

async function walk(
  root: string,
  dir: string,
  out: string[],
  prefix: string,
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".")) continue;
    const abs = path.join(dir, ent.name);
    // Symlink escape guard
    try {
      const lst = await lstat(abs);
      if (lst.isSymbolicLink()) {
        const real = await realpath(abs);
        const rootReal = await realpath(root);
        if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
          continue; // skip escaping symlinks
        }
      }
    } catch {
      continue;
    }
    if (ent.isDirectory()) {
      await walk(root, abs, out, prefix);
    } else if (ent.isFile() || ent.isSymbolicLink()) {
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (!prefix || rel.startsWith(prefix)) out.push(rel);
    }
  }
}

function isInside(rootReal: string, candidate: string): boolean {
  return candidate === rootReal || candidate.startsWith(rootReal + path.sep);
}

function etagOf(body: Uint8Array): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}
