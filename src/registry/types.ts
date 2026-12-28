/**
 * Registry row shapes and action vocabulary for multi-tenant mode.
 */

export type BundleVisibility = "public" | "shared" | "private";
export type BundleStatus =
  | "provisioning"
  | "active"
  | "suspended"
  | "deleting"
  | "deleted";
export type MemberRole = "owner" | "editor" | "contributor" | "reader";

/** Registry-mode actions (superset of legacy OkfAction). */
export type BundleAction =
  | "read"
  | "audit"
  | "feedback"
  | "propose"
  | "drafts_read"
  | "feedback_review"
  | "write"
  | "manage"
  | "delete"
  | "reindex";

export type AuthzDecision = "allow" | "deny_hidden" | "deny_visible";

export interface BundleRow {
  id: string;
  slug: string | null;
  visibility: BundleVisibility;
  owner_sub: string | null;
  title: string | null;
  description: string | null;
  required_scope: string | null;
  legacy_write: number;
  direct_write: number;
  status: BundleStatus;
  generation: number;
  index_status: string | null;
  index_revision: string | null;
  index_generation: number | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  purge_after: number | null;
}

export interface BundleMemberRow {
  bundle_id: string;
  sub: string;
  role: MemberRole;
  granted_by: string;
  created_at: number;
}

export interface RegistryEnvConfig {
  /** Require okf:bundles:create for create_bundle. */
  requireCreateScope: boolean;
  /** Non-account principals may read public bundles. */
  publicAnonymousRead: boolean;
  /** okf:admin may read private bundles they do not own. */
  adminPrivateRead: boolean;
  /** Default max private bundles per account. */
  defaultMaxPrivateBundles: number;
  /** Default max members (including owner) per private bundle. */
  defaultMaxMembersPerBundle: number;
  /** Feedback submits per account per hour. */
  feedbackPerHour: number;
  /** Visibility used by /admin/registry/import. */
  legacyImportVisibility: BundleVisibility;
  /** required_scope for imported shared bundles. */
  legacyImportRequiredScope: string;
  /** Optional: require JWT typ == at+jwt. */
  requireAtJwt: boolean;
}

export const DEFAULT_REGISTRY_CONFIG: RegistryEnvConfig = {
  requireCreateScope: false,
  publicAnonymousRead: false,
  adminPrivateRead: false,
  defaultMaxPrivateBundles: 10,
  defaultMaxMembersPerBundle: 50,
  feedbackPerHour: 30,
  legacyImportVisibility: "shared",
  legacyImportRequiredScope: "okf:read",
  requireAtJwt: false,
};

export function registryConfigFromEnv(
  env: Record<string, string | undefined>,
): RegistryEnvConfig {
  const vis = env.OKF_LEGACY_IMPORT_VISIBILITY;
  const visibility: BundleVisibility =
    vis === "public" || vis === "shared" || vis === "private"
      ? vis
      : "shared";
  return {
    requireCreateScope: env.OKF_REQUIRE_CREATE_SCOPE === "true",
    publicAnonymousRead: env.OKF_PUBLIC_ANONYMOUS_READ === "true",
    adminPrivateRead: env.OKF_ADMIN_PRIVATE_READ === "true",
    defaultMaxPrivateBundles: intOr(
      env.OKF_DEFAULT_MAX_PRIVATE_BUNDLES,
      10,
    ),
    defaultMaxMembersPerBundle: intOr(
      env.OKF_DEFAULT_MAX_MEMBERS_PER_BUNDLE,
      50,
    ),
    feedbackPerHour: intOr(env.OKF_FEEDBACK_PER_HOUR, 30),
    legacyImportVisibility: visibility,
    legacyImportRequiredScope:
      env.OKF_LEGACY_IMPORT_REQUIRED_SCOPE ?? "okf:read",
    requireAtJwt: env.OKF_REQUIRE_AT_JWT === "true",
  };
}

function intOr(raw: string | undefined, fallback: number): number {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export interface ListBundlesItem {
  id: string;
  slug: string | null;
  visibility: BundleVisibility;
  title: string | null;
  description: string | null;
  role: MemberRole | null;
  index_status: string | null;
  index_revision: string | null;
}
