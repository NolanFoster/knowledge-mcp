import { describe, expect, it, beforeEach } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { KnowledgeService } from "../../src/mcp/service.js";
import { UNTRUSTED_START } from "../../src/okf/untrusted.js";
import type { Principal } from "../../src/auth/index.js";
import { FEEDBACK_BOUNDS } from "../../src/store/types.js";
import { PreconditionFailedError } from "../../src/store/types.js";

const admin: Principal = {
  sub: "admin",
  scopes: new Set(["mcp:okf", "okf:read", "okf:write"]),
  authMode: "token",
};

const reader: Principal = {
  sub: "reader",
  scopes: new Set(["okf:read"]),
  authMode: "oauth",
};

const feedbackOnly: Principal = {
  sub: "fb-user",
  scopes: new Set(["okf:read", "okf:feedback"]),
  authMode: "oauth",
};

const mcpOkf: Principal = {
  sub: "mcp-user",
  scopes: new Set(["mcp:okf"]),
  authMode: "oauth",
};

const concept = `---
type: Note
title: Draft Note
description: A staged concept
sources:
  - resource: https://example.com/src
status: draft
---

Hello draft
`;

async function build(opts?: {
  directWrite?: boolean;
}): Promise<{ service: KnowledgeService; store: MemoryBundleStore }> {
  const store = new MemoryBundleStore(["finance"]);
  if (opts?.directWrite) store.allowDirectWrite("finance");
  store.seed("finance", {
    "index.md": `---
okf_version: "0.3"
title: Finance
---
`,
    "log.md": "# Directory Update Log\n",
    "notes/live.md": `---
type: Note
title: Live
description: Live concept
sources:
  - resource: https://example.com/live
status: current
---

Live body
`,
  });
  const service = await createLocalKnowledgeService({
    store,
    bundleIds: ["finance"],
    directWriteBundles: opts?.directWrite ? ["finance"] : [],
    nowMs: Date.parse("2026-06-20T12:00:00Z"),
  });
  return { service, store };
}

