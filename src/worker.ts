/**
 * Cloudflare Worker entry: MCP over HTTP + OAuth metadata + queue consumer.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import {
  authenticateRequest,
  authConfigFromEnv,
  AuthError,
  buildWwwAuthenticate,
  protectedResourceMetadata,
  type Principal,
} from "./auth/index.js";
import { BundleIndexDO, type DirtyPathMessage } from "./indexing/bundle-index-do.js";
import { R2BundleStore } from "./store/r2.js";
import { createLocalKnowledgeService } from "./mcp/create-service.js";
import { registerOkfResources, registerOkfTools } from "./mcp/tools.js";
import { MemoryBundleStore } from "./store/memory.js";
import { KnowledgeService } from "./mcp/service.js";
import { capsFromEnv } from "./okf/caps.js";

export { BundleIndexDO };

export interface Env {
  BUNDLE_INDEX: DurableObjectNamespace;
  MCP_OBJECT: DurableObjectNamespace;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<DirtyPathMessage>;
  AUTH_TOKEN?: string;
  OKF_ALLOW_WRITES?: string;
  OAUTH_AUDIENCE?: string;
  OAUTH_JWKS_URL?: string;
  OAUTH_UPGRADE_URL?: string;
  OAUTH_ISSUER?: string;
  OKF_BUNDLE_IDS?: string;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
}

type State = { principalSub: string };

/**
 * Per-session MCP Durable Object. Tools call into R2-backed indexes via
 * BundleIndexDO for search-heavy paths; local memory index is warmed for demos.
 */
export class KnowledgeMcp extends McpAgent<Env, State, Record<string, never>> {
  server = new McpServer({ name: "knowledge-mcp", version: "0.3.0" });
  initialState: State = { principalSub: "anonymous" };
  private principal: Principal = {
    sub: "anonymous",
    scopes: new Set(["mcp:okf", "okf:read", "okf:write"]),
    authMode: "anonymous",
  };
  private service: KnowledgeService | null = null;

  async init(): Promise<void> {
    const envRec = this.env as unknown as Record<string, string | undefined>;
    const caps = capsFromEnv(envRec);
    const ids = (this.env.OKF_BUNDLE_IDS ?? "finance")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    // Prefer R2 when bound; fall back to empty memory store for local wrangler without R2 data.
    let store;
    try {
      store = new R2BundleStore({
        bucket: this.env.BUNDLES,
        bundleIds: ids,
      });
    } catch {
      store = new MemoryBundleStore(ids);
    }

    this.service = await createLocalKnowledgeService({
      store,
      bundleIds: ids,
      caps,
      reindex: true,
    });

    const getPrincipal = () => this.principal;
    registerOkfTools(this.server, this.service, getPrincipal);
    registerOkfResources(this.server, this.service, getPrincipal);
  }

  setPrincipal(p: Principal): void {
    this.principal = p;
    this.setState({ principalSub: p.sub });
  }
}

const mcpHandler = KnowledgeMcp.serve("/mcp", { binding: "MCP_OBJECT" });

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const auth = authConfigFromEnv(env as unknown as Record<string, string | undefined>);

    if (url.pathname === "/.well-known/oauth-protected-resource") {
      const resource = new URL("/mcp", url.origin).toString();
      return Response.json(protectedResourceMetadata(resource, auth));
    }

    if (url.pathname === "/health") {
      return Response.json({ ok: true, name: "knowledge-mcp", version: "0.3.0" });
    }

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      try {
        if (auth.authToken || auth.jwksUrl) {
          await authenticateRequest(request, auth, url.origin);
        }
      } catch (e) {
        if (e instanceof AuthError) {
          const headers = new Headers({ "content-type": "application/json" });
          if (e.wwwAuthenticate) {
            headers.set("WWW-Authenticate", e.wwwAuthenticate);
          } else {
            headers.set(
              "WWW-Authenticate",
              buildWwwAuthenticate(
                auth,
                new URL(
                  "/.well-known/oauth-protected-resource",
                  url.origin,
                ).toString(),
                { code: e.code, description: e.message },
              ),
            );
          }
          return new Response(
            JSON.stringify({ error: e.code, message: e.message }),
            { status: e.status, headers },
          );
        }
        throw e;
      }
      return mcpHandler.fetch(request, env, ctx);
    }

    // Trigger reindex for a bundle
    if (url.pathname === "/admin/reindex" && request.method === "POST") {
      const bundle = url.searchParams.get("bundle") ?? "finance";
      const id = env.BUNDLE_INDEX.idFromName(bundle);
      const stub = env.BUNDLE_INDEX.get(id);
      return stub.fetch(
        new Request(`https://do/reindex?bundle=${encodeURIComponent(bundle)}`, {
          method: "POST",
        }),
      );
    }

    return new Response(
      "knowledge-mcp — OKF v0.3 MCP server. POST /mcp · GET /.well-known/oauth-protected-resource · GET /health",
      { status: 200, headers: { "content-type": "text/plain" } },
    );
  },

  async queue(
    batch: MessageBatch<DirtyPathMessage>,
    env: Env,
  ): Promise<void> {
    for (const msg of batch.messages) {
      const body = msg.body;
      const id = env.BUNDLE_INDEX.idFromName(body.bundleId);
      const stub = env.BUNDLE_INDEX.get(id);
      // Queue dirty-path hints are always re-checked via HEAD/GET inside the DO
      await stub.fetch(
        new Request(`https://do/dirty?bundle=${encodeURIComponent(body.bundleId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      msg.ack();
    }
  },
};
