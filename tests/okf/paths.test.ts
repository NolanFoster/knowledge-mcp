import { describe, expect, it } from "vitest";
import {
  guardBundlePath,
  PathGuardError,
  resolveBundleRef,
  fullyPercentDecode,
} from "../../src/okf/paths.js";

describe("path guard", () => {
  it("accepts normal relative paths", () => {
    expect(guardBundlePath("metrics/income-statement.md")).toBe(
      "metrics/income-statement.md",
    );
    expect(guardBundlePath("/computations/revenue.md")).toBe(
      "computations/revenue.md",
    );
  });

  it("rejects null bytes, backslashes, and parent segments", () => {
    expect(() => guardBundlePath("a\0b.md")).toThrow(PathGuardError);
    expect(() => guardBundlePath("a\\b.md")).toThrow(PathGuardError);
    expect(() => guardBundlePath("../secret.md")).toThrow(PathGuardError);
    expect(() => guardBundlePath("foo/../../etc/passwd")).toThrow(PathGuardError);
  });

  it("rejects percent-encoded parent segments and dot-paths", () => {
    expect(() => guardBundlePath("%2e%2e/secret.md")).toThrow(PathGuardError);
    expect(() => guardBundlePath("foo/%2E%2E/bar.md")).toThrow(PathGuardError);
    expect(() => guardBundlePath(".git/config")).toThrow(PathGuardError);
    expect(() => guardBundlePath(".env")).toThrow(PathGuardError);
    expect(() => guardBundlePath("drafts/.hidden.md")).toThrow(PathGuardError);
  });

  it("fully percent-decodes", () => {
    expect(fullyPercentDecode("a%2Fb")).toBe("a/b");
  });
});

describe("resolveBundleRef", () => {
  it("resolves root-absolute and relative links; splits anchors; ignores query", () => {
    expect(resolveBundleRef("/tables/orders.md#schema", "metrics/x.md")).toEqual({
      kind: "internal",
      path: "tables/orders.md",
      anchor: "schema",
    });
    expect(resolveBundleRef("../computations/revenue.md", "metrics/x.md")).toEqual({
      kind: "internal",
      path: "computations/revenue.md",
    });
    expect(resolveBundleRef("./peer.md?x=1", "metrics/x.md")).toEqual({
      kind: "internal",
      path: "metrics/peer.md",
    });
  });

  it("treats schemes and escapes as external", () => {
    expect(resolveBundleRef("https://example.com/a", "x.md").kind).toBe("external");
    expect(resolveBundleRef("okf://using-knowledge/write-an-entry.md", "x.md")).toEqual({
      kind: "external",
      href: "okf://using-knowledge/write-an-entry.md",
    });
    expect(resolveBundleRef("../../../outside.md", "a/b/c.md").kind).toBe(
      "external",
    );
  });
});

