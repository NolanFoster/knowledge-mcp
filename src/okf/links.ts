/** Extract standard Markdown links (not wikilinks) and resolve them. */

import { resolveBundleRef } from "./paths.js";

export interface MarkdownLink {
  text: string;
  href: string;
  index: number;
}

export interface ResolvedEdge {
  fromPath: string;
  toPath: string;
  kind: "link" | "path_field";
  field?: string;
  anchor?: string;
  text?: string;
  broken?: boolean;
  caseMismatch?: boolean;
  external?: boolean;
}

const INLINE_LINK =
  /(?<!!)\\?\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const REF_DEF = /^\[([^\]]+)\]:\s*(\S+)/gm;
const REF_USE = /(?<!!)\\?\[([^\]]*)\]\[([^\]]*)\]/g;

export function extractMarkdownLinks(body: string): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  const refs = new Map<string, string>();

  let m: RegExpExecArray | null;
  REF_DEF.lastIndex = 0;
  while ((m = REF_DEF.exec(body)) !== null) {
    const label = (m[1] ?? "").toLowerCase();
    const href = m[2] ?? "";
    if (label && href) refs.set(label, href);
  }

  INLINE_LINK.lastIndex = 0;
  while ((m = INLINE_LINK.exec(body)) !== null) {
    // Skip escaped \[
    const start = m.index;
    if (start > 0 && body[start - 1] === "\\") continue;
    const text = m[1] ?? "";
    const href = m[2] ?? "";
    // Ignore wikilink-looking leftovers — only standard MD links
    if (href.startsWith("[[")) continue;
    links.push({ text, href, index: start });
  }

  REF_USE.lastIndex = 0;
  while ((m = REF_USE.exec(body)) !== null) {
    const text = m[1] ?? "";
    const label = (m[2] || text).toLowerCase();
    const href = refs.get(label);
    if (href) {
      links.push({ text, href, index: m.index });
    }
  }

  return links;
}

/** Strip `[[wikilinks]]` so they are never treated as graph edges. */
export function stripWikilinks(body: string): string {
  return body.replace(/\[\[[^\]]+\]\]/g, "");
}

export function edgesFromConceptBody(
  fromPath: string,
  body: string,
): ResolvedEdge[] {
  const edges: ResolvedEdge[] = [];
  for (const link of extractMarkdownLinks(stripWikilinks(body))) {
    const resolved = resolveBundleRef(link.href, fromPath);
    if (resolved.kind === "external") {
      edges.push({
        fromPath,
        toPath: resolved.href,
        kind: "link",
        text: link.text,
        external: true,
      });
      continue;
    }
    edges.push({
      fromPath,
      toPath: resolved.path,
      kind: "link",
      text: link.text,
      ...(resolved.anchor != null ? { anchor: resolved.anchor } : {}),
    });
  }
  return edges;
}

const PATH_FIELDS = [
  "resource",
  "superseded_by",
  "computation",
] as const;

export function edgesFromFrontmatter(
  fromPath: string,
  data: Record<string, unknown>,
): ResolvedEdge[] {
  const edges: ResolvedEdge[] = [];

  const pushField = (field: string, value: unknown) => {
    if (typeof value !== "string" || value.trim() === "") return;
    // Scope descriptors and absolute URLs may be external
    const resolved = resolveBundleRef(value, fromPath);
    if (resolved.kind === "external") {
      edges.push({
        fromPath,
        toPath: resolved.href,
        kind: "path_field",
        field,
        external: true,
      });
      return;
    }
    edges.push({
      fromPath,
      toPath: resolved.path,
      kind: "path_field",
      field,
      ...(resolved.anchor != null ? { anchor: resolved.anchor } : {}),
    });
  };

  for (const field of PATH_FIELDS) {
    pushField(field, data[field]);
  }

  const sources = asList(data.sources);
  for (const src of sources) {
    if (src && typeof src === "object") {
      pushField("sources[].resource", (src as Record<string, unknown>).resource);
    }
  }

  const executor = data.executor;
  if (executor && typeof executor === "object") {
    pushField(
      "executor.resource",
      (executor as Record<string, unknown>).resource,
    );
  }
  const attester = data.attester;
  if (attester && typeof attester === "object") {
    pushField(
      "attester.resource",
      (attester as Record<string, unknown>).resource,
    );
  }

  return edges;
}

function asList(value: unknown): unknown[] {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value;
  return [value];
}
