import { describe, expect, it } from "vitest";
import {
  authorize,
  principalFromTokenMode,
  AuthError,
  buildWwwAuthenticate,
} from "../../src/auth/authorize.js";
import {
  principalFromJwt,
  protectedResourceMetadata,
} from "../../src/auth/oauth.js";

describe("authorize scopes", () => {
  it("allows mcp:okf for all actions", () => {
    const p = {
      sub: "a",
      scopes: new Set(["mcp:okf"]),
      authMode: "oauth" as const,
    };
    expect(() => authorize(p, "finance", "read")).not.toThrow();
    expect(() => authorize(p, "finance", "write")).not.toThrow();
  });

  it("read scope cannot write", () => {
    const p = {
      sub: "a",
      scopes: new Set(["okf:read"]),
      authMode: "oauth" as const,
    };
    expect(() => authorize(p, "finance", "read")).not.toThrow();
    expect(() => authorize(p, "finance", "write")).toThrow(AuthError);
    try {
      authorize(p, "finance", "write");
    } catch (e) {
      expect((e as AuthError).status).toBe(403);
      expect((e as AuthError).code).toBe("insufficient_scope");
    }
  });

  it("static AUTH_TOKEN is read-only unless OKF_ALLOW_WRITES", () => {
    const ro = principalFromTokenMode(
      { authToken: "secret", allowWrites: false },
      "secret",
    );
    expect(ro.scopes.has("okf:read")).toBe(true);
    expect(ro.scopes.has("okf:write")).toBe(false);

    const rw = principalFromTokenMode(
      { authToken: "secret", allowWrites: true },
      "secret",
    );
    expect(rw.scopes.has("okf:write")).toBe(true);

    expect(() =>
      principalFromTokenMode({ authToken: "secret" }, "wrong"),
    ).toThrow(AuthError);
  });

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
  });
});
