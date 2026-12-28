/**
 * Runs the real Worker bundle in workerd (via wrangler) against local R2, Durable
 * Objects, and a local JWKS server, so auth, session props, and the DO index are
 * exercised exactly as deployed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { getPlatformProxy, unstable_startWorker } from "wrangler";

const ISSUER = "https://auth.example.com";
const AUDIENCE = "https://mcp.example.com/mcp";
const BUNDLE_DIR = "examples/finance-bundle";

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;

let persist: string;
let jwksServer: Server;
let privateKey: CryptoKey;
let worker: Worker;
let base: URL;

async function walk(dir: string, root = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, root)));
    else out.push(path.relative(root, p).split(path.sep).join("/"));
  }
  return out;
}

async function withR2<T>(fn: (bucket: R2Bucket) => Promise<T>): Promise<T> {
  const proxy = await getPlatformProxy<{ BUNDLES: R2Bucket }>({
    configPath: "wrangler.jsonc",
    // `wrangler dev` keeps local state under <persist>/v3; getPlatformProxy takes that dir directly.
    persist: { path: path.join(persist, "v3") },
  });
  try {
    return await fn(proxy.env.BUNDLES);
  } finally {
    await proxy.dispose();
  }
}

function token(sub: string, scope: string): Promise<string> {
  return new SignJWT({ scope })
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setSubject(sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(privateKey);
}

interface RpcResponse {
  status: number;
  sessionId: string | null;
  body: { id?: number; result?: Record<string, unknown>; error?: unknown } | null;
  headers: Headers;
}

let rpcId = 0;
async function rpc(
  bearer: string | null,
  method: string,
  params: Record<string, unknown> | undefined,
  sessionId?: string | null,
  notification = false,
): Promise<RpcResponse> {
  const id = notification ? undefined : ++rpcId;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const res = await fetch(new URL("/mcp", base), {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", ...(id ? { id } : {}), method, params }),
  });
  const text = notification || res.status >= 400 ? await res.text() : await readUntilId(res, id!);
  let body: RpcResponse["body"] = null;
  if (res.status < 400 && !notification) {
    const line = text
      .split("\n")
      .map((l) => l.replace(/^data:\s*/, ""))
      .find((l) => l.startsWith("{") && l.includes(`"id":${id}`));
    body = line ? JSON.parse(line) : null;
  } else if (text.startsWith("{")) {
    body = JSON.parse(text);
  }
  return { status: res.status, sessionId: res.headers.get("mcp-session-id"), body, headers: res.headers };
}

async function readUntilId(res: Response, id: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (text.includes(`"id":${id}`) && text.endsWith("\n\n")) break;
    if (text.includes(`"id":${id}`) && text.trim().endsWith("}")) break;
  }
  await reader.cancel().catch(() => undefined);
  return text;
}

async function openSession(bearer: string): Promise<string> {
  const init = await rpc(bearer, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "e2e", version: "0" },
  });
  expect(init.status).toBe(200);
  expect(init.sessionId).toBeTruthy();
  await rpc(bearer, "notifications/initialized", undefined, init.sessionId, true);
  return init.sessionId!;
}

async function callTool(bearer: string, sessionId: string, name: string, args: Record<string, unknown>) {
  const res = await rpc(bearer, "tools/call", { name, arguments: args }, sessionId);
  expect(res.status).toBe(200);
  const result = res.body?.result as { content: Array<{ text: string }>; isError?: boolean };
  return { isError: result.isError === true, data: JSON.parse(result.content[0]!.text) };
}

