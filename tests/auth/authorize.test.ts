import { describe, expect, it } from "vitest";
import {
  authorize,
  principalFromTokenMode,
  principalFromProps,
  principalToProps,
  sessionAllows,
  AuthError,
  buildWwwAuthenticate,
  type Principal,
} from "../../src/auth/authorize.js";
import {
  authenticateRequest,
  principalFromJwt,
  protectedResourceMetadata,
} from "../../src/auth/oauth.js";

function principal(scopes: string[], sub = "u1"): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

function expectAuthError(fn: () => unknown, status: number, code: string) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AuthError);
    expect((e as AuthError).status).toBe(status);
    expect((e as AuthError).code).toBe(code);
    return;
  }
  throw new Error("expected AuthError");
}

describe("authorize scopes", () => {
  it("mcp:okf grants read but not write", () => {
    const p = principal(["mcp:okf"]);
    expect(() => authorize(p, "finance", "read")).not.toThrow();
    expect(() => authorize(p, "finance", "audit")).not.toThrow();
    expect(() => authorize(p, "finance", "feedback")).not.toThrow();
    expectAuthError(() => authorize(p, "finance", "write"), 403, "insufficient_scope");
    expectAuthError(() => authorize(p, "finance", "propose"), 403, "insufficient_scope");
  });

  it("okf:read cannot write; okf:write can read and write", () => {
    const reader = principal(["okf:read"]);
    expect(() => authorize(reader, "finance", "read")).not.toThrow();
    expectAuthError(() => authorize(reader, "finance", "write"), 403, "insufficient_scope");
    expectAuthError(() => authorize(reader, "finance", "feedback"), 403, "insufficient_scope");

    const writer = principal(["okf:write"]);
    expect(() => authorize(writer, "finance", "read")).not.toThrow();
    expect(() => authorize(writer, "finance", "write")).not.toThrow();
    expect(() => authorize(writer, "finance", "feedback")).not.toThrow();
  });

  it("okf:feedback allows feedback submission only", () => {
    const p = principal(["okf:feedback"]);
    expect(() => authorize(p, "finance", "feedback")).not.toThrow();
    expectAuthError(() => authorize(p, "finance", "read"), 403, "insufficient_scope");
    expectAuthError(() => authorize(p, "finance", "write"), 403, "insufficient_scope");
  });

  it("a principal with no scopes is denied everything", () => {
    const p = principal([]);
    expectAuthError(() => authorize(p, "finance", "read"), 403, "insufficient_scope");
  });
});

describe("static AUTH_TOKEN principals (review item 3)", () => {
  it("read-only token grants only okf:read, never mcp:okf", () => {
    const ro = principalFromTokenMode({ authToken: "secret", allowWrites: false }, "secret");
    expect([...ro.scopes]).toEqual(["okf:read"]);
    expectAuthError(() => authorize(ro, "finance", "write"), 403, "insufficient_scope");
    expectAuthError(() => authorize(ro, "finance", "propose"), 403, "insufficient_scope");
  });

  it("adds okf:write only when OKF_ALLOW_WRITES is enabled", () => {
    const rw = principalFromTokenMode({ authToken: "secret", allowWrites: true }, "secret");
    expect([...rw.scopes].sort()).toEqual(["okf:read", "okf:write"]);
    expect(() => authorize(rw, "finance", "write")).not.toThrow();
  });

  it("adds okf:feedback when OKF_ALLOW_FEEDBACK is enabled without writes", () => {
    const fb = principalFromTokenMode(
      { authToken: "secret", allowWrites: false, allowFeedback: true },
      "secret",
    );
    expect([...fb.scopes].sort()).toEqual(["okf:feedback", "okf:read"]);
    expect(() => authorize(fb, "finance", "feedback")).not.toThrow();
    expectAuthError(() => authorize(fb, "finance", "write"), 403, "insufficient_scope");
  });

  it("unauthenticated local mode is read-only by default", () => {
    const anon = principalFromTokenMode({}, undefined);
    expect([...anon.scopes]).toEqual(["okf:read"]);
    expectAuthError(() => authorize(anon, "finance", "write"), 403, "insufficient_scope");
    expectAuthError(() => authorize(anon, "finance", "feedback"), 403, "insufficient_scope");
  });

  it("rejects a wrong or missing token with 401", () => {
    expectAuthError(() => principalFromTokenMode({ authToken: "secret" }, "wrong"), 401, "invalid_token");
    expectAuthError(() => principalFromTokenMode({ authToken: "secret" }, undefined), 401, "invalid_token");
  });
});

describe("OAuth-only deployments (review item 1)", () => {
  const config = {
    jwksUrl: "https://auth.example.com/.well-known/jwks.json",
    oauthAudience: ["https://mcp.example.com/mcp"],
  };

  it("rejects a request without Authorization with 401 and WWW-Authenticate", async () => {
    const request = new Request("https://mcp.example.com/mcp", { method: "POST" });
    const err = await authenticateRequest(request, config, "https://mcp.example.com").catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AuthError);
    expect((err as AuthError).status).toBe(401);
    expect((err as AuthError).code).toBe("invalid_token");
    expect((err as AuthError).wwwAuthenticate).toContain(
      'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"',
    );
  });

  it("rejects a non-Bearer Authorization header the same way", async () => {
    const request = new Request("https://mcp.example.com/mcp", {
      method: "POST",
      headers: { authorization: "Basic Zm9vOmJhcg==" },
    });
    await expect(
      authenticateRequest(request, config, "https://mcp.example.com"),
    ).rejects.toMatchObject({ status: 401 });
  });
});

describe("session props carry the principal (review item 2)", () => {
  it("round-trips a principal through serializable props", () => {
    const p = principal(["okf:read"], "alice");
    const restored = principalFromProps(principalToProps(p));
    expect(restored.sub).toBe("alice");
    expect([...restored.scopes]).toEqual(["okf:read"]);
    expectAuthError(() => authorize(restored, "finance", "write"), 403, "insufficient_scope");
  });

  it("missing or malformed props fail closed", () => {
    for (const props of [undefined, null, {}, { scopes: "okf:write" }]) {
      const p = principalFromProps(props);
      expect(p.scopes.size).toBe(0);
      expectAuthError(() => authorize(p, "finance", "read"), 403, "insufficient_scope");
    }
  });

  it("a session can only be reused by its opener with at least its scopes", () => {
    const stored = principalToProps(principal(["okf:read", "okf:write"], "alice"));
    expect(sessionAllows(stored, principal(["okf:read", "okf:write"], "alice"))).toBe(true);
    expect(sessionAllows(stored, principal(["okf:read"], "alice"))).toBe(false);
    expect(sessionAllows(stored, principal(["okf:read", "okf:write"], "bob"))).toBe(false);
  });
});

describe("WWW-Authenticate and metadata", () => {
  it("builds WWW-Authenticate with upgrade URL", () => {
    const header = buildWwwAuthenticate(
      { oauthUpgradeUrl: "https://example.com/upgrade" },
      "https://example.com/.well-known/oauth-protected-resource",
      { code: "insufficient_scope", description: "need okf:write" },
    );
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain("upgrade=https://example.com/upgrade");
  });

  it("maps JWT scopes and resource metadata", () => {
    const p = principalFromJwt({ sub: "u1", scope: "okf:read okf:write" });
    expect(p.scopes.has("okf:write")).toBe(true);
    const meta = protectedResourceMetadata("https://example.com/mcp", {
      oauthIssuer: "https://auth.example.com",
    });
    expect(meta.scopes_supported).toContain("mcp:okf");
    expect(meta.scopes_supported).toContain("okf:feedback");
  });
});
