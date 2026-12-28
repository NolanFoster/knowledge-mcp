/**
 * Cron purge: deleting rows past purge_after + stuck provisioning (>1h).
 */

import { guardBundleId } from "./ids.js";
import type { RegistryD1Database } from "./d1.js";
import type { BundleRow } from "./types.js";

export interface PurgeEnv {
  BUNDLES: R2Bucket;
  BUNDLE_INDEX: {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): {
      destroy(bundleId: string): Promise<{ destroyed: boolean }>;
    };
  };
}

export interface PurgeResult {
  purged: string[];
  continued: string[];
  errors: Array<{ id: string; error: string }>;
}

const PAGE_SIZE = 1000;
const MAX_PAGES_PER_BUNDLE = 20;
const MAX_BUNDLES_PER_RUN = 20;
const PROVISIONING_MAX_AGE_MS = 3_600_000;

export async function runRegistryPurge(
  db: RegistryD1Database,
  env: PurgeEnv,
  nowMs: number = Date.now(),
): Promise<PurgeResult> {
  const candidates = await db
    .prepare(
      `SELECT * FROM bundles
       WHERE (status = 'deleting' AND purge_after IS NOT NULL AND purge_after <= ?1)
          OR (status = 'provisioning' AND created_at <= ?2)
       ORDER BY id
       LIMIT ?3`,
    )
    .bind(nowMs, nowMs - PROVISIONING_MAX_AGE_MS, MAX_BUNDLES_PER_RUN)
    .all<BundleRow>();

  const purged: string[] = [];
  const continued: string[] = [];
  const errors: Array<{ id: string; error: string }> = [];

  for (const row of candidates.results) {
    try {
      guardBundleId(row.id);
      const finished = await deleteR2Prefixes(env.BUNDLES, row.id);
      if (!finished) {
        continued.push(row.id);
        continue;
      }

      try {
        const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(row.id));
        await stub.destroy(row.id);
      } catch (e) {
        // DO may never have been created; still proceed to tombstone.
        if (!(e instanceof Error && /destroyed|not bound/i.test(e.message))) {
          // continue anyway — ids are never reused
        }
      }

      await db.batch([
        db
          .prepare(`DELETE FROM bundle_members WHERE bundle_id = ?1`)
          .bind(row.id),
        db
          .prepare(
            `UPDATE bundles SET status = 'deleted', updated_at = ?1, slug = slug
             WHERE id = ?2 AND status IN ('deleting','provisioning')`,
          )
          .bind(nowMs, row.id),
        db
          .prepare(
            `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
             VALUES (?1, 'system', ?2, 'purge', NULL)`,
          )
          .bind(nowMs, row.id),
      ]);
      purged.push(row.id);
    } catch (e) {
      errors.push({
        id: row.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { purged, continued, errors };
}

async function deleteR2Prefixes(
  bucket: R2Bucket,
  bundleId: string,
): Promise<boolean> {
  const prefixes = [
    `bundles/${bundleId}/`,
    `_drafts/${bundleId}/`,
    `_feedback/${bundleId}/`,
  ];
  for (const prefix of prefixes) {
    let pages = 0;
    let cursor: string | undefined;
    do {
      if (pages >= MAX_PAGES_PER_BUNDLE) return false;
      const page = await bucket.list({ prefix, cursor, limit: PAGE_SIZE });
      const keys = (page.objects ?? []).map((o) => o.key);
      if (keys.length > 0) {
        // R2 delete accepts string | string[]; Workers types vary.
        await Promise.all(keys.map((k) => bucket.delete(k)));
      }
      cursor = page.truncated ? page.cursor : undefined;
      pages++;
    } while (cursor);
  }
  return true;
}
