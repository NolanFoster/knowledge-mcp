/**
 * Cloudflare R2 BundleStore — prefix per bundle, ETag change detection.
 * Queue dirty-path hints are always re-checked via HEAD/GET before mutating index.
 */

import { guardBundlePath } from "../okf/paths.js";
import { guardBundleId } from "../registry/ids.js";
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

export interface R2StoreOptions {
  bucket: R2Bucket;
  /** Optional known bundle ids; if empty, discovered from prefixes. */
  bundleIds?: string[];
  /** Prefix for draft proposals outside live bundle prefixes. */
  draftRootPrefix?: string;
  /** Prefix for feedback records outside live bundle prefixes. */
  feedbackRootPrefix?: string;
}

export class R2BundleStore implements BundleStore {
  private readonly bucket: R2Bucket;
  private readonly bundleIds: string[];
  private readonly draftRootPrefix: string;
  private readonly feedbackRootPrefix: string;
  private readonly cursors = new Map<string, string>();
  private readonly changes = new Map<
    string,
    Array<{ path: string; etag?: string; deleted?: boolean; cursor: string }>
  >();

  constructor(opts: R2StoreOptions) {
    this.bucket = opts.bucket;
    this.bundleIds = opts.bundleIds ?? [];
    this.draftRootPrefix = opts.draftRootPrefix ?? "_drafts/";
    this.feedbackRootPrefix = opts.feedbackRootPrefix ?? "_feedback/";
  }

  private key(bundleId: string, filePath: string): string {
    const id = guardBundleId(bundleId);
    const rel = guardBundlePath(filePath);
    return `bundles/${id}/${rel}`;
  }

