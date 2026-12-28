import { beforeAll, describe, expect, it } from "vitest";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { KnowledgeService } from "../../src/mcp/service.js";
import type { Principal } from "../../src/auth/index.js";
import { MemoryBundleStore } from "../../src/store/memory.js";

const writer: Principal = {
  sub: "w",
  scopes: new Set(["okf:read", "okf:write"]),
  authMode: "oauth",
};

describe("plain-language search", () => {
  let service: KnowledgeService;

  beforeAll(async () => {
    const store = new MemoryBundleStore(["b"]);
    const note = (title: string, body: string) =>
      `---\ntype: Note\ntitle: ${title}\ndescription: d\nsources:\n  - resource: https://example.com\n---\n\n${body}\n`;
    store.seed("b", {
      "index.md": '---\nokf_version: "0.3"\ntitle: B\n---\n',
      "zebra.md": note("Zebra", "Zebra stripes confuse flies."),
      "horse.md": note("Horse", "Horses have no stripes. What is this about?"),
      "old.md": `---\ntype: Note\ntitle: Rota\nstatus: deprecated\nsuperseded_by: /new.md\n---\n\nRota.\n`,
      "new.md": note("Rota", "Rota."),
    });
    service = await createLocalKnowledgeService({ store, bundleIds: ["b"] });
  });

  const search = async (query: string) => {
    const r = await service.searchKnowledge(writer, { bundle: "b", query });
    return { ids: r.results.map((x) => x.id), warnings: r.warnings.join() };
  };

  it("finds entries from a question", async () => {
    const r = await search("how do I find zebra stripes?");
    expect(r.ids[0]).toBe("zebra");
    expect(r.warnings).toContain("no entry matches every word");
  });

  it("accepts punctuation and prefers entries that match every word", async () => {
    expect(await search("zebra-stripes")).toEqual({ ids: ["zebra"], warnings: "" });
    expect((await search("what's a \"zebra")).ids).toEqual(["zebra"]);
  });

  it("does not match on filler words alone when others are present", async () => {
    expect((await search("what is this giraffe about?")).ids).toEqual([]);
  });

  it("keeps FTS5 operators strict", async () => {
    expect((await search("zebra AND giraffe")).ids).toEqual([]);
    expect((await search("stripes NOT zebra")).ids).toEqual(["horse"]);
    expect((await search("?!")).ids).toEqual([]);
  });

  it("lists a replacement once when it also matches", async () => {
    const r = await service.searchKnowledge(writer, {
      bundle: "b",
      query: "rota",
      current_only: true,
    });
    expect(r.results.map((x) => x.id)).toEqual(["new"]);
  });

  it("shows an applied draft in current_only searches", async () => {
    const d = (await service.proposeConcept(writer, {
      bundle: "b",
      path: "okapi.md",
      content: "---\ntype: Note\ntitle: Okapi\ndescription: d\n---\n\nOkapi.\n",
      sources: [{ resource: "https://example.com" }],
    })) as { proposal_id: string };
    await service.applyDraft(writer, {
      bundle: "b",
      proposal_id: d.proposal_id,
      promote_status: "current",
    });
    const r = await service.searchKnowledge(writer, {
      bundle: "b",
      query: "okapi",
      current_only: true,
    });
    expect(r.results.map((x) => x.status)).toEqual(["stable"]);
  });
});
