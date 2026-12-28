import type { SyncState } from "./schema.js";
import type {
  BundleIndexClient,
  IndexRow,
  SearchResponse,
  WriteRequest,
  WriteResult,
} from "./client.js";

/** RPC surface `BundleIndexDO` exposes; every call names the bundle it targets. */
export interface BundleIndexRpc {
  getSyncState(bundleId: string, generation?: number): Promise<SyncState>;
  search(
    bundleId: string,
    query: string,
    opts?: { limit?: number; currentOnly?: boolean; generation?: number },
  ): Promise<SearchResponse>;
  getConcept(
    bundleId: string,
    idOrPath: string,
    generation?: number,
  ): Promise<IndexRow | null>;
  listEdges(
    bundleId: string,
    conceptId: string,
    generation?: number,
  ): Promise<{ outgoing: IndexRow[]; incoming: IndexRow[] }>;
  listConcepts(bundleId: string, generation?: number): Promise<IndexRow[]>;
  listSummaries(bundleId: string, generation?: number): Promise<IndexRow[]>;
  listIndexedFiles(bundleId: string, generation?: number): Promise<IndexRow[]>;
  listInternalEdges(bundleId: string, generation?: number): Promise<IndexRow[]>;
  writeThrough(
    bundleId: string,
    req: WriteRequest,
    generation?: number,
  ): Promise<WriteResult>;
  applyDirtyPath?(
    bundleId: string,
    path: string,
    generation?: number,
  ): Promise<void>;
  reindex?(bundleId: string, generation?: number): Promise<unknown>;
  destroy?(bundleId: string): Promise<{ destroyed: boolean }>;
}

/**
 * Forwards index calls to the bundle's Durable Object.
 * When `generation` is set (registry mode), it is passed on every call —
 * mutating calls reject a generation lower than the DO's stored value.
 */
export class DurableObjectIndexClient implements BundleIndexClient {
  constructor(
    private readonly bundleId: string,
    private readonly stub: BundleIndexRpc,
    private readonly generation?: number,
  ) {}

  getSyncState() {
    return this.stub.getSyncState(this.bundleId, this.generation);
  }

  search(query: string, opts?: { limit?: number; currentOnly?: boolean }) {
    return this.stub.search(this.bundleId, query, {
      ...opts,
      generation: this.generation,
    });
  }

  getConcept(idOrPath: string) {
    return this.stub.getConcept(this.bundleId, idOrPath, this.generation);
  }

  listEdges(conceptId: string) {
    return this.stub.listEdges(this.bundleId, conceptId, this.generation);
  }

  listSummaries() {
    return this.stub.listSummaries(this.bundleId, this.generation);
  }

  listConcepts() {
    return this.stub.listConcepts(this.bundleId, this.generation);
  }

  listIndexedFiles() {
    return this.stub.listIndexedFiles(this.bundleId, this.generation);
  }

  listInternalEdges() {
    return this.stub.listInternalEdges(this.bundleId, this.generation);
  }

  writeThrough(req: WriteRequest) {
    return this.stub.writeThrough(this.bundleId, req, this.generation);
  }
}
