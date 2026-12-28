/**
 * One SQLite Durable Object per bundle. Owns the bundle's index and its write
 * queue; MCP sessions reach it over RPC through `DurableObjectIndexClient`.
 * Cold-start and full reindexing run in chunks across `alarm()` calls.
 */

import { DurableObject } from "cloudflare:workers";
import { BundleIndexCore } from "./core.js";
import type { SqlDb } from "./sql.js";
import type { BundleIndexRpc } from "./do-client.js";
import type { WriteRequest } from "./client.js";
import { R2BundleStore } from "../store/r2.js";
import { capsFromEnv } from "../okf/caps.js";

export interface BundleIndexEnv {
  BUNDLES: R2Bucket;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
}

export interface DirtyPathMessage {
  bundleId: string;
  path: string;
  hintEtag?: string;
  deleted?: boolean;
}

const BUNDLE_ID_KEY = "bundle_id";
const REINDEX_DELAY_MS = 50;

export class DoSqlDb implements SqlDb {
  constructor(private readonly sql: SqlStorage) {}

  exec(sql: string): void {
    this.sql.exec(sql);
  }

  run(sql: string, ...params: unknown[]): { changes: number } {
    const cursor = this.sql.exec(sql, ...params);
    return { changes: cursor.rowsWritten ?? 0 };
  }

  all<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T[] {
    return this.sql.exec(sql, ...params).toArray() as T[];
  }

  get<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): T | undefined {
    return this.all<T>(sql, ...params)[0];
  }
}

export class BundleIndexDO
  extends DurableObject<BundleIndexEnv>
  implements BundleIndexRpc
{
  private readonly db: DoSqlDb;
  private core: BundleIndexCore | null = null;

  constructor(ctx: DurableObjectState, env: BundleIndexEnv) {
    super(ctx, env);
    this.db = new DoSqlDb(ctx.storage.sql);
  }

  /**
   * Binds this object to its bundle on first use and starts a cold-start
   * reindex when the index has never completed one.
   */
  private async bind(bundleId: string): Promise<BundleIndexCore> {
    if (this.core) {
      if (this.core.bundleId !== bundleId) {
        throw new Error(
          `index object belongs to bundle ${this.core.bundleId}, not ${bundleId}`,
        );
      }
      return this.core;
    }
    const stored = await this.ctx.storage.get<string>(BUNDLE_ID_KEY);
    if (stored && stored !== bundleId) {
      throw new Error(`index object belongs to bundle ${stored}, not ${bundleId}`);
    }
    if (!stored) await this.ctx.storage.put(BUNDLE_ID_KEY, bundleId);

    const core = new BundleIndexCore({
      bundleId,
      store: new R2BundleStore({ bucket: this.env.BUNDLES, bundleIds: [bundleId] }),
      db: this.db,
      caps: capsFromEnv({
        OKF_MAX_FRONTMATTER_BYTES: this.env.OKF_MAX_FRONTMATTER_BYTES,
        OKF_MAX_FILE_BYTES: this.env.OKF_MAX_FILE_BYTES,
        OKF_MAX_BUNDLE_BYTES: this.env.OKF_MAX_BUNDLE_BYTES,
        OKF_MAX_BUNDLE_FILES: this.env.OKF_MAX_BUNDLE_FILES,
      }),
      batchSize: 40,
    });
    this.core = core;

    const state = core.indexer.getSyncState();
    if (state.status === "indexing" && (await this.ctx.storage.getAlarm()) == null) {
      await this.ctx.storage.setAlarm(Date.now());
    }
    return core;
  }

  async getSyncState(bundleId: string) {
    return (await this.bind(bundleId)).getSyncState();
  }

  async search(
    bundleId: string,
    query: string,
    opts?: { limit?: number; currentOnly?: boolean },
  ) {
    return (await this.bind(bundleId)).search(query, opts);
  }

  async getConcept(bundleId: string, idOrPath: string) {
    return (await this.bind(bundleId)).getConcept(idOrPath);
  }

  async listEdges(bundleId: string, conceptId: string) {
    return (await this.bind(bundleId)).listEdges(conceptId);
  }

  async listConcepts(bundleId: string) {
    return (await this.bind(bundleId)).listConcepts();
  }

  async listIndexedFiles(bundleId: string) {
    return (await this.bind(bundleId)).listIndexedFiles();
  }

  async listInternalEdges(bundleId: string) {
    return (await this.bind(bundleId)).listInternalEdges();
  }

  async writeThrough(bundleId: string, req: WriteRequest) {
    return (await this.bind(bundleId)).writeThrough(req);
  }

  /** Queue dirty-path hints are re-read from R2 before the index changes. */
  async applyDirtyPath(bundleId: string, path: string): Promise<void> {
    await (await this.bind(bundleId)).applyDirtyPath(path);
  }

  /** Starts a full chunked reindex; later chunks run from `alarm()`. */
  async reindex(bundleId: string) {
    const core = await this.bind(bundleId);
    const result = await core.reindexChunk();
    if (!result.done) {
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DELAY_MS);
    }
    return result;
  }

  async alarm(): Promise<void> {
    const bundleId = await this.ctx.storage.get<string>(BUNDLE_ID_KEY);
    if (!bundleId) return;
    const core = await this.bind(bundleId);
    const result = await core.reindexChunk();
    if (!result.done) {
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DELAY_MS);
    }
  }
}
