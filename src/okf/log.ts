/** Append a dated entry to the nearest log.md (newest date first). */

export function appendLogEntry(
  existing: string | null | undefined,
  entry: { kind: string; summary: string; linkPath?: string },
  date = new Date(),
): string {
  const day = date.toISOString().slice(0, 10);
  const link =
    entry.linkPath != null
      ? ` [${entry.linkPath.replace(/\.md$/, "")}](${entry.linkPath.startsWith("/") ? entry.linkPath : entry.linkPath})`
      : "";
  const bullet = `* **${entry.kind}**: ${entry.summary}${link}.`;

  if (!existing || existing.trim() === "") {
    return `# Directory Update Log\n\n## ${day}\n${bullet}\n`;
  }

  const heading = `## ${day}`;
  const idx = existing.indexOf(heading);
  if (idx >= 0) {
    // Insert bullet after the heading line
    const afterHeading = existing.indexOf("\n", idx);
    const insertAt = afterHeading >= 0 ? afterHeading + 1 : existing.length;
    return (
      existing.slice(0, insertAt) + `${bullet}\n` + existing.slice(insertAt)
    );
  }

  // Insert new date section after title (first line) or at top after optional title
  const firstNl = existing.indexOf("\n");
  if (firstNl >= 0 && existing.startsWith("#")) {
    const rest = existing.slice(firstNl + 1).replace(/^\n*/, "");
    return `${existing.slice(0, firstNl + 1)}\n${heading}\n${bullet}\n\n${rest}`;
  }
  return `${heading}\n${bullet}\n\n${existing}`;
}

/** Find nearest log.md path for a concept path (same dir, else walk up, else root). */
export function nearestLogPath(conceptPath: string): string {
  const parts = conceptPath.split("/");
  parts.pop(); // filename
  if (parts.length === 0) return "log.md";
  return `${parts.join("/")}/log.md`;
}
