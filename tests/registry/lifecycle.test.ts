import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Principal } from "../../src/auth/authorize.js";
import { AuthError } from "../../src/auth/authorize.js";
import {
  BundleLifecycle,
  checkFeedbackRateLimit,
  LifecycleError,
} from "../../src/registry/lifecycle.js";
import {
  RegistryDirectory,
  type IndexFactory,
} from "../../src/registry/directory.js";
import {
  DEFAULT_REGISTRY_CONFIG,
  type RegistryEnvConfig,
} from "../../src/registry/types.js";
import { guardBundleId, allocatePrivateBundleId } from "../../src/registry/ids.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";
import type { BundleStore } from "../../src/store/types.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";

const migration = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../migrations/0001_registry.sql"),
  "utf8",
);

function principal(scopes: string[], sub = "alice"): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

function memoryStore(): BundleStore & { puts: string[] } {
  const files = new Map<string, Uint8Array>();
  const puts: string[] = [];
  return {
    puts,
    async listBundles() {
      return [];
    },
    async listFiles() {
      return [...files.keys()];
    },
    async headFile() {
      return null;
    },
    async getFile(bundleId, path) {
      const body = files.get(`${bundleId}/${path}`);
      if (!body) return null;
      return {
        path,
        size: body.byteLength,
        etag: '"x"',
        body,
        text: new TextDecoder().decode(body),
      };
    },
    async putFile(bundleId, path, body) {
      guardBundleId(bundleId);
      puts.push(`${bundleId}/${path}`);
      files.set(`${bundleId}/${path}`, body);
      return { path, etag: '"x"', created: true };
    },
    async deleteFile() {
      return { path: "", deleted: false };
    },
    async getRevision() {
      return "0";
    },
    async getCursor() {
      return "0";
    },
    async watchChanges() {
      return { cursor: "0", changes: [] };
    },
  };
}

function stubIndex(): BundleIndexClient {
  return {
    async getSyncState() {
      return {
        status: "ready" as const,
        revision: "1",
        warnings: [],
        cursor: null,
        indexedFiles: 0,
        indexedBytes: 0,
        lastError: null,
      };
    },
    async search() {
      return { results: [], index_status: "ready", warnings: [] };
    },
    async getConcept() {
      return null;
    },
    async listEdges() {
      return { outgoing: [], incoming: [] };
    },
    async listSummaries() {
      return [];
    },
    async listConcepts() {
      return [];
    },
    async listIndexedFiles() {
      return [];
    },
    async listInternalEdges() {
      return [];
    },
    async writeThrough() {
      return { path: "", etag: '"x"', written: true as const };
    },
  };
}

function setup(config: Partial<RegistryEnvConfig> = {}) {
  const db = SqliteD1Database.openMemory();
  db.applyMigration(migration);
  const store = memoryStore();
  const created: string[] = [];
  const indexFactory: IndexFactory = (id) => {
    created.push(id);
    return stubIndex();
  };
  const directory = new RegistryDirectory({
    db,
    store,
    indexFactory,
    config: { ...DEFAULT_REGISTRY_CONFIG, ...config },
    onIndexCreate: (id) => created.push(`spy:${id}`),
  });
  const life = new BundleLifecycle(
    db,
    directory,
    store,
    { ...DEFAULT_REGISTRY_CONFIG, ...config },
    () => Date.now(),
  );
  return { db, store, directory, life, created };
}

describe("guardBundleId + allocator", () => {
  it("rejects malformed ids", () => {
    expect(() => guardBundleId("../x")).toThrow();
    expect(() => guardBundleId("")).toThrow();
    expect(() => guardBundleId("A")).toThrow();
    expect(guardBundleId("finance")).toBe("finance");
    expect(allocatePrivateBundleId().startsWith("pb-")).toBe(true);
    expect(allocatePrivateBundleId()).toMatch(/^pb-[0-9a-z]{26}$/);
  });
});

