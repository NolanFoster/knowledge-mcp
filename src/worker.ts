/**
 * Cloudflare Worker entry: MCP over HTTP, OAuth metadata, admin reindex/import,
 * dirty-path queue consumer, and registry purge cron.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import {
  authConfigFromEnv,
  authenticateRequest,
  authorize,
  AuthError,
  buildWwwAuthenticate,
  isAccountPrincipal,
  principalFromProps,
  principalToProps,
  protectedResourceMetadata,
  sessionAllows,
  type AuthConfig,
  type Principal,
  type SessionProps,
} from "./auth/index.js";
import {
  BundleIndexDO,
  type DirtyPathMessage,
} from "./indexing/bundle-index-do.js";
import { DurableObjectIndexClient } from "./indexing/do-client.js";
import { R2BundleStore } from "./store/r2.js";
import { KnowledgeService, type BundleRuntime } from "./mcp/service.js";
import { SERVER_INSTRUCTIONS } from "./mcp/instructions.js";
import { handleWeb } from "./web/routes.js";
import { registerOkfResources, registerOkfTools } from "./mcp/tools.js";
import { capsFromEnv } from "./okf/caps.js";
import { guardBundlePath } from "./okf/paths.js";
import {
  getBundleRow,
  guardBundleId,
  importLegacyBundles,
  isReservedSub,
  isValidBundleId,
  RegistryDirectory,
  registryConfigFromEnv,
  runRegistryPurge,
  StaticDirectory,
  type RegistryD1Database,
} from "./registry/index.js";

export { BundleIndexDO };

export interface Env {
  BUNDLE_INDEX: DurableObjectNamespace<BundleIndexDO>;
  MCP_OBJECT: DurableObjectNamespace<KnowledgeMcp>;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<DirtyPathMessage>;
  /** When present, enables multi-tenant registry mode. */
  REGISTRY_DB?: D1Database;
  AUTH_TOKEN?: string;
  OKF_ALLOW_WRITES?: string;
  OKF_ALLOW_FEEDBACK?: string;
  OAUTH_AUDIENCE?: string;
  OAUTH_JWKS_URL?: string;
  OAUTH_UPGRADE_URL?: string;
  OAUTH_ISSUER?: string;
  OKF_ALLOWED_SUBJECTS?: string;
  OKF_BUNDLE_IDS?: string;
  OKF_DIRECT_WRITE_BUNDLES?: string;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
  OKF_REQUIRE_CREATE_SCOPE?: string;
  OKF_PUBLIC_ANONYMOUS_READ?: string;
  OKF_ADMIN_PRIVATE_READ?: string;
  OKF_DEFAULT_MAX_PRIVATE_BUNDLES?: string;
  OKF_DEFAULT_MAX_MEMBERS_PER_BUNDLE?: string;
  OKF_FEEDBACK_PER_HOUR?: string;
  OKF_LEGACY_IMPORT_VISIBILITY?: string;
  OKF_LEGACY_IMPORT_REQUIRED_SCOPE?: string;
  OKF_REQUIRE_AT_JWT?: string;
}

