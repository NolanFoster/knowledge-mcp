/**
 * authorize(principal, bundleId, action) with deployment-wide v1 scopes:
 * mcp:okf, okf:read, okf:write, okf:feedback
 */

export type OkfAction = "read" | "write" | "audit" | "propose" | "feedback";

export interface Principal {
  sub: string;
  scopes: Set<string>;
  /** Static gateway token mode */
  authMode: "oauth" | "token" | "anonymous";
}

export interface AuthConfig {
  /** Bearer static token; when set enables gateway mode. */
  authToken?: string;
  /** Allow writes with static token (default false → read-only). */
  allowWrites?: boolean;
  /**
   * Allow feedback submission with static token without full write access.
   * Feedback records live outside the live bundle root.
   */
  allowFeedback?: boolean;
  /** Accepted token audiences: one per address this server is reached at. */
  oauthAudience?: string[];
  /** JWKS URL */
  jwksUrl?: string;
  /** Optional upgrade URL for insufficient_scope WWW-Authenticate. */
  oauthUpgradeUrl?: string;
  /** Issuer */
  oauthIssuer?: string;
  /**
   * OAuth subjects allowed to use this server. Bundles are shared by everyone who
   * can sign in, so set this when the issuer has open sign-up. Undefined allows any
   * subject; an empty list allows none.
   */
  allowedSubjects?: string[];
}

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly wwwAuthenticate?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    wwwAuthenticate?: string,
  ) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

const READ_ACTIONS: OkfAction[] = ["read", "audit"];
const WRITE_ACTIONS: OkfAction[] = ["write", "propose"];

export function authorize(
  principal: Principal,
  _bundleId: string,
  action: OkfAction,
): void {
  const scopes = principal.scopes;

  // mcp:okf grants use of the server and read access; writes always need okf:write.
  if (READ_ACTIONS.includes(action)) {
    if (
      scopes.has("mcp:okf") ||
      scopes.has("okf:read") ||
      scopes.has("okf:write")
    ) {
      return;
    }
    throw insufficientScope("okf:read");
  }

  // Feedback writes a bounded record outside the live bundle root.
  // OAuth: okf:write, mcp:okf, or okf:feedback. Static tokens get okf:feedback
  // via OKF_ALLOW_FEEDBACK (or okf:write via OKF_ALLOW_WRITES).
  if (action === "feedback") {
    if (
      scopes.has("okf:write") ||
      scopes.has("okf:feedback") ||
      scopes.has("mcp:okf")
    ) {
      return;
    }
    throw insufficientScope("okf:feedback");
  }

  if (WRITE_ACTIONS.includes(action)) {
    if (scopes.has("okf:write")) return;
    throw insufficientScope("okf:write");
  }

  throw insufficientScope("mcp:okf");
}

function insufficientScope(needed: string): AuthError {
  return new AuthError(
    403,
    "insufficient_scope",
    `insufficient_scope: requires ${needed}`,
  );
}

export function principalFromTokenMode(
  config: AuthConfig,
  bearer: string | undefined,
): Principal {
  if (config.authToken) {
    if (!bearer || !constantTimeEqual(bearer, config.authToken)) {
      throw new AuthError(401, "invalid_token", "invalid or missing token");
    }
  }

  // Static and unauthenticated principals are read-only unless writes/feedback
  // are explicitly enabled.
  const scopes = new Set<string>(["okf:read"]);
  if (config.allowWrites) scopes.add("okf:write");
  if (config.allowFeedback) scopes.add("okf:feedback");
  return config.authToken
    ? { sub: "gateway", scopes, authMode: "token" }
    : { sub: "anonymous", scopes, authMode: "anonymous" };
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

/** Serializable form of a principal, stored as MCP session props. */
export type SessionProps = {
  sub: string;
  scopes: string[];
  authMode: Principal["authMode"];
} & Record<string, unknown>;

export function principalToProps(principal: Principal): SessionProps {
  return {
    sub: principal.sub,
    scopes: [...principal.scopes].sort(),
    authMode: principal.authMode,
  };
}

/** Missing or malformed props yield a principal with no scopes, so every action is denied. */
export function principalFromProps(props: unknown): Principal {
  if (!props || typeof props !== "object") {
    return { sub: "unknown", scopes: new Set(), authMode: "anonymous" };
  }
  const p = props as Partial<SessionProps>;
  const scopes = Array.isArray(p.scopes)
    ? p.scopes.filter((s): s is string => typeof s === "string")
    : [];
  const authMode =
    p.authMode === "oauth" || p.authMode === "token" ? p.authMode : "anonymous";
  return {
    sub: typeof p.sub === "string" ? p.sub : "unknown",
    scopes: new Set(scopes),
    authMode,
  };
}

/**
 * A request may reuse an MCP session only as the principal that opened it, and
 * only while it still holds every scope the session was granted.
 */
export function sessionAllows(sessionProps: unknown, current: Principal): boolean {
  const session = principalFromProps(sessionProps);
  if (session.sub !== current.sub) return false;
  for (const scope of session.scopes) {
    if (!current.scopes.has(scope)) return false;
  }
  return true;
}

export function buildWwwAuthenticate(
  config: AuthConfig,
  resourceMetadataUrl: string,
  error?: { code: string; description?: string },
): string {
  const parts = [
    `Bearer realm="okf"`,
    `resource_metadata="${resourceMetadataUrl}"`,
  ];
  if (error?.code) {
    parts.push(`error="${error.code}"`);
  }
  let description = error?.description;
  if (error?.code === "insufficient_scope" && config.oauthUpgradeUrl) {
    description = description
      ? `${description}; upgrade=${config.oauthUpgradeUrl}`
      : `upgrade=${config.oauthUpgradeUrl}`;
  }
  if (description) {
    parts.push(`error_description="${description.replace(/"/g, '\\"')}"`);
  }
  return parts.join(", ");
}

export function parseBearer(authHeader: string | null | undefined): string | undefined {
  if (!authHeader) return undefined;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim();
}

export function scopesFromClaim(scope: unknown): Set<string> {
  const set = new Set<string>();
  if (typeof scope === "string") {
    for (const s of scope.split(/[\s,]+/)) {
      if (s) set.add(s);
    }
  } else if (Array.isArray(scope)) {
    for (const s of scope) if (typeof s === "string") set.add(s);
  }
  return set;
}
