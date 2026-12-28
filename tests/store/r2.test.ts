import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { R2BundleStore, bareEtag } from "../../src/store/r2.js";
import { PreconditionFailedError } from "../../src/store/types.js";
import { BundleIndexCore } from "../../src/indexing/core.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";

interface StoredObject {
  body: Uint8Array;
  etag: string;
}

/** In-memory R2Bucket subset that honors `onlyIf.etagMatches` like R2 does. */
class FakeR2Bucket {
  readonly objects = new Map<string, StoredObject>();
  readonly putCalls: Array<{ key: string; onlyIf?: unknown }> = [];
  /** Runs right before a put is applied, to simulate a concurrent writer. */
  beforePut: ((key: string) => void) | null = null;

  private obj(key: string, o: StoredObject) {
    return {
      key,
      size: o.body.byteLength,
      etag: o.etag,
      httpEtag: `"${o.etag}"`,
      uploaded: new Date(),
      arrayBuffer: async () => o.body.slice().buffer,
    };
  }

  async head(key: string) {
    const o = this.objects.get(key);
    return o ? this.obj(key, o) : null;
  }

  async get(key: string) {
    return this.head(key);
  }

  async put(
    key: string,
    value: Uint8Array | string,
    options?: { onlyIf?: { etagMatches?: string } },
  ) {
    this.putCalls.push({ key, onlyIf: options?.onlyIf });
    this.beforePut?.(key);
    const current = this.objects.get(key);
    const expected = options?.onlyIf?.etagMatches;
    if (expected != null && current?.etag !== expected) return null;
    const body =
      typeof value === "string" ? new TextEncoder().encode(value) : value;
    const etag = createHash("md5").update(body).digest("hex");
    const o = { body, etag };
    this.objects.set(key, o);
    return this.obj(key, o);
  }

  async delete(key: string) {
    this.objects.delete(key);
  }

  async list(opts: { prefix?: string }) {
    const objects = [...this.objects.keys()]
      .filter((k) => k.startsWith(opts.prefix ?? ""))
      .map((key) => ({ key }));
    return { objects, truncated: false, delimitedPrefixes: [] };
  }

  seed(key: string, text: string) {
    const body = new TextEncoder().encode(text);
    this.objects.set(key, { body, etag: createHash("md5").update(body).digest("hex") });
  }
}

function makeStore(bucket: FakeR2Bucket) {
  return new R2BundleStore({ bucket: bucket as unknown as R2Bucket, bundleIds: ["finance"] });
}

const enc = (s: string) => new TextEncoder().encode(s);

describe("R2 conditional writes (review item 6)", () => {
  it("strips quotes and weak prefixes for onlyIf", () => {
    expect(bareEtag('"abc"')).toBe("abc");
    expect(bareEtag('W/"abc"')).toBe("abc");
    expect(bareEtag("abc")).toBe("abc");
  });

  it("sends ifMatch to R2 as an atomic onlyIf condition", async () => {
    const bucket = new FakeR2Bucket();
    bucket.seed("bundles/finance/a.md", "v1");
    const store = makeStore(bucket);
    const head = await store.headFile("finance", "a.md");
    await store.putFile("finance", "a.md", enc("v2"), { ifMatch: head!.etag });
    expect(bucket.putCalls.at(-1)?.onlyIf).toEqual({ etagMatches: bareEtag(head!.etag) });
  });

  it("throws PreconditionFailedError when the object changed before the put lands", async () => {
    const bucket = new FakeR2Bucket();
    bucket.seed("bundles/finance/a.md", "v1");
    const store = makeStore(bucket);
    const head = await store.headFile("finance", "a.md");
    bucket.beforePut = (key) => {
      bucket.beforePut = null;
      bucket.seed(key, "concurrent edit");
    };
    await expect(
      store.putFile("finance", "a.md", enc("v2"), { ifMatch: head!.etag }),
    ).rejects.toBeInstanceOf(PreconditionFailedError);
    expect(new TextDecoder().decode(bucket.objects.get("bundles/finance/a.md")!.body)).toBe(
      "concurrent edit",
    );
  });

  it("writeThrough surfaces a lost log.md race as PreconditionFailedError and leaves the index alone", async () => {
    const bucket = new FakeR2Bucket();
    bucket.seed("bundles/finance/notes/log.md", "# Directory Update Log\n");
    const store = makeStore(bucket);
    const core = new BundleIndexCore({ bundleId: "finance", store, db: new NodeSqlDb() });
    await core.reindexAll();

    bucket.beforePut = (key) => {
      if (key.endsWith("log.md")) {
        bucket.beforePut = null;
        bucket.seed(key, "# Directory Update Log\n\n* someone else\n");
      }
    };
    await expect(
      core.writeThrough({
        path: "notes/n.md",
        content: "---\ntype: Note\nsources: [{resource: https://example.com}]\n---\n\nBody\n",
        ifMatch: null,
        logKind: "Creation",
      }),
    ).rejects.toBeInstanceOf(PreconditionFailedError);
    expect(await core.getConcept("notes/n")).toBeNull();
  });
});

describe("R2 feedback and draft prefixes", () => {
  it("stores feedback under _feedback/ and drafts under _drafts/", async () => {
    const bucket = new FakeR2Bucket();
    const store = makeStore(bucket);

    await store.putFeedback!("finance", {
      id: "fb_abc",
      bundle: "finance",
      kind: "missing",
      summary: "need source",
      status: "open",
      submitted_by: "u1",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    expect(bucket.objects.has("_feedback/finance/fb_abc.json")).toBe(true);
    expect(
      (await store.listFeedback!("finance", { status: "open" })).items[0]?.id,
    ).toBe("fb_abc");

    const proposal = await store.openProposal!("finance", {
      createdBy: "alice",
    });
    await proposal.putDraft("notes/a.md", enc("---\ntype: Note\n---\n"), {
      baseEtag: '"live-etag"',
    });
    expect(
      [...bucket.objects.keys()].some((k) =>
        k.startsWith(`_drafts/finance/${proposal.proposalId}/`),
      ),
    ).toBe(true);
    expect(
      bucket.objects.has(
        `_drafts/finance/${proposal.proposalId}/_okf_proposal.json`,
      ),
    ).toBe(true);
    expect(await proposal.getDraftBase("notes/a.md")).toEqual({
      baseEtag: '"live-etag"',
    });
    expect((await proposal.listDrafts()).includes("_okf_base.json")).toBe(false);
    expect(
      (await proposal.listDrafts()).includes("_okf_proposal.json"),
    ).toBe(false);

    const listed = await store.listProposals!("finance");
    expect(listed[0]?.proposalId).toBe(proposal.proposalId);
    expect(listed[0]?.paths).toContain("notes/a.md");
    expect(listed[0]?.paths.includes("_okf_base.json")).toBe(false);
    expect(listed[0]?.paths.includes("_okf_proposal.json")).toBe(false);
    expect(listed[0]?.createdBy).toBe("alice");

    const deleted = await store.deleteProposal!(
      "finance",
      proposal.proposalId,
      "notes/a.md",
    );
    expect(deleted.deleted).toEqual(["notes/a.md"]);
    expect(
      [...bucket.objects.keys()].some((k) =>
        k.startsWith(`_drafts/finance/${proposal.proposalId}/`),
      ),
    ).toBe(false);
  });
});