function listEnv(raw: string | undefined, fallback: string[] = []): string[] {
  const items = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

function hasRegistryDb(env: Env): env is Env & { REGISTRY_DB: D1Database } {
  return env.REGISTRY_DB != null;
}

/**
 * Registry mode fails closed if OAuth issuer/JWKS/audience are missing.
 * Returns an error response factory, or null when configured.
 */
function registryMisconfigured(env: Env): string | null {
  if (!hasRegistryDb(env)) return null;
  if (!env.OAUTH_JWKS_URL || !env.OAUTH_ISSUER || !env.OAUTH_AUDIENCE) {
    return "registry_misconfigured: OAUTH_JWKS_URL, OAUTH_ISSUER, and OAUTH_AUDIENCE are required when REGISTRY_DB is bound";
  }
  return null;
}

function assertLegacyBundleIds(ids: string[]): void {
  for (const id of ids) {
    if (!isValidBundleId(id)) {
      throw new Error(
        `invalid legacy bundle id in OKF_BUNDLE_IDS: ${JSON.stringify(id)}`,
      );
    }
  }
}

function registryService(env: Env): KnowledgeService {
  const envRecord = env as unknown as Record<string, string | undefined>;
  const config = registryConfigFromEnv(envRecord);
  const db = env.REGISTRY_DB as unknown as RegistryD1Database;
  const directory = new RegistryDirectory({
    db,
    store: new R2BundleStore({ bucket: env.BUNDLES }),
    config,
    indexFactory: (bundleId, generation) => {
      const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(bundleId));
      return new DurableObjectIndexClient(bundleId, stub, generation);
    },
  });
  return new KnowledgeService({
    directory,
    registryDb: db,
    registryConfig: config,
    caps: capsFromEnv(envRecord),
  });
}

