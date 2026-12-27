/**
 * authorize(principal, bundleId, action) with deployment-wide v1 scopes:
 * mcp:okf, okf:read, okf:write
 */

export type OkfAction = "read" | "write" | "audit" | "propose";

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
  /** OAuth audience for this resource. */
  oauthAudience?: string;
  /** JWKS URL */
  jwksUrl?: string;
  /** Optional upgrade URL for insufficient_scope WWW-Authenticate. */
  oauthUpgradeUrl?: string;
  /** Issuer */
  oauthIssuer?: string;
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

  // mcp:okf grants full access
  if (scopes.has("mcp:okf")) return;

  if (READ_ACTIONS.includes(action)) {
    if (scopes.has("okf:read") || scopes.has("okf:write")) return;
    throw insufficientScope("okf:read");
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
  if (!config.authToken) {
    // No auth configured → open local/dev with read+write based on allowWrites
    const scopes = new Set<string>(["okf:read", "mcp:okf"]);
    if (config.allowWrites) scopes.add("okf:write");
    return { sub: "anonymous", scopes, authMode: "anonymous" };
  }

  if (!bearer || bearer !== config.authToken) {
    throw new AuthError(401, "invalid_token", "invalid or missing token");
  }

  const scopes = new Set<string>(["okf:read", "mcp:okf"]);
  if (config.allowWrites) {
    scopes.add("okf:write");
  }
  return { sub: "gateway", scopes, authMode: "token" };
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
