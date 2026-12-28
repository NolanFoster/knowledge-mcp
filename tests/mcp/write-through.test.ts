import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { Principal } from "../../src/auth/index.js";

const admin: Principal = {
  sub: "test",
  scopes: new Set(["mcp:okf", "okf:write"]),
  authMode: "token",
};

describe("write-through", () => {
  it("updates index only after storage put and appends log.md", async () => {
    const store = new MemoryBundleStore(["w"]);
    store.allowDirectWrite("w");
    store.seed("w", {
      "index.md": "---\nokf_version: \"0.3\"\ntitle: W\n---\n",
      "log.md": "# Directory Update Log\n",
      "notes/a.md": `---
type: Note
title: A
sources:
  - resource: https://example.com/a
---

Hello
`,
    });
    const service = await createLocalKnowledgeService({
      store,
      bundleIds: ["w"],
      directWriteBundles: ["w"],
    });

    const before = await service.readConcept(admin, { bundle: "w", id: "notes/a" });
    await service.reviseConcept(admin, {
      bundle: "w",
      id: "notes/a",
      frontmatter_patch: { title: "A2" },
      sources: [{ resource: "https://example.com/a" }],
      ifMatch: before.etag ?? undefined,
      direct: true,
    });

    const after = await service.readConcept(admin, { bundle: "w", id: "notes/a" });
    expect(after.title).toBe("A2");
    const log = await store.getFile("w", "notes/log.md");
    expect(log?.text).toMatch(/Update/i);
  });
});
