/** In-memory BundleStore for unit/integration tests. */

import { createHash } from "node:crypto";
import { guardBundlePath } from "../okf/paths.js";
import {
  PreconditionFailedError,
  guardOpaqueId,
  normalizePutDraftOpts,
  type BundleStore,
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

interface MemFile {
  body: Uint8Array;
  etag: string;
  updatedAt: string;
}

export class MemoryBundleStore implements BundleStore {
  private readonly data = new Map<string, Map<string, MemFile>>();
  private readonly drafts = new Map<string, Map<string, MemFile>>();
  /** Per-proposal base revisions keyed like drafts (`bundleId/proposalId`). */
  private readonly draftBases = new Map<string, Map<string, DraftBaseMeta>>();
  /** Per-proposal metadata keyed like drafts (`bundleId/proposalId`). */
  private readonly proposalMeta = new Map<string, ProposalMeta>();
  private readonly feedback = new Map<string, Map<string, FeedbackRecord>>();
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

  async openProposal(
    bundleId: string,
    opts?: OpenProposalOptions,
  ): Promise<ProposalHandle> {
    const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const key = `${bundleId}/${proposalId}`;
    if (opts?.createdBy) {
      this.proposalMeta.set(key, { createdBy: opts.createdBy });
    }
    return this.makeProposalHandle(bundleId, proposalId);
  }

  async listProposals(bundleId: string): Promise<ProposalSummary[]> {
    const prefix = `${bundleId}/`;
    const out: ProposalSummary[] = [];
    for (const [key, map] of this.drafts) {
      if (!key.startsWith(prefix)) continue;
      const proposalId = key.slice(prefix.length);
      if (!proposalId || proposalId.includes("/")) continue;
      const files = [...map.entries()];
      const updatedAt =
        files
          .map(([, f]) => f.updatedAt)
          .sort()
          .at(-1) ?? new Date(0).toISOString();
      out.push({
        proposalId,
        paths: files.map(([p]) => p).sort(),
        updatedAt,
        createdBy: this.proposalMeta.get(key)?.createdBy,
      });
    }
    return out.sort((a, b) => a.proposalId.localeCompare(b.proposalId));
  }

  async openProposalById(
    bundleId: string,
    proposalId: string,
  ): Promise<ProposalHandle | null> {
    const id = guardOpaqueId(proposalId, "proposal_id");
    const key = `${bundleId}/${id}`;
    if (!this.drafts.has(key)) return null;
    return this.makeProposalHandle(bundleId, id);
  }

  async deleteProposal(
    bundleId: string,
    proposalId: string,
    path?: string,
  ): Promise<{ deleted: string[] }> {
    const id = guardOpaqueId(proposalId, "proposal_id");
    const key = `${bundleId}/${id}`;
    const map = this.drafts.get(key);
    if (!map) return { deleted: [] };
    if (path != null) {
      const rel = guardBundlePath(path);
      const existed = map.delete(rel);
      this.draftBases.get(key)?.delete(rel);
      if (this.draftBases.get(key)?.size === 0) this.draftBases.delete(key);
      if (map.size === 0) {
        this.drafts.delete(key);
        this.proposalMeta.delete(key);
      }
      return { deleted: existed ? [rel] : [] };
    }
    const deleted = [...map.keys()].sort();
    this.drafts.delete(key);
    this.draftBases.delete(key);
    this.proposalMeta.delete(key);
    return { deleted };
  }

  async putFeedback(bundleId: string, record: FeedbackRecord): Promise<void> {
    const id = guardOpaqueId(record.id, "feedback_id");
    if (!this.feedback.has(bundleId)) this.feedback.set(bundleId, new Map());
    this.feedback.get(bundleId)!.set(id, { ...record, id, bundle: bundleId });
  }

  async getFeedback(
    bundleId: string,
    feedbackId: string,
  ): Promise<FeedbackRecord | null> {
    const id = guardOpaqueId(feedbackId, "feedback_id");
    return this.feedback.get(bundleId)?.get(id) ?? null;
  }

  async listFeedback(
    bundleId: string,
    filter: FeedbackListFilter = {},
  ): Promise<FeedbackListResult> {
    const map = this.feedback.get(bundleId);
    let items = map ? [...map.values()] : [];
    const status = filter.status ?? "open";
    if (status !== "all") {
      items = items.filter((f) => f.status === status);
    }
    if (filter.concept_id) {
      items = items.filter((f) => f.concept_id === filter.concept_id);
    }
    if (filter.kind) {
      items = items.filter((f) => f.kind === filter.kind);
    }
    if (filter.submitted_by) {
      items = items.filter((f) => f.submitted_by === filter.submitted_by);
    }
    items.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const limit = filter.limit ?? 50;
    const offset = filter.cursor ? Number(filter.cursor) || 0 : 0;
    const page = items.slice(offset, offset + limit);
    const next =
      offset + limit < items.length ? String(offset + limit) : null;
    return { items: page, next_cursor: next, total: items.length };
  }

  private makeProposalHandle(
    bundleId: string,
    proposalId: string,
  ): ProposalHandle {
    const key = `${bundleId}/${proposalId}`;
    if (!this.drafts.has(key)) this.drafts.set(key, new Map());
    if (!this.draftBases.has(key)) this.draftBases.set(key, new Map());
    const map = this.drafts.get(key)!;
    const bases = this.draftBases.get(key)!;
    return {
      proposalId,
      draftPrefix: `_drafts/${bundleId}/${proposalId}/`,
      putDraft: async (rawPath, body, opts) => {
        const rel = guardBundlePath(rawPath);
        const normalized = normalizePutDraftOpts(opts);
        const etag = etagOf(body);
        map.set(rel, { body, etag, updatedAt: new Date().toISOString() });
        if (normalized.baseEtag !== undefined) {
          bases.set(rel, { baseEtag: normalized.baseEtag });
        }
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
      getDraftBase: async (rawPath) => {
        const rel = guardBundlePath(rawPath);
        return bases.get(rel) ?? null;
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

function etagOf(body: Uint8Array): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}
