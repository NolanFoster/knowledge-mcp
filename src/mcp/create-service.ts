/**
 * Shared factory for building a KnowledgeService from a BundleStore + on-disk/memory SQLite.
 */

import { KnowledgeService, type BundleRuntime } from "./service.js";
import { BundleIndexer } from "../indexing/indexer.js";
import { NodeSqlDb } from "../indexing/sql-db.js";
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
    const db = new NodeSqlDb(filename);
    const indexer = new BundleIndexer({
      bundleId: id,
      store: opts.store,
      db,
      caps,
      batchSize: 100,
      nowMs: opts.nowMs,
    });
    if (opts.reindex !== false) {
      await indexer.reindexAll();
    }
    bundles.set(id, {
      store: opts.store,
      db,
      indexer,
      directWrite: direct.has(id),
    });
  }

  return new KnowledgeService({
    bundles,
    caps,
    nowMs: opts.nowMs,
  });
}
