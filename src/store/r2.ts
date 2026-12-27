/**
 * Cloudflare R2 BundleStore — prefix per bundle, ETag change detection.
 * Queue dirty-path hints are always re-checked via HEAD/GET before mutating index.
 */

import { guardBundlePath } from "../okf/paths.js";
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

export interface R2StoreOptions {
  bucket: R2Bucket;
  /** Optional known bundle ids; if empty, discovered from prefixes. */
  bundleIds?: string[];
  /** Prefix for draft proposals outside live bundle prefixes. */
  draftRootPrefix?: string;
}

export class R2BundleStore implements BundleStore {
  private readonly bucket: R2Bucket;
  private readonly bundleIds: string[];
  private readonly draftRootPrefix: string;
  private readonly cursors = new Map<string, string>();
  private readonly changes = new Map<
    string,
    Array<{ path: string; etag?: string; deleted?: boolean; cursor: string }>
  >();

  constructor(opts: R2StoreOptions) {
    this.bucket = opts.bucket;
    this.bundleIds = opts.bundleIds ?? [];
    this.draftRootPrefix = opts.draftRootPrefix ?? "_drafts/";
  }

  private key(bundleId: string, filePath: string): string {
    const rel = guardBundlePath(filePath);
    return `bundles/${bundleId}/${rel}`;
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
    const base = `bundles/${bundleId}/`;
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
    const files = await this.listFiles(bundleId);
    let acc = 0;
    for (const f of files) {
      const h = await this.headFile(bundleId, f);
      acc = fnv(acc, f + (h?.etag ?? ""));
    }
    return acc.toString(16);
  }

  async getCursor(bundleId: string): Promise<string> {
    return this.cursors.get(bundleId) ?? "0";
  }

  async watchChanges(bundleId: string, cursor?: string): Promise<WatchHandle> {
    const all = this.changes.get(bundleId) ?? [];
    const start = cursor ?? "0";
    const changes = all.filter((c) => c.cursor > start);
    return { cursor: this.cursors.get(bundleId) ?? start, changes };
  }

  async openProposal(bundleId: string): Promise<ProposalHandle> {
    const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const draftPrefix = `${this.draftRootPrefix}${bundleId}/${proposalId}/`;
    const bucket = this.bucket;

    return {
      proposalId,
      draftPrefix,
      putDraft: async (rawPath, body, contentType) => {
        const rel = guardBundlePath(rawPath);
        const key = draftPrefix + rel;
        const result = await bucket.put(key, body, {
          httpMetadata: {
            contentType: contentType ?? "text/markdown; charset=utf-8",
          },
        });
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
        };
      },
      listDrafts: async () => {
        const out: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await bucket.list({ prefix: draftPrefix, cursor });
          for (const obj of page.objects) {
            out.push(obj.key.slice(draftPrefix.length));
          }
          cursor = page.truncated ? page.cursor : undefined;
        } while (cursor);
        return out;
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
