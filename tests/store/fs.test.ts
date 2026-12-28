import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, symlink, writeFile, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FsBundleStore } from "../../src/store/fs.js";
import { MemoryBundleStore } from "../../src/store/memory.js";
import { PathGuardError } from "../../src/okf/paths.js";

describe("FsBundleStore symlink escape", () => {
  let root: string;
  let bundle: string;
  let outside: string;
  let store: FsBundleStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "okf-fs-"));
    outside = await mkdtemp(path.join(os.tmpdir(), "okf-out-"));
    bundle = path.join(root, "finance");
    await writeFile(path.join(outside, "secret.md"), "secret");
    await mkdir(bundle, { recursive: true });
    await writeFile(path.join(bundle, "ok.md"), "---\ntype: Note\n---\n");
    store = new FsBundleStore({ bundles: { finance: bundle } });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("rejects symlinked files that point outside the bundle root", async () => {
    await symlink(path.join(outside, "secret.md"), path.join(bundle, "leak.md"));
    await expect(store.getFile("finance", "leak.md")).rejects.toBeInstanceOf(PathGuardError);
  });

  it("refuses to create a file under a symlinked directory that escapes (review item 4)", async () => {
    await symlink(outside, path.join(bundle, "link"));
    await expect(
      store.putFile("finance", "link/new.md", new TextEncoder().encode("x")),
    ).rejects.toBeInstanceOf(PathGuardError);
    await expect(
      store.putFile("finance", "link/nested/deeper.md", new TextEncoder().encode("x")),
    ).rejects.toBeInstanceOf(PathGuardError);
    expect(existsSync(path.join(outside, "new.md"))).toBe(false);
    expect(existsSync(path.join(outside, "nested"))).toBe(false);
    expect((await readdir(outside)).sort()).toEqual(["secret.md"]);
  });

  it("refuses writes through a dangling symlink", async () => {
    await symlink(path.join(outside, "missing-dir"), path.join(bundle, "dangling"));
    await expect(
      store.putFile("finance", "dangling/new.md", new TextEncoder().encode("x")),
    ).rejects.toBeInstanceOf(PathGuardError);
    expect(existsSync(path.join(outside, "missing-dir"))).toBe(false);
  });

  it("allows symlinks that stay inside the bundle root", async () => {
    await mkdir(path.join(bundle, "real"));
    await symlink(path.join(bundle, "real"), path.join(bundle, "alias"));
    await store.putFile("finance", "alias/inside.md", new TextEncoder().encode("ok"));
    expect(existsSync(path.join(bundle, "real", "inside.md"))).toBe(true);
  });

  it("creates new nested directories inside the root", async () => {
    const put = await store.putFile(
      "finance",
      "a/b/c/new.md",
      new TextEncoder().encode("---\ntype: Note\n---\n"),
    );
    expect(put.created).toBe(true);
    expect((await store.getFile("finance", "a/b/c/new.md"))?.text).toContain("type: Note");
  });

  it("lists and reads normal files", async () => {
    expect(await store.listFiles("finance")).toContain("ok.md");
    expect((await store.getFile("finance", "ok.md"))?.text).toContain("type: Note");
  });
});

describe("FsBundleStore drafts and feedback path guards", () => {
  let root: string;
  let bundle: string;
  let outside: string;
  let draftsRoot: string;
  let feedbackRoot: string;
  let store: FsBundleStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "okf-fs2-"));
    outside = await mkdtemp(path.join(os.tmpdir(), "okf-out2-"));
    bundle = path.join(root, "finance");
    draftsRoot = path.join(root, ".okf-drafts");
    feedbackRoot = path.join(root, ".okf-feedback");
    await mkdir(bundle, { recursive: true });
    await writeFile(path.join(bundle, "ok.md"), "---\ntype: Note\n---\n");
    await writeFile(path.join(outside, "secret.md"), "secret");
    store = new FsBundleStore({
      bundles: { finance: bundle },
      draftsRoot,
      feedbackRoot,
    });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("rejects draft writes through a symlinked ancestor that escapes", async () => {
    const proposal = await store.openProposal!("finance");
    const proposalDir = path.join(draftsRoot, "finance", proposal.proposalId);
    await mkdir(proposalDir, { recursive: true });
    await symlink(outside, path.join(proposalDir, "link"));
    await expect(
      proposal.putDraft("link/evil.md", new TextEncoder().encode("x")),
    ).rejects.toBeInstanceOf(PathGuardError);
    expect(existsSync(path.join(outside, "evil.md"))).toBe(false);
  });

  it("stores feedback outside the live bundle and rejects opaque-id traversal", async () => {
    await store.putFeedback!("finance", {
      id: "fb_1",
      bundle: "finance",
      kind: "stale",
      summary: "old",
      status: "open",
      submitted_by: "u",
      created_at: new Date().toISOString(),
    });
    expect(existsSync(path.join(feedbackRoot, "finance", "fb_1.json"))).toBe(true);
    expect(await store.listFiles("finance")).toEqual(["ok.md"]);

    await expect(
      store.putFeedback!("finance", {
        id: "../escape",
        bundle: "finance",
        kind: "other",
        summary: "x",
        status: "open",
        submitted_by: "u",
        created_at: new Date().toISOString(),
      }),
    ).rejects.toThrow(/invalid feedback_id/);
  });

  it("lists and deletes proposals without touching the live bundle", async () => {
    const proposal = await store.openProposal!("finance", {
      createdBy: "alice",
    });
    await proposal.putDraft(
      "notes/a.md",
      new TextEncoder().encode("---\ntype: Note\n---\n"),
    );
    const listed = await store.listProposals!("finance");
    const summary = listed.find((p) => p.proposalId === proposal.proposalId);
    expect(summary).toBeTruthy();
    expect(summary?.createdBy).toBe("alice");
    expect(summary?.paths.includes("_okf_proposal.json")).toBe(false);
    expect(
      existsSync(
        path.join(draftsRoot, "finance", proposal.proposalId, "_okf_proposal.json"),
      ),
    ).toBe(true);
    const deleted = await store.deleteProposal!(
      "finance",
      proposal.proposalId,
    );
    expect(deleted.deleted).toContain("notes/a.md");
    expect(await store.listFiles("finance")).toEqual(["ok.md"]);
  });
});

describe("MemoryBundleStore proposal createdBy", () => {
  it("records createdBy on openProposal and returns it from listProposals", async () => {
    const store = new MemoryBundleStore(["finance"]);
    const proposal = await store.openProposal!("finance", {
      createdBy: "bob",
    });
    await proposal.putDraft(
      "notes/a.md",
      new TextEncoder().encode("---\ntype: Note\n---\n"),
    );
    const listed = await store.listProposals!("finance");
    expect(listed).toEqual([
      expect.objectContaining({
        proposalId: proposal.proposalId,
        createdBy: "bob",
        paths: ["notes/a.md"],
      }),
    ]);
    expect((await proposal.listDrafts()).includes("_okf_proposal.json")).toBe(
      false,
    );
  });
});
