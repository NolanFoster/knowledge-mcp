import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { Principal } from "../../src/auth/index.js";

const admin: Principal = {
  sub: "test",
  scopes: new Set(["mcp:okf", "okf:write"]),
  authMode: "token",
};

describe("rejected YAML on writes + audit", () => {
  it("rejects duplicate keys and aliases on propose; reports in audit", async () => {
    const store = new MemoryBundleStore(["b"]);
    store.allowDirectWrite("b");
    store.seed("b", {
      "index.md": "---\nokf_version: \"0.3\"\ntitle: B\n---\n",
      "bad.md": `---
type: Metric
title: One
title: Two
---

Body
`,
      "alias.md": `---
type: Metric
title: X
tags: &t [a]
more: *t
sources:
  - resource: https://example.com
---

Body
`,
      "good.md": `---
type: Metric
title: Good
sources:
  - resource: https://example.com
---

Ok
`,
    });
    const service = await createLocalKnowledgeService({
      store,
      bundleIds: ["b"],
      directWriteBundles: ["b"],
    });

    await expect(
      service.proposeConcept(admin, {
        bundle: "b",
        path: "new.md",
        content: "---\ntype: Metric\ntitle: A\ntitle: B\n---\n\n",
        sources: [{ resource: "https://example.com" }],
        dry_run: true,
      }),
    ).rejects.toThrow(/duplicate/i);

    const audit = await service.auditBundle(admin, {
      bundle: "b",
      checks: ["conformance"],
    });
    expect(
      audit.findings.some(
        (f) => f.check === "conformance" && String(f.message).includes("duplicate"),
      ),
    ).toBe(true);
    expect(
      audit.findings.some(
        (f) =>
          f.check === "conformance" && String(f.message).toLowerCase().includes("anchor"),
      ),
    ).toBe(true);
  });
});
