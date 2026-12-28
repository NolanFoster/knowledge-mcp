import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AuthError, type Principal } from "../../src/auth/authorize.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";
import { BundleIndexCore } from "../../src/indexing/core.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import { KnowledgeService } from "../../src/mcp/service.js";
import { UNTRUSTED_START } from "../../src/okf/untrusted.js";
import { RegistryDirectory } from "../../src/registry/directory.js";
import { DEFAULT_REGISTRY_CONFIG } from "../../src/registry/types.js";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { handleWeb, type WebEnv } from "../../src/web/routes.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";

const ORIGIN = "https://kb.example.com";
const FULL = "okf:read okf:feedback okf:write";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ann = sha("ann@example.com");
const bob = sha("bob@example.com");
const root = sha("root@example.com");

const baseEnv: WebEnv = {
  OAUTH_ISSUER: "https://auth.example.com",
  OAUTH_JWKS_URL: "https://auth.example.com/jwks",
  OAUTH_AUDIENCE: `${ORIGIN}/mcp`,
  WEB_CLIENT_ID: "kb-web",
  OKF_ADMIN_SUBJECTS: root,
  OKF_SUBJECT_FROM_EMAIL: "sha256",
};

/** Test tokens are "sub|scopes"; "expired" and "blocked" stand for refused ones. */
async function authenticate(token: string): Promise<Principal> {
  if (token === "expired") throw new AuthError(401, "invalid_token", "expired");
  if (token === "blocked") throw new AuthError(403, "access_denied", "no");
  const [sub, scopes] = token.split("|") as [string, string];
  return { sub, scopes: new Set(scopes.split(" ")), authMode: "oauth" };
}

