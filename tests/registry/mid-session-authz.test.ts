/**
 * Mid-session authorization: KnowledgeMcp.init() builds one RegistryDirectory
 * + KnowledgeService per MCP session. Revocation, role downgrade, suspension,
 * and deletion must take effect on the very next tool call against that same
 * instance (no cross-call auth memoization).
 */

import { describe, expect, it } from "vitest";
import { AuthError } from "../../src/auth/authorize.js";
import type { Principal } from "../../src/auth/authorize.js";
import { KnowledgeService } from "../../src/mcp/service.js";
import {
  RegistryDirectory,
  type IndexFactory,
} from "../../src/registry/directory.js";
import { BundleLifecycle } from "../../src/registry/lifecycle.js";
import { DEFAULT_REGISTRY_CONFIG } from "../../src/registry/types.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { BundleIndexCore } from "../../src/indexing/core.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";

function oauth(scopes: string[], sub: string): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

function setupSession() {
  const db = SqliteD1Database.openMigrated();
  const store = new MemoryBundleStore([]);
  const indexCache = new Map<string, BundleIndexClient>();
  const indexFactory: IndexFactory = (id) => {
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

  // One directory + service for the whole "session" (mirrors KnowledgeMcp.init).
  const directory = new RegistryDirectory({
    db,
    store,
    indexFactory,
    config: DEFAULT_REGISTRY_CONFIG,
  });
  const service = new KnowledgeService({
    directory,
    registryDb: db,
    registryConfig: DEFAULT_REGISTRY_CONFIG,
  });
  const life = new BundleLifecycle(
    db,
    directory,
    store,
    DEFAULT_REGISTRY_CONFIG,
  );
  return { db, store, directory, service, life };
}

describe("mid-session authz (same RegistryDirectory + KnowledgeService)", () => {
  it("revoke_bundle_access denies the next call with deny_hidden", async () => {
    const { service, directory } = setupSession();
    const owner = oauth(["mcp:okf"], "alice");
    const member = oauth(["mcp:okf"], "bob");

    const { id } = await service.createBundle(owner, { title: "Shared" });
    await service.shareBundle(owner, {
      bundle: id,
      sub: "bob",
      role: "reader",
    });

    // First call succeeds and would have primed any cross-call memo.
    await service.searchKnowledge(member, { bundle: id, query: "x" });
    await directory.resolve(member, id, "read");

    await service.revokeBundleAccess(owner, { bundle: id, sub: "bob" });

    // Same instances: next call must hide existence (deny_hidden).
    await expect(
      service.searchKnowledge(member, { bundle: id, query: "x" }),
    ).rejects.toThrow(/unknown bundle/);
    await expect(directory.resolve(member, id, "read")).rejects.toThrow(
      /unknown bundle/,
    );
  });

  it("role downgrade editor→reader loses write on the next call", async () => {
    const { service, directory, store } = setupSession();
    const owner = oauth(["mcp:okf"], "alice");
    const member = oauth(["mcp:okf"], "bob");

    const { id } = await service.createBundle(owner, { title: "Editable" });
    store.seed(id, {
      "index.md":
        '---\nokf_version: "0.3"\ntitle: Editable\n---\n\n# Editable\n',
      "concepts/alpha.md":
        '---\nokf_version: "0.3"\nid: alpha\ntype: concept\nstatus: current\ntitle: Alpha\n---\n\n# Alpha\n',
    });

    await service.shareBundle(owner, {
      bundle: id,
      sub: "bob",
      role: "editor",
    });

    // Editor write path authorized once (memo prime).
    await directory.resolve(member, id, "write");

    // Downgrade via share_bundle upsert.
    await service.shareBundle(owner, {
      bundle: id,
      sub: "bob",
      role: "reader",
    });

    // Same instances: write denied immediately; still visible as insufficient_scope
    // (member retains read — deny_visible, not existence leakage).
    try {
      await directory.resolve(member, id, "write");
      expect.fail("expected write denial after downgrade");
    } catch (e) {
      expect(e).toBeInstanceOf(AuthError);
      expect((e as AuthError).code).toBe("insufficient_scope");
      expect((e as AuthError).status).toBe(403);
    }

    // Read still works on the same session instances.
    await directory.resolve(member, id, "read");
    await service.searchKnowledge(member, { bundle: id, query: "Alpha" });
  });

  it("suspending a bundle denies the next call with deny_hidden", async () => {
    const { service, directory, db } = setupSession();
    const owner = oauth(["mcp:okf"], "alice");
    const member = oauth(["mcp:okf"], "bob");

    const { id } = await service.createBundle(owner, { title: "Live" });
    await service.shareBundle(owner, {
      bundle: id,
      sub: "bob",
      role: "reader",
    });
    await service.searchKnowledge(member, { bundle: id, query: "x" });

    // No public suspend tool — admin/ops flips status in D1 (same row resolve reads).
    await db
      .prepare(
        `UPDATE bundles SET status = 'suspended', updated_at = ?1 WHERE id = ?2`,
      )
      .bind(Date.now(), id)
      .run();

    await expect(
      service.searchKnowledge(member, { bundle: id, query: "x" }),
    ).rejects.toThrow(/unknown bundle/);
    await expect(directory.resolve(member, id, "read")).rejects.toThrow(
      /unknown bundle/,
    );
    // Owner also cannot read while suspended (non-admin).
    await expect(
      service.searchKnowledge(owner, { bundle: id, query: "x" }),
    ).rejects.toThrow(/unknown bundle/);
  });

  it("delete_bundle denies the next call with deny_hidden", async () => {
    const { service, directory } = setupSession();
    const owner = oauth(["mcp:okf"], "alice");
    const member = oauth(["mcp:okf"], "bob");

    const { id } = await service.createBundle(owner, { title: "Doomed" });
    await service.shareBundle(owner, {
      bundle: id,
      sub: "bob",
      role: "editor",
    });
    await service.searchKnowledge(member, { bundle: id, query: "x" });
    await directory.resolve(member, id, "write");

    await service.deleteBundle(owner, { bundle: id, confirm: id });

    await expect(
      service.searchKnowledge(member, { bundle: id, query: "x" }),
    ).rejects.toThrow(/unknown bundle/);
    await expect(directory.resolve(member, id, "read")).rejects.toThrow(
      /unknown bundle/,
    );
    await expect(directory.resolve(member, id, "write")).rejects.toThrow(
      /unknown bundle/,
    );
    await expect(
      service.searchKnowledge(owner, { bundle: id, query: "x" }),
    ).rejects.toThrow(/unknown bundle/);
  });
});
