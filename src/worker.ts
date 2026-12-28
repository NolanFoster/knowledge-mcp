/**
 * Cloudflare Worker entry: MCP over HTTP, OAuth metadata, admin reindex, and
 * the dirty-path queue consumer. Indexes live in one `BundleIndexDO` per bundle.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import {
  authConfigFromEnv,
  authenticateRequest,
  authorize,
  AuthError,
  buildWwwAuthenticate,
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
import { registerOkfResources, registerOkfTools } from "./mcp/tools.js";
import { capsFromEnv } from "./okf/caps.js";

export { BundleIndexDO };

export interface Env {
  BUNDLE_INDEX: DurableObjectNamespace<BundleIndexDO>;
  MCP_OBJECT: DurableObjectNamespace<KnowledgeMcp>;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<DirtyPathMessage>;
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
}

function listEnv(raw: string | undefined, fallback: string[] = []): string[] {
  const items = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

/** Per-session MCP Durable Object. Tools act as the principal stored in the session props. */
export class KnowledgeMcp extends McpAgent<Env, Record<string, never>, SessionProps> {
  server = new McpServer({ name: "knowledge-mcp", version: "0.3.0" });
  initialState = {};

  async init(): Promise<void> {
    const ids = listEnv(this.env.OKF_BUNDLE_IDS, ["finance"]);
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
      bundles,
      caps: capsFromEnv(this.env as unknown as Record<string, string | undefined>),
    });
    const getPrincipal = () => principalFromProps(this.props);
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

    const isMcp = url.pathname === "/mcp" || url.pathname.startsWith("/mcp/");
    const isReindex = url.pathname === "/admin/reindex" && request.method === "POST";
    if (!isMcp && !isReindex) {
      // A 200 here would make clients take this text for OAuth metadata.
      if (url.pathname !== "/") return new Response("Not found", { status: 404 });
      return new Response(
        "knowledge-mcp: OKF v0.3 MCP server. POST /mcp, GET /.well-known/oauth-protected-resource, GET /health",
        { status: 200, headers: { "content-type": "text/plain" } },
      );
    }

    let principal: Principal;
    try {
      principal = await authenticateRequest(request, auth, url.origin);
    } catch (e) {
      if (e instanceof AuthError) return authErrorResponse(e, auth, url.origin);
      throw e;
    }

    if (isReindex) {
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
      const { bundleId, path } = msg.body;
      const stub = env.BUNDLE_INDEX.get(env.BUNDLE_INDEX.idFromName(bundleId));
      await stub.applyDirtyPath(bundleId, path);
      msg.ack();
    }
  },
};
