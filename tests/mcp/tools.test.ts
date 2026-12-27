import { describe, expect, it, beforeAll } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { KnowledgeService } from "../../src/mcp/service.js";
import { UNTRUSTED_START } from "../../src/okf/untrusted.js";
import type { Principal } from "../../src/auth/index.js";

const admin: Principal = {
  sub: "test",
  scopes: new Set(["mcp:okf", "okf:read", "okf:write"]),
  authMode: "token",
};

const reader: Principal = {
  sub: "reader",
  scopes: new Set(["okf:read"]),
  authMode: "oauth",
};

async function buildService(): Promise<{
  service: KnowledgeService;
  store: MemoryBundleStore;
}> {
  const base = path.resolve("examples/finance-bundle");
  const store = new MemoryBundleStore(["finance"]);
  store.allowDirectWrite("finance");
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
  const service = await createLocalKnowledgeService({
    store,
    bundleIds: ["finance"],
    directWriteBundles: ["finance"],
    nowMs: Date.parse("2026-06-20T12:00:00Z"),
  });
  return { service, store };
}

describe("MCP tool surface", () => {
  let service: KnowledgeService;

  beforeAll(async () => {
    ({ service } = await buildService());
  });

  it("list_bundles surfaces index status", async () => {
    const res = await service.listBundles(admin);
    expect(res.bundles[0]?.id).toBe("finance");
    expect(res.bundles[0]?.index_status).toBe("ready");
    expect(res.bundles[0]?.title).toMatch(/finance/i);
  });

  it("search_knowledge returns ranked hits with trust", async () => {
    const res = await service.searchKnowledge(admin, {
      bundle: "finance",
      query: "revenue",
    });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.index_status).toBe("ready");
    expect(res.results.some((r) => String(r.id).includes("revenue"))).toBe(true);
  });

  it("read_concept wraps untrusted content and attestation metadata", async () => {
    const res = await service.readConcept(admin, {
      bundle: "finance",
      id: "computations/revenue",
    });
    expect(res.content).toContain(UNTRUSTED_START);
    expect(res.attestation?.runtime).toBe("bigquery");
    expect(String(res.attestation?.note)).toMatch(/never executes/i);
    expect(res.trust_tier).toBe("human-reviewed");
  });

  it("traverse_graph respects hops and cycle detection", async () => {
    const res = await service.traverseGraph(admin, {
      bundle: "finance",
      start: "metrics/income-statement",
      hops: 2,
      max_nodes: 10,
    });
    expect(res.nodes.length).toBeGreaterThan(1);
    expect(res.truncated).toBe(false);
  });

  it("traverse_graph sets truncated when capped", async () => {
    const res = await service.traverseGraph(admin, {
      bundle: "finance",
      start: "metrics/income-statement",
      hops: 3,
      max_nodes: 1,
    });
    expect(res.truncated).toBe(true);
    expect(res.reason).toMatch(/max_nodes/);
  });

  it("audit_bundle returns summary then findings", async () => {
    const res = await service.auditBundle(admin, { bundle: "finance" });
    expect(res.summary.concepts).toBeGreaterThan(0);
    expect(Array.isArray(res.findings)).toBe(true);
    // profit is stale relative to nowMs in fixture? now is 2026-06-20, stale_after 2026-06-15
    expect(res.findings.some((f) => f.check === "stale")).toBe(true);
  });

  it("propose_concept dry_run and revise_concept dry_run", async () => {
    const proposed = await service.proposeConcept(admin, {
      bundle: "finance",
      path: "metrics/new-metric.md",
      content: `---
type: Metric
title: New
description: A new metric
---

Body
`,
      sources: [{ resource: "https://example.com/src", id: "s1" }],
      dry_run: true,
    });
    expect("dry_run" in proposed && proposed.dry_run).toBe(true);

    const revised = await service.reviseConcept(admin, {
      bundle: "finance",
      id: "metrics/income-statement",
      frontmatter_patch: { description: "Updated description" },
      sources: [{ resource: "https://example.com/src" }],
      dry_run: true,
    });
    expect("dry_run" in revised && revised.dry_run).toBe(true);
    expect("diff" in revised && revised.diff).toContain("Updated description");
  });

  it("okf:// resource uses same path guard and untrusted wrap", async () => {
    const res = await service.readResource(
      admin,
      "okf://finance/metrics/income-statement.md",
    );
    expect(res.text).toContain(UNTRUSTED_START);
    await expect(
      service.readResource(admin, "okf://finance/../secret.md"),
    ).rejects.toThrow();
  });

  it("reader cannot propose", async () => {
    await expect(
      service.proposeConcept(reader, {
        bundle: "finance",
        path: "metrics/x.md",
        content: "---\ntype: Metric\n---\n",
        sources: [{ resource: "https://example.com" }],
        dry_run: true,
      }),
    ).rejects.toThrow(/insufficient_scope/);
  });
});
