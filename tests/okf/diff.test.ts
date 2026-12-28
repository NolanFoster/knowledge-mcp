import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { unifiedDiff } from "../../src/okf/diff.js";

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const file = (lines: string[]) => lines.join("\n") + "\n";

describe("unifiedDiff", () => {
  it("shows only what changed, with context", () => {
    const a = numbered(30);
    const b = [...a];
    b.splice(2, 0, "inserted");
    b[25] = "changed";
    expect(unifiedDiff(file(a), file(b), "x.md")).toBe(
      file([
        "--- a/x.md", "+++ b/x.md",
        "@@ -1,5 +1,6 @@", " line 1", " line 2", "+inserted", " line 3", " line 4", " line 5",
        "@@ -22,7 +23,7 @@", " line 22", " line 23", " line 24", "-line 25", "+changed",
        " line 26", " line 27", " line 28",
      ]),
    );
  });

  it("treats a new file as additions only", () => {
    expect(unifiedDiff("", "a\nb\n", "x.md")).toBe("--- a/x.md\n+++ b/x.md\n@@ -0,0 +1,2 @@\n+a\n+b\n");
    expect(unifiedDiff("a\n", "a\n", "x.md")).toBe("--- a/x.md\n+++ b/x.md\n");
  });

  it("produces patches that `patch` applies", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "okf-diff-"));
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    try {
      for (let round = 0; round < 25; round++) {
        const a = Array.from({ length: 1 + random(40) }, () => `w${random(6)}`);
        const b = a.flatMap((l) => (random(5) === 0 ? [] : random(5) === 0 ? [l, `n${random(9)}`] : [l]));
        const before = a.join("\n") + (random(3) ? "\n" : "");
        const after = b.length ? b.join("\n") + (random(3) ? "\n" : "") : "z\n";
        const target = path.join(dir, "f.md");
        writeFileSync(target, before);
        writeFileSync(path.join(dir, "p"), unifiedDiff(before, after, "f.md"));
        if (before !== after) execFileSync("patch", ["-s", "-p1", "-i", "p"], { cwd: dir });
        expect(readFileSync(target, "utf8")).toBe(after);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stays quick on large rewrites", () => {
    const a = numbered(20_000);
    const d = unifiedDiff(file(a), file(a.map((l) => `${l}!`)));
    expect(d.split("\n").filter((l) => l.startsWith("+line"))).toHaveLength(20_000);
  });
});
