/**
 * Bundle lifecycle mutations (registry mode). Every mutation audits atomically.
 */

import {
  AuthError,
  type Principal,
} from "../auth/authorize.js";
import {
  authorizeBundle,
  hasMemberWrite,
  isAccountPrincipal,
  throwForDecision,
} from "../auth/bundle-authorize.js";
import type { BundleStore } from "../store/types.js";
import type { RegistryDirectory } from "./directory.js";
import {
  allocatePrivateBundleId,
  assertCatalogBundleId,
  isReservedSub,
} from "./ids.js";
import type { RegistryD1Database } from "./d1.js";
import type {
  BundleRow,
  MemberRole,
  RegistryEnvConfig,
} from "./types.js";

export class LifecycleError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "LifecycleError";
    this.code = code;
    this.status = status;
  }
}

function requireAccount(principal: Principal): void {
  if (!isAccountPrincipal(principal) || isReservedSub(principal.sub)) {
    throw new AuthError(401, "invalid_token", "account principal required");
  }
}

const SHAREABLE_ROLES: MemberRole[] = ["reader", "contributor", "editor"];

export class BundleLifecycle {
  constructor(
    private readonly db: RegistryD1Database,
    private readonly directory: RegistryDirectory,
    private readonly store: BundleStore,
    private readonly config: RegistryEnvConfig,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  async createBundle(
    principal: Principal,
    args: { title?: string; description?: string },
  ): Promise<{ id: string }> {
    requireAccount(principal);
    if (
      this.config.requireCreateScope &&
      !principal.scopes.has("okf:bundles:create") &&
      !principal.scopes.has("okf:admin")
    ) {
      throw new AuthError(
        403,
        "insufficient_scope",
        "insufficient_scope: requires okf:bundles:create",
      );
    }

    if (
      !hasMemberWrite(principal.scopes) &&
      !principal.scopes.has("okf:bundles:create")
    ) {
      throw new AuthError(
        403,
        "insufficient_scope",
        "insufficient_scope: requires okf:write",
      );
    }

    const id = allocatePrivateBundleId();
    const now = this.nowMs();
    const sub = principal.sub;
    const title = args.title ?? null;
    const desc = args.description ?? null;
    const defaultMax = this.config.defaultMaxPrivateBundles;

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO bundles (id, slug, visibility, owner_sub, title, description, status, generation, created_at, updated_at)
           SELECT ?1, NULL, 'private', ?2, ?3, ?4, 'provisioning', 1, ?5, ?5
           WHERE (SELECT count(*) FROM bundles WHERE owner_sub = ?2 AND visibility = 'private'
                    AND status IN ('provisioning','active','suspended'))
                 < COALESCE((SELECT max_private_bundles FROM account_limits WHERE sub = ?2), ?6)`,
        )
        .bind(id, sub, title, desc, now, defaultMax),
      this.db
        .prepare(
          `INSERT INTO bundle_members (bundle_id, sub, role, granted_by, created_at)
           SELECT ?1, ?2, 'owner', ?2, ?3
           WHERE EXISTS (SELECT 1 FROM bundles WHERE id = ?1 AND status = 'provisioning')`,
        )
        .bind(id, sub, now),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           SELECT ?1, ?2, ?3, 'create', NULL
           WHERE EXISTS (SELECT 1 FROM bundles WHERE id = ?3 AND status = 'provisioning')`,
        )
        .bind(now, sub, id),
    ]);

    if ((results[0]?.meta.changes ?? 0) === 0) {
      throw new LifecycleError("quota_exceeded", "quota_exceeded", 403);
    }

    // Write stub index.md, then activate. If this throws, leave provisioning;
    // the sweeper removes provisioning rows older than 1 hour.
    const stub = `---\nokf_version: "0.3"\ntitle: ${JSON.stringify(title ?? id)}\n---\n\n# ${title ?? id}\n`;
    await this.store.putFile(id, "index.md", new TextEncoder().encode(stub));

    const activateNow = this.nowMs();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE bundles SET status = 'active', updated_at = ?1
           WHERE id = ?2 AND status = 'provisioning'`,
        )
        .bind(activateNow, id),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           SELECT ?1, ?2, ?3, 'activate', NULL
           WHERE EXISTS (SELECT 1 FROM bundles WHERE id = ?3 AND status = 'active')`,
        )
        .bind(activateNow, sub, id),
    ]);

    return { id };
  }

  async adminCreateCatalogBundle(
    principal: Principal,
    args: {
      id: string;
      visibility: "public" | "shared";
      required_scope?: string;
      title?: string;
      description?: string;
      direct_write?: boolean;
    },
  ): Promise<{ id: string }> {
    requireAccount(principal);
    if (!principal.scopes.has("okf:admin")) {
      throw new AuthError(
        403,
        "insufficient_scope",
        "insufficient_scope: requires okf:admin",
      );
    }

    const id = assertCatalogBundleId(args.id);
    if (args.visibility === "shared" && !args.required_scope) {
      throw new LifecycleError(
        "invalid_args",
        "required_scope is required for shared bundles",
      );
    }
    if (args.visibility === "public" && args.required_scope) {
      throw new LifecycleError(
        "invalid_args",
        "required_scope is only valid for shared bundles",
      );
    }

    const now = this.nowMs();
    const sub = principal.sub;
    const required = args.visibility === "shared" ? args.required_scope! : null;
    const direct = args.direct_write ? 1 : 0;

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO bundles (id, slug, visibility, owner_sub, title, description, required_scope, direct_write, status, generation, created_at, updated_at)
           SELECT ?1, ?1, ?2, NULL, ?3, ?4, ?5, ?6, 'provisioning', 1, ?7, ?7
           WHERE NOT EXISTS (SELECT 1 FROM bundles WHERE id = ?1)`,
        )
        .bind(
          id,
          args.visibility,
          args.title ?? null,
          args.description ?? null,
          required,
          direct,
          now,
        ),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           SELECT ?1, ?2, ?3, 'create', json_object('visibility', ?4)
           WHERE EXISTS (SELECT 1 FROM bundles WHERE id = ?3 AND status = 'provisioning')`,
        )
        .bind(now, sub, id, args.visibility),
    ]);

    if ((results[0]?.meta.changes ?? 0) === 0) {
      throw new LifecycleError(
        "bundle_exists",
        `bundle already exists: ${id}`,
        409,
      );
    }

    const stub = `---\nokf_version: "0.3"\ntitle: ${JSON.stringify(args.title ?? id)}\n---\n\n# ${args.title ?? id}\n`;
    await this.store.putFile(id, "index.md", new TextEncoder().encode(stub));

    const activateNow = this.nowMs();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE bundles SET status = 'active', updated_at = ?1
           WHERE id = ?2 AND status = 'provisioning'`,
        )
        .bind(activateNow, id),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           VALUES (?1, ?2, ?3, 'activate', NULL)`,
        )
        .bind(activateNow, sub, id),
    ]);

    return { id };
  }

  async updateBundle(
    principal: Principal,
    args: {
      bundle: string;
      title?: string;
      description?: string;
      direct_write?: boolean;
    },
  ): Promise<{ id: string }> {
    requireAccount(principal);
    const rt = await this.directory.resolve(principal, args.bundle, "manage");
    const now = this.nowMs();
    const sets: string[] = ["updated_at = ?1"];
    const binds: unknown[] = [now];
    let i = 2;
    if (args.title !== undefined) {
      sets.push(`title = ?${i++}`);
      binds.push(args.title);
    }
    if (args.description !== undefined) {
      sets.push(`description = ?${i++}`);
      binds.push(args.description);
    }
    if (args.direct_write !== undefined) {
      sets.push(`direct_write = ?${i++}`);
      binds.push(args.direct_write ? 1 : 0);
    }
    binds.push(rt.id);
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE bundles SET ${sets.join(", ")} WHERE id = ?${i} AND status = 'active'`,
        )
        .bind(...binds),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           VALUES (?1, ?2, ?3, 'update', NULL)`,
        )
        .bind(now, principal.sub, rt.id),
    ]);
    return { id: rt.id };
  }

  async deleteBundle(
    principal: Principal,
    args: { bundle: string; confirm: string },
  ): Promise<{ id: string; status: string }> {
    requireAccount(principal);
    const rt = await this.directory.resolve(principal, args.bundle, "delete");
    if (args.confirm !== rt.id) {
      throw new LifecycleError(
        "confirm_mismatch",
        "confirm must equal the resolved bundle id",
      );
    }
    const now = this.nowMs();
    const purgeAfter = now + 600_000;
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE bundles SET status = 'deleting', generation = generation + 1,
             purge_after = ?1, deleted_at = ?2, updated_at = ?2
           WHERE id = ?3 AND status IN ('active','suspended')`,
        )
        .bind(purgeAfter, now, rt.id),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           VALUES (?1, ?2, ?3, 'delete', NULL)`,
        )
        .bind(now, principal.sub, rt.id),
    ]);
    return { id: rt.id, status: "deleting" };
  }

  async shareBundle(
    principal: Principal,
    args: { bundle: string; sub: string; role: string },
  ): Promise<{ bundle: string; sub: string; role: string }> {
    requireAccount(principal);
    const rt = await this.directory.resolve(principal, args.bundle, "manage");
    const target = args.sub;
    if (
      typeof target !== "string" ||
      target.length === 0 ||
      target.length > 255 ||
      isReservedSub(target)
    ) {
      throw new LifecycleError("invalid_sub", "invalid share target sub");
    }
    if (!SHAREABLE_ROLES.includes(args.role as MemberRole)) {
      throw new LifecycleError(
        "invalid_role",
        "role must be reader, contributor, or editor",
      );
    }
    const now = this.nowMs();
    const defaultMax = this.config.defaultMaxMembersPerBundle;
    const role = args.role as MemberRole;

    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO bundle_members (bundle_id, sub, role, granted_by, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5
           WHERE EXISTS (SELECT 1 FROM bundles WHERE id = ?1 AND status = 'active')
             AND (EXISTS (SELECT 1 FROM bundle_members WHERE bundle_id = ?1 AND sub = ?2)
                  OR (SELECT count(*) FROM bundle_members WHERE bundle_id = ?1)
                     < COALESCE(
                         (SELECT max_members_per_bundle FROM account_limits a
                          JOIN bundles x ON x.owner_sub = a.sub WHERE x.id = ?1),
                         ?6))
           ON CONFLICT(bundle_id, sub) DO UPDATE SET role = excluded.role`,
        )
        .bind(rt.id, target, role, principal.sub, now, defaultMax),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           SELECT ?1, ?2, ?3, 'share', json_object('sub', ?4, 'role', ?5)
           WHERE EXISTS (SELECT 1 FROM bundle_members WHERE bundle_id = ?3 AND sub = ?4)`,
        )
        .bind(now, principal.sub, rt.id, target, role),
    ]);

    if ((results[0]?.meta.changes ?? 0) === 0) {
      // Distinguish inactive vs cap without leaking: re-check row.
      const row = await this.db
        .prepare(`SELECT status FROM bundles WHERE id = ?1`)
        .bind(rt.id)
        .first<{ status: string }>();
      if (!row || row.status !== "active") {
        throw new Error(`unknown bundle: ${args.bundle}`);
      }
      throw new LifecycleError(
        "member_limit_reached",
        "member_limit_reached",
        403,
      );
    }
    return { bundle: rt.id, sub: target, role };
  }

  async revokeBundleAccess(
    principal: Principal,
    args: { bundle: string; sub: string },
  ): Promise<{ bundle: string; sub: string; revoked: boolean }> {
    requireAccount(principal);
    const rt = await this.directory.resolve(principal, args.bundle, "manage");
    if (rt.row?.owner_sub === args.sub) {
      throw new LifecycleError(
        "cannot_revoke_owner",
        "cannot revoke the bundle owner",
      );
    }
    const now = this.nowMs();
    const results = await this.db.batch([
      this.db
        .prepare(`DELETE FROM bundle_members WHERE bundle_id = ?1 AND sub = ?2`)
        .bind(rt.id, args.sub),
      this.db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           VALUES (?1, ?2, ?3, 'revoke', json_object('sub', ?4))`,
        )
        .bind(now, principal.sub, rt.id, args.sub),
    ]);
    return {
      bundle: rt.id,
      sub: args.sub,
      revoked: (results[0]?.meta.changes ?? 0) > 0,
    };
  }

  async listBundleMembers(
    principal: Principal,
    args: { bundle: string },
  ): Promise<{
    bundle: string;
    members: Array<{ sub: string; role: string; granted_by: string; created_at: number }>;
  }> {
    requireAccount(principal);
    // manage or editor — try manage first; on deny_visible try via resolve with a
    // custom check: editors can list members.
    const { row, memberRole } = await this.directory.lookupBundleAndMemberBatch(
      principal,
      args.bundle,
    );
    const manage = authorizeBundle(
      principal,
      row,
      memberRole,
      "manage",
      this.directory.flags(),
    );
    if (manage !== "allow") {
      // Editors (role permits write but not manage) may list members.
      const write = authorizeBundle(
        principal,
        row,
        memberRole,
        "write",
        this.directory.flags(),
      );
      const eff = memberRole;
      const isEditor =
        eff === "editor" ||
        (row?.visibility === "private" &&
          row.owner_sub === principal.sub);
      // Spec: manage or editor. Editor has write. Also allow if effective role is editor/owner.
      const roleOk =
        eff === "editor" ||
        eff === "owner" ||
        (row != null &&
          row.owner_sub === principal.sub &&
          isAccountPrincipal(principal));
      if (write !== "allow" && !roleOk && !isEditor) {
        throwForDecision(
          manage === "deny_hidden" ? "deny_hidden" : "deny_visible",
          args.bundle,
          "manage",
        );
      }
      if (manage === "deny_hidden") {
        throwForDecision("deny_hidden", args.bundle, "manage");
      }
      // Visible denial of manage but editor: allow.
      if (!roleOk) {
        throwForDecision("deny_visible", args.bundle, "manage");
      }
    }

    const id = row!.id;
    const result = await this.db
      .prepare(
        `SELECT sub, role, granted_by, created_at FROM bundle_members
         WHERE bundle_id = ?1 ORDER BY sub`,
      )
      .bind(id)
      .all<{
        sub: string;
        role: string;
        granted_by: string;
        created_at: number;
      }>();

    return { bundle: id, members: result.results };
  }
}

/** Import OKF_BUNDLE_IDS into the registry (admin HTTP). */
export async function importLegacyBundles(
  db: RegistryD1Database,
  opts: {
    bundleIds: string[];
    directWriteBundles: Set<string>;
    config: RegistryEnvConfig;
    actorSub: string;
    nowMs?: number;
  },
): Promise<{
  imported: string[];
  skipped: string[];
  invalid: string[];
}> {
  const now = opts.nowMs ?? Date.now();
  const imported: string[] = [];
  const skipped: string[] = [];
  const invalid: string[] = [];
  const visibility = opts.config.legacyImportVisibility;
  const requiredScope =
    visibility === "shared" ? opts.config.legacyImportRequiredScope : null;

  for (const raw of opts.bundleIds) {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(raw) || raw.startsWith("pb-")) {
      invalid.push(raw);
      continue;
    }
    const ownerSub = visibility === "private" ? opts.actorSub : null;
    const slug = visibility === "private" ? null : raw;
    const direct = opts.directWriteBundles.has(raw) ? 1 : 0;
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO bundles
           (id, slug, visibility, owner_sub, title, description, required_scope,
            legacy_write, direct_write, status, generation, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?1, NULL, ?5, 1, ?6, 'active', 1, ?7, ?7)`,
      )
      .bind(raw, slug, visibility, ownerSub, requiredScope, direct, now)
      .run();
    if ((result.meta.changes ?? 0) > 0) {
      await db
        .prepare(
          `INSERT INTO registry_audit (at, actor_sub, bundle_id, action, detail)
           VALUES (?1, ?2, ?3, 'import', NULL)`,
        )
        .bind(now, opts.actorSub, raw)
        .run();
      imported.push(raw);
    } else {
      skipped.push(raw);
    }
  }
  return { imported, skipped, invalid };
}

export async function checkFeedbackRateLimit(
  db: RegistryD1Database,
  sub: string,
  perHour: number,
  nowMs: number = Date.now(),
): Promise<void> {
  const windowStart = nowMs - (nowMs % 3_600_000);
  const result = await db
    .prepare(
      `INSERT INTO feedback_rate (sub, window_start, count) VALUES (?1, ?2, 1)
       ON CONFLICT(sub) DO UPDATE SET
         count = CASE WHEN feedback_rate.window_start = ?2 THEN feedback_rate.count + 1 ELSE 1 END,
         window_start = ?2
       WHERE feedback_rate.window_start <> ?2 OR feedback_rate.count < ?3
       RETURNING count`,
    )
    .bind(sub, windowStart, perHour)
    .all<{ count: number }>();

  if (!result.results || result.results.length === 0) {
    throw new LifecycleError("rate_limited", "rate_limited", 429);
  }
}

/** Load a bundle row by id (for queue consumer / purge). */
export async function getBundleRow(
  db: RegistryD1Database,
  id: string,
): Promise<BundleRow | null> {
  return db
    .prepare(`SELECT * FROM bundles WHERE id = ?1`)
    .bind(id)
    .first<BundleRow>();
}
