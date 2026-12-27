import { describe, expect, it } from "vitest";
import {
  upsertGeneratedListing,
  GENERATED_START,
  GENERATED_END,
} from "../../src/okf/index-markers.js";

describe("index generated markers", () => {
  it("preserves human prose and only rewrites generated block", () => {
    const src = `# Title\n\nHuman prose stays.\n\n${GENERATED_START}\nold\n${GENERATED_END}\n`;
    const next = upsertGeneratedListing(src, "* [A](a.md)");
    expect(next).toContain("Human prose stays.");
    expect(next).toContain("* [A](a.md)");
    expect(next).not.toContain("old");
  });
});
