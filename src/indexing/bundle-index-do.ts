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
import { guardBundleId } from "../registry/ids.js";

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
  /** Registry generation; absent on legacy messages. */
  generation?: number;
}

const BUNDLE_ID_KEY = "bundle_id";
const GENERATION_KEY = "generation";
const DESTROYED_KEY = "destroyed";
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
   * Refuses if destroyed tombstone is set.
   */
  private async bind(
    bundleId: string,
    generation?: number,
  ): Promise<BundleIndexCore> {
    const id = guardBundleId(bundleId);

    const destroyed = await this.ctx.storage.get<boolean>(DESTROYED_KEY);
    if (destroyed) {
      throw new Error(`index object for ${id} has been destroyed`);
    }

    if (generation != null) {
      const storedGen = await this.ctx.storage.get<number>(GENERATION_KEY);
      if (storedGen == null) {
        await this.ctx.storage.put(GENERATION_KEY, generation);
      } else if (generation < storedGen) {
        throw new Error(
          `stale generation ${generation} < stored ${storedGen} for ${id}`,
        );
      } else if (generation > storedGen) {
        // Newer generation (e.g. after suspend/reactivate) — accept and store.
        await this.ctx.storage.put(GENERATION_KEY, generation);
      }
    }

    if (this.core) {
      if (this.core.bundleId !== id) {
        throw new Error(
          `index object belongs to bundle ${this.core.bundleId}, not ${id}`,
        );
      }
      return this.core;
    }
    const stored = await this.ctx.storage.get<string>(BUNDLE_ID_KEY);
    if (stored && stored !== id) {
      throw new Error(`index object belongs to bundle ${stored}, not ${id}`);
    }
    if (!stored) await this.ctx.storage.put(BUNDLE_ID_KEY, id);

    const core = new BundleIndexCore({
      bundleId: id,
      store: new R2BundleStore({ bucket: this.env.BUNDLES, bundleIds: [id] }),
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

  async getSyncState(bundleId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).getSyncState();
  }

  async search(
    bundleId: string,
    query: string,
    opts?: { limit?: number; currentOnly?: boolean; generation?: number },
  ) {
    return (await this.bind(bundleId, opts?.generation)).search(query, opts);
  }

  async getConcept(bundleId: string, idOrPath: string, generation?: number) {
    return (await this.bind(bundleId, generation)).getConcept(idOrPath);
  }

  async listEdges(bundleId: string, conceptId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).listEdges(conceptId);
  }

  async listSummaries(bundleId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).listSummaries();
  }

  async listConcepts(bundleId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).listConcepts();
  }

  async listIndexedFiles(bundleId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).listIndexedFiles();
  }

  async listInternalEdges(bundleId: string, generation?: number) {
    return (await this.bind(bundleId, generation)).listInternalEdges();
  }

  async writeThrough(
    bundleId: string,
    req: WriteRequest,
    generation?: number,
  ) {
    return (await this.bind(bundleId, generation)).writeThrough(req);
  }

  /** Queue dirty-path hints are re-read from R2 before the index changes. */
  async applyDirtyPath(
    bundleId: string,
    path: string,
    generation?: number,
  ): Promise<void> {
    await (await this.bind(bundleId, generation)).applyDirtyPath(path);
  }

  /** Starts a full chunked reindex; later chunks run from `alarm()`. */
  async reindex(bundleId: string, generation?: number) {
    const core = await this.bind(bundleId, generation);
    const result = await core.reindexChunk();
    if (!result.done) {
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DELAY_MS);
    }
    return result;
  }

  /**
   * Purge path: delete alarm, wipe storage, write destroyed tombstone.
   * Subsequent bind() calls refuse to re-create the index.
   */
  async destroy(bundleId: string): Promise<{ destroyed: boolean }> {
    const id = guardBundleId(bundleId);
    const stored = await this.ctx.storage.get<string>(BUNDLE_ID_KEY);
    if (stored && stored !== id) {
      throw new Error(`index object belongs to bundle ${stored}, not ${id}`);
    }
    await this.ctx.storage.deleteAlarm();
    this.core = null;
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.put(DESTROYED_KEY, true);
    // Re-pin the bundle id so a mismatched late call still fails clearly.
    await this.ctx.storage.put(BUNDLE_ID_KEY, id);
    return { destroyed: true };
  }

  async alarm(): Promise<void> {
    const destroyed = await this.ctx.storage.get<boolean>(DESTROYED_KEY);
    if (destroyed) return;
    const bundleId = await this.ctx.storage.get<string>(BUNDLE_ID_KEY);
    if (!bundleId) return;
    const core = await this.bind(bundleId);
    const result = await core.reindexChunk();
    if (!result.done) {
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DELAY_MS);
    }
  }
}
