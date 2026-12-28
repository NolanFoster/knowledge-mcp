/** In-memory BundleStore for unit/integration tests. */

import { createHash } from "node:crypto";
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

interface MemFile {
  body: Uint8Array;
  etag: string;
  updatedAt: string;
}

export class MemoryBundleStore implements BundleStore {
  private readonly data = new Map<string, Map<string, MemFile>>();
  private readonly drafts = new Map<string, Map<string, MemFile>>();
  private readonly cursors = new Map<string, string>();
  private readonly changes = new Map<
    string,
    Array<{ path: string; etag?: string; deleted?: boolean; cursor: string }>
  >();
  private directWriteBundles = new Set<string>();

  constructor(bundleIds: string[] = ["finance"]) {
    for (const id of bundleIds) this.data.set(id, new Map());
  }

  /** Opt a bundle into direct writes (skip draft staging). */
  allowDirectWrite(bundleId: string): void {
    this.directWriteBundles.add(bundleId);
  }

  isDirectWrite(bundleId: string): boolean {
    return this.directWriteBundles.has(bundleId);
  }

  seed(bundleId: string, files: Record<string, string>): void {
    if (!this.data.has(bundleId)) this.data.set(bundleId, new Map());
    const map = this.data.get(bundleId)!;
    for (const [p, text] of Object.entries(files)) {
      const rel = guardBundlePath(p);
      const body = new TextEncoder().encode(text);
      map.set(rel, {
        body,
        etag: etagOf(body),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async listBundles(): Promise<string[]> {
    return [...this.data.keys()].sort();
  }

  async listFiles(bundleId: string, prefix = ""): Promise<string[]> {
    const map = this.data.get(bundleId);
    if (!map) return [];
    return [...map.keys()].filter((p) => !prefix || p.startsWith(prefix)).sort();
  }

  async headFile(bundleId: string, rawPath: string): Promise<FileHead | null> {
    const rel = guardBundlePath(rawPath);
    const f = this.data.get(bundleId)?.get(rel);
    if (!f) return null;
    return {
      path: rel,
      size: f.body.byteLength,
      etag: f.etag,
      updatedAt: f.updatedAt,
    };
  }

  async getFile(bundleId: string, rawPath: string): Promise<FileContent | null> {
    const head = await this.headFile(bundleId, rawPath);
    if (!head) return null;
    const f = this.data.get(bundleId)!.get(head.path)!;
    return {
      ...head,
      body: f.body,
      text: new TextDecoder().decode(f.body),
    };
  }

  async putFile(
    bundleId: string,
    rawPath: string,
    body: Uint8Array,
    opts?: { ifMatch?: string | null },
  ): Promise<PutResult> {
    if (!this.data.has(bundleId)) this.data.set(bundleId, new Map());
    const rel = guardBundlePath(rawPath);
    const map = this.data.get(bundleId)!;
    const existing = map.get(rel);
    if (opts?.ifMatch != null) {
      if (!existing || existing.etag !== opts.ifMatch) {
        throw new PreconditionFailedError();
      }
    }
    const etag = etagOf(body);
    map.set(rel, { body, etag, updatedAt: new Date().toISOString() });
    this.recordChange(bundleId, rel, etag, false);
    return { path: rel, etag, created: !existing };
  }

  async deleteFile(
    bundleId: string,
    rawPath: string,
    opts?: { ifMatch?: string | null },
  ): Promise<DeleteResult> {
    const rel = guardBundlePath(rawPath);
    const map = this.data.get(bundleId);
    const existing = map?.get(rel);
    if (!existing) return { path: rel, deleted: false };
    if (opts?.ifMatch != null && existing.etag !== opts.ifMatch) {
      throw new PreconditionFailedError();
    }
    map!.delete(rel);
    this.recordChange(bundleId, rel, undefined, true);
    return { path: rel, deleted: true };
  }

  async getRevision(bundleId: string): Promise<string> {
    const map = this.data.get(bundleId);
    const hash = createHash("sha256");
    for (const [p, f] of [...(map?.entries() ?? [])].sort()) {
      hash.update(p);
      hash.update(f.etag);
    }
    return hash.digest("hex").slice(0, 16);
  }

  async getCursor(bundleId: string): Promise<string> {
    return this.cursors.get(bundleId) ?? "0";
  }

  async watchChanges(bundleId: string, cursor?: string): Promise<WatchHandle> {
    const all = this.changes.get(bundleId) ?? [];
    const start = cursor ?? "0";
    return {
      cursor: this.cursors.get(bundleId) ?? start,
      changes: all.filter((c) => c.cursor > start),
    };
  }

  async openProposal(bundleId: string): Promise<ProposalHandle> {
    const proposalId = `prop_${Date.now().toString(36)}`;
    const key = `${bundleId}/${proposalId}`;
    if (!this.drafts.has(key)) this.drafts.set(key, new Map());
    const map = this.drafts.get(key)!;
    return {
      proposalId,
      draftPrefix: `_drafts/${bundleId}/${proposalId}/`,
      putDraft: async (rawPath, body) => {
        const rel = guardBundlePath(rawPath);
        const etag = etagOf(body);
        map.set(rel, { body, etag, updatedAt: new Date().toISOString() });
        return { path: rel, etag, created: true };
      },
      getDraft: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        const f = map.get(rel);
        if (!f) return null;
        return {
          path: rel,
          size: f.body.byteLength,
          etag: f.etag,
          body: f.body,
          text: new TextDecoder().decode(f.body),
          updatedAt: f.updatedAt,
        };
      },
      listDrafts: async () => [...map.keys()].sort(),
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

function etagOf(body: Uint8Array): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}
