import { readFile, readdir } from "node:fs/promises";
import { expect, it } from "vitest";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import { SERVER_INSTRUCTIONS } from "../../src/mcp/instructions.js";
import { registerOkfTools } from "../../src/mcp/tools.js";
import { MemoryBundleStore } from "../../src/store/memory.js";

const id = "using-knowledge";
const root = `bundles/${id}`;

it("guide bundle is clean and names only real tools", async () => {
  const files: Record<string, string> = {};
  for (const f of await readdir(root)) files[f] = await readFile(`${root}/${f}`, "utf8");
  const store = new MemoryBundleStore([id]);
  store.seed(id, files);
  const service = await createLocalKnowledgeService({ store, bundleIds: [id] });
  const reader = { sub: "r", scopes: new Set(["okf:read"]), authMode: "oauth" as const };

  const audit = await service.auditBundle(reader, { bundle: id });
  expect(audit.findings).toEqual([]);
  expect(audit.summary.concepts).toBe(Object.keys(files).length - 1);

  const tools = new Set<string>();
  const server = { tool: (name: string) => tools.add(name) };
  registerOkfTools(server as never, service, () => reader);
  const text = Object.values(files).join("\n") + SERVER_INSTRUCTIONS;
  const verbs = [...tools].map((t) => t.split("_")[0]).join("|");
  const named = text.match(new RegExp(`\\b(?:${verbs})_[a-z_]+\\b`, "g")) ?? [];
  expect(named.length).toBeGreaterThan(20);
  expect(named.filter((n) => !tools.has(n))).toEqual([]);

  expect(SERVER_INSTRUCTIONS).toContain("start-here");
  for (const [q, want] of [
    ["how do I share a bundle with someone?", "share-and-roles"],
    ["what does insufficient_scope mean?", "fix-errors"],
    ["how do I publish a draft?", "review-and-publish"],
  ] as const) {
    const r = await service.searchKnowledge(reader, { bundle: id, query: q });
    expect(r.results.slice(0, 3).map((x) => x.id), q).toContain(want);
  }
});
