/**
 * Browser sign-in for the /bundles page.
 *
 * The Worker is an OAuth public client of the same authorization server that MCP
 * clients use. Tokens stay in HttpOnly cookies and never reach page script; every
 * request verifies the access token just as /mcp does.
 */

import { splitAudiences } from "../auth/oauth.js";
import { AuthError, type Principal } from "../auth/authorize.js";

export interface WebEnv {
  OAUTH_ISSUER?: string;
  OAUTH_JWKS_URL?: string;
  OAUTH_AUDIENCE?: string;
  /** OAuth client id of this page at OAUTH_ISSUER. Unset disables the page. */
  WEB_CLIENT_ID?: string;
}

/** Verifies an access token exactly as /mcp does; throws AuthError. */
export type Authenticate = (accessToken: string) => Promise<Principal>;

const SCOPES = "okf:read okf:feedback okf:write";
export const CALLBACK_PATH = "/bundles/callback";

const ACCESS_COOKIE = "__Host-okf_at";
const REFRESH_COOKIE = "__Host-okf_rt";
const LOGIN_COOKIE = "__Host-okf_login";
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;
const LOGIN_MAX_AGE = 30 * 60;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface Endpoints {
  authorization_endpoint: string;
  token_endpoint: string;
  revocation_endpoint?: string;
}

interface Tokens {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

export type SessionResult =
  | { ok: true; principal: Principal; cookies: string[] }
  | { ok: false; status: 401 | 403 | 503; cookies: string[] };

export function isWebConfigured(env: WebEnv): boolean {
  return Boolean(
    env.WEB_CLIENT_ID?.trim() &&
      env.OAUTH_ISSUER?.trim() &&
      env.OAUTH_JWKS_URL?.trim() &&
      env.OAUTH_AUDIENCE?.trim(),
  );
}

function cookie(
  name: string,
  value: string,
  maxAge: number,
  sameSite: "Strict" | "Lax" = "Strict",
): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${maxAge}`;
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim() || undefined;
    }
  }
  return undefined;
}

export function clearedCookies(): string[] {
  return [cookie(ACCESS_COOKIE, "", 0), cookie(REFRESH_COOKIE, "", 0)];
}

function tokenCookies(tokens: Tokens): string[] {
  const cookies = [cookie(ACCESS_COOKIE, tokens.access_token, tokens.expires_in)];
  if (tokens.refresh_token) {
    cookies.push(cookie(REFRESH_COOKIE, tokens.refresh_token, REFRESH_MAX_AGE));
  }
  return cookies;
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function endpoints(env: WebEnv, fetchFn: Fetch): Promise<Endpoints> {
  const issuer = env.OAUTH_ISSUER!.trim().replace(/\/$/, "");
  const errors: string[] = [];
  for (const name of ["oauth-authorization-server", "openid-configuration"]) {
    const res = await fetchFn(`${issuer}/.well-known/${name}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) {
      errors.push(`${name}: HTTP ${res.status}`);
      continue;
    }
    const body = (await res.json()) as Partial<Endpoints>;
    if (body.authorization_endpoint && body.token_endpoint) return body as Endpoints;
    errors.push(`${name}: missing endpoints`);
  }
  throw new Error(`Could not discover sign-in endpoints (${errors.join("; ")})`);
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  };
}

/** Null means the grant was refused; other failures throw. */
async function requestTokens(
  env: WebEnv,
  fetchFn: Fetch,
  fields: Record<string, string>,
): Promise<Tokens | null> {
  const { token_endpoint } = await endpoints(env, fetchFn);
  const res = await fetchFn(
    token_endpoint,
    form({ ...fields, client_id: env.WEB_CLIENT_ID!.trim() }),
  );
  if (res.status === 400 || res.status === 401) return null;
  if (!res.ok) throw new Error(`Token endpoint: HTTP ${res.status}`);
  const body = (await res.json()) as Partial<Tokens>;
  if (typeof body.access_token !== "string") {
    throw new Error("Token endpoint returned no access token");
  }
  return {
    access_token: body.access_token,
    expires_in: typeof body.expires_in === "number" ? body.expires_in : 600,
    refresh_token: body.refresh_token,
  };
}

