import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authConfigFromEnv, authenticateRequest } from "../../src/auth/oauth.js";
import { beginLogin } from "../../src/web/session.js";

const ISSUER = "https://auth.example.com";
const A = "https://a.example.com/mcp";
const B = "https://b.example.com/mcp";

describe("several addresses", () => {
  let server: Server;
  let jwksUrl: string;
  let key: CryptoKey;

  beforeAll(async () => {
    const pair = await generateKeyPair("ES256");
    key = pair.privateKey as CryptoKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k", alg: "ES256" };
    server = createServer((_, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    jwksUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/jwks`;
  });
  afterAll(() => server.close());

  async function accepted(audience: string, aud?: string): Promise<boolean> {
    let jwt = new SignJWT({ scope: "okf:read" })
      .setProtectedHeader({ alg: "ES256", kid: "k" })
      .setSubject("ann")
      .setIssuer(ISSUER)
      .setExpirationTime("5m");
    if (aud) jwt = jwt.setAudience(aud);
    const config = authConfigFromEnv({
      OAUTH_ISSUER: ISSUER,
      OAUTH_JWKS_URL: jwksUrl,
      OAUTH_AUDIENCE: audience,
    });
    const request = new Request(A, {
      headers: { authorization: `Bearer ${await jwt.sign(key)}` },
    });
    return authenticateRequest(request, config, A).then(
      (p) => p.sub === "ann",
      () => false,
    );
  }

  it("accepts tokens for any listed address and nothing else", async () => {
    expect(await accepted(A, A)).toBe(true);
    expect(await accepted(A, B)).toBe(false);
    expect(await accepted(`${A}, ${B}`, A)).toBe(true);
    expect(await accepted(`${A}, ${B}`, B)).toBe(true);
    expect(await accepted(`${A}, ${B}`, "https://c.example.com/mcp")).toBe(false);
    expect(await accepted(`${A}, ${B}`)).toBe(false);
    expect(await accepted(",", A)).toBe(false);
    expect(await accepted("  ", A)).toBe(false);
    expect(await accepted("  ")).toBe(false);
  });

  it("signs in to the web page for the address in use", async () => {
    const resource = async (page: string) => {
      const { location } = await beginLogin(
        new URL(page),
        { OAUTH_ISSUER: ISSUER, OAUTH_AUDIENCE: `${A},${B}`, WEB_CLIENT_ID: "web" },
        async () =>
          Response.json({
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
          }),
      );
      return new URL(location).searchParams.get("resource");
    };
    expect(await resource("https://b.example.com/bundles/login")).toBe(B);
    expect(await resource("https://other.example.com/bundles/login")).toBe(A);
  });
});