describe("feedback reporting", () => {
  let service: KnowledgeService;
  let store: MemoryBundleStore;

  beforeEach(async () => {
    ({ service, store } = await build());
  });

  it("submits, lists, and resolves feedback with untrusted wrapping", async () => {
    const submitted = await service.submitFeedback(feedbackOnly, {
      bundle: "finance",
      path: "notes/live.md",
      kind: "stale",
      summary: "Numbers look old",
      details: "Q1 figures may be outdated",
      suggested_sources: [{ resource: "https://example.com/new" }],
    });
    expect(submitted.status).toBe("open");
    expect(submitted.concept_id).toBe("notes/live");
    expect(submitted.path).toBe("notes/live.md");

    const listed = await service.listFeedback(reader, {
      bundle: "finance",
      status: "open",
    });
    expect(listed.total).toBe(1);
    expect(listed.items[0]?.summary).toContain(UNTRUSTED_START);
    expect(listed.items[0]?.details).toContain(UNTRUSTED_START);
    expect(listed.items[0]?.kind).toBe("stale");

    const audit = await service.auditBundle(reader, { bundle: "finance" });
    expect(audit.findings.some((f) => f.check === "feedback")).toBe(true);
    const fbFinding = audit.findings.find((f) => f.check === "feedback");
    expect(fbFinding?.feedback_id).toBe(submitted.id);
    expect(String(fbFinding?.summary)).toContain(UNTRUSTED_START);

    const resolved = await service.resolveFeedback(admin, {
      bundle: "finance",
      feedback_id: submitted.id,
      resolution_note: "Updated from source",
    });
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolved_by).toBe("admin");
    expect(resolved.resolution_note).toContain(UNTRUSTED_START);

    const open = await service.listFeedback(reader, {
      bundle: "finance",
      status: "open",
    });
    expect(open.total).toBe(0);

    const all = await service.listFeedback(reader, {
      bundle: "finance",
      status: "all",
    });
    expect(all.total).toBe(1);
    expect(all.items[0]?.status).toBe("resolved");

    // Feedback lives outside the live bundle file map.
    const liveFiles = await store.listFiles("finance");
    expect(liveFiles.every((p) => !p.includes("_feedback"))).toBe(true);
    expect(await store.getFeedback!("finance", submitted.id)).toMatchObject({
      status: "resolved",
    });
  });

  it("rejects oversized summary/details", async () => {
    const big = "x".repeat(FEEDBACK_BOUNDS.summary + 1);
    await expect(
      service.submitFeedback(feedbackOnly, {
        bundle: "finance",
        kind: "other",
        summary: big,
      }),
    ).rejects.toThrow(/summary exceeds/);
  });

  it("guards path traversal on feedback path", async () => {
    await expect(
      service.submitFeedback(feedbackOnly, {
        bundle: "finance",
        path: "../secret.md",
        kind: "missing",
        summary: "leak",
      }),
    ).rejects.toThrow();
  });

  it("enforces feedback vs write scopes", async () => {
    await expect(
      service.submitFeedback(reader, {
        bundle: "finance",
        kind: "other",
        summary: "nope",
      }),
    ).rejects.toThrow(/insufficient_scope/);

    await expect(
      service.submitFeedback(mcpOkf, {
        bundle: "finance",
        kind: "other",
        summary: "mcp can submit",
      }),
    ).resolves.toMatchObject({ status: "open" });

    const id = (
      await service.submitFeedback(feedbackOnly, {
        bundle: "finance",
        kind: "inaccurate",
        summary: "wrong",
      })
    ).id;

    await expect(
      service.resolveFeedback(feedbackOnly, {
        bundle: "finance",
        feedback_id: id,
      }),
    ).rejects.toThrow(/insufficient_scope/);

    await expect(
      service.resolveFeedback(reader, {
        bundle: "finance",
        feedback_id: id,
      }),
    ).rejects.toThrow(/insufficient_scope/);
  });

  it("filters feedback by concept_id and kind", async () => {
    await service.submitFeedback(admin, {
      bundle: "finance",
      concept_id: "notes/live",
      kind: "stale",
      summary: "a",
    });
    await service.submitFeedback(admin, {
      bundle: "finance",
      concept_id: "notes/other",
      kind: "missing",
      summary: "b",
    });
    const filtered = await service.listFeedback(reader, {
      bundle: "finance",
      concept_id: "notes/live",
      kind: "stale",
      status: "all",
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.summary).toContain("a");
  });

  it("audit_bundle follows feedback next_cursor across pages", async () => {
    const store = new MemoryBundleStore(["finance"]);
    store.seed("finance", {
      "index.md": `---\nokf_version: "0.3"\ntitle: Finance\n---\n`,
      "log.md": "# Directory Update Log\n",
    });
    const paged = await createLocalKnowledgeService({
      store,
      bundleIds: ["finance"],
      nowMs: Date.parse("2026-06-20T12:00:00Z"),
      feedbackAuditPageSize: 2,
    });
    for (let i = 0; i < 5; i++) {
      await paged.submitFeedback(admin, {
        bundle: "finance",
        kind: "other",
        summary: `feedback-${i}`,
      });
    }
    // Store itself paginates: three pages at limit 2 for 5 items.
    const first = await store.listFeedback!("finance", {
      status: "open",
      limit: 2,
    });
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).toBe("2");

    const audit = await paged.auditBundle(reader, {
      bundle: "finance",
      checks: ["feedback"],
      limit: 100,
    });
    const feedbackFindings = audit.findings.filter((f) => f.check === "feedback");
    expect(feedbackFindings).toHaveLength(5);
    expect(audit.total_findings).toBe(5);
    expect(
      feedbackFindings.map((f) => String(f.feedback_id)).sort(),
    ).toEqual(
      (await store.listFeedback!("finance", { status: "all", limit: 100 })).items
        .map((i) => i.id)
        .sort(),
    );
  });
});

