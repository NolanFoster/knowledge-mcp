import { describe, expect, it } from "vitest";
import { extractMarkdownLinks, edgesFromConceptBody } from "../../src/okf/links.js";

describe("markdown links", () => {
  it("extracts standard links and ignores wikilinks", () => {
    const body = `
See [revenue](../computations/revenue.md) and [[not-a-link]] plus [ext](https://example.com).
`;
    const links = extractMarkdownLinks(body);
    expect(links.map((l) => l.href)).toEqual([
      "../computations/revenue.md",
      "https://example.com",
    ]);
    const edges = edgesFromConceptBody("metrics/x.md", body);
    expect(edges.filter((e) => !e.external).map((e) => e.toPath)).toEqual([
      "computations/revenue.md",
    ]);
  });
});