/** Start sign-in: where to send the browser, plus the cookie that ties it back. */
export async function beginLogin(
  requestUrl: URL,
  env: WebEnv,
  fetchFn: Fetch,
): Promise<{ location: string; cookies: string[] }> {
  const { authorization_endpoint } = await endpoints(env, fetchFn);
  const state = base64Url(crypto.getRandomValues(new Uint8Array(24)));
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );

  const url = new URL(authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.WEB_CLIENT_ID!.trim());
  url.searchParams.set("redirect_uri", `${requestUrl.origin}${CALLBACK_PATH}`);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", base64Url(new Uint8Array(digest)));
  url.searchParams.set("code_challenge_method", "S256");
  const audiences = splitAudiences(env.OAUTH_AUDIENCE!);
  const here = `${requestUrl.origin}/mcp`;
  url.searchParams.set(
    "resource",
    audiences.includes(here) ? here : (audiences[0] ?? here),
  );
  url.searchParams.set("scope", SCOPES);

  return {
    location: url.toString(),
    // Lax: the browser returns from another site and must still send it.
    cookies: [cookie(LOGIN_COOKIE, `${state}.${verifier}`, LOGIN_MAX_AGE, "Lax")],
  };
}

/** Finish sign-in. `error` is a short code the page turns into a message. */
export async function finishLogin(
  request: Request,
  env: WebEnv,
  fetchFn: Fetch,
): Promise<{ error?: "denied" | "expired"; cookies: string[] }> {
  const url = new URL(request.url);
  const done = cookie(LOGIN_COOKIE, "", 0, "Lax");
  const [state, verifier] = (readCookie(request, LOGIN_COOKIE) ?? "").split(".");
  if (!state || !verifier || url.searchParams.get("state") !== state) {
    return { error: "expired", cookies: [done] };
  }
  const code = url.searchParams.get("code");
  if (!code) return { error: "denied", cookies: [done] };

  const tokens = await requestTokens(env, fetchFn, {
    grant_type: "authorization_code",
    code,
    redirect_uri: `${url.origin}${CALLBACK_PATH}`,
    code_verifier: verifier,
  });
  if (!tokens) return { error: "expired", cookies: [done] };
  return { cookies: [done, ...tokenCookies(tokens)] };
}

/** Resolve the signed-in account, refreshing an expired access token if possible. */
export async function resolveSession(
  request: Request,
  env: WebEnv,
  fetchFn: Fetch,
  authenticate: Authenticate,
): Promise<SessionResult> {
  const access = readCookie(request, ACCESS_COOKIE);
  if (access) {
    try {
      return { ok: true, principal: await authenticate(access), cookies: [] };
    } catch (err) {
      if (!(err instanceof AuthError)) throw err;
      // Signed in, but not allowed to use this server. A new token will not help.
      if (err.status === 403) return { ok: false, status: 403, cookies: [] };
    }
  }

  const refresh = readCookie(request, REFRESH_COOKIE);
  if (!refresh) return { ok: false, status: 401, cookies: [] };

  let tokens: Tokens | null;
  try {
    tokens = await requestTokens(env, fetchFn, {
      grant_type: "refresh_token",
      refresh_token: refresh,
    });
  } catch (err) {
    console.error("web session refresh failed", err);
    return { ok: false, status: 503, cookies: [] };
  }
  if (!tokens) return { ok: false, status: 401, cookies: clearedCookies() };

  const cookies = tokenCookies(tokens);
  try {
    return { ok: true, principal: await authenticate(tokens.access_token), cookies };
  } catch (err) {
    if (err instanceof AuthError && err.status === 403) {
      return { ok: false, status: 403, cookies };
    }
    console.error("web session token rejected", err);
    return { ok: false, status: 503, cookies };
  }
}

/** Revoke the refresh token. Best effort: the cookies are cleared regardless. */
export async function revokeSession(
  request: Request,
  env: WebEnv,
  fetchFn: Fetch,
): Promise<void> {
  const token = readCookie(request, REFRESH_COOKIE);
  if (!token) return;
  try {
    const { revocation_endpoint } = await endpoints(env, fetchFn);
    if (revocation_endpoint) {
      await fetchFn(
        revocation_endpoint,
        form({
          token,
          token_type_hint: "refresh_token",
          client_id: env.WEB_CLIENT_ID!.trim(),
        }),
      );
    }
  } catch (err) {
    console.error("web session revoke failed", err);
  }
}