describe("draft lifecycle", () => {
  let service: KnowledgeService;
  let store: MemoryBundleStore;

  beforeEach(async () => {
    ({ service, store } = await build({ directWrite: false }));
  });

  it("lists, diffs, applies, and discards drafts", async () => {
    const staged = await service.proposeConcept(admin, {
      bundle: "finance",
      path: "notes/new.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    expect("proposal_id" in staged && staged.proposal_id).toBeTruthy();
    const proposalId = (staged as { proposal_id: string }).proposal_id;

    const listed = await service.listDrafts(reader, { bundle: "finance" });
    expect(listed.drafts?.some((d) => d.proposal_id === proposalId)).toBe(true);

    const detail = await service.listDrafts(reader, {
      bundle: "finance",
      proposal_id: proposalId,
    });
    expect(detail.files?.[0]?.content).toContain(UNTRUSTED_START);
    expect(detail.files?.[0]?.diff).toContain(UNTRUSTED_START);
    expect(detail.files?.[0]?.path).toBe("notes/new.md");

    const applied = await service.applyDraft(admin, {
      bundle: "finance",
      proposal_id: proposalId,
    });
    expect(applied.applied[0]?.path).toBe("notes/new.md");
    expect(applied.applied[0]?.status).toBe("current");

    const live = await store.getFile("finance", "notes/new.md");
    expect(live?.text).toMatch(/status:\s*current/);
    expect(await service.listDrafts(reader, { bundle: "finance" })).toEqual({
      drafts: [],
    });

    const conceptRow = await service.readConcept(admin, {
      bundle: "finance",
      id: "notes/new",
    });
    expect(conceptRow.status).toBe("current");
  });

  it("keeps draft on write-through conflict and cleans up only after success", async () => {
    const revised = await service.reviseConcept(admin, {
      bundle: "finance",
      id: "notes/live",
      frontmatter_patch: { title: "Live v2" },
      sources: [{ resource: "https://example.com/live" }],
    });
    expect("proposal_id" in revised).toBe(true);
    const proposalId = (revised as { proposal_id: string }).proposal_id;

    await expect(
      service.applyDraft(admin, {
        bundle: "finance",
        proposal_id: proposalId,
        ifMatch: '"stale-etag"',
      }),
    ).rejects.toBeInstanceOf(PreconditionFailedError);

    // Draft still present after failed apply.
    const still = await service.listDrafts(reader, {
      bundle: "finance",
      proposal_id: proposalId,
    });
    expect(still.paths).toContain("notes/live.md");

    const live = await store.getFile("finance", "notes/live.md");
    const applied = await service.applyDraft(admin, {
      bundle: "finance",
      proposal_id: proposalId,
      ifMatch: live?.etag,
      promote_status: "current",
    });
    expect(applied.applied).toHaveLength(1);

    await expect(
      service.listDrafts(reader, {
        bundle: "finance",
        proposal_id: proposalId,
      }),
    ).rejects.toThrow(/draft not found/);
  });

  it("detects intervening live edits via staged base ETag and preserves the draft", async () => {
    const before = await store.getFile("finance", "notes/live.md");
    const revised = await service.reviseConcept(admin, {
      bundle: "finance",
      id: "notes/live",
      frontmatter_patch: { title: "From draft" },
      sources: [{ resource: "https://example.com/live" }],
    });
    expect("base_etag" in revised && revised.base_etag).toBe(before?.etag);
    const proposalId = (revised as { proposal_id: string }).proposal_id;

    // Intervening live edit changes the ETag after the draft was staged.
    await store.putFile(
      "finance",
      "notes/live.md",
      new TextEncoder().encode(`---
type: Note
title: Intervening edit
description: Live concept
sources:
  - resource: https://example.com/live
status: current
---

Changed while draft was staged
`),
    );

    await expect(
      service.applyDraft(admin, {
        bundle: "finance",
        proposal_id: proposalId,
      }),
    ).rejects.toBeInstanceOf(PreconditionFailedError);

    const still = await service.listDrafts(reader, {
      bundle: "finance",
      proposal_id: proposalId,
    });
    expect(still.paths).toContain("notes/live.md");
    expect((await store.getFile("finance", "notes/live.md"))?.text).toContain(
      "Intervening edit",
    );
  });

  it("discards a draft without touching the live bundle", async () => {
    const staged = await service.proposeConcept(admin, {
      bundle: "finance",
      path: "notes/temp.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const proposalId = (staged as { proposal_id: string }).proposal_id;
    const before = await store.getFile("finance", "notes/live.md");

    const discarded = await service.discardDraft(admin, {
      bundle: "finance",
      proposal_id: proposalId,
    });
    expect(discarded.deleted).toContain("notes/temp.md");
    expect(await store.getFile("finance", "notes/temp.md")).toBeNull();
    expect((await store.getFile("finance", "notes/live.md"))?.etag).toBe(
      before?.etag,
    );
  });

  it("readers cannot apply or discard drafts", async () => {
    const staged = await service.proposeConcept(admin, {
      bundle: "finance",
      path: "notes/x.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const proposalId = (staged as { proposal_id: string }).proposal_id;

    await expect(
      service.applyDraft(reader, {
        bundle: "finance",
        proposal_id: proposalId,
      }),
    ).rejects.toThrow(/insufficient_scope/);
    await expect(
      service.discardDraft(reader, {
        bundle: "finance",
        proposal_id: proposalId,
      }),
    ).rejects.toThrow(/insufficient_scope/);
  });
});
