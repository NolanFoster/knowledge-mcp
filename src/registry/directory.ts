/**
 * BundleDirectory: StaticDirectory (legacy) + RegistryDirectory (D1 + lazy DO).
 */

import {
  authorize,
  AuthError,
  type Principal,
} from "../auth/authorize.js";
import {
  authorizeBundle,
  catalogIdsWithReadScope,
  effectiveMemberRole,
  hasAdmin,
  hasBaseRead,
  hasCatalogRead,
  isAccountPrincipal,
  throwForDecision,
  type AuthorizeBundleFlags,
} from "../auth/bundle-authorize.js";
import type { BundleIndexClient } from "../indexing/client.js";
import type { BundleStore } from "../store/types.js";
import {
  decodeListCursor,
  encodeListCursor,
  guardBundleId,
  isReservedSub,
  isValidBundleId,
} from "./ids.js";
import type { RegistryD1Database } from "./d1.js";
import type {
  BundleAction,
  BundleRow,
  ListBundlesItem,
  MemberRole,
  RegistryEnvConfig,
} from "./types.js";

export interface AuthorizedRuntime {
  /** Resolved storage id (never the raw request string). */
  id: string;
  /** Echo of the caller-supplied bundle argument (for error messages). */
  requested: string;
  store: BundleStore;
  index: BundleIndexClient;
  directWrite: boolean;
  generation: number;
  row: BundleRow | null;
  memberRole: MemberRole | null;
}

export interface ListBundlesResult {
  bundles: ListBundlesItem[] | Array<Record<string, unknown>>;
  next_cursor?: string | null;
}

export interface BundleDirectory {
  readonly mode: "legacy" | "registry";
  resolve(
    principal: Principal,
    bundleArg: string,
    action: BundleAction,
  ): Promise<AuthorizedRuntime>;
  listBundles(
    principal: Principal,
    opts?: { limit?: number; cursor?: string },
  ): Promise<ListBundlesResult>;
}

export interface StaticBundleEntry {
  store: BundleStore;
  index: BundleIndexClient;
  directWrite?: boolean;
}

/**
 * Legacy mode: static OKF_BUNDLE_IDS map + authorize() byte-for-byte.
 */
export class StaticDirectory implements BundleDirectory {
  readonly mode = "legacy" as const;
  private readonly bundles: Map<string, StaticBundleEntry>;

  constructor(bundles: Map<string, StaticBundleEntry>) {
    for (const id of bundles.keys()) {
      if (!isValidBundleId(id)) {
        throw new Error(
          `invalid legacy bundle id in OKF_BUNDLE_IDS: ${JSON.stringify(id)}`,
        );
      }
    }
    this.bundles = bundles;
  }

  async resolve(
    principal: Principal,
    bundleArg: string,
    action: BundleAction,
  ): Promise<AuthorizedRuntime> {
    // Map registry actions onto legacy OkfAction vocabulary.
    const legacyAction = mapLegacyAction(action);
    authorize(principal, bundleArg, legacyAction);
    const entry = this.bundles.get(bundleArg);
    if (!entry) throw new Error(`unknown bundle: ${bundleArg}`);
    return {
      id: bundleArg,
      requested: bundleArg,
      store: entry.store,
      index: entry.index,
      directWrite: entry.directWrite === true,
      generation: 1,
      row: null,
      memberRole: null,
    };
  }

  async listBundles(principal: Principal): Promise<ListBundlesResult> {
    const out: Array<Record<string, unknown>> = [];
    for (const [id, entry] of this.bundles) {
      authorize(principal, id, "read");
      const state = await entry.index.getSyncState();
      out.push({
        id,
        index_status: state.status,
        warnings: state.warnings,
        revision: state.revision,
        _entry: entry,
      });
    }
    return { bundles: out };
  }

  /** Expose entries for legacy list_bundles metadata enrichment in the service. */
  getEntry(id: string): StaticBundleEntry | undefined {
    return this.bundles.get(id);
  }

  entries(): IterableIterator<[string, StaticBundleEntry]> {
    return this.bundles.entries();
  }
}

function mapLegacyAction(
  action: BundleAction,
): "read" | "write" | "audit" | "propose" | "feedback" {
  switch (action) {
    case "read":
    case "audit":
    case "feedback":
    case "propose":
    case "write":
      return action;
    case "drafts_read":
    case "feedback_review":
      return "read";
    case "manage":
    case "delete":
    case "reindex":
      return "write";
    default:
      return "read";
  }
}

