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
  type BundleStore,
  type FileContent,
  type FileHead,
  type ProposalHandle,
  type PutResult,
  type DeleteResult,
  type WatchHandle,
} from "./types.js";

export interface FsStoreOptions {
  /** Map of bundleId → absolute root directory. */
  bundles: Record<string, string>;
  /** Root for draft proposals (outside bundle roots). */
  draftsRoot?: string;
}

export class FsBundleStore implements BundleStore {
  private readonly bundles: Record<string, string>;
  private readonly draftsRoot: string;
  private readonly cursors = new Map<string, string>();
  private readonly changes = new Map<string, Array<{ path: string; etag?: string; deleted?: boolean; cursor: string }>>();

  constructor(opts: FsStoreOptions) {
    this.bundles = { ...opts.bundles };
    this.draftsRoot =
      opts.draftsRoot ??
      path.join(Object.values(opts.bundles)[0] ? path.dirname(Object.values(opts.bundles)[0]!) : process.cwd(), ".okf-drafts");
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

  async openProposal(bundleId: string): Promise<ProposalHandle> {
    this.root(bundleId);
    const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const draftPrefix = path.join(this.draftsRoot, bundleId, proposalId);
    await mkdir(draftPrefix, { recursive: true });

    return {
      proposalId,
      draftPrefix: `.okf-drafts/${bundleId}/${proposalId}`,
      putDraft: async (rawPath, body) => {
        const rel = guardBundlePath(rawPath);
        const abs = path.join(draftPrefix, rel);
        // Ensure draft stays under draftPrefix
        const realParent = await realpath(draftPrefix).catch(async () => {
          await mkdir(draftPrefix, { recursive: true });
          return realpath(draftPrefix);
        });
        await mkdir(path.dirname(abs), { recursive: true });
        const resolved = path.resolve(abs);
        if (!resolved.startsWith(realParent + path.sep) && resolved !== realParent) {
          throw new PathGuardError("draft path escapes proposal prefix");
        }
        await writeFile(abs, body);
        return { path: rel, etag: etagOf(body), created: true };
      },
      getDraft: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        const abs = path.join(draftPrefix, rel);
        try {
          const body = await readFile(abs);
          return {
            path: rel,
            size: body.byteLength,
            etag: etagOf(body),
            body,
            text: new TextDecoder().decode(body),
          };
        } catch {
          return null;
        }
      },
      listDrafts: async () => {
        const out: string[] = [];
        await walk(draftPrefix, draftPrefix, out, "");
        return out;
      },
    };
  }

  private root(bundleId: string): string {
    const root = this.bundles[bundleId];
    if (!root) throw new Error(`unknown bundle: ${bundleId}`);
    return root;
  }

  /**
   * Resolve path inside bundle root; follow symlinks and reject escapes.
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

    const abs = path.resolve(root, ...rel.split("/"));

    // If file/dir exists, realpath and check; if not, check parent chain
    try {
      const lst = await lstat(abs);
      if (lst.isSymbolicLink() || lst.isFile() || lst.isDirectory()) {
        const real = await realpath(abs);
        if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
          throw new PathGuardError("symlink or path escapes bundle root");
        }
        return abs;
      }
    } catch (e) {
      if (e instanceof PathGuardError) throw e;
    }

    // Non-existent path: ensure the resolved lexical path stays under root
    if (!abs.startsWith(rootReal + path.sep) && abs !== rootReal) {
      // Also check each existing parent for symlink escape
      let cur = path.dirname(abs);
      while (cur.startsWith(rootReal)) {
        try {
          const lst = await lstat(cur);
          if (lst.isSymbolicLink()) {
            const real = await realpath(cur);
            if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
              throw new PathGuardError("symlink escapes bundle root");
            }
          }
        } catch (e) {
          if (e instanceof PathGuardError) throw e;
        }
        if (cur === rootReal) break;
        const parent = path.dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
      if (!abs.startsWith(rootReal + path.sep) && abs !== rootReal) {
        throw new PathGuardError("path escapes bundle root");
      }
    }
    return abs;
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

function etagOf(body: Uint8Array): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}
