import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import { BundleIndexer } from "../../src/indexing/indexer.js";
import { readFile } from "node:fs/promises";
import path from "node:path";

async function loadFinanceFixture(): Promise<MemoryBundleStore> {
  const base = path.resolve("examples/finance-bundle");
  const store = new MemoryBundleStore(["finance"]);
  const files = [
    "index.md",
    "log.md",
    "README.md",
    "metrics/income-statement.md",
    "computations/revenue.md",
    "computations/profit.md",
    "references/skills/run-on-bq.md",
    "references/skills/run-dbt.md",
  ];
  const seeded: Record<string, string> = {};
  for (const f of files) {
    seeded[f] = await readFile(path.join(base, f), "utf8");
  }
  store.seed("finance", seeded);
  return store;
}

describe("chunked reindex", () => {
  it("indexes the finance example and skips README without type", async () => {
    const store = await loadFinanceFixture();
    const db = new NodeSqlDb(":memory:");
    const indexer = new BundleIndexer({
      bundleId: "finance",
      store,
      db,
      batchSize: 2,
      nowMs: Date.parse("2026-06-20T00:00:00Z"),
    });
    const state = await indexer.reindexAll();
    expect(state.status).toBe("ready");
    const concepts = indexer.listConcepts();
    expect(concepts.map((c) => c.id).sort()).toEqual([
      "computations/profit",
      "computations/revenue",
      "metrics/income-statement",
      "references/skills/run-dbt",
      "references/skills/run-on-bq",
    ]);
    expect(indexer.getConcept("metrics/income-statement")?.trust_tier).toBe(
      "human-reviewed",
    );
  });

  it("emits degraded warning when OKF_MAX_BUNDLE_FILES trips mid-reindex", async () => {
    const store = await loadFinanceFixture();
    const db = new NodeSqlDb(":memory:");
    const indexer = new BundleIndexer({
      bundleId: "finance",
      store,
      db,
      batchSize: 1,
      caps: {
        maxFrontmatterBytes: 64 * 1024,
        maxFileBytes: 1 * 1024 * 1024,
        maxBundleBytes: 256 * 1024 * 1024,
        maxBundleFiles: 3,
      },
    });
    const state = await indexer.reindexAll();
    expect(state.status).toBe("degraded");
    expect(state.warnings.some((w) => w.includes("OKF_MAX_BUNDLE_FILES"))).toBe(
      true,
    );
  });

  it("emits degraded warning when OKF_MAX_BUNDLE_BYTES trips mid-reindex", async () => {
    const store = new MemoryBundleStore(["tiny"]);
    store.seed("tiny", {
      "a.md": "---\ntype: Note\ntitle: A\nsources: [{resource: https://example.com}]\n---\n\n" + "x".repeat(100),
      "b.md": "---\ntype: Note\ntitle: B\nsources: [{resource: https://example.com}]\n---\n\n" + "y".repeat(100),
    });
    const db = new NodeSqlDb(":memory:");
    const indexer = new BundleIndexer({
      bundleId: "tiny",
      store,
      db,
      batchSize: 1,
      caps: {
        maxFrontmatterBytes: 64 * 1024,
        maxFileBytes: 1 * 1024 * 1024,
        maxBundleBytes: 150,
        maxBundleFiles: 10000,
      },
    });
    const state = await indexer.reindexAll();
    expect(state.status).toBe("degraded");
    expect(state.warnings.some((w) => w.includes("OKF_MAX_BUNDLE_BYTES"))).toBe(
      true,
    );
  });
});
