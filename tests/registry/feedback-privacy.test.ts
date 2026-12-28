import { describe, expect, it, vi } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { Principal } from "../../src/auth/authorize.js";
import { KnowledgeService } from "../../src/mcp/service.js";
import { RegistryDirectory } from "../../src/registry/directory.js";
import { BundleLifecycle } from "../../src/registry/lifecycle.js";
import { DEFAULT_REGISTRY_CONFIG } from "../../src/registry/types.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";
import { BundleIndexCore } from "../../src/indexing/core.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";

function oauth(scopes: string[], sub: string): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

describe("audit_bundle feedback privacy (registry)", () => {
  it("hides feedback check from readers lacking feedback_review", async () => {
    const db = SqliteD1Database.openMigrated();
    const store = new MemoryBundleStore(["docs"]);
    store.seed("docs", {
      "index.md": "---\nokf_version: \"0.3\"\ntitle: Docs\n---\n",
    });

    const indexCache = new Map<string, BundleIndexClient>();
    const indexFactory = (id: string) => {
      let idx = indexCache.get(id);
      if (!idx) {
        idx = new BundleIndexCore({
          bundleId: id,
          store,
          db: new NodeSqlDb(":memory:"),
          batchSize: 50,
        });
        indexCache.set(id, idx);
      }
      return idx;
    };

    const directory = new RegistryDirectory({
      db,
      store,
      indexFactory,
      config: DEFAULT_REGISTRY_CONFIG,
    });
    const life = new BundleLifecycle(db, directory, store, DEFAULT_REGISTRY_CONFIG);
    await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
      id: "docs",
      visibility: "public",
    });

    // Seed feedback as a contributor would
    const now = Date.now();
    await store.putFeedback("docs", {
      id: "fb_secret",
      bundle: "docs",
      kind: "stale",
      summary: "secret finding",
      status: "open",
      submitted_by: "other",
      created_at: new Date(now).toISOString(),
    });

    const service = new KnowledgeService({
      directory,
      registryDb: db,
      registryConfig: DEFAULT_REGISTRY_CONFIG,
      nowMs: now,
    });

    const reader = oauth(["okf:read"], "reader-1");
    const audit = await service.auditBundle(reader, {
      bundle: "docs",
      checks: ["feedback"],
    });
    expect(audit.summary).toMatchObject({ feedback_hidden: true });
    expect(audit.findings.filter((f) => f.check === "feedback")).toHaveLength(0);

    const editor = oauth(["okf:read"], "ed");
    // grant editor membership
    await db
      .prepare(
        `INSERT INTO bundle_members (bundle_id, sub, role, granted_by, created_at)
         VALUES ('docs', 'ed', 'editor', 'admin', ?)`,
      )
      .bind(now)
      .run();
    const audit2 = await service.auditBundle(editor, {
      bundle: "docs",
      checks: ["feedback"],
    });
    expect(audit2.summary).not.toHaveProperty("feedback_hidden");
    expect(audit2.findings.some((f) => f.check === "feedback")).toBe(true);
  });

  it("list_feedback own-only fallback for accounts with read but not feedback_review", async () => {
    const db = SqliteD1Database.openMigrated();
    const store = new MemoryBundleStore(["docs"]);
    store.seed("docs", {
      "index.md": "---\nokf_version: \"0.3\"\ntitle: Docs\n---\n",
    });
    const indexFactory = (id: string) =>
      new BundleIndexCore({
        bundleId: id,
        store,
        db: new NodeSqlDb(":memory:"),
        batchSize: 50,
      });
    const directory = new RegistryDirectory({
      db,
      store,
      indexFactory,
      config: DEFAULT_REGISTRY_CONFIG,
    });
    const life = new BundleLifecycle(db, directory, store, DEFAULT_REGISTRY_CONFIG);
    await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
      id: "docs",
      visibility: "public",
    });

    const now = Date.now();
    // More than one store page of other people's records, all older.
    for (let i = 0; i < 60; i++) {
      await store.putFeedback("docs", {
        id: `fb_old_${i}`,
        bundle: "docs",
        kind: "other",
        summary: "theirs",
        status: "open",
        submitted_by: "bob",
        created_at: new Date(now - 60_000).toISOString(),
      });
    }
    await store.putFeedback("docs", {
      id: "fb_mine",
      bundle: "docs",
      kind: "other",
      summary: "mine",
      status: "open",
      submitted_by: "alice",
      created_at: new Date(now).toISOString(),
    });
    await store.putFeedback("docs", {
      id: "fb_theirs",
      bundle: "docs",
      kind: "other",
      summary: "theirs",
      status: "open",
      submitted_by: "bob",
      created_at: new Date(now).toISOString(),
    });

    const service = new KnowledgeService({
      directory,
      registryDb: db,
      registryConfig: DEFAULT_REGISTRY_CONFIG,
      nowMs: now,
    });

    const listed = await service.listFeedback(oauth(["okf:read"], "alice"), {
      bundle: "docs",
    });
    expect(listed.items.map((i) => i.id)).toEqual(["fb_mine"]);
    expect(listed.total).toBe(1);
  });

  it("uses the current time, not the time the session started", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.parse("2026-01-01T00:00:00Z");
      vi.setSystemTime(start);
      const db = SqliteD1Database.openMigrated();
      const store = new MemoryBundleStore([]);
      const directory = new RegistryDirectory({
        db,
        store,
        indexFactory: () => {
          throw new Error("unused");
        },
        config: DEFAULT_REGISTRY_CONFIG,
      });
      const service = new KnowledgeService({
        directory,
        registryDb: db,
        registryConfig: DEFAULT_REGISTRY_CONFIG,
      });
      const alice = oauth(["okf:write"], "alice");
      vi.setSystemTime(start + 3_600_000);
      const { id } = await service.createBundle(alice, {});
      const row = await db
        .prepare("SELECT created_at FROM bundles WHERE id = ?")
        .bind(id)
        .first<{ created_at: number }>();
      expect(row!.created_at).toBe(start + 3_600_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("legacy feedback audit unchanged", () => {
  it("still includes feedback for readers in legacy mode", async () => {
    const store = new MemoryBundleStore(["finance"]);
    await store.putFile(
      "finance",
      "index.md",
      new TextEncoder().encode("---\nokf_version: \"0.3\"\ntitle: F\n---\n"),
    );
    await store.putFeedback("finance", {
      id: "fb_1",
      bundle: "finance",
      kind: "other",
      summary: "x",
      status: "open",
      submitted_by: "u",
      created_at: new Date().toISOString(),
    });
    const service = await createLocalKnowledgeService({
      store,
      bundleIds: ["finance"],
      reindex: true,
    });
    const reader: Principal = {
      sub: "gateway",
      scopes: new Set(["okf:read"]),
      authMode: "token",
    };
    const audit = await service.auditBundle(reader, {
      bundle: "finance",
      checks: ["feedback"],
    });
    expect(audit.findings.some((f) => f.check === "feedback")).toBe(true);
  });
});
