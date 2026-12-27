import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, symlink, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FsBundleStore } from "../../src/store/fs.js";
import { PathGuardError } from "../../src/okf/paths.js";

describe("FsBundleStore symlink escape", () => {
  let root: string;
  let outside: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "okf-fs-"));
    outside = await mkdtemp(path.join(os.tmpdir(), "okf-out-"));
    await writeFile(path.join(outside, "secret.md"), "secret");
    await mkdir(path.join(root, "finance"), { recursive: true });
    await writeFile(path.join(root, "finance", "ok.md"), "---\ntype: Note\n---\n");
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("rejects symlink targets outside the bundle root", async () => {
    await symlink(
      path.join(outside, "secret.md"),
      path.join(root, "finance", "leak.md"),
    );
    const store = new FsBundleStore({
      bundles: { finance: path.join(root, "finance") },
    });
    await expect(store.getFile("finance", "leak.md")).rejects.toBeInstanceOf(
      PathGuardError,
    );
  });

  it("lists and reads normal files", async () => {
    const store = new FsBundleStore({
      bundles: { finance: path.join(root, "finance") },
    });
    const files = await store.listFiles("finance");
    expect(files).toContain("ok.md");
    const f = await store.getFile("finance", "ok.md");
    expect(f?.text).toContain("type: Note");
  });
});
