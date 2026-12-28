/** Routes for the /bundles page: sign-in, the page itself, and its API. */

import { z } from "zod";
import { AuthError, type Principal } from "../auth/authorize.js";
import type { KnowledgeService } from "../mcp/service.js";
import { parseFrontmatter } from "../okf/frontmatter.js";
import { PathGuardError } from "../okf/paths.js";
import { unwrapUntrusted } from "../okf/untrusted.js";
import { BundleIdError } from "../registry/ids.js";
import { LifecycleError } from "../registry/lifecycle.js";
import { PreconditionFailedError } from "../store/types.js";
import { fontResponse } from "./font.js";
import { bundlesPage } from "./page.js";
import {
  beginLogin,
  clearedCookies,
  finishLogin,
  isWebConfigured,
  resolveSession,
  revokeSession,
  type Authenticate,
  type Fetch,
  type WebEnv as SessionEnv,
} from "./session.js";

export type WebEnv = SessionEnv & {
  OKF_ALLOWED_SUBJECTS?: string;
  OKF_ADMIN_SUBJECTS?: string;
  OKF_SUBJECT_FROM_EMAIL?: string;
};

export interface WebDeps {
  service: () => KnowledgeService;
  authenticate: Authenticate;
  fetchFn?: Fetch;
}

const title = z.string().trim().min(1).max(120);
const description = z.string().trim().max(500);
const createSchema = z.object({
  title,
  description,
  /** Set to create a catalog bundle that everyone on the server can read. */
  catalogId: z.string().optional(),
});
const updateSchema = z.object({ title, description });
const memberSchema = z.object({
  account: z.string().trim().min(1).max(255),
  role: z.enum(["reader", "contributor", "editor"]),
});
const resolveSchema = z.object({ note: z.string().trim().max(1000) });
const deleteSchema = z.object({ confirm: z.string() });

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const list = (value: string | undefined) =>
  (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

async function body<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, "invalid");
  return parsed.data;
}

/**
 * Admin rights apply only here, where a person is clicking. The same account's
 * MCP connections do not get them, so an agent cannot use them. They also stop at
 * the catalog: okf:admin alone could share a private bundle with its holder.
 */
function withAdmin(principal: Principal, env: WebEnv): Principal {
  if (
    !principal.scopes.has("okf:write") ||
    !list(env.OKF_ADMIN_SUBJECTS).includes(principal.sub)
  ) {
    return principal;
  }
  return { ...principal, scopes: new Set([...principal.scopes, "okf:admin"]) };
}

/** Account id for an id or, if the issuer derives ids from emails, an email. */
async function accountId(input: string, env: WebEnv): Promise<string> {
  if (!input.includes("@") || env.OKF_SUBJECT_FROM_EMAIL !== "sha256") return input;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input.toLowerCase()),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function newEntry(file: string) {
  const { split, data, type } = parseFrontmatter(file);
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    type,
    title: text(data?.title),
    description: text(data?.description),
    sources: Array.isArray(data?.sources) ? data.sources : [],
    content: split.body,
  };
}

function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return json({ error: err.code }, err.status);
  if (err instanceof AuthError || err instanceof LifecycleError) {
    if (err.status >= 500) console.error("web request failed", err);
    return json({ error: err.code }, err.status);
  }
  if (err instanceof PreconditionFailedError) return json({ error: "conflict" }, 409);
  if (err instanceof PathGuardError || err instanceof BundleIdError) {
    return json({ error: "invalid" }, 400);
  }
  const message = err instanceof Error ? err.message : "";
  if (/^unknown bundle:|not found: /.test(message)) {
    return json({ error: "not_found" }, 404);
  }
  console.error("web request failed", err);
  return json({ error: "failed" }, 500);
}