describe("bundles page", () => {
  let service: KnowledgeService;
  let store: MemoryBundleStore;
  let env: WebEnv;
  let issuer: (url: string, init?: RequestInit) => Response;

  beforeEach(() => {
    env = { ...baseEnv };
    store = new MemoryBundleStore([]);
    issuer = () => new Response(null, { status: 500 });
    const db = SqliteD1Database.openMigrated();
    const cache = new Map<string, BundleIndexClient>();
    const directory = new RegistryDirectory({
      db,
      store,
      config: DEFAULT_REGISTRY_CONFIG,
      indexFactory: (id) => {
        if (!cache.has(id)) {
          cache.set(id, new BundleIndexCore({ bundleId: id, store, db: new NodeSqlDb(":memory:") }));
        }
        return cache.get(id)!;
      },
    });
    service = new KnowledgeService({
      directory,
      registryDb: db,
      registryConfig: DEFAULT_REGISTRY_CONFIG,
    });
  });

  const send = (method: string, path: string, cookie = "", body?: unknown, origin = ORIGIN) =>
    handleWeb(
      new Request(ORIGIN + path, {
        method,
        headers: { cookie, ...(method === "GET" ? {} : { origin }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      { service: () => service, authenticate, fetchFn: async (u, init) => issuer(u, init) },
    );
  const as = (sub: string, scopes = FULL) => async (method: string, path: string, body?: unknown) => {
    const res = await send(method, `/bundles/api/bundles${path}`, `__Host-okf_at=${sub}|${scopes}`, body);
    return { status: res.status, data: (await res.json()) as any };
  };
  const newBundle = async (sub: string) =>
    (await as(sub)("POST", "", { title: "Notes", description: "d" })).data.id as string;
  const propose = async (sub: string, bundle: string, path = "a.md") => {
    const r = await service.proposeConcept(await authenticate(`${sub}|${FULL}`), {
      bundle,
      path,
      content: "---\ntype: Note\ntitle: Alpha\ndescription: d\n---\n\nHello <b>world</b>.\n",
      sources: [{ resource: "https://example.com" }],
    });
    return (r as { proposal_id: string }).proposal_id;
  };

  it("serves the page with a strict policy, and only when configured", async () => {
    const res = await send("GET", "/bundles");
    const html = await res.text();
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("unsafe");
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The script must parse; a stray escape in the template would break the page.
    const script = html.slice(html.indexOf("<script"), html.lastIndexOf("</script>"));
    expect(() => new Function(script.slice(script.indexOf(">") + 1))).not.toThrow();

    env.WEB_CLIENT_ID = "";
    expect((await send("GET", "/bundles")).status).toBe(404);
    expect((await send("GET", "/bundles/api/bundles", `__Host-okf_at=${ann}|${FULL}`)).status).toBe(404);
  });

  it("serves its font itself, cacheable for good", async () => {
    const html = await (await send("GET", "/bundles")).text();
    const path = /href="([^"]+\.woff2)"/.exec(html)![1]!;
    const res = await send("GET", path);
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("wOF2");
  });

  it("signs in with PKCE and refuses a callback from another browser", async () => {
    const seen: URLSearchParams[] = [];
    issuer = (url, init) => {
      if (url.includes("/.well-known/")) {
        return Response.json({
          authorization_endpoint: "https://auth.example.com/authorize",
          token_endpoint: "https://auth.example.com/token",
        });
      }
      seen.push(new URLSearchParams(String(init?.body)));
      return Response.json({ access_token: `${ann}|${FULL}`, expires_in: 600, refresh_token: "r1" });
    };
    const login = await send("GET", "/bundles/login");
    const to = new URL(login.headers.get("location")!);
    expect(to.searchParams.get("scope")).toBe(FULL);
    expect(to.searchParams.get("resource")).toBe(`${ORIGIN}/mcp`);
    expect(to.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/bundles/callback`);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const back = `/bundles/callback?code=c&state=${to.searchParams.get("state")}`;

    expect((await send("GET", back)).headers.get("location")).toBe("/bundles?error=expired");
    expect(seen).toHaveLength(0);

    const done = await send("GET", back, cookie);
    expect(done.headers.get("location")).toBe("/bundles");
    const verifier = seen[0]!.get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(
      to.searchParams.get("code_challenge"),
    );
    for (const c of done.headers.getSetCookie()) expect(c).toMatch(/HttpOnly; Secure/);
  });

  it("renews an expired token, and reports signed-out and blocked accounts", async () => {
    const list = "/bundles/api/bundles";
    expect((await send("GET", list)).status).toBe(401);
    const blocked = await send("GET", list, "__Host-okf_at=blocked");
    expect([blocked.status, await blocked.json()]).toEqual([403, { error: "not_allowed" }]);

    issuer = (url) =>
      url.includes("/.well-known/")
        ? Response.json({ authorization_endpoint: "https://x/a", token_endpoint: "https://x/t" })
        : Response.json({ access_token: `${ann}|${FULL}`, expires_in: 600, refresh_token: "r2" });
    const renewed = await send("GET", list, "__Host-okf_at=expired; __Host-okf_rt=r1");
    expect(renewed.status).toBe(200);
    expect(renewed.headers.getSetCookie().join()).toContain("__Host-okf_rt=r2");
  });

  it("rejects writes from another origin", async () => {
    const res = await send(
      "POST", "/bundles/api/bundles", `__Host-okf_at=${ann}|${FULL}`,
      { title: "x", description: "" }, "https://evil.example.com",
    );
    expect(res.status).toBe(403);
  });

  it("publishes a draft and shows the entry without model markers", async () => {
    const id = await newBundle(ann);
    const draft = await propose(ann, id);
    const shown = await as(ann)("GET", `/${id}/drafts/${draft}`);
    expect(shown.data.files[0].diff).toContain("+Hello <b>world</b>.");
    expect(shown.data.files[0].entry).toMatchObject({ title: "Alpha", type: "Note" });
    expect((await as(ann)("POST", `/${id}/drafts/${draft}`)).status).toBe(200);

    const seen = await as(ann)("GET", `/${id}`);
    expect(seen.data.entries).toMatchObject([{ id: "a", title: "Alpha", status: "stable" }]);
    expect(seen.data.can).toEqual({
      drafts: true, write: true, feedback: true, members: true, manage: true, delete: true,
    });
    const entry = await as(ann)("GET", `/${id}/entry?id=a`);
    expect(entry.data.content.trim()).toBe("Hello <b>world</b>.");
    expect(JSON.stringify([shown.data, entry.data])).not.toContain(UNTRUSTED_START);
    expect((await as(ann)("GET", `/${id}/search?q=what+is+hello%3F`)).data.results).toHaveLength(1);
    expect((await as(ann)("GET", `/${id}/entry?id=nope`)).status).toBe(404);
  });

  it("reports a conflict instead of overwriting a newer entry", async () => {
    const id = await newBundle(ann);
    const [first, second] = [await propose(ann, id), await propose(ann, id)];
    await as(ann)("POST", `/${id}/drafts/${first}`);
    const r = await as(ann)("POST", `/${id}/drafts/${second}`);
    expect([r.status, r.data.error]).toEqual([409, "conflict"]);
  });

  it("shares by email, enforces roles, and removes access", async () => {
    env.OKF_ALLOWED_SUBJECTS = ann;
    const id = await newBundle(ann);
    expect((await as(bob)("GET", `/${id}`)).status).toBe(404);

    const put = (account: string) => as(ann)("PUT", `/${id}/members`, { account, role: "contributor" });
    const shared = await put(" Bob@Example.com ");
    expect(shared.data).toMatchObject({ sub: bob, role: "contributor", canSignIn: false });
    expect((await put("bob")).data.error).toBe("invalid_account");
    expect((await put("ann@example.com")).data.error).toBe("is_owner");

    expect((await as(bob)("GET", `/${id}`)).data.can).toEqual({
      drafts: true, write: false, feedback: false, members: false, manage: false, delete: false,
    });
    const draft = await propose(bob, id);
    for (const [method, path, body] of [
      ["POST", `/drafts/${draft}`, undefined],
      ["PATCH", "", { title: "x", description: "" }],
      ["PUT", "/members", { account: bob, role: "editor" }],
      ["DELETE", "", { confirm: id }],
    ] as const) {
      expect((await as(bob)(method, `/${id}${path}`, body)).status, `${method} ${path}`).toBe(403);
    }

    await as(ann)("DELETE", `/${id}/members/${bob}`);
    expect((await as(bob)("GET", `/${id}`)).status).toBe(404);
  });

  it("does not take an email as an account id when it cannot convert it", async () => {
    env.OKF_SUBJECT_FROM_EMAIL = undefined;
    const id = await newBundle(ann);
    const r = await as(ann)("PUT", `/${id}/members`, { account: "bob@example.com", role: "reader" });
    expect(r.data.error).toBe("email_not_supported");
  });

  it("keeps a read-only sign-in read-only, even for an admin", async () => {
    const id = await newBundle(root);
    const reader = as(root, "okf:read");
    expect((await reader("GET", `/${id}`)).data.can.write).toBe(false);
    expect((await reader("GET", "")).data.account).toMatchObject({ admin: false, canWrite: false });
    expect((await reader("POST", "", { title: "x", description: "" })).status).toBe(403);
  });

  it("lets only listed admins manage the catalog, and never read private bundles", async () => {
    const make = (sub: string) =>
      as(sub)("POST", "", { title: "Docs", description: "", catalogId: "docs" });
    expect((await make(ann)).status).toBe(403);
    expect((await make(root)).status).toBe(201);
    expect((await make(root)).data.error).toBe("bundle_exists");

    expect((await as(ann)("GET", "/docs")).data.can).toMatchObject({ write: false, manage: false });
    expect((await as(root)("GET", "/docs")).data.can).toMatchObject({ write: true, manage: true });
    expect((await as(ann)("PATCH", "/docs", { title: "x", description: "" })).status).toBe(403);
    expect((await as(root)("PATCH", "/docs", { title: "New", description: "" })).status).toBe(200);

    const secret = await newBundle(ann);
    for (const [method, path, body] of [
      ["GET", "", undefined],
      ["GET", "/members", undefined],
      ["PUT", "/members", { account: root, role: "reader" }],
      ["PATCH", "", { title: "x", description: "" }],
      ["DELETE", "", { confirm: secret }],
    ] as const) {
      const r = await as(root)(method, `/${secret}${path}`, body);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect((await as(ann)("GET", `/${secret}/members`)).data.members).toHaveLength(1);
    expect((await as(root)("GET", "")).data.bundles.map((b: { id: string }) => b.id)).toEqual(["docs"]);
  });

  it("lists and resolves feedback for editors only", async () => {
    await as(root)("POST", "", { title: "Docs", description: "", catalogId: "docs" });
    await service.submitFeedback(await authenticate(`${ann}|${FULL}`), {
      bundle: "docs", kind: "stale", summary: "Old", details: "Very",
    });
    const items = (await as(root)("GET", "/docs/feedback")).data.items;
    expect(items).toMatchObject([{ summary: "Old", details: "Very" }]);
    const path = `/docs/feedback/${items[0].id}`;
    expect((await as(ann)("POST", path, { note: "" })).status).toBe(403);
    expect((await as(root)("POST", path, { note: "Fixed" })).status).toBe(200);
    expect((await as(root)("GET", "/docs/feedback")).data.items).toEqual([]);
  });

  it("deletes only with the matching confirmation", async () => {
    const id = await newBundle(ann);
    expect((await as(ann)("DELETE", `/${id}`, { confirm: "x" })).status).toBe(400);
    expect((await as(ann)("DELETE", `/${id}`, { confirm: id })).status).toBe(200);
    expect((await as(ann)("GET", `/${id}`)).status).toBe(404);
  });
});
