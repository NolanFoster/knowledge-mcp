import { describe, expect, it } from "vitest";
import {
  parseFrontmatter,
  patchFrontmatterLossless,
  assertWritableFrontmatter,
} from "../../src/okf/frontmatter.js";

const SAMPLE = `---
type: Metric
title: "Revenue"
# keep this comment
description: Important metric
x-custom: preserved
status: stable
---

# Body

Hello world.
`;

describe("frontmatter parse", () => {
  it("detects concepts and preserves body", () => {
    const p = parseFrontmatter(SAMPLE);
    expect(p.isConcept).toBe(true);
    expect(p.type).toBe("Metric");
    expect(p.data?.title).toBe("Revenue");
    expect(p.split.body).toContain("Hello world");
  });

  it("skips files without type", () => {
    const p = parseFrontmatter("# Just a README\n");
    expect(p.isConcept).toBe(false);
    const p2 = parseFrontmatter("---\ntitle: No Type\n---\n\nBody\n");
    expect(p2.isConcept).toBe(false);
  });

  it("flags duplicate keys and anchors/aliases", () => {
    const dup = parseFrontmatter("---\ntype: A\ntype: B\n---\n");
    expect(dup.hasDuplicateKeys).toBe(true);

    const alias = parseFrontmatter("---\ntype: Metric\ntags: &t [a]\nmore: *t\n---\n");
    expect(alias.hasAnchorsOrAliases).toBe(true);
    expect(() => assertWritableFrontmatter(alias)).toThrow(/anchor/i);
  });
});

describe("lossless frontmatter patch", () => {
  it("preserves comments and unknown keys while updating status", () => {
    const next = patchFrontmatterLossless(SAMPLE, { status: "draft" });
    expect(next).toContain("# keep this comment");
    expect(next).toContain("x-custom: preserved");
    expect(next).toMatch(/status:\s*draft/);
    expect(next).toContain("Hello world");
    expect(next).toContain('title: "Revenue"');
  });

  it("round-trips untouched content when patch is empty of collisions", () => {
    const next = patchFrontmatterLossless(SAMPLE, {
      generated: { by: "knowledge-mcp/0.3.0", at: "2026-01-01T00:00:00Z" },
    });
    expect(next).toContain("x-custom: preserved");
    expect(next).toContain("# keep this comment");
    const p = parseFrontmatter(next);
    expect(p.data?.generated).toMatchObject({ by: "knowledge-mcp/0.3.0" });
  });
});