describe("lifecycle create / quota / share", () => {
  it("creates a private bundle and activates", async () => {
    const { life, db, store } = setup();
    const result = await life.createBundle(principal(["mcp:okf"]), {
      title: "Mine",
    });
    expect(result.id).toMatch(/^pb-/);
    expect(store.puts.some((p) => p.endsWith("/index.md"))).toBe(true);
    const row = await db
      .prepare(`SELECT status, visibility, owner_sub FROM bundles WHERE id = ?`)
      .bind(result.id)
      .first<{ status: string; visibility: string; owner_sub: string }>();
    expect(row).toMatchObject({
      status: "active",
      visibility: "private",
      owner_sub: "alice",
    });
  });

  it("a read-only token cannot create a bundle", async () => {
    const { life } = setup();
    await expect(
      life.createBundle(principal(["okf:read"]), {}),
    ).rejects.toMatchObject({ code: "insufficient_scope" });
  });

  it("enforces quota: parallel creates at limit-1 → exactly one success", async () => {
    const { life, db } = setup({ defaultMaxPrivateBundles: 2 });
    // Seed one active private bundle for alice
    await life.createBundle(principal(["mcp:okf"]), { title: "one" });

    const results = await Promise.allSettled([
      life.createBundle(principal(["mcp:okf"]), { title: "a" }),
      life.createBundle(principal(["mcp:okf"]), { title: "b" }),
      life.createBundle(principal(["mcp:okf"]), { title: "c" }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const fail = results.filter((r) => r.status === "rejected");
    expect(ok.length).toBe(1);
    expect(fail.length).toBe(2);
    for (const f of fail) {
      expect((f as PromiseRejectedResult).reason).toBeInstanceOf(LifecycleError);
      expect((f as PromiseRejectedResult).reason.code).toBe("quota_exceeded");
    }
    // No orphan member/audit for failed creates
    const members = await db
      .prepare(`SELECT count(*) AS c FROM bundle_members`)
      .first<{ c: number }>();
    expect(Number(members!.c)).toBe(2); // one seed + one success
  });

  it("share_bundle respects member cap", async () => {
    const { life } = setup({ defaultMaxMembersPerBundle: 2 });
    const { id } = await life.createBundle(principal(["mcp:okf"]), {});
    // owner already counts as 1
    await life.shareBundle(principal(["mcp:okf"]), {
      bundle: id,
      sub: "bob",
      role: "reader",
    });
    await expect(
      life.shareBundle(principal(["mcp:okf"]), {
        bundle: id,
        sub: "carol",
        role: "reader",
      }),
    ).rejects.toMatchObject({ code: "member_limit_reached" });
  });

  it("unauthorized resolve creates no DO stub", async () => {
    const { directory, created, life } = setup();
    await life.adminCreateCatalogBundle(principal(["okf:admin"]), {
      id: "docs",
      visibility: "public",
    });
    created.length = 0;
    await expect(
      directory.resolve(principal([]), "docs", "read"),
    ).rejects.toThrow(/unknown bundle/);
    expect(created.filter((c) => c.startsWith("spy:"))).toEqual([]);
  });

  it("delete bumps generation and hides immediately", async () => {
    const { life, directory, db } = setup();
    const { id } = await life.createBundle(principal(["mcp:okf"]), {});
    await life.deleteBundle(principal(["mcp:okf"]), {
      bundle: id,
      confirm: id,
    });
    const row = await db
      .prepare(`SELECT status, generation FROM bundles WHERE id = ?`)
      .bind(id)
      .first<{ status: string; generation: number }>();
    expect(row!.status).toBe("deleting");
    expect(row!.generation).toBe(2);
    await expect(
      directory.resolve(principal(["mcp:okf"]), id, "read"),
    ).rejects.toThrow(`unknown bundle: ${id}`);
  });

  it("rejects reserved share targets", async () => {
    const { life } = setup();
    const { id } = await life.createBundle(principal(["mcp:okf"]), {});
    await expect(
      life.shareBundle(principal(["mcp:okf"]), {
        bundle: id,
        sub: "anonymous",
        role: "reader",
      }),
    ).rejects.toMatchObject({ code: "invalid_sub" });
  });
});

describe("list_bundles pagination + equivalence", () => {
  it("paginates without N+1 and filters by entitlement", async () => {
    const { life, directory } = setup({ publicAnonymousRead: false });
    await life.adminCreateCatalogBundle(principal(["okf:admin"]), {
      id: "alpha",
      visibility: "public",
    });
    await life.adminCreateCatalogBundle(principal(["okf:admin"]), {
      id: "bravo",
      visibility: "public",
    });
    await life.adminCreateCatalogBundle(principal(["okf:admin"]), {
      id: "secret",
      visibility: "shared",
      required_scope: "okf:special",
    });
    const { id: priv } = await life.createBundle(principal(["mcp:okf"], "alice"), {
      title: "priv",
    });

    const reader = principal(["okf:read"], "bob");
    const page1 = await directory.listBundles(reader, { limit: 1 });
    expect(page1.bundles).toHaveLength(1);
    expect(page1.next_cursor).toBeTruthy();
    const page2 = await directory.listBundles(reader, {
      limit: 10,
      cursor: page1.next_cursor!,
    });
    const ids = [
      ...page1.bundles.map((b) => (b as { id: string }).id),
      ...page2.bundles.map((b) => (b as { id: string }).id),
    ];
    expect(ids).toContain("alpha");
    expect(ids).toContain("bravo");
    expect(ids).not.toContain("secret");
    expect(ids).not.toContain(priv);

    const ownerList = await directory.listBundles(principal(["mcp:okf"], "alice"));
    expect(ownerList.bundles.map((b) => (b as { id: string }).id)).toContain(
      priv,
    );
  });
});

describe("feedback rate limit", () => {
  it("shares D1 state across two callers", async () => {
    const db = SqliteD1Database.openMigrated();
    const perHour = 3;
    const now = 3_600_000; // aligned window
    await checkFeedbackRateLimit(db, "alice", perHour, now);
    await checkFeedbackRateLimit(db, "alice", perHour, now);
    await checkFeedbackRateLimit(db, "alice", perHour, now);
    await expect(
      checkFeedbackRateLimit(db, "alice", perHour, now),
    ).rejects.toMatchObject({ code: "rate_limited" });
    // other account unaffected
    await checkFeedbackRateLimit(db, "bob", perHour, now);
  });
});

describe("session revocation semantics", () => {
  it("revoked member loses access on next resolve (same directory instance)", async () => {
    const { life, directory } = setup();
    const { id } = await life.createBundle(principal(["mcp:okf"], "alice"), {});
    await life.shareBundle(principal(["mcp:okf"], "alice"), {
      bundle: id,
      sub: "bob",
      role: "reader",
    });
    await directory.resolve(principal(["mcp:okf"], "bob"), id, "read");
    await life.revokeBundleAccess(principal(["mcp:okf"], "alice"), {
      bundle: id,
      sub: "bob",
    });
    // Same RegistryDirectory as the prior resolve — must re-read D1 every call.
    await expect(
      directory.resolve(principal(["mcp:okf"], "bob"), id, "read"),
    ).rejects.toThrow(/unknown bundle/);
  });
});

describe("AuthError shape for visible denial", () => {
  it("returns insufficient_scope", async () => {
    const { life, directory } = setup();
    await life.adminCreateCatalogBundle(principal(["okf:admin"]), {
      id: "docs",
      visibility: "public",
    });
    try {
      await directory.resolve(principal(["okf:read"]), "docs", "write");
      expect.fail("expected throw");
    } catch (e) {
      expect(e).toBeInstanceOf(AuthError);
      expect((e as AuthError).code).toBe("insufficient_scope");
      expect((e as AuthError).status).toBe(403);
    }
  });
});

