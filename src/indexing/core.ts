import { appendLogEntry, nearestLogPath } from "../okf/log.js";
import { DEFAULT_CAPS, type OkfCaps } from "../okf/caps.js";
import type { BundleStore } from "../store/types.js";
import { BundleIndexer } from "./indexer.js";
import type { SqlDb } from "./sql.js";
import type { SyncState } from "./schema.js";
import type {
  BundleIndexClient,
  IndexRow,
  SearchResponse,
  WriteRequest,
  WriteResult,
} from "./client.js";

/** Runs tasks one at a time, in submission order, even when earlier tasks fail. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export interface BundleIndexCoreOptions {
  bundleId: string;
  store: BundleStore;
  db: SqlDb;
  caps?: OkfCaps;
  batchSize?: number;
  nowMs?: number;
}

/**
 * One bundle's index plus its write queue. Used directly in Node and wrapped by
 * `BundleIndexDO` on Workers, so both runtimes share one write-through path.
 */
export class BundleIndexCore implements BundleIndexClient {
  readonly bundleId: string;
  readonly indexer: BundleIndexer;
  private readonly store: BundleStore;
  private readonly caps: OkfCaps;
  private readonly writes = new SerialQueue();
  private nowMs: number | undefined;

  constructor(opts: BundleIndexCoreOptions) {
    this.bundleId = opts.bundleId;
    this.store = opts.store;
    this.caps = opts.caps ?? DEFAULT_CAPS;
    this.nowMs = opts.nowMs;
    this.indexer = new BundleIndexer({
      bundleId: opts.bundleId,
      store: opts.store,
      db: opts.db,
      caps: this.caps,
      batchSize: opts.batchSize,
      nowMs: opts.nowMs,
    });
  }

  setNow(nowMs: number): void {
    this.nowMs = nowMs;
    this.indexer.setNow(nowMs);
  }

  async getSyncState(): Promise<SyncState> {
    return this.indexer.getSyncState();
  }

  async search(
    query: string,
    opts?: { limit?: number; currentOnly?: boolean },
  ): Promise<SearchResponse> {
    return this.indexer.search(query, opts) as SearchResponse;
  }

  async getConcept(idOrPath: string): Promise<IndexRow | null> {
    return this.indexer.getConcept(idOrPath);
  }

  async listEdges(conceptId: string) {
    return this.indexer.listEdges(conceptId);
  }

  async listSummaries(): Promise<IndexRow[]> {
    return this.indexer.listSummaries();
  }

  async listConcepts(): Promise<IndexRow[]> {
    return this.indexer.listConcepts();
  }

  async listIndexedFiles(): Promise<IndexRow[]> {
    return this.indexer.listIndexedFiles();
  }

  async listInternalEdges(): Promise<IndexRow[]> {
    return this.indexer.listInternalEdges();
  }

  reindexChunk() {
    return this.writes.run(() => this.indexer.reindexChunk());
  }

  reindexAll(): Promise<SyncState> {
    return this.writes.run(() => this.indexer.reindexAll());
  }

  /** Re-reads a dirty-path hint from storage before touching the index. */
  applyDirtyPath(path: string): Promise<void> {
    return this.writes.run(async () => {
      const file = await this.store.getFile(this.bundleId, path);
      if (!file) {
        await this.indexer.removePath(path);
        return;
      }
      const text = file.text ?? new TextDecoder().decode(file.body);
      await this.indexer.indexAfterWrite(path, text, file.etag, file.size);
    });
  }

  writeThrough(req: WriteRequest): Promise<WriteResult> {
    return this.writes.run(() => this.performWrite(req));
  }

  private async performWrite(req: WriteRequest): Promise<WriteResult> {
    const bytes = new TextEncoder().encode(req.content);
    if (bytes.byteLength > this.caps.maxFileBytes) {
      throw new Error(
        `refusing write: exceeds OKF_MAX_FILE_BYTES (${this.caps.maxFileBytes})`,
      );
    }

    const put = await this.store.putFile(this.bundleId, req.path, bytes, {
      ifMatch: req.ifMatch,
      contentType: "text/markdown; charset=utf-8",
    });

    const logPath = nearestLogPath(req.path);
    const existingLog = await this.store.getFile(this.bundleId, logPath);
    const logText = appendLogEntry(
      existingLog?.text,
      {
        kind: req.logKind,
        summary: `${req.logKind === "Creation" ? "Created" : "Updated"} concept`,
        linkPath: req.path,
      },
      this.nowMs != null ? new Date(this.nowMs) : new Date(),
    );
    await this.store.putFile(
      this.bundleId,
      logPath,
      new TextEncoder().encode(logText),
      {
        ifMatch: existingLog?.etag ?? null,
        contentType: "text/markdown; charset=utf-8",
      },
    );

    await this.indexer.indexAfterWrite(
      req.path,
      req.content,
      put.etag,
      bytes.byteLength,
    );
    return { path: req.path, etag: put.etag, written: true };
  }
}