beforeAll(async () => {
  const keys = await generateKeyPair("ES256");
  privateKey = keys.privateKey;
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "test", alg: "ES256", use: "sig" };
  jwksServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((r) => jwksServer.listen(0, "127.0.0.1", r));
  const jwksUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/jwks.json`;

  persist = await mkdtemp(path.join(os.tmpdir(), "okf-worker-"));
  await withR2(async (bucket) => {
    for (const rel of await walk(BUNDLE_DIR)) {
      await bucket.put(`bundles/finance/${rel}`, await readFile(path.join(BUNDLE_DIR, rel)));
    }
  });

  const plain = (value: string) => ({ type: "plain_text" as const, value });
  worker = await unstable_startWorker({
    config: "wrangler.jsonc",
    bindings: {
      OAUTH_JWKS_URL: plain(jwksUrl),
      OAUTH_ISSUER: plain(ISSUER),
      OAUTH_AUDIENCE: plain(AUDIENCE),
      OKF_ALLOWED_SUBJECTS: plain("alice, bob,ops"),
      OKF_BUNDLE_IDS: plain("finance"),
      OKF_DIRECT_WRITE_BUNDLES: plain("finance"),
    },
    dev: { persist, server: { port: 0 }, inspector: false, logLevel: "warn" },
  });
  await worker.ready;
  base = await worker.url;
}, 120_000);

afterAll(async () => {
  await worker?.dispose();
  await new Promise((r) => jwksServer?.close(r));
  if (persist) await rm(persist, { recursive: true, force: true });
});

describe("Worker auth (review items 1 and 7)", () => {
  it("OAuth-only: /mcp without Authorization is 401 with resource metadata", async () => {
    const res = await rpc(null, "initialize", {});
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      "/.well-known/oauth-protected-resource",
    );
  });

  it("subjects outside OKF_ALLOWED_SUBJECTS are 403 on every route", async () => {
    const stranger = await token("mallory", "okf:read okf:write");
    expect((await rpc(stranger, "initialize", {})).status).toBe(403);
    const reindex = await fetch(new URL("/admin/reindex?bundle=finance", base), {
      method: "POST",
      headers: { authorization: `Bearer ${stranger}` },
    });
    expect(reindex.status).toBe(403);
    expect(await reindex.json()).toMatchObject({ error: "access_denied" });
  });

  it("serves metadata at both well-known paths and 404s unknown ones", async () => {
    for (const suffix of ["", "/mcp"]) {
      const res = await fetch(
        new URL(`/.well-known/oauth-protected-resource${suffix}`, base),
      );
      expect(await res.json()).toMatchObject({ authorization_servers: [ISSUER] });
    }
    const other = await fetch(new URL("/.well-known/oauth-authorization-server", base));
    expect(other.status).toBe(404);
  });

  it("POST /admin/reindex requires a token with okf:write", async () => {
    const url = new URL("/admin/reindex?bundle=finance", base);
    const anon = await fetch(url, { method: "POST" });
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toContain("Bearer");

    const reader = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await token("alice", "mcp:okf okf:read")}` },
    });
    expect(reader.status).toBe(403);
    expect(reader.headers.get("www-authenticate")).toContain("insufficient_scope");

    const writer = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${await token("ops", "okf:write")}` },
    });
    expect(writer.status).toBe(200);
    const body = (await writer.json()) as { state: { indexedFiles: number } };
    expect(body.state.indexedFiles).toBeGreaterThan(0);
  });

  it("unknown bundles are 404 even for writers", async () => {
    const res = await fetch(new URL("/admin/reindex?bundle=nope", base), {
      method: "POST",
      headers: { authorization: `Bearer ${await token("ops", "okf:write")}` },
    });
    expect(res.status).toBe(404);
  });
});

describe("Worker MCP sessions (review item 2, Worker issues 1-3)", () => {
  it("serves search from the BundleIndexDO", async () => {
    const reader = await token("alice", "okf:read");
    const session = await openSession(reader);
    const listed = await callTool(reader, session, "list_bundles", {});
    expect(listed.data.bundles[0]).toMatchObject({ id: "finance" });
    const hits = await callTool(reader, session, "search_knowledge", {
      bundle: "finance",
      query: "revenue",
    });
    expect(hits.isError).toBe(false);
    expect(hits.data.results.map((r: { id: string }) => r.id)).toContain("computations/revenue");
  });

  it("tools run as the authenticated principal: a read-only session cannot write", async () => {
    const reader = await token("alice", "mcp:okf okf:read");
    const session = await openSession(reader);
    const res = await callTool(reader, session, "propose_concept", {
      bundle: "finance",
      path: "notes/blocked.md",
      content: "---\ntype: Note\n---\n\nBlocked\n",
      sources: [{ resource: "https://example.com" }],
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.data)).toContain("insufficient_scope");
    expect(await withR2((b) => b.head("bundles/finance/notes/blocked.md"))).toBeNull();
  });

  it("a session cannot be reused by another user or with fewer scopes", async () => {
    const alice = await token("alice", "okf:read okf:write");
    const session = await openSession(alice);

    const bob = await rpc(await token("bob", "okf:read okf:write"), "tools/list", {}, session);
    expect(bob.status).toBe(403);

    const downgraded = await rpc(await token("alice", "okf:read"), "tools/list", {}, session);
    expect(downgraded.status).toBe(403);

    const same = await rpc(alice, "tools/list", {}, session);
    expect(same.status).toBe(200);
  });

  it("direct writes go through the DO queue: R2, log.md, and index all update", async () => {
    const writer = await token("ops", "okf:read okf:write");
    const session = await openSession(writer);
    const read = await callTool(writer, session, "read_concept", {
      bundle: "finance",
      id: "computations/revenue",
    });
    expect(read.isError).toBe(false);

    const revised = await callTool(writer, session, "revise_concept", {
      bundle: "finance",
      id: "computations/revenue",
      frontmatter_patch: { title: "Revenue (e2e revised)" },
      sources: [{ resource: "https://example.com/e2e" }],
      ifMatch: read.data.etag,
      direct: true,
    });
    expect(revised.isError).toBe(false);

    const stale = await callTool(writer, session, "revise_concept", {
      bundle: "finance",
      id: "computations/revenue",
      frontmatter_patch: { title: "lost update" },
      sources: [{ resource: "https://example.com/e2e" }],
      ifMatch: read.data.etag,
      direct: true,
    });
    expect(stale.isError).toBe(true);

    const hits = await callTool(writer, session, "search_knowledge", {
      bundle: "finance",
      query: "e2e revised",
    });
    expect(hits.data.results.map((r: { id: string }) => r.id)).toContain("computations/revenue");

    const { concept, log } = await withR2(async (b) => {
      const c = await b.get("bundles/finance/computations/revenue.md");
      const l = await b.get("bundles/finance/computations/log.md");
      return { concept: await c!.text(), log: await l!.text() };
    });
    expect(concept).toContain("Revenue (e2e revised)");
    expect(concept).not.toContain("lost update");
    expect(log).toContain("computations/revenue.md");
  });
});
