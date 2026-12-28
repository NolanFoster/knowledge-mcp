import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { createLocalKnowledgeService } from "../../src/mcp/create-service.js";
import type { Principal } from "../../src/auth/authorize.js";
import { KnowledgeService } from "../../src/mcp/service.js";
import { RegistryDirectory } from "../../src/registry/directory.js";
import { BundleLifecycle } from "../../src/registry/lifecycle.js";
import { DEFAULT_REGISTRY_CONFIG } from "../../src/registry/types.js";
import { SqliteD1Database } from "../helpers/sqlite-d1.js";
import { BundleIndexCore } from "../../src/indexing/core.js";
import { NodeSqlDb } from "../../src/indexing/node-sql-db.js";
import type { BundleIndexClient } from "../../src/indexing/client.js";

function oauth(scopes: string[], sub: string): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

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

async function registryService(bundleId = "docs"): Promise<{
  service: KnowledgeService;
  store: MemoryBundleStore;
  db: SqliteD1Database;
  now: number;
}> {
  const db = SqliteD1Database.openMigrated();
  const store = new MemoryBundleStore([bundleId]);
  store.seed(bundleId, {
    "index.md": '---\nokf_version: "0.3"\ntitle: Docs\n---\n',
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

  const indexCache = new Map<string, BundleIndexClient>();
  const indexFactory = (id: string) => {
    let idx = indexCache.get(id);
    if (!idx) {
      idx = new BundleIndexCore({
        bundleId: id,
        store,
        db: new NodeSqlDb(":memory:"),
        batchSize: 50,
      });
      indexCache.set(id, idx);
    }
    return idx;
  };

  const directory = new RegistryDirectory({
    db,
    store,
    indexFactory,
    config: DEFAULT_REGISTRY_CONFIG,
  });
  const life = new BundleLifecycle(db, directory, store, DEFAULT_REGISTRY_CONFIG);
  const now = Date.parse("2026-06-20T12:00:00Z");
  await life.adminCreateCatalogBundle(oauth(["okf:admin"], "admin"), {
    id: bundleId,
    visibility: "public",
  });

  const service = new KnowledgeService({
    directory,
    registryDb: db,
    registryConfig: DEFAULT_REGISTRY_CONFIG,
    nowMs: now,
  });
  return { service, store, db, now };
}

async function grantMember(
  db: SqliteD1Database,
  bundleId: string,
  sub: string,
  role: "contributor" | "editor" | "owner",
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bundle_members (bundle_id, sub, role, granted_by, created_at)
       VALUES (?, ?, ?, 'admin', ?)`,
    )
    .bind(bundleId, sub, role, now)
    .run();
}

describe("list_drafts visibility (registry)", () => {
  it("contributors see only their own staged drafts", async () => {
    const { service, db, now } = await registryService();
    await grantMember(db, "docs", "alice", "contributor", now);
    await grantMember(db, "docs", "bob", "contributor", now);

    const alice = oauth(["okf:write", "okf:read"], "alice");
    const bob = oauth(["okf:write", "okf:read"], "bob");

    const aliceDraft = await service.proposeConcept(alice, {
      bundle: "docs",
      path: "notes/alice.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const bobDraft = await service.proposeConcept(bob, {
      bundle: "docs",
      path: "notes/bob.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const aliceId = (aliceDraft as { proposal_id: string }).proposal_id;
    const bobId = (bobDraft as { proposal_id: string }).proposal_id;

    const aliceList = await service.listDrafts(alice, { bundle: "docs" });
    expect(aliceList.drafts?.map((d) => d.proposal_id)).toEqual([aliceId]);
    expect(aliceList.drafts?.[0]?.created_by).toBe("alice");

    const bobList = await service.listDrafts(bob, { bundle: "docs" });
    expect(bobList.drafts?.map((d) => d.proposal_id)).toEqual([bobId]);
    expect(bobList.drafts?.[0]?.created_by).toBe("bob");
  });

  it("hides other users' proposal_id details with a uniform not-found", async () => {
    const { service, db, now } = await registryService();
    await grantMember(db, "docs", "alice", "contributor", now);
    await grantMember(db, "docs", "bob", "contributor", now);
    await grantMember(db, "docs", "ed", "editor", now);

    const alice = oauth(["okf:write", "okf:read"], "alice");
    const bob = oauth(["okf:write", "okf:read"], "bob");
    const editor = oauth(["okf:write", "okf:read"], "ed");

    const bobDraft = await service.proposeConcept(bob, {
      bundle: "docs",
      path: "notes/bob.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const editorDraft = await service.proposeConcept(editor, {
      bundle: "docs",
      path: "notes/editor.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const bobId = (bobDraft as { proposal_id: string }).proposal_id;
    const editorId = (editorDraft as { proposal_id: string }).proposal_id;

    await expect(
      service.listDrafts(alice, { bundle: "docs", proposal_id: bobId }),
    ).rejects.toThrow(`draft not found: ${bobId}`);
    await expect(
      service.listDrafts(alice, { bundle: "docs", proposal_id: editorId }),
    ).rejects.toThrow(`draft not found: ${editorId}`);
    await expect(
      service.listDrafts(alice, {
        bundle: "docs",
        proposal_id: "prop_missing_zzz",
      }),
    ).rejects.toThrow("draft not found: prop_missing_zzz");
  });

  it("editors and owners see all drafts including legacy ones without created_by", async () => {
    const { service, store, db, now } = await registryService();
    await grantMember(db, "docs", "alice", "contributor", now);
    await grantMember(db, "docs", "ed", "editor", now);
    await grantMember(db, "docs", "own", "owner", now);

    const alice = oauth(["okf:write", "okf:read"], "alice");
    const editor = oauth(["okf:write", "okf:read"], "ed");
    const owner = oauth(["okf:write", "okf:read"], "own");
    const admin = oauth(["okf:admin", "okf:read"], "admin");

    const aliceDraft = await service.proposeConcept(alice, {
      bundle: "docs",
      path: "notes/alice.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const aliceId = (aliceDraft as { proposal_id: string }).proposal_id;

    // Legacy proposal lacking created_by metadata.
    const legacy = await store.openProposal!("docs");
    await legacy.putDraft(
      "notes/legacy.md",
      new TextEncoder().encode(concept),
    );

    for (const principal of [editor, owner, admin]) {
      const listed = await service.listDrafts(principal, { bundle: "docs" });
      const ids = listed.drafts?.map((d) => d.proposal_id).sort();
      expect(ids).toEqual([aliceId, legacy.proposalId].sort());
      const detail = await service.listDrafts(principal, {
        bundle: "docs",
        proposal_id: legacy.proposalId,
      });
      expect(detail.paths).toContain("notes/legacy.md");
      expect(detail.created_by).toBeNull();
    }

    const aliceList = await service.listDrafts(alice, { bundle: "docs" });
    expect(aliceList.drafts?.map((d) => d.proposal_id)).toEqual([aliceId]);
    await expect(
      service.listDrafts(alice, {
        bundle: "docs",
        proposal_id: legacy.proposalId,
      }),
    ).rejects.toThrow(`draft not found: ${legacy.proposalId}`);
  });

  it("per-bundle :propose scope is own-only; :write sees all", async () => {
    const { service, db, now } = await registryService();
    await grantMember(db, "docs", "alice", "contributor", now);

    const alice = oauth(["okf:write", "okf:read"], "alice");
    const proposeOnly = oauth(
      ["okf:read", "okf:bundle:docs:propose"],
      "carol",
    );
    const writeScope = oauth(["okf:read", "okf:bundle:docs:write"], "dave");

    const aliceDraft = await service.proposeConcept(alice, {
      bundle: "docs",
      path: "notes/alice.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const carolDraft = await service.proposeConcept(proposeOnly, {
      bundle: "docs",
      path: "notes/carol.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const aliceId = (aliceDraft as { proposal_id: string }).proposal_id;
    const carolId = (carolDraft as { proposal_id: string }).proposal_id;

    const carolList = await service.listDrafts(proposeOnly, { bundle: "docs" });
    expect(carolList.drafts?.map((d) => d.proposal_id)).toEqual([carolId]);

    const daveList = await service.listDrafts(writeScope, { bundle: "docs" });
    expect(daveList.drafts?.map((d) => d.proposal_id).sort()).toEqual(
      [aliceId, carolId].sort(),
    );
  });
});

describe("list_drafts legacy mode unchanged", () => {
  it("does not filter drafts by creator in legacy mode", async () => {
    const store = new MemoryBundleStore(["finance"]);
    store.seed("finance", {
      "index.md": '---\nokf_version: "0.3"\ntitle: Finance\n---\n',
      "log.md": "# Directory Update Log\n",
    });
    const service = await createLocalKnowledgeService({
      store,
      bundleIds: ["finance"],
      nowMs: Date.parse("2026-06-20T12:00:00Z"),
    });

    const writer: Principal = {
      sub: "admin",
      scopes: new Set(["okf:write", "okf:read"]),
      authMode: "token",
    };
    const reader: Principal = {
      sub: "gateway",
      scopes: new Set(["okf:read"]),
      authMode: "token",
    };

    const staged = await service.proposeConcept(writer, {
      bundle: "finance",
      path: "notes/new.md",
      content: concept,
      sources: [{ resource: "https://example.com/src" }],
    });
    const proposalId = (staged as { proposal_id: string }).proposal_id;

    const listed = await service.listDrafts(reader, { bundle: "finance" });
    expect(listed.drafts?.map((d) => d.proposal_id)).toEqual([proposalId]);
    expect(listed.drafts?.[0]?.created_by).toBe("admin");
  });
});
