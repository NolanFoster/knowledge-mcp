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
  getSyncState(bundleId: string): Promise<SyncState>;
  search(
    bundleId: string,
    query: string,
    opts?: { limit?: number; currentOnly?: boolean },
  ): Promise<SearchResponse>;
  getConcept(bundleId: string, idOrPath: string): Promise<IndexRow | null>;
  listEdges(
    bundleId: string,
    conceptId: string,
  ): Promise<{ outgoing: IndexRow[]; incoming: IndexRow[] }>;
  listConcepts(bundleId: string): Promise<IndexRow[]>;
  listIndexedFiles(bundleId: string): Promise<IndexRow[]>;
  listInternalEdges(bundleId: string): Promise<IndexRow[]>;
  writeThrough(bundleId: string, req: WriteRequest): Promise<WriteResult>;
}

/** Forwards index calls to the bundle's Durable Object, which owns the SQLite index and write queue. */
export class DurableObjectIndexClient implements BundleIndexClient {
  constructor(
    private readonly bundleId: string,
    private readonly stub: BundleIndexRpc,
  ) {}

  getSyncState() {
    return this.stub.getSyncState(this.bundleId);
  }

  search(query: string, opts?: { limit?: number; currentOnly?: boolean }) {
    return this.stub.search(this.bundleId, query, opts);
  }

  getConcept(idOrPath: string) {
    return this.stub.getConcept(this.bundleId, idOrPath);
  }

  listEdges(conceptId: string) {
    return this.stub.listEdges(this.bundleId, conceptId);
  }

  listConcepts() {
    return this.stub.listConcepts(this.bundleId);
  }

  listIndexedFiles() {
    return this.stub.listIndexedFiles(this.bundleId);
  }

  listInternalEdges() {
    return this.stub.listInternalEdges(this.bundleId);
  }

  writeThrough(req: WriteRequest) {
    return this.stub.writeThrough(this.bundleId, req);
  }
}