/** Per-session MCP Durable Object. Tools act as the principal stored in the session props. */
export class KnowledgeMcp extends McpAgent<Env, Record<string, never>, SessionProps> {
  server = new McpServer(
    { name: "knowledge-mcp", version: "0.3.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );
  initialState = {};

  async init(): Promise<void> {
    const misconfig = registryMisconfigured(this.env);
    if (misconfig) {
      // Register a stub tool that surfaces the misconfiguration; every request
      // path also returns 500 before reaching MCP when misconfigured.
      this.server.tool("list_bundles", "Unavailable", {}, async () => ({
        content: [{ type: "text", text: misconfig }],
        isError: true,
      }));
      return;
    }

    const envRecord = this.env as unknown as Record<string, string | undefined>;
    const caps = capsFromEnv(envRecord);
    const getPrincipal = () => {
      const p = principalFromProps(this.props);
      if (hasRegistryDb(this.env)) {
        // Reserved OAuth subs are rejected at authenticate; defend in-session too.
        if (p.authMode === "oauth" && isReservedSub(p.sub)) {
          return { ...p, scopes: new Set<string>() };
        }
      }
      return p;
    };

    if (hasRegistryDb(this.env)) {
      const service = registryService(this.env);
      registerOkfTools(this.server, service, getPrincipal);
      registerOkfResources(this.server, service, getPrincipal);
      return;
    }

    // Legacy mode: static OKF_BUNDLE_IDS, eager DO stubs.
    const ids = listEnv(this.env.OKF_BUNDLE_IDS, ["finance"]);
    assertLegacyBundleIds(ids);
    const direct = new Set(listEnv(this.env.OKF_DIRECT_WRITE_BUNDLES));
    const store = new R2BundleStore({ bucket: this.env.BUNDLES, bundleIds: ids });

    const bundles = new Map<string, BundleRuntime>();
    for (const id of ids) {
      const stub = this.env.BUNDLE_INDEX.get(this.env.BUNDLE_INDEX.idFromName(id));
      bundles.set(id, {
        store,
        index: new DurableObjectIndexClient(id, stub),
        directWrite: direct.has(id),
      });
    }

    const service = new KnowledgeService({
      directory: new StaticDirectory(bundles),
      caps,
    });
    registerOkfTools(this.server, service, getPrincipal);
    registerOkfResources(this.server, service, getPrincipal);
  }

  /** Props stored when the session was opened; read by the Worker to bind later requests. */
  async getSessionProps(): Promise<unknown> {
    return this.ctx.storage.get("props");
  }
}

const mcpHandler = KnowledgeMcp.serve("/mcp", { binding: "MCP_OBJECT" });

function authErrorResponse(e: AuthError, auth: AuthConfig, origin: string): Response {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set(
    "WWW-Authenticate",
    e.wwwAuthenticate ??
      buildWwwAuthenticate(
        auth,
        new URL("/.well-known/oauth-protected-resource", origin).toString(),
        { code: e.code, description: e.message },
      ),
  );
  return new Response(JSON.stringify({ error: e.code, message: e.message }), {
    status: e.status,
    headers,
  });
}

/** Session ids the agents SDK uses to name session Durable Objects. */
function mcpSessionObjectName(request: Request, url: URL): string | null {
  const streamable = request.headers.get("mcp-session-id");
  if (streamable) return `streamable-http:${streamable}`;
  const sse = url.searchParams.get("sessionId");
  if (sse) return `sse:${sse}`;
  return null;
}

async function authenticateForEnv(
  request: Request,
  env: Env,
  origin: string,
  auth: AuthConfig,
): Promise<Principal> {
  const principal = await authenticateRequest(request, auth, origin);
  if (hasRegistryDb(env)) {
    // Registry mode requires account principals for most operations; non-account
    // may still read public/shared under flags. Reject reserved OAuth subs.
    if (principal.authMode === "oauth") {
      if (!isAccountPrincipal(principal) || isReservedSub(principal.sub)) {
        throw new AuthError(401, "invalid_token", "invalid account subject");
      }
    }
  }
  return principal;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const auth = authConfigFromEnv(env as unknown as Record<string, string | undefined>);

    if (
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      const resource = new URL("/mcp", url.origin).toString();
      return Response.json(protectedResourceMetadata(resource, auth));
    }

    if (url.pathname === "/health") {
      return Response.json({ ok: true, name: "knowledge-mcp", version: "0.3.0" });
    }

    const misconfig = registryMisconfigured(env);
    if (misconfig) {
      const isMcpEarly =
        url.pathname === "/mcp" ||
        url.pathname.startsWith("/mcp/") ||
        url.pathname === "/admin/reindex" ||
        url.pathname === "/admin/registry/import";
      if (isMcpEarly) {
        return Response.json(
          { error: "registry_misconfigured", message: misconfig },
          { status: 500 },
        );
      }
    }

    if (/^\/bundles(\/|$)/.test(url.pathname) && hasRegistryDb(env) && !misconfig) {
      return handleWeb(request, env, {
        service: () => registryService(env),
        authenticate: (token) =>
          authenticateForEnv(
            new Request(url, { headers: { authorization: `Bearer ${token}` } }),
            env,
            url.origin,
            // A session cookie is always an OAuth token, never the static one.
            { ...auth, authToken: undefined },
          ),
      });
    }

    const isMcp = url.pathname === "/mcp" || url.pathname.startsWith("/mcp/");
    const isReindex = url.pathname === "/admin/reindex" && request.method === "POST";
    const isImport =
      url.pathname === "/admin/registry/import" && request.method === "POST";

    // Match new routes before the plain-text banner fallback.
    if (!isMcp && !isReindex && !isImport) {
      // A 200 here would make clients take this text for OAuth metadata.
      if (url.pathname !== "/") return new Response("Not found", { status: 404 });
      return new Response(
        "knowledge-mcp: OKF v0.3 MCP server. POST /mcp, GET /.well-known/oauth-protected-resource, GET /health",
        { status: 200, headers: { "content-type": "text/plain" } },
      );
    }

    let principal: Principal;
    try {
      principal = await authenticateForEnv(request, env, url.origin, auth);
    } catch (e) {
      if (e instanceof AuthError) return authErrorResponse(e, auth, url.origin);
      throw e;
    }

    if (isImport) {
      if (!hasRegistryDb(env)) {
        return Response.json(
          { error: "registry_required", message: "REGISTRY_DB not bound" },
          { status: 501 },
        );
      }
      if (!principal.scopes.has("okf:admin")) {
        return authErrorResponse(
          new AuthError(403, "insufficient_scope", "insufficient_scope: requires okf:admin"),
          auth,
          url.origin,
        );
      }
      const config = registryConfigFromEnv(
        env as unknown as Record<string, string | undefined>,
      );
      const ids = listEnv(env.OKF_BUNDLE_IDS, ["finance"]);
      const direct = new Set(listEnv(env.OKF_DIRECT_WRITE_BUNDLES));
      const result = await importLegacyBundles(
        env.REGISTRY_DB as unknown as RegistryD1Database,
        {
          bundleIds: ids,
          directWriteBundles: direct,
          config,
          actorSub: principal.sub,
        },
      );
      return Response.json(result);
    }

    if (isReindex) {
      if (hasRegistryDb(env)) {
        const bundleArg = url.searchParams.get("bundle") ?? "";
        try {
          const config = registryConfigFromEnv(
            env as unknown as Record<string, string | undefined>,
          );
          const store = new R2BundleStore({ bucket: env.BUNDLES });
          const directory = new RegistryDirectory({
            db: env.REGISTRY_DB as unknown as RegistryD1Database,
            store,
            config,
            indexFactory: (bundleId, generation) => {
              const stub = env.BUNDLE_INDEX.get(
                env.BUNDLE_INDEX.idFromName(bundleId),
              );
              return new DurableObjectIndexClient(bundleId, stub, generation);
            },
          });
          const rt = await directory.resolve(principal, bundleArg, "reindex");
          const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(rt.id));
          return Response.json(await stub.reindex(rt.id, rt.generation));
        } catch (e) {
          if (e instanceof AuthError) {
            return authErrorResponse(e, auth, url.origin);
          }
          if (e instanceof Error && e.message.startsWith("unknown bundle:")) {
            return Response.json({ error: "unknown_bundle" }, { status: 404 });
          }
          throw e;
        }
      }

      const bundle = url.searchParams.get("bundle") ?? "";
      if (!listEnv(env.OKF_BUNDLE_IDS, ["finance"]).includes(bundle)) {
        return Response.json({ error: "unknown_bundle", bundle }, { status: 404 });
      }
      try {
        authorize(principal, bundle, "write");
      } catch (e) {
        if (e instanceof AuthError) return authErrorResponse(e, auth, url.origin);
        throw e;
      }
      const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(bundle));
      return Response.json(await stub.reindex(bundle));
    }

