/** Minimal unified diff for dry_run responses. */

export function unifiedDiff(
  before: string,
  after: string,
  path = "concept.md",
): string {
  if (before === after) {
    return `--- a/${path}\n+++ b/${path}\n`;
  }
  const a = before.split("\n");
  const b = after.split("\n");
  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${a.length} +1,${b.length} @@`];

  // Simple line-oriented LCS-ish: emit removals then additions for changed regions
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const left = a[i];
    const right = b[i];
    if (left === right) {
      if (left !== undefined) lines.push(` ${left}`);
    } else {
      if (left !== undefined) lines.push(`-${left}`);
      if (right !== undefined) lines.push(`+${right}`);
    }
  }
  return lines.join("\n") + "\n";
}
