/**
 * Preserve human prose in index.md; only rewrite content between
 * <!-- okf:generated:start --> and <!-- okf:generated:end -->.
 */

export const GENERATED_START = "<!-- okf:generated:start -->";
export const GENERATED_END = "<!-- okf:generated:end -->";

export function upsertGeneratedListing(
  indexContent: string,
  listingMarkdown: string,
): string {
  const start = indexContent.indexOf(GENERATED_START);
  const end = indexContent.indexOf(GENERATED_END);

  const block = `${GENERATED_START}\n${listingMarkdown.trim()}\n${GENERATED_END}`;

  if (start >= 0 && end > start) {
    return (
      indexContent.slice(0, start) +
      block +
      indexContent.slice(end + GENERATED_END.length)
    );
  }

  // Append generated block; leave existing prose untouched
  const sep = indexContent.endsWith("\n") ? "\n" : "\n\n";
  return `${indexContent}${sep}${block}\n`;
}

export function stripGeneratedListing(indexContent: string): string {
  const start = indexContent.indexOf(GENERATED_START);
  const end = indexContent.indexOf(GENERATED_END);
  if (start >= 0 && end > start) {
    return (
      indexContent.slice(0, start) +
      indexContent.slice(end + GENERATED_END.length)
    );
  }
  return indexContent;
}
