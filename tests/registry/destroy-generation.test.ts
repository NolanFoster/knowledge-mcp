import { describe, expect, it } from "vitest";
import { guardBundleId } from "../../src/registry/ids.js";
import { getBundleRow } from "../../src/registry/lifecycle.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";

/**
 * Unit-level coverage for generation-checked queue drop logic and
 * destroy tombstone semantics (without a real Durable Object runtime).
 */

describe("generation-checked queue consumer logic", () => {
  it("drops messages for inactive or mismatched generation", async () => {
    const db = SqliteD1Database.openMigrated();
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO bundles (id, slug, visibility, owner_sub, required_scope, legacy_write, status, generation, created_at, updated_at)
         VALUES ('finance', 'finance', 'shared', NULL, 'okf:read', 1, 'active', 3, ?, ?)`,
      )
      .bind(now, now)
      .run();

    async function shouldProcess(
      bundleId: string,
      generation?: number,
    ): Promise<boolean> {
      try {
        guardBundleId(bundleId);
      } catch {
        return false;
      }
      const row = await getBundleRow(db, bundleId);
      if (!row || row.status !== "active") return false;
      if (generation != null && generation !== row.generation) return false;
      return true;
    }

    expect(await shouldProcess("../bad")).toBe(false);
    expect(await shouldProcess("finance", 2)).toBe(false);
    expect(await shouldProcess("finance", 3)).toBe(true);
    expect(await shouldProcess("missing", 1)).toBe(false);

    await db
      .prepare(`UPDATE bundles SET status = 'deleting', generation = 4 WHERE id = 'finance'`)
      .run();
    expect(await shouldProcess("finance", 4)).toBe(false);
  });

  it("retains deleted tombstones so ids are never reused", async () => {
    const db = SqliteD1Database.openMigrated();
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO bundles (id, slug, visibility, owner_sub, status, generation, created_at, updated_at, deleted_at)
         VALUES ('docs', 'docs', 'public', NULL, 'deleted', 2, ?, ?, ?)`,
      )
      .bind(now, now, now)
      .run();

    await expect(
      db
        .prepare(
          `INSERT INTO bundles (id, slug, visibility, owner_sub, status, generation, created_at, updated_at)
           VALUES ('docs', 'docs', 'public', NULL, 'active', 1, ?, ?)`,
        )
        .bind(now, now)
        .run(),
    ).rejects.toThrow();
  });
});

describe("destroy tombstone contract", () => {
  it("documents bind refusal after destroyed flag", () => {
    // Mirrors BundleIndexDO.bind(): if storage.get('destroyed') → throw
    const storage = new Map<string, unknown>();
    storage.set("destroyed", true);
    storage.set("bundle_id", "pb-abc");

    function bind(bundleId: string) {
      if (storage.get("destroyed")) {
        throw new Error(`index object for ${bundleId} has been destroyed`);
      }
    }
    expect(() => bind("pb-abc")).toThrow(/destroyed/);
  });

  it("rejects stale generation on mutating path", () => {
    let storedGen: number | undefined;
    function accept(generation?: number) {
      if (generation == null) return;
      if (storedGen == null) {
        storedGen = generation;
        return;
      }
      if (generation < storedGen) {
        throw new Error(`stale generation ${generation} < stored ${storedGen}`);
      }
      if (generation > storedGen) storedGen = generation;
    }
    accept(1);
    expect(() => accept(0)).toThrow(/stale generation/);
    accept(2);
    expect(storedGen).toBe(2);
  });
});
