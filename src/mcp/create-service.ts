/**
 * Node-only factory: one in-process `BundleIndexCore` per bundle, with SQLite
 * on disk or in memory. Workers build their service in `src/worker.ts` instead.
 */

import { KnowledgeService, type BundleRuntime } from "./service.js";
import { BundleIndexCore } from "../indexing/core.js";
import { NodeSqlDb } from "../indexing/node-sql-db.js";
import type { BundleStore } from "../store/types.js";
import { capsFromEnv, type OkfCaps } from "../okf/caps.js";

export async function createLocalKnowledgeService(opts: {
  store: BundleStore;
  bundleIds?: string[];
  sqlitePath?: string | ((bundleId: string) => string);
  caps?: OkfCaps;
  directWriteBundles?: string[];
  nowMs?: number;
  reindex?: boolean;
  feedbackAuditPageSize?: number;
}): Promise<KnowledgeService> {
  const caps = opts.caps ?? capsFromEnv();
  const ids = opts.bundleIds ?? (await opts.store.listBundles());
  const direct = new Set(opts.directWriteBundles ?? []);
  const bundles = new Map<string, BundleRuntime>();

  for (const id of ids) {
    const filename =
      typeof opts.sqlitePath === "function"
        ? opts.sqlitePath(id)
        : opts.sqlitePath
          ? `${opts.sqlitePath}-${id}.sqlite`
          : ":memory:";
    const index = new BundleIndexCore({
      bundleId: id,
      store: opts.store,
      db: new NodeSqlDb(filename),
      caps,
      batchSize: 100,
      nowMs: opts.nowMs,
    });
    if (opts.reindex !== false) {
      await index.reindexAll();
    }
    bundles.set(id, {
      store: opts.store,
      index,
      directWrite: direct.has(id),
    });
  }

  return new KnowledgeService({
    bundles,
    caps,
    nowMs: opts.nowMs,
    feedbackAuditPageSize: opts.feedbackAuditPageSize,
  });
}
