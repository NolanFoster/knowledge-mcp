/**
 * One SQLite Durable Object per bundle.
 * Chunked cold-start/full reindexing via alarm() batches.
 */

import { DurableObject } from "cloudflare:workers";
import { BundleIndexer } from "./indexer.js";
import type { SqlDb } from "./sql-db.js";
import { migrate } from "./sql-db.js";
import { R2BundleStore } from "../store/r2.js";
import { capsFromEnv, type OkfCaps } from "../okf/caps.js";

export interface BundleIndexEnv {
  BUNDLE_INDEX: DurableObjectNamespace;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<DirtyPathMessage>;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
  OKF_BUNDLE_IDS?: string;
}

export interface DirtyPathMessage {
  bundleId: string;
  path: string;
  hintEtag?: string;
  deleted?: boolean;
}

/** Wrap Durable Object SQL storage as SqlDb. */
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
    const rows = this.all<T>(sql, ...params);
    return rows[0];
  }

  prepare(sql: string) {
    return {
      run: (...params: unknown[]) => this.run(sql, ...params),
      all: (...params: unknown[]) => this.all(sql, ...params),
      get: (...params: unknown[]) => this.get(sql, ...params),
    };
  }
}

export class BundleIndexDO extends DurableObject<BundleIndexEnv> {
  private db: DoSqlDb;
  private bundleId: string | null = null;

  constructor(ctx: DurableObjectState, env: BundleIndexEnv) {
    super(ctx, env);
    this.db = new DoSqlDb(ctx.storage.sql);
    migrate(this.db);
  }

  private caps(): OkfCaps {
    return capsFromEnv({
      OKF_MAX_FRONTMATTER_BYTES: this.env.OKF_MAX_FRONTMATTER_BYTES,
      OKF_MAX_FILE_BYTES: this.env.OKF_MAX_FILE_BYTES,
      OKF_MAX_BUNDLE_BYTES: this.env.OKF_MAX_BUNDLE_BYTES,
      OKF_MAX_BUNDLE_FILES: this.env.OKF_MAX_BUNDLE_FILES,
    });
  }

  private store(): R2BundleStore {
    const ids = (this.env.OKF_BUNDLE_IDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return new R2BundleStore({
      bucket: this.env.BUNDLES,
      bundleIds: ids,
    });
  }

  private indexer(bundleId: string): BundleIndexer {
    return new BundleIndexer({
      bundleId,
      store: this.store(),
      db: this.db,
      caps: this.caps(),
      batchSize: 40,
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const bundleId =
      url.searchParams.get("bundle") ??
      this.bundleId ??
      this.ctx.id.name ??
      "default";
    this.bundleId = bundleId;

    if (url.pathname === "/reindex" && request.method === "POST") {
      await this.ctx.storage.setAlarm(Date.now() + 10);
      const indexer = this.indexer(bundleId);
      // Kick first chunk immediately
      const result = await indexer.reindexChunk();
      if (!result.done) {
        await this.ctx.storage.setAlarm(Date.now() + 50);
      }
      return Response.json(result);
    }

    if (url.pathname === "/state") {
      return Response.json(this.indexer(bundleId).getSyncState());
    }

    if (url.pathname === "/search" && request.method === "POST") {
      const body = (await request.json()) as {
        query: string;
        limit?: number;
        current_only?: boolean;
      };
      return Response.json(
        this.indexer(bundleId).search(body.query, {
          limit: body.limit,
          currentOnly: body.current_only,
        }),
      );
    }

    if (url.pathname === "/dirty" && request.method === "POST") {
      const msg = (await request.json()) as DirtyPathMessage;
      // Always re-check via HEAD/GET before mutating index
      const store = this.store();
      const head = await store.recheckDirtyPath(bundleId, msg.path);
      const indexer = this.indexer(bundleId);
      if (!head || msg.deleted) {
        await indexer.removePath(msg.path);
      } else {
        const file = await store.getFile(bundleId, msg.path);
        if (file?.text) {
          await indexer.indexAfterWrite(
            msg.path,
            file.text,
            file.etag,
            file.size,
          );
        }
      }
      return Response.json({ ok: true });
    }

    return new Response("not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const bundleId = this.bundleId ?? this.ctx.id.name;
    if (!bundleId) return;
    const indexer = this.indexer(bundleId);
    const result = await indexer.reindexChunk();
    if (!result.done) {
      await this.ctx.storage.setAlarm(Date.now() + 50);
    }
  }
}
