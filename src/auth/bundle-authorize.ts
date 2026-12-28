/**
 * Registry-mode authorization decision function.
 * Pure: (principal, row, memberRole, action, flags) → allow | deny_hidden | deny_visible.
 */

import { AuthError, type Principal } from "./authorize.js";
import {
  parsePerBundleScope,
  type PerBundlePerm,
} from "../registry/ids.js";
import type {
  AuthzDecision,
  BundleAction,
  BundleRow,
  MemberRole,
} from "../registry/types.js";

export interface AuthorizeBundleFlags {
  /** Non-account may read public when true. */
  publicAnonymousRead: boolean;
  /** okf:admin may read private content when true. */
  adminPrivateRead: boolean;
}

const ROLE_PERMS: Record<MemberRole, ReadonlySet<BundleAction>> = {
  reader: new Set(["read", "audit"]),
  contributor: new Set([
    "read",
    "audit",
    "feedback",
    "propose",
    "drafts_read",
  ]),
  editor: new Set([
    "read",
    "audit",
    "feedback",
    "propose",
    "drafts_read",
    "feedback_review",
    "write",
  ]),
  owner: new Set([
    "read",
    "audit",
    "feedback",
    "propose",
    "drafts_read",
    "feedback_review",
    "write",
    "manage",
    "delete",
  ]),
};

export function roleAllows(role: MemberRole, action: BundleAction): boolean {
  return ROLE_PERMS[role].has(action);
}

/** Scopes that let a token use the write side of its holder's role. */
export function hasMemberWrite(scopes: Set<string>): boolean {
  return (
    scopes.has("okf:write") ||
    scopes.has("mcp:okf") ||
    scopes.has("mcp:all") ||
    hasCatalogWrite(scopes)
  );
}

/**
 * What a role allows through this token. Users can grant an app fewer scopes than
 * their role has, so a read-only connection must not write to its owner's bundles.
 */
function memberAllows(
  scopes: Set<string>,
  role: MemberRole,
  action: BundleAction,
): boolean {
  if (!roleAllows(role, action)) return false;
  switch (action) {
    case "read":
    case "audit":
    case "drafts_read":
    case "feedback_review":
      return hasBaseRead(scopes) || hasCatalogRead(scopes);
    case "feedback":
      return scopes.has("okf:feedback") || hasMemberWrite(scopes);
    default:
      return hasMemberWrite(scopes);
  }
}

export function isAccountPrincipal(principal: Principal): boolean {
  return (
    principal.authMode === "oauth" &&
    typeof principal.sub === "string" &&
    principal.sub.length > 0 &&
    principal.sub !== "unknown"
  );
}

export function hasBaseRead(scopes: Set<string>): boolean {
  return (
    scopes.has("mcp:okf") ||
    scopes.has("okf:read") ||
    scopes.has("okf:write") ||
    scopes.has("mcp:all")
  );
}

export function hasAdmin(scopes: Set<string>): boolean {
  return scopes.has("okf:admin");
}

export function hasCatalogRead(scopes: Set<string>): boolean {
  return (
    scopes.has("okf:catalog:read") ||
    scopes.has("okf:catalog:write") ||
    hasAdmin(scopes)
  );
}

export function hasCatalogWrite(scopes: Set<string>): boolean {
  return scopes.has("okf:catalog:write") || hasAdmin(scopes);
}

/** Per-bundle scope grants, with write > propose > read and write > feedback > read. */
export function perBundleGrants(
  scopes: Set<string>,
  bundleId: string,
  need: PerBundlePerm,
): boolean {
  const order: PerBundlePerm[] =
    need === "read"
      ? ["read", "feedback", "propose", "write"]
      : need === "feedback"
        ? ["feedback", "write"]
        : need === "propose"
          ? ["propose", "write"]
          : ["write"];
  for (const scope of scopes) {
    const parsed = parsePerBundleScope(scope);
    if (!parsed || parsed.bundleId !== bundleId) continue;
    if (order.includes(parsed.perm)) return true;
  }
  return false;
}

/** Catalog bundle ids for which the caller has a per-bundle scope that grants read. */
export function catalogIdsWithReadScope(scopes: Set<string>): string[] {
  const ids = new Set<string>();
  for (const scope of scopes) {
    const parsed = parsePerBundleScope(scope);
    if (!parsed) continue;
    if (
      parsed.perm === "read" ||
      parsed.perm === "feedback" ||
      parsed.perm === "propose" ||
      parsed.perm === "write"
    ) {
      ids.add(parsed.bundleId);
    }
  }
  return [...ids];
}

