import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import { BundleIndexCore, SerialQueue } from "../../src/indexing/core.js";
import {
  DurableObjectIndexClient,
  type BundleIndexRpc,
} from "../../src/indexing/do-client.js";
import { KnowledgeService } from "../../src/mcp/service.js";
import { PreconditionFailedError } from "../../src/store/types.js";
import type { Principal } from "../../src/auth/index.js";

const writer: Principal = {
  sub: "w",
  scopes: new Set(["okf:read", "okf:write"]),
  authMode: "token",
};

const note = (title: string) =>
  `---\ntype: Note\ntitle: ${title}\nsources: [{resource: https://example.com}]\n---\n\nBody ${title}\n`;

function seededCore() {
  const store = new MemoryBundleStore(["b"]);
  store.seed("b", { "notes/log.md": "# Directory Update Log\n" });
  const core = new BundleIndexCore({ bundleId: "b", store, db: new NodeSqlDb() });
  return { store, core };
}

describe("SerialQueue", () => {
  it("runs tasks one at a time in order and keeps going after a failure", async () => {
    const queue = new SerialQueue();
    const events: string[] = [];
    const task = (name: string, fail = false) => async () => {
      events.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, 5));
      events.push(`end ${name}`);
      if (fail) throw new Error(name);
      return name;
    };
    const results = await Promise.allSettled([
      queue.run(task("a")),
      queue.run(task("b", true)),
      queue.run(task("c")),
    ]);
    expect(events).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });
});

describe("per-bundle write queue (Worker issue 3)", () => {
  it("concurrent writes to one directory keep every log.md entry", async () => {
    const { store, core } = seededCore();
    await core.reindexAll();
    await Promise.all(
      ["a", "b", "c", "d"].map((n) =>
        core.writeThrough({
          path: `notes/${n}.md`,
          content: note(n),
          ifMatch: null,
          logKind: "Creation",
        }),
      ),
    );
    const log = (await store.getFile("b", "notes/log.md"))!.text!;
    for (const n of ["a", "b", "c", "d"]) expect(log).toContain(`notes/${n}.md`);
    expect((await core.listConcepts()).length).toBe(4);
  });

  it("a second write with a stale ifMatch fails instead of overwriting", async () => {
    const { store, core } = seededCore();
    const first = await core.writeThrough({
      path: "notes/a.md",
      content: note("v1"),
      ifMatch: null,
      logKind: "Creation",
    });
    const results = await Promise.allSettled([
      core.writeThrough({ path: "notes/a.md", content: note("v2"), ifMatch: first.etag, logKind: "Update" }),
      core.writeThrough({ path: "notes/a.md", content: note("v3"), ifMatch: first.etag, logKind: "Update" }),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    expect(results[1]!.status).toBe("rejected");
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(PreconditionFailedError);
    expect((await store.getFile("b", "notes/a.md"))!.text).toContain("title: v2");
    expect((await core.getConcept("notes/a"))?.title).toBe("v2");
  });
});

describe("DurableObjectIndexClient (Worker issue 2)", () => {
  /** Stands in for a BundleIndexDO stub: same RPC signatures, backed by a core. */
  function fakeStub(core: BundleIndexCore, calls: string[]): BundleIndexRpc {
    const check = (bundleId: string, method: string) => {
      calls.push(`${method}:${bundleId}`);
      expect(bundleId).toBe(core.bundleId);
    };
    return {
      getSyncState: async (id) => (check(id, "getSyncState"), core.getSyncState()),
      search: async (id, q, o) => (check(id, "search"), core.search(q, o)),
      getConcept: async (id, c) => (check(id, "getConcept"), core.getConcept(c)),
      listEdges: async (id, c) => (check(id, "listEdges"), core.listEdges(c)),
      listConcepts: async (id) => (check(id, "listConcepts"), core.listConcepts()),
      listSummaries: async (id) => (check(id, "listSummaries"), core.listSummaries()),
      listIndexedFiles: async (id) => (check(id, "listIndexedFiles"), core.listIndexedFiles()),
      listInternalEdges: async (id) => (check(id, "listInternalEdges"), core.listInternalEdges()),
      writeThrough: async (id, req) => (check(id, "writeThrough"), core.writeThrough(req)),
    };
  }

  it("serves every tool through RPC, with no in-session index", async () => {
    const { store, core } = seededCore();
    store.seed("b", { "notes/x.md": note("searchable-term") });
    await core.reindexAll();
    const calls: string[] = [];
    const service = new KnowledgeService({
      bundles: new Map([
        ["b", { store, index: new DurableObjectIndexClient("b", fakeStub(core, calls)), directWrite: true }],
      ]),
    });

    const listed = await service.listBundles(writer);
    expect(listed.bundles[0]?.index_status).toBe("ready");
    const hits = await service.searchKnowledge(writer, { bundle: "b", query: "searchable" });
    expect(hits.results.map((r) => r.id)).toContain("notes/x");
    const read = await service.readConcept(writer, { bundle: "b", id: "notes/x" });
    await service.traverseGraph(writer, { bundle: "b", start: "notes/x" });
    await service.auditBundle(writer, { bundle: "b" });
    await service.reviseConcept(writer, {
      bundle: "b",
      id: "notes/x",
      frontmatter_patch: { title: "renamed" },
      sources: [{ resource: "https://example.com" }],
      ifMatch: read.etag ?? undefined,
    });
    expect((await core.getConcept("notes/x"))?.title).toBe("renamed");

    for (const method of [
      "getSyncState",
      "search",
      "getConcept",
      "listEdges",
      "listConcepts",
      "listIndexedFiles",
      "listInternalEdges",
      "writeThrough",
    ]) {
      expect(calls).toContain(`${method}:b`);
    }
  });
});