async function api(
  request: Request,
  path: string[],
  account: Principal,
  env: WebEnv,
  service: KnowledgeService,
): Promise<Response> {
  const elevated = withAdmin(account, env);
  const principal =
    elevated !== account &&
    path[0] !== undefined &&
    !(await service.isCatalogBundle(account, path[0]))
      ? account
      : elevated;
  const query = new URL(request.url).searchParams;
  const admin = principal.scopes.has("okf:admin");
  const [bundle, section, item] = path;
  const route = `${request.method} ${section ?? ""}`;

  if (bundle === undefined) {
    if (request.method === "GET") {
      const page = await service.listBundles(principal, {
        limit: 100,
        cursor: query.get("cursor") ?? undefined,
      });
      return json({
        ...page,
        account: {
          id: principal.sub,
          admin,
          canWrite: principal.scopes.has("okf:write"),
          emailIds: env.OKF_SUBJECT_FROM_EMAIL === "sha256",
        },
      });
    }
    if (request.method === "POST") {
      const { catalogId, ...args } = await body(request, createSchema);
      return json(
        catalogId === undefined
          ? await service.createBundle(principal, args)
          : await service.adminCreateCatalogBundle(principal, {
              ...args,
              id: catalogId,
              visibility: "shared",
              required_scope: "okf:read",
            }),
        201,
      );
    }
    throw new HttpError(405, "method_not_allowed");
  }

  switch (route) {
    case "GET ":
      return json(await service.describeBundle(principal, { bundle }));

    case "PATCH ":
      return json(
        await service.updateBundle(principal, {
          bundle,
          ...(await body(request, updateSchema)),
        }),
      );

    case "DELETE ":
      return json(
        await service.deleteBundle(principal, {
          bundle,
          ...(await body(request, deleteSchema)),
        }),
      );

    case "GET search":
      return json(
        await service.searchKnowledge(principal, {
          bundle,
          query: query.get("q") ?? "",
          limit: 50,
        }),
      );

    case "GET entry": {
      const entry = await service.readConcept(principal, {
        bundle,
        id: query.get("id") ?? "",
      });
      const { split } = parseFrontmatter(unwrapUntrusted(entry.content));
      return json({ ...entry, content: split.body });
    }

    case "GET drafts": {
      const found = await service.listDrafts(principal, { bundle, proposal_id: item });
      return json(
        found.files
          ? {
              ...found,
              files: found.files.map((f) => ({
                path: f.path,
                diff: unwrapUntrusted(f.diff),
                entry: f.live_etag == null ? newEntry(unwrapUntrusted(f.content)) : null,
              })),
            }
          : found,
      );
    }

    case "POST drafts":
      return json(
        await service.applyDraft(principal, { bundle, proposal_id: item ?? "" }),
      );

    case "DELETE drafts":
      return json(
        await service.discardDraft(principal, { bundle, proposal_id: item ?? "" }),
      );

    case "GET feedback": {
      const found = await service.listFeedback(principal, {
        bundle,
        limit: 200,
        cursor: query.get("cursor") ?? undefined,
      });
      return json({
        ...found,
        items: found.items.map((f) => ({
          ...f,
          summary: unwrapUntrusted(f.summary),
          details: f.details && unwrapUntrusted(f.details),
        })),
      });
    }

    case "POST feedback": {
      const { note } = await body(request, resolveSchema);
      const done = await service.resolveFeedback(principal, {
        bundle,
        feedback_id: item ?? "",
        resolution_note: note || undefined,
      });
      return json({ id: done.id, status: done.status });
    }

    case "GET members":
      return json(await service.listBundleMembers(principal, { bundle }));

    case "PUT members": {
      const { account, role } = await body(request, memberSchema);
      const sub = await accountId(account, env);
      // The service takes any id, so a mistyped or unhashed email would seem to work.
      if (sub.includes("@")) throw new HttpError(400, "email_not_supported");
      if (env.OKF_SUBJECT_FROM_EMAIL === "sha256" && !/^[0-9a-f]{64}$/.test(sub)) {
        throw new HttpError(400, "invalid_account");
      }
      const members = await service.listBundleMembers(principal, { bundle });
      if (members.members.some((m) => m.sub === sub && m.role === "owner")) {
        throw new HttpError(400, "is_owner");
      }
      const shared = await service.shareBundle(principal, { bundle, sub, role });
      const allowed = list(env.OKF_ALLOWED_SUBJECTS);
      return json({
        ...shared,
        canSignIn: allowed.length === 0 || allowed.includes(sub),
      });
    }

    case "DELETE members":
      return json(
        await service.revokeBundleAccess(principal, { bundle, sub: item ?? "" }),
      );
  }
  throw new HttpError(404, "not_found");
}

async function route(
  request: Request,
  url: URL,
  env: WebEnv,
  deps: WebDeps,
): Promise<Response> {
  const fetchFn: Fetch = deps.fetchFn ?? ((u, init) => fetch(u, init));
  const get = request.method === "GET" || request.method === "HEAD";
  // SameSite does not cover sibling subdomains, so check the origin as well.
  if (!get && request.headers.get("origin") !== url.origin) {
    return json({ error: "bad_origin" }, 403);
  }
  const withCookies = (response: Response, cookies: string[]) => {
    for (const value of cookies) response.headers.append("set-cookie", value);
    return response;
  };

  const path = url.pathname.replace(/^\/bundles\/?/, "");
  if (path === "" && get) {
    const nonce = crypto.randomUUID();
    return new Response(bundlesPage(nonce), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
          "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      },
    });
  }

  if ((path === "login" || path === "callback") && get) {
    try {
      if (path === "login") {
        const { location, cookies } = await beginLogin(url, env, fetchFn);
        return withCookies(redirect(location), cookies);
      }
      const { error, cookies } = await finishLogin(request, env, fetchFn);
      return withCookies(
        redirect(error ? `/bundles?error=${error}` : "/bundles"),
        cookies,
      );
    } catch (err) {
      console.error(`web ${path} failed`, err);
      return redirect("/bundles?error=unavailable");
    }
  }

  if (path === "logout" && request.method === "POST") {
    await revokeSession(request, env, fetchFn);
    return withCookies(json({ ok: true }), clearedCookies());
  }

  const segments = path.split("/");
  if (segments.shift() === "api" && segments.shift() === "bundles") {
    const session = await resolveSession(request, env, fetchFn, deps.authenticate);
    if (!session.ok) {
      const error = { 401: "signed_out", 403: "not_allowed", 503: "unavailable" };
      return withCookies(
        json({ error: error[session.status] }, session.status),
        session.cookies,
      );
    }
    let response: Response;
    try {
      response = await api(
        request,
        segments.map(decodeURIComponent),
        session.principal,
        env,
        deps.service(),
      );
    } catch (err) {
      response = err instanceof URIError ? json({ error: "invalid" }, 400) : errorResponse(err);
    }
    return withCookies(response, session.cookies);
  }
  return json({ error: "not_found" }, 404);
}

export async function handleWeb(
  request: Request,
  env: WebEnv,
  deps: WebDeps,
): Promise<Response> {
  if (!isWebConfigured(env)) return json({ error: "not_configured" }, 404);
  const url = new URL(request.url);
  if (url.pathname === "/bundles/geist-1.woff2") return fontResponse();
  const response = await route(request, url, env, deps);
  response.headers.set("cache-control", "no-store");
  response.headers.set("x-content-type-options", "nosniff");
  response.headers.set("referrer-policy", "same-origin");
  return response;
}
