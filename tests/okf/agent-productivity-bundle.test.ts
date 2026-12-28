import { readFile, readdir } from "node:fs/promises";
import { expect, it } from "vitest";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import { edgesFromConceptBody, edgesFromFrontmatter } from "../../src/okf/links.js";
import { resolveBundleRef } from "../../src/okf/paths.js";
import { MemoryBundleStore } from "../../src/store/memory.js";

const id = "agent-productivity";
const root = `bundles/${id}`;
const crossBundle = "okf://using-knowledge/write-an-entry.md";

it("agent-productivity bundle is clean and treats okf:// cross-bundle links as external", async () => {
  const files: Record<string, string> = {};
  for (const f of await readdir(root)) files[f] = await readFile(`${root}/${f}`, "utf8");
  const keepKnowledge = files["keep-knowledge.md"];
  expect(keepKnowledge).toBeTypeOf("string");
  expect(keepKnowledge).toContain(crossBundle);

  // Scheme URIs (including okf://) are external; audit_bundle only checks internal edges.
  expect(resolveBundleRef(crossBundle, "keep-knowledge.md")).toEqual({
    kind: "external",
    href: crossBundle,
  });
  const bodyEdges = edgesFromConceptBody("keep-knowledge.md", keepKnowledge!);
  expect(bodyEdges.filter((e) => e.toPath === crossBundle).every((e) => e.external)).toBe(
    true,
  );
  expect(keepKnowledge).toMatch(
    /resource:\s*okf:\/\/using-knowledge\/write-an-entry\.md/,
  );
  const fmEdges = edgesFromFrontmatter("keep-knowledge.md", {
    sources: [{ id: "using-knowledge", resource: crossBundle }],
  });
  expect(fmEdges.filter((e) => e.toPath === crossBundle).every((e) => e.external)).toBe(
    true,
  );

  const store = new MemoryBundleStore([id]);
  store.seed(id, files);
  const service = await createLocalKnowledgeService({ store, bundleIds: [id] });
  const reader = { sub: "r", scopes: new Set(["okf:read"]), authMode: "oauth" as const };

  const audit = await service.auditBundle(reader, { bundle: id });
  expect(audit.findings).toEqual([]);
  expect(audit.summary.concepts).toBe(Object.keys(files).length - 1);

  for (const [q, want] of [
    ["eisenhower matrix urgency importance defer drop", "prioritize-work"],
    ["triage inbox email draft replies without sending", "triage-the-inbox"],
    ["meeting brief purpose attendees decisions needed", "prepare-for-a-meeting"],
    ["para method durable knowledge what to save", "keep-knowledge"],
  ] as const) {
    const r = await service.searchKnowledge(reader, { bundle: id, query: q });
    expect(r.results.slice(0, 3).map((x) => x.id), q).toContain(want);
  }
});