    const sessionName = mcpSessionObjectName(request, url);
    if (sessionName) {
      const session = env.MCP_OBJECT.get(env.MCP_OBJECT.idFromName(sessionName));
      const stored = await session.getSessionProps();
      if (stored != null && !sessionAllows(stored, principal)) {
        return authErrorResponse(
          new AuthError(403, "insufficient_scope", "session belongs to a different principal"),
          auth,
          url.origin,
        );
      }
    }

    // The agents SDK stores ctx.props as the session's props when the session is initialized.
    (ctx as ExecutionContext & { props?: SessionProps }).props = principalToProps(principal);
    return mcpHandler.fetch(request, env, ctx);
  },

  async queue(batch: MessageBatch<DirtyPathMessage>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const { bundleId, path, generation } = msg.body;

      if (hasRegistryDb(env)) {
        try {
          guardBundleId(bundleId);
        } catch {
          msg.ack();
          continue;
        }
        const row = await getBundleRow(
          env.REGISTRY_DB as unknown as RegistryD1Database,
          bundleId,
        );
        if (!row || row.status !== "active") {
          msg.ack();
          continue;
        }
        if (generation != null && generation !== row.generation) {
          msg.ack();
          continue;
        }
        try {
          guardBundlePath(path);
        } catch {
          msg.ack();
          continue;
        }
        const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(row.id));
        await stub.applyDirtyPath(row.id, path, row.generation);
        msg.ack();
        continue;
      }

      // Legacy: unchanged.
      const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(bundleId));
      await stub.applyDirtyPath(bundleId, path);
      msg.ack();
    }
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    if (!hasRegistryDb(env)) return;
    await runRegistryPurge(env.REGISTRY_DB as unknown as RegistryD1Database, {
      BUNDLES: env.BUNDLES,
      BUNDLE_INDEX: env.BUNDLE_INDEX,
    });
  },
};