  async listBundles(): Promise<string[]> {
    if (this.bundleIds.length > 0) return [...this.bundleIds].sort();
    const found = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: "bundles/",
        delimiter: "/",
        cursor,
      });
      for (const p of page.delimitedPrefixes ?? []) {
        const id = p.replace(/^bundles\//, "").replace(/\/$/, "");
        if (id && !id.startsWith(".")) found.add(id);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return [...found].sort();
  }

  async listFiles(bundleId: string, prefix = ""): Promise<string[]> {
    const id = guardBundleId(bundleId);
    const base = `bundles/${id}/`;
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: base + prefix,
        cursor,
      });
      for (const obj of page.objects) {
        const rel = obj.key.slice(base.length);
        if (!rel || rel.split("/").some((s) => s.startsWith("."))) continue;
        out.push(rel);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return out.sort();
  }

  async headFile(bundleId: string, rawPath: string): Promise<FileHead | null> {
    guardBundleId(bundleId);
    const rel = guardBundlePath(rawPath);
    const obj = await this.bucket.head(this.key(bundleId, rel));
    if (!obj) return null;
    return {
      path: rel,
      size: obj.size,
      etag: obj.httpEtag || `"${obj.etag}"`,
      updatedAt: obj.uploaded?.toISOString?.() ?? undefined,
    };
  }

  /**
   * Re-check a dirty-path hint via HEAD before trusting it for index mutation.
   */
  async recheckDirtyPath(
    bundleId: string,
    rawPath: string,
  ): Promise<FileHead | null> {
    return this.headFile(bundleId, rawPath);
  }

  async getFile(bundleId: string, rawPath: string): Promise<FileContent | null> {
    guardBundleId(bundleId);
    const rel = guardBundlePath(rawPath);
    const obj = await this.bucket.get(this.key(bundleId, rel));
    if (!obj) return null;
    const body = new Uint8Array(await obj.arrayBuffer());
    return {
      path: rel,
      size: obj.size,
      etag: obj.httpEtag || `"${obj.etag}"`,
      updatedAt: obj.uploaded?.toISOString?.() ?? undefined,
      body,
      text: new TextDecoder().decode(body),
    };
  }

  async putFile(
    bundleId: string,
    rawPath: string,
    body: Uint8Array,
    opts?: { ifMatch?: string | null; contentType?: string },
  ): Promise<PutResult> {
    guardBundleId(bundleId);
    const rel = guardBundlePath(rawPath);
    const key = this.key(bundleId, rel);
    const conditional = opts?.ifMatch != null;
    const existed = conditional ? true : (await this.bucket.head(key)) != null;
    const result = await this.bucket.put(key, body, {
      httpMetadata: {
        contentType: opts?.contentType ?? "text/markdown; charset=utf-8",
      },
      ...(conditional
        ? { onlyIf: { etagMatches: bareEtag(opts!.ifMatch!) } }
        : {}),
    });
    // R2 returns null instead of writing when the onlyIf condition fails.
    if (!result) {
      throw new PreconditionFailedError(
        `ifMatch precondition failed for ${rel}`,
      );
    }
    const etag = result.httpEtag || `"${result.etag}"`;
    this.recordChange(bundleId, rel, etag, false);
    return { path: rel, etag, created: !existed };
  }

  async deleteFile(
    bundleId: string,
    rawPath: string,
    opts?: { ifMatch?: string | null },
  ): Promise<DeleteResult> {
    guardBundleId(bundleId);
    const rel = guardBundlePath(rawPath);
    const key = this.key(bundleId, rel);
    const head = await this.bucket.head(key);
    if (!head) return { path: rel, deleted: false };
    const etag = head.httpEtag || `"${head.etag}"`;
    if (opts?.ifMatch != null && etag !== opts.ifMatch) {
      throw new PreconditionFailedError();
    }
    await this.bucket.delete(key);
    this.recordChange(bundleId, rel, undefined, true);
    return { path: rel, deleted: true };
  }

  async getRevision(bundleId: string): Promise<string> {
    guardBundleId(bundleId);
    const files = await this.listFiles(bundleId);
    let acc = 0;
    for (const f of files) {
      const h = await this.headFile(bundleId, f);
      acc = fnv(acc, f + (h?.etag ?? ""));
    }
    return acc.toString(16);
  }

  async getCursor(bundleId: string): Promise<string> {
    guardBundleId(bundleId);
    return this.cursors.get(bundleId) ?? "0";
  }

  async watchChanges(bundleId: string, cursor?: string): Promise<WatchHandle> {
    guardBundleId(bundleId);
    const all = this.changes.get(bundleId) ?? [];
    const start = cursor ?? "0";
    const changes = all.filter((c) => c.cursor > start);
    return { cursor: this.cursors.get(bundleId) ?? start, changes };
  }

  async openProposal(
    bundleId: string,
    opts?: OpenProposalOptions,
  ): Promise<ProposalHandle> {
    guardBundleId(bundleId);
    const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    if (opts?.createdBy) {
      const draftPrefix = `${this.draftRootPrefix}${bundleId}/${proposalId}/`;
      await writeR2ProposalMeta(this.bucket, draftPrefix, {
        createdBy: opts.createdBy,
      });
    }
    return this.makeProposalHandle(bundleId, proposalId);
  }

  async listProposals(bundleId: string): Promise<ProposalSummary[]> {
    const id = guardBundleId(bundleId);
    const base = `${this.draftRootPrefix}${id}/`;
    const byProposal = new Map<
      string,
      { paths: string[]; updatedAt: string }
    >();
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: base, cursor });
      for (const obj of page.objects) {
        const rest = obj.key.slice(base.length);
        const slash = rest.indexOf("/");
        if (slash < 0) continue;
        const proposalId = rest.slice(0, slash);
        const rel = rest.slice(slash + 1);
        if (!rel) continue;
        try {
          guardOpaqueId(proposalId, "proposal_id");
        } catch {
          continue;
        }
        const entry = byProposal.get(proposalId) ?? {
          paths: [],
          updatedAt: new Date(0).toISOString(),
        };
        if (isDraftContentPath(rel)) {
          entry.paths.push(rel);
          const uploaded = obj.uploaded?.toISOString?.();
          if (uploaded && uploaded > entry.updatedAt) entry.updatedAt = uploaded;
        }
        // Keep proposal id visible when only metadata objects exist yet.
        byProposal.set(proposalId, entry);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    const out: ProposalSummary[] = [];
    for (const [proposalId, v] of byProposal.entries()) {
      const meta = await readR2ProposalMeta(
        this.bucket,
        `${base}${proposalId}/`,
      );
      out.push({
        proposalId,
        paths: [...new Set(v.paths)].sort(),
        updatedAt: v.updatedAt,
        createdBy: meta.createdBy,
      });
    }
    return out.sort((a, b) => a.proposalId.localeCompare(b.proposalId));
  }

  async openProposalById(
    bundleId: string,
    proposalId: string,
  ): Promise<ProposalHandle | null> {
    const bid = guardBundleId(bundleId);
    const id = guardOpaqueId(proposalId, "proposal_id");
    const draftPrefix = `${this.draftRootPrefix}${bid}/${id}/`;
    const page = await this.bucket.list({ prefix: draftPrefix, limit: 1 });
    if ((page.objects?.length ?? 0) === 0) return null;
    return this.makeProposalHandle(bid, id);
  }

  async deleteProposal(
    bundleId: string,
    proposalId: string,
    rawPath?: string,
  ): Promise<{ deleted: string[] }> {
    const bid = guardBundleId(bundleId);
    const id = guardOpaqueId(proposalId, "proposal_id");
    const draftPrefix = `${this.draftRootPrefix}${bid}/${id}/`;
    if (rawPath != null) {
      const rel = guardBundlePath(rawPath);
      await this.bucket.delete(draftPrefix + rel);
      await removeR2DraftBaseEntry(this.bucket, draftPrefix, rel);
      const remaining = await this.makeProposalHandle(bid, id).listDrafts();
      if (remaining.length === 0) {
        // Drop leftover meta objects once the last content path is gone.
        let cursor: string | undefined;
        do {
          const page = await this.bucket.list({ prefix: draftPrefix, cursor });
          for (const obj of page.objects) {
            await this.bucket.delete(obj.key);
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
      }
      return { deleted: [rel] };
    }
    const deleted: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: draftPrefix, cursor });
      for (const obj of page.objects) {
        const rel = obj.key.slice(draftPrefix.length);
        if (isDraftContentPath(rel)) deleted.push(rel);
        await this.bucket.delete(obj.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return { deleted: deleted.sort() };
  }

  async putFeedback(bundleId: string, record: FeedbackRecord): Promise<void> {
    const bid = guardBundleId(bundleId);
    const id = guardOpaqueId(record.id, "feedback_id");
    const key = `${this.feedbackRootPrefix}${bid}/${id}.json`;
    const body = new TextEncoder().encode(
      JSON.stringify({ ...record, id, bundle: bid }, null, 2),
    );
    await this.bucket.put(key, body, {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
  }

  async getFeedback(
    bundleId: string,
    feedbackId: string,
  ): Promise<FeedbackRecord | null> {
    const bid = guardBundleId(bundleId);
    const id = guardOpaqueId(feedbackId, "feedback_id");
    const key = `${this.feedbackRootPrefix}${bid}/${id}.json`;
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    const text = new TextDecoder().decode(await obj.arrayBuffer());
    try {
      return JSON.parse(text) as FeedbackRecord;
    } catch {
      return null;
    }
  }

  async listFeedback(
    bundleId: string,
    filter: FeedbackListFilter = {},
  ): Promise<FeedbackListResult> {
    const bid = guardBundleId(bundleId);
    const base = `${this.feedbackRootPrefix}${bid}/`;
    const items: FeedbackRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: base, cursor });
      for (const obj of page.objects) {
        const name = obj.key.slice(base.length);
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -".json".length);
        try {
          guardOpaqueId(id, "feedback_id");
        } catch {
          continue;
        }
        const record = await this.getFeedback(bid, id);
        if (record) items.push(record);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return paginateFeedback(items, filter);
  }

  private makeProposalHandle(
    bundleId: string,
    proposalId: string,
  ): ProposalHandle {
    const bid = guardBundleId(bundleId);
    const draftPrefix = `${this.draftRootPrefix}${bid}/${proposalId}/`;    const bucket = this.bucket;
    return {
      proposalId,
      draftPrefix,
      putDraft: async (rawPath, body, opts) => {
        const rel = guardBundlePath(rawPath);
        const normalized = normalizePutDraftOpts(opts);
        const key = draftPrefix + rel;
        const result = await bucket.put(key, body, {
          httpMetadata: {
            contentType:
              normalized.contentType ?? "text/markdown; charset=utf-8",
          },
        });
        if (normalized.baseEtag !== undefined) {
          await upsertR2DraftBaseEntry(bucket, draftPrefix, rel, {
            baseEtag: normalized.baseEtag,
          });
        }
        return {
          path: rel,
          etag: result.httpEtag || `"${result.etag}"`,
          created: true,
        };
      },
      getDraft: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        const obj = await bucket.get(draftPrefix + rel);
        if (!obj) return null;
        const body = new Uint8Array(await obj.arrayBuffer());
        return {
          path: rel,
          size: obj.size,
          etag: obj.httpEtag || `"${obj.etag}"`,
          body,
          text: new TextDecoder().decode(body),
          updatedAt: obj.uploaded?.toISOString?.(),
        };
      },
      listDrafts: async () => {
        const out: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await bucket.list({ prefix: draftPrefix, cursor });
          for (const obj of page.objects) {
            const rel = obj.key.slice(draftPrefix.length);
            if (isDraftContentPath(rel)) out.push(rel);
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return out;
      },
      getDraftBase: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        const manifest = await readR2DraftBaseManifest(bucket, draftPrefix);
        return manifest[rel] ?? null;
      },
    };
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

async function readR2ProposalMeta(
  bucket: R2Bucket,
  draftPrefix: string,
): Promise<ProposalMeta> {
  const obj = await bucket.get(draftPrefix + PROPOSAL_META_FILENAME);
  if (!obj) return {};
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(await obj.arrayBuffer()),
    ) as ProposalMeta;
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

async function writeR2ProposalMeta(
  bucket: R2Bucket,
  draftPrefix: string,
  meta: ProposalMeta,
): Promise<void> {
  const key = draftPrefix + PROPOSAL_META_FILENAME;
  if (!meta.createdBy) {
    await bucket.delete(key);
    return;
  }
  await bucket.put(
    key,
    new TextEncoder().encode(
      JSON.stringify({ createdBy: meta.createdBy }, null, 2),
    ),
    {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    },
  );
}

async function readR2DraftBaseManifest(
  bucket: R2Bucket,
  draftPrefix: string,
): Promise<DraftBaseManifest> {
  const obj = await bucket.get(draftPrefix + DRAFT_BASE_META_FILENAME);
  if (!obj) return {};
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(await obj.arrayBuffer()),
    ) as DraftBaseManifest;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function writeR2DraftBaseManifest(
  bucket: R2Bucket,
  draftPrefix: string,
  manifest: DraftBaseManifest,
): Promise<void> {
  const key = draftPrefix + DRAFT_BASE_META_FILENAME;
  if (Object.keys(manifest).length === 0) {
    await bucket.delete(key);
    return;
  }
  await bucket.put(
    key,
    new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    },
  );
}

async function upsertR2DraftBaseEntry(
  bucket: R2Bucket,
  draftPrefix: string,
  rel: string,
  meta: DraftBaseMeta,
): Promise<void> {
  const manifest = await readR2DraftBaseManifest(bucket, draftPrefix);
  manifest[rel] = meta;
  await writeR2DraftBaseManifest(bucket, draftPrefix, manifest);
}

async function removeR2DraftBaseEntry(
  bucket: R2Bucket,
  draftPrefix: string,
  rel: string,
): Promise<void> {
  const manifest = await readR2DraftBaseManifest(bucket, draftPrefix);
  if (!(rel in manifest)) return;
  delete manifest[rel];
  await writeR2DraftBaseManifest(bucket, draftPrefix, manifest);
}

/** R2 `onlyIf.etagMatches` takes the bare etag, not the quoted HTTP form. */
export function bareEtag(etag: string): string {
  return etag.replace(/^W\//, "").replace(/^"|"$/g, "");
}

function fnv(h: number, s: string): number {
  let x = h >>> 0;
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, 0x01000193);
  }
  return x >>> 0;
}