/**
 * Effective membership: owner if private owner_sub matches, else bundle_members role.
 */
export function effectiveMemberRole(
  row: BundleRow,
  principal: Principal,
  memberRole: MemberRole | null,
): MemberRole | null {
  if (
    row.visibility === "private" &&
    row.owner_sub != null &&
    isAccountPrincipal(principal) &&
    row.owner_sub === principal.sub
  ) {
    return "owner";
  }
  return memberRole;
}

export function satisfiesRequiredScope(
  scopes: Set<string>,
  requiredScope: string,
): boolean {
  if (scopes.has(requiredScope)) return true;
  if (requiredScope === "okf:read" && hasBaseRead(scopes)) return true;
  if (requiredScope === "mcp:okf" && scopes.has("mcp:all")) return true;
  return false;
}

/**
 * Core decision function. `row` may be null (unknown / malformed after dummy lookup).
 * `memberRole` is the raw membership row role (before owner override).
 */
export function authorizeBundle(
  principal: Principal,
  row: BundleRow | null,
  memberRole: MemberRole | null,
  action: BundleAction,
  flags: AuthorizeBundleFlags,
): AuthzDecision {
  if (!row || row.status === "provisioning" || row.status === "deleting" || row.status === "deleted") {
    return "deny_hidden";
  }

  const admin = hasAdmin(principal.scopes);
  if (row.status === "suspended") {
    if (
      admin &&
      (action === "manage" || action === "delete" || action === "reindex")
    ) {
      // fall through to visibility branch for admin manage/delete/reindex
    } else {
      return "deny_hidden";
    }
  }

  const account = isAccountPrincipal(principal);
  const role = effectiveMemberRole(row, principal, memberRole);

  // Non-account principals: only read/audit may be allowed.
  if (!account) {
    if (action !== "read" && action !== "audit") {
      // If they could read, deny_visible; else deny_hidden.
      const couldRead =
        authorizeBundle(principal, row, memberRole, "read", flags) === "allow";
      return couldRead ? "deny_visible" : "deny_hidden";
    }
  }

  if (row.visibility === "private") {
    return authorizePrivate(principal, row, role, action, flags, admin);
  }
  if (row.visibility === "public") {
    return authorizePublic(principal, row, role, action, flags, account, admin);
  }
  return authorizeShared(principal, row, role, action, flags, account, admin);
}

function authorizePrivate(
  principal: Principal,
  row: BundleRow,
  role: MemberRole | null,
  action: BundleAction,
  flags: AuthorizeBundleFlags,
  admin: boolean,
): AuthzDecision {
  if (role == null) {
    if (admin) {
      if (
        flags.adminPrivateRead &&
        (action === "read" ||
          action === "audit" ||
          action === "drafts_read" ||
          action === "feedback_review")
      ) {
        return "allow";
      }
      if (action === "manage" || action === "delete" || action === "reindex") {
        return "allow";
      }
    }
    return "deny_hidden";
  }
  return memberAllows(principal.scopes, role, action) ? "allow" : "deny_visible";
}

