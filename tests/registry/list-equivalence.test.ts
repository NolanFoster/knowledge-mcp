import { describe, expect, it } from "vitest";
import type { Principal } from "../../src/auth/authorize.js";
import { authorizeBundle } from "../../src/auth/bundle-authorize.js";
import { RegistryDirectory } from "../../src/registry/directory.js";
import { BundleLifecycle } from "../../src/registry/lifecycle.js";
import { DEFAULT_REGISTRY_CONFIG } from "../../src/registry/types.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";
import type { BundleStore } from "../../src/store/types.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";

function oauth(scopes: string[], sub: string): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

function stubStore(): BundleStore {
  return {
    async listBundles() {
      return [];
    },
    async listFiles() {
      return [];
    },
    async headFile() {
      return null;
    },
    async getFile() {
      return null;
    },
    async putFile(bundleId, path) {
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
        status: "ready",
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

describe("list_bundles ≡ authorizeBundle(read)", () => {
  it("matches per-bundle read decisions for random principals", async () => {
    const db = SqliteD1Database.openMigrated();
    const store = stubStore();
    const directory = new RegistryDirectory({
      db,
      store,
      indexFactory: () => stubIndex(),
      config: DEFAULT_REGISTRY_CONFIG,
    });
    const life = new BundleLifecycle(db, directory, store, DEFAULT_REGISTRY_CONFIG);

    await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
      id: "alpha",
      visibility: "public",
    });
    await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
      id: "shared1",
      visibility: "shared",
      required_scope: "okf:read",
    });
    await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
      id: "gated",
      visibility: "shared",
      required_scope: "okf:special",
    });
    const { id: priv } = await life.createBundle(oauth(["mcp:okf"], "alice"), {});
    await life.shareBundle(oauth(["mcp:okf"], "alice"), {
      bundle: priv,
      sub: "bob",
      role: "reader",
    });

    const allIds = ["alpha", "shared1", "gated", priv];
    const principals: Principal[] = [
      oauth(["okf:read"], "carol"),
      oauth(["mcp:okf"], "alice"),
      oauth(["mcp:okf"], "bob"),
      oauth(["okf:special", "okf:read"], "dave"),
      oauth(["okf:admin"], "admin"),
      oauth(["okf:bundle:gated:read", "okf:read"], "erin"),
      { sub: "gateway", scopes: new Set(["okf:read"]), authMode: "token" },
    ];

    for (const p of principals) {
      const listed = await directory.listBundles(p, { limit: 100 });
      const listedIds = new Set(
        listed.bundles.map((b) => (b as { id: string }).id),
      );
      for (const id of allIds) {
        const { row, memberRole } = await directory.lookupBundleAndMemberBatch(
          p,
          id,
        );
        const decision = authorizeBundle(
          p,
          row,
          memberRole,
          "read",
          directory.flags(),
        );
        if (decision === "allow") {
          expect(listedIds.has(id), `${p.sub} should list ${id}`).toBe(true);
        } else {
          expect(listedIds.has(id), `${p.sub} must not list ${id}`).toBe(false);
        }
      }
    }
  });
});