export type IndexFactory = (
  bundleId: string,
  generation: number,
) => BundleIndexClient;

export interface RegistryDirectoryOptions {
  db: RegistryD1Database;
  store: BundleStore;
  indexFactory: IndexFactory;
  config: RegistryEnvConfig;
  /** Optional spy hook for tests: called when a DO stub would be created. */
  onIndexCreate?: (bundleId: string) => void;
}

/**
 * Registry mode: D1 is source of truth; DO stubs are created only after authz.
 */
export class RegistryDirectory implements BundleDirectory {
  readonly mode = "registry" as const;
  readonly store: BundleStore;
  private readonly db: RegistryD1Database;
  private readonly indexFactory: IndexFactory;
  private readonly config: RegistryEnvConfig;
  private readonly onIndexCreate?: (bundleId: string) => void;

  constructor(opts: RegistryDirectoryOptions) {
    this.db = opts.db;
    this.store = opts.store;
    this.indexFactory = opts.indexFactory;
    this.config = opts.config;
    this.onIndexCreate = opts.onIndexCreate;
  }

  flags(): AuthorizeBundleFlags {
    return {
      publicAnonymousRead: this.config.publicAnonymousRead,
      adminPrivateRead: this.config.adminPrivateRead,
    };
  }

  /**
   * Constant two-statement batch: bundle lookup (id UNION slug) + membership.
   * Malformed ids still run the membership dummy lookup for timing parity.
   */
  async lookupBundleAndMemberBatch(
    principal: Principal,
    bundleArg: string,
  ): Promise<{ row: BundleRow | null; memberRole: MemberRole | null }> {
    const sub =
      isAccountPrincipal(principal) && !isReservedSub(principal.sub)
        ? principal.sub
        : "";

    let idForLookup = "";
    try {
      idForLookup = guardBundleId(bundleArg);
    } catch {
      idForLookup = "";
    }

    const batchResults = await this.db.batch([
      this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM bundles WHERE id = ?1
             UNION ALL
             SELECT * FROM bundles WHERE slug = ?1 AND id != ?1
           ) LIMIT 1`,
        )
        .bind(idForLookup),
      this.db
        .prepare(
          `SELECT role FROM bundle_members
           WHERE bundle_id = COALESCE(
             (SELECT id FROM (
                SELECT id FROM bundles WHERE id = ?1
                UNION ALL
                SELECT id FROM bundles WHERE slug = ?1 AND id != ?1
              ) LIMIT 1),
             ''
           )
           AND sub = ?2
           LIMIT 1`,
        )
        .bind(idForLookup, sub),
    ]);

    const bundleRes = batchResults[0];
    const memberRes = batchResults[1];
    const row = (bundleRes?.results?.[0] as BundleRow | undefined) ?? null;
    const memberRole =
      (memberRes?.results?.[0] as { role: MemberRole } | undefined)?.role ??
      null;
    return { row, memberRole };
  }

  /**
   * Authorize + resolve a bundle for one tool call.
   *
   * Intentionally not memoized across calls: KnowledgeMcp.init() constructs one
   * RegistryDirectory per MCP session, so caching would keep revoked members and
   * suspended/deleted bundles accessible until the session ended. Every resolve()
   * re-reads bundle status and membership/ownership from D1.
   */
  async resolve(
    principal: Principal,
    bundleArg: string,
    action: BundleAction,
  ): Promise<AuthorizedRuntime> {
    let row: BundleRow | null;
    let memberRole: MemberRole | null;
    try {
      ({ row, memberRole } = await this.lookupBundleAndMemberBatch(
        principal,
        bundleArg,
      ));
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError(
        500,
        "registry_error",
        e instanceof Error ? e.message : "D1 registry failure",
      );
    }

    const decision = authorizeBundle(
      principal,
      row,
      memberRole,
      action,
      this.flags(),
    );
    throwForDecision(decision, bundleArg, action);

    const id = row!.id;
    this.onIndexCreate?.(id);
    const index = this.indexFactory(id, row!.generation);
    return {
      id,
      requested: bundleArg,
      store: this.store,
      index,
      directWrite: row!.direct_write === 1,
      generation: row!.generation,
      row,
      memberRole: effectiveMemberRole(row!, principal, memberRole),
    };
  }

  async listBundles(
    principal: Principal,
    opts?: { limit?: number; cursor?: string },
  ): Promise<ListBundlesResult> {
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 100);
    let cursorId = "";
    if (opts?.cursor != null && opts.cursor !== "") {
      const decoded = decodeListCursor(opts.cursor);
      if (decoded == null) throw new Error("invalid cursor");
      cursorId = decoded;
    }

    const account = isAccountPrincipal(principal);
    const sub = account ? principal.sub : "";
    const scopes = principal.scopes;
    const canPublic =
      hasBaseRead(scopes) && (account || this.config.publicAnonymousRead)
        ? 1
        : 0;
    const adminOrCatalog = hasAdmin(scopes) || hasCatalogRead(scopes) ? 1 : 0;
    const hasMcpAll = scopes.has("mcp:all") ? 1 : 0;
    const adminPrivate =
      hasAdmin(scopes) && this.config.adminPrivateRead ? 1 : 0;

    // Scopes JSON (+ mcp:okf if mcp:all) for required_scope IN json_each
    const scopeList = [...scopes];
    if (scopes.has("mcp:all") && !scopes.has("mcp:okf")) {
      scopeList.push("mcp:okf");
    }
    let scopesJson = JSON.stringify(scopeList);
    if (scopesJson.length > 64 * 1024) {
      scopesJson = "[]";
    }

    let catalogIds = catalogIdsWithReadScope(scopes);
    let catalogJson = JSON.stringify(catalogIds);
    if (catalogJson.length > 64 * 1024) {
      catalogIds = [];
      catalogJson = "[]";
    }

    const sql = `
SELECT b.id, b.slug, b.visibility, b.title, b.description,
       CASE WHEN b.index_generation = b.generation THEN b.index_status END AS index_status,
       CASE WHEN b.index_generation = b.generation THEN b.index_revision END AS index_revision,
       CASE WHEN b.owner_sub = ?1 THEN 'owner' ELSE m.role END AS role
FROM bundles b
LEFT JOIN bundle_members m ON m.bundle_id = b.id AND m.sub = ?1
WHERE b.status = 'active'
  AND b.id > ?2
  AND (
    (b.visibility = 'public' AND (?3 = 1 OR ?4 = 1 OR m.role IS NOT NULL))
    OR (b.visibility = 'shared' AND (
          m.role IS NOT NULL
       OR ?4 = 1
       OR b.required_scope IN (SELECT value FROM json_each(?5))
       OR (b.required_scope = 'okf:read' AND ?3 = 1)
       OR (b.required_scope = 'mcp:okf' AND ?8 = 1)
       OR b.id IN (SELECT value FROM json_each(?6))
    ))
    OR (b.visibility = 'private' AND (b.owner_sub = ?1 OR m.role IS NOT NULL OR ?9 = 1))
  )
ORDER BY b.id
LIMIT ?7`;

    let rows: Array<Record<string, unknown>>;
    try {
      const result = await this.db
        .prepare(sql)
        .bind(
          sub,
          cursorId,
          canPublic,
          adminOrCatalog,
          scopesJson,
          catalogJson,
          limit + 1,
          hasMcpAll,
          adminPrivate,
        )
        .all();
      rows = result.results;
    } catch (e) {
      throw new AuthError(
        500,
        "registry_error",
        e instanceof Error ? e.message : "D1 registry failure",
      );
    }

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const bundles: ListBundlesItem[] = page.map((r) => ({
      id: String(r.id),
      slug: (r.slug as string | null) ?? null,
      visibility: r.visibility as ListBundlesItem["visibility"],
      title: (r.title as string | null) ?? null,
      description: (r.description as string | null) ?? null,
      role: (r.role as MemberRole | null) ?? null,
      index_status: (r.index_status as string | null) ?? null,
      index_revision: (r.index_revision as string | null) ?? null,
    }));

    const next_cursor = hasMore
      ? encodeListCursor(String(page[page.length - 1]!.id))
      : null;

    return { bundles, next_cursor };
  }

  /** Update cached index_* after a DO sync-state observation. */
  async cacheIndexState(
    bundleId: string,
    generation: number,
    status: string,
    revision: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE bundles SET index_status = ?1, index_revision = ?2, index_generation = ?3
         WHERE id = ?4 AND generation = ?3`,
      )
      .bind(status, revision, generation, bundleId)
      .run();
  }
}

