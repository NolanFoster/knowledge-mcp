/** Unified diff for draft review and dry_run responses. */

const CONTEXT = 3;
/** Above this many line pairs, a changed region is shown as removed, then added. */
const MAX_CELLS = 4_000_000;

interface Op {
  mark: " " | "-" | "+";
  text: string;
}

function toLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else lines.push(`${lines.pop()}\n\\ No newline at end of file`);
  return lines;
}

/** Shortest edit between two line lists, by longest common subsequence. */
function edits(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const same = (text: string): Op => ({ mark: " ", text });
  const ops = a.slice(0, start).map(same);

  const n = endA - start;
  const m = endB - start;
  let i = 0;
  let j = 0;
  if ((n + 1) * (m + 1) <= MAX_CELLS) {
    const width = m + 1;
    const common = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        common[x * width + y] =
          a[start + x] === b[start + y]
            ? common[(x + 1) * width + y + 1]! + 1
            : Math.max(common[(x + 1) * width + y]!, common[x * width + y + 1]!);
      }
    }
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        ops.push(same(a[start + i]!));
        i++;
        j++;
      } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) {
        ops.push({ mark: "-", text: a[start + i++]! });
      } else {
        ops.push({ mark: "+", text: b[start + j++]! });
      }
    }
  }
  while (i < n) ops.push({ mark: "-", text: a[start + i++]! });
  while (j < m) ops.push({ mark: "+", text: b[start + j++]! });
  for (let k = endA; k < a.length; k++) ops.push(same(a[k]!));
  return ops;
}

export function unifiedDiff(
  before: string,
  after: string,
  path = "concept.md",
): string {
  const out = [`--- a/${path}`, `+++ b/${path}`];
  const ops = edits(toLines(before), toLines(after));

  let lineA = 0;
  let lineB = 0;
  let at = 0;
  const range = (line: number, count: number) => `${count === 0 ? line : line + 1},${count}`;
  while (at < ops.length) {
    const change = ops.findIndex((op, k) => k >= at && op.mark !== " ");
    if (change < 0) break;
    const from = Math.max(at, change - CONTEXT);
    lineA += from - at;
    lineB += from - at;

    // Extend the hunk while the next change is close enough to share context.
    let last = change;
    for (let k = change + 1; k < ops.length && k - last <= 2 * CONTEXT + 1; k++) {
      if (ops[k]!.mark !== " ") last = k;
    }
    const hunk = ops.slice(from, last + 1 + CONTEXT);
    const countA = hunk.filter((op) => op.mark !== "+").length;
    const countB = hunk.filter((op) => op.mark !== "-").length;
    out.push(`@@ -${range(lineA, countA)} +${range(lineB, countB)} @@`);
    for (const op of hunk) out.push(op.mark + op.text);
    lineA += countA;
    lineB += countB;
    at = from + hunk.length;
  }
  return out.join("\n") + "\n";
}
