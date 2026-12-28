import type { SyncState } from "./schema.js";

export type IndexRow = Record<string, unknown>;

export interface SearchResponse {
  results: IndexRow[];
  index_status: SyncState["status"];
  warnings: string[];
}

export interface WriteRequest {
  path: string;
  content: string;
  /** ETag the current file must match; null means the file is created without a precondition. */
  ifMatch: string | null;
  logKind: "Creation" | "Update";
}

export interface WriteResult {
  path: string;
  etag: string;
  written: true;
}

/**
 * Async view of one bundle's index. Implemented in-process by `BundleIndexCore`
 * (Node) and over Durable Object RPC by `DurableObjectIndexClient` (Workers).
 */
export interface BundleIndexClient {
  getSyncState(): Promise<SyncState>;
  search(
    query: string,
    opts?: { limit?: number; currentOnly?: boolean },
  ): Promise<SearchResponse>;
  getConcept(idOrPath: string): Promise<IndexRow | null>;
  listEdges(conceptId: string): Promise<{ outgoing: IndexRow[]; incoming: IndexRow[] }>;
  listConcepts(): Promise<IndexRow[]>;
  /** Entries without bodies, for listings. */
  listSummaries(): Promise<IndexRow[]>;
  listIndexedFiles(): Promise<IndexRow[]>;
  listInternalEdges(): Promise<IndexRow[]>;
  /** Serialized per bundle: put file, append nearest log.md, then update the index. */
  writeThrough(req: WriteRequest): Promise<WriteResult>;
}
