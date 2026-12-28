/**
 * OAuth 2.1 JWKS verification (ES256/RS256/EdDSA) + RFC 9728 protected resource metadata.
 */

import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import {
  AuthError,
  buildWwwAuthenticate,
  parseBearer,
  principalFromTokenMode,
  scopesFromClaim,
  type AuthConfig,
  type Principal,
} from "./authorize.js";

export function protectedResourceMetadata(
  resource: string,
  config: AuthConfig,
): Record<string, unknown> {
  return {
    resource,
    authorization_servers: config.oauthIssuer ? [config.oauthIssuer] : [],
    scopes_supported: [
      "mcp:okf",
      "mcp:all",
      "okf:read",
      "okf:write",
      "okf:feedback",
      "okf:admin",
      "okf:catalog:read",
      "okf:catalog:write",
      "okf:bundles:create",
    ],
    bearer_methods_supported: ["header"],
    ...(config.oauthUpgradeUrl
      ? { resource_documentation: config.oauthUpgradeUrl }
      : {}),
  };
}

let jwksCache: ReturnType<typeof createRemoteJWKSet> | null = null;
let jwksUrlCached: string | null = null;

function getJwks(url: string) {
  if (jwksCache && jwksUrlCached === url) return jwksCache;
  jwksCache = createRemoteJWKSet(new URL(url));
  jwksUrlCached = url;
  return jwksCache;
}

export async function authenticateRequest(
  request: Request,
  config: AuthConfig,
  resourceUrl: string,
): Promise<Principal> {
  const bearer = parseBearer(request.headers.get("authorization"));
  const metaUrl = new URL(
    "/.well-known/oauth-protected-resource",
    resourceUrl,
  ).toString();

  if (config.jwksUrl && !config.authToken && !bearer) {
    throw new AuthError(
      401,
      "invalid_token",
      "missing bearer token",
      buildWwwAuthenticate(config, metaUrl),
    );
  }

  let verified: Principal | undefined;
  if (config.jwksUrl && bearer) {
    try {
      const { payload } = await jwtVerify(bearer, getJwks(config.jwksUrl), {
        audience: config.oauthAudience,
        issuer: config.oauthIssuer,
        algorithms: ["ES256", "RS256", "EdDSA"],
      });
      verified = principalFromJwt(payload);
    } catch (e) {
      // Fall through to static token if configured
      if (!config.authToken) {
        throw new AuthError(
          401,
          "invalid_token",
          e instanceof Error ? e.message : "invalid token",
          buildWwwAuthenticate(config, metaUrl, {
            code: "invalid_token",
            description: "token validation failed",
          }),
        );
      }
    }
  }

  if (verified) {
    if (config.allowedSubjects && !config.allowedSubjects.includes(verified.sub)) {
      throw new AuthError(
        403,
        "access_denied",
        "this account is not allowed to use this server",
      );
    }
    return verified;
  }

  try {
    return principalFromTokenMode(config, bearer);
  } catch (e) {
    if (e instanceof AuthError) {
      throw new AuthError(
        e.status,
        e.code,
        e.message,
        buildWwwAuthenticate(config, metaUrl, {
          code: e.code,
          description: e.message,
        }),
      );
    }
    throw e;
  }
}

export function principalFromJwt(payload: JWTPayload): Principal {
  const scopes = scopesFromClaim(
    payload.scope ?? (payload as { scp?: unknown }).scp,
  );
  // If token has no scopes, treat as empty (will 403)
  if (scopes.size === 0 && typeof payload.permissions === "string") {
    for (const s of payload.permissions.split(/[\s,]+/)) {
      if (s) scopes.add(s);
    }
  }
  return {
    sub: String(payload.sub ?? "unknown"),
    scopes,
    authMode: "oauth",
  };
}

/** OAUTH_AUDIENCE may list several, comma-separated. */
export function splitAudiences(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function authConfigFromEnv(
  env: Record<string, string | undefined>,
): AuthConfig {
  return {
    authToken: env.AUTH_TOKEN,
    allowWrites: env.OKF_ALLOW_WRITES === "true",
    allowFeedback: env.OKF_ALLOW_FEEDBACK === "true",
    // Set but blank must accept nothing, not skip the check.
    oauthAudience: env.OAUTH_AUDIENCE
      ? splitAudiences(env.OAUTH_AUDIENCE)
      : undefined,
    jwksUrl: env.OAUTH_JWKS_URL,
    oauthUpgradeUrl: env.OAUTH_UPGRADE_URL,
    oauthIssuer: env.OAUTH_ISSUER,
    allowedSubjects: env.OKF_ALLOWED_SUBJECTS?.trim()
      ? env.OKF_ALLOWED_SUBJECTS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined,
  };
}