function authorizePublic(
  principal: Principal,
  row: BundleRow,
  role: MemberRole | null,
  action: BundleAction,
  flags: AuthorizeBundleFlags,
  account: boolean,
  admin: boolean,
): AuthzDecision {
  const scopes = principal.scopes;
  // Spec: can_read = base read scope (non-account only per flag).
  const can_read = (() => {
    if (!hasBaseRead(scopes)) return false;
    if (account) return true;
    return flags.publicAnonymousRead;
  })();

  // Admin / catalog scopes / members can always read public.
  // okf:catalog:write implies catalog read (section 5).
  const effectiveCanRead =
    can_read || admin || role != null || hasCatalogRead(scopes);
  if (!effectiveCanRead) return "deny_hidden";

  if (action === "read" || action === "audit") return "allow";

  if (action === "feedback") {
    if (!account) return "deny_visible";
    const ok =
      scopes.has("okf:feedback") ||
      scopes.has("okf:write") ||
      scopes.has("mcp:okf") ||
      perBundleGrants(scopes, row.id, "feedback") ||
      hasCatalogWrite(scopes) ||
      admin ||
      (role != null && memberAllows(scopes, role, "feedback"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "propose" || action === "drafts_read") {
    const ok =
      (role != null && memberAllows(scopes, role, action)) ||
      perBundleGrants(scopes, row.id, "propose") ||
      hasCatalogWrite(scopes) ||
      admin;
    return ok ? "allow" : "deny_visible";
  }

  if (action === "feedback_review") {
    const ok =
      (role != null && memberAllows(scopes, role, "feedback_review")) ||
      perBundleGrants(scopes, row.id, "write") ||
      hasCatalogWrite(scopes) ||
      admin;
    return ok ? "allow" : "deny_visible";
  }

  if (action === "write") {
    const ok =
      (role != null && memberAllows(scopes, role, "write")) ||
      perBundleGrants(scopes, row.id, "write") ||
      hasCatalogWrite(scopes) ||
      admin ||
      (row.legacy_write === 1 && scopes.has("okf:write"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "manage" || action === "delete") {
    return admin ? "allow" : "deny_visible";
  }

  if (action === "reindex") {
    const writeOk =
      authorizePublic(principal, row, role, "write", flags, account, admin) ===
      "allow";
    return admin || writeOk ? "allow" : "deny_visible";
  }

  return "deny_visible";
}

function authorizeShared(
  principal: Principal,
  row: BundleRow,
  role: MemberRole | null,
  action: BundleAction,
  flags: AuthorizeBundleFlags,
  account: boolean,
  admin: boolean,
): AuthzDecision {
  const scopes = principal.scopes;
  const rs = row.required_scope ?? "";

  // Non-account: may read shared whose required_scope = okf:read if they hold base read
  // (legacy gateway compatibility). Spec section 5.
  const entitled_read =
    satisfiesRequiredScope(scopes, rs) ||
    perBundleGrants(scopes, row.id, "read") ||
    hasCatalogRead(scopes) ||
    admin ||
    role != null;

  if (!entitled_read) return "deny_hidden";

  if (action === "read" || action === "audit") return "allow";

  if (action === "feedback") {
    if (!account) return "deny_visible";
    const ok =
      scopes.has("okf:feedback") ||
      scopes.has("okf:write") ||
      perBundleGrants(scopes, row.id, "feedback") ||
      (role != null && memberAllows(scopes, role, "feedback")) ||
      (scopes.has("mcp:okf") && rs === "mcp:okf") ||
      (row.legacy_write === 1 && scopes.has("mcp:okf"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "propose" || action === "drafts_read") {
    const ok =
      (role != null && memberAllows(scopes, role, action)) ||
      perBundleGrants(scopes, row.id, "propose") ||
      hasCatalogWrite(scopes) ||
      admin ||
      (row.legacy_write === 1 && scopes.has("okf:write"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "feedback_review") {
    const ok =
      (role != null && memberAllows(scopes, role, "feedback_review")) ||
      perBundleGrants(scopes, row.id, "write") ||
      hasCatalogWrite(scopes) ||
      admin ||
      (row.legacy_write === 1 && scopes.has("okf:write"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "write") {
    const ok =
      (role != null && memberAllows(scopes, role, "write")) ||
      perBundleGrants(scopes, row.id, "write") ||
      hasCatalogWrite(scopes) ||
      admin ||
      (row.legacy_write === 1 && scopes.has("okf:write"));
    return ok ? "allow" : "deny_visible";
  }

  if (action === "manage" || action === "delete") {
    return admin ? "allow" : "deny_visible";
  }

  if (action === "reindex") {
    const writeOk =
      authorizeShared(principal, row, role, "write", flags, account, admin) ===
      "allow";
    return admin || writeOk ? "allow" : "deny_visible";
  }

  return "deny_visible";
}

/** Map a decision to the tool / HTTP error the caller should throw. */
export function throwForDecision(
  decision: AuthzDecision,
  requested: string,
  action: BundleAction,
): void {
  if (decision === "allow") return;
  if (decision === "deny_hidden") {
    throw new Error(`unknown bundle: ${requested}`);
  }
  throw new AuthError(
    403,
    "insufficient_scope",
    `insufficient_scope: requires ${action} on bundle`,
  );
}
