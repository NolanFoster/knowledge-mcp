/**
 * Lossless YAML frontmatter parse & patch via yaml Document + CST-aware edits.
 * Never re-serializes untouched keys, comments, quoting, or blank lines when
 * using surgical splice for scalar updates; nested patches use Document.setIn
 * which preserves sibling nodes.
 */

import {
  Alias,
  isAlias,
  isMap,
  isScalar,
  parseDocument,
  visit,
  type Document,
} from "yaml";

export interface FrontmatterSplit {
  /** Raw YAML between --- fences (no leading/trailing ---). */
  yamlText: string;
  /** Full frontmatter block including both --- lines and trailing newline after close. */
  frontmatterBlock: string;
  /** Body after frontmatter (may be empty). */
  body: string;
  /** Byte/char offset where body starts in the original file. */
  bodyOffset: number;
  hasFrontmatter: boolean;
}

export interface FrontmatterParseResult {
  split: FrontmatterSplit;
  doc: Document.Parsed | null;
  data: Record<string, unknown> | null;
  errors: string[];
  warnings: string[];
  hasDuplicateKeys: boolean;
  hasAnchorsOrAliases: boolean;
  type: string | null;
  isConcept: boolean;
}

const FM_OPEN = /^---\r?\n/;

export function splitFrontmatter(content: string): FrontmatterSplit {
  if (!FM_OPEN.test(content)) {
    return {
      yamlText: "",
      frontmatterBlock: "",
      body: content,
      bodyOffset: 0,
      hasFrontmatter: false,
    };
  }

  // Find closing --- on its own line
  const firstNl = content.indexOf("\n");
  if (firstNl < 0) {
    return {
      yamlText: "",
      frontmatterBlock: "",
      body: content,
      bodyOffset: 0,
      hasFrontmatter: false,
    };
  }

  // Search line-by-line for a line that is exactly ---
  let offset = firstNl + 1;
  let closeStart = -1;
  let closeEnd = -1;
  while (offset <= content.length) {
    const nextNl = content.indexOf("\n", offset);
    const lineEnd = nextNl === -1 ? content.length : nextNl;
    const line = content.slice(offset, lineEnd).replace(/\r$/, "");
    if (line === "---") {
      closeStart = offset;
      closeEnd = nextNl === -1 ? content.length : nextNl + 1;
      break;
    }
    if (nextNl === -1) break;
    offset = nextNl + 1;
  }

  if (closeStart < 0) {
    return {
      yamlText: "",
      frontmatterBlock: "",
      body: content,
      bodyOffset: 0,
      hasFrontmatter: false,
    };
  }

  const yamlText = content.slice(firstNl + 1, closeStart);
  const frontmatterBlock = content.slice(0, closeEnd);
  const body = content.slice(closeEnd);
  return {
    yamlText,
    frontmatterBlock,
    body,
    bodyOffset: closeEnd,
    hasFrontmatter: true,
  };
}

export function parseFrontmatter(content: string): FrontmatterParseResult {
  const split = splitFrontmatter(content);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!split.hasFrontmatter) {
    return {
      split,
      doc: null,
      data: null,
      errors,
      warnings,
      hasDuplicateKeys: false,
      hasAnchorsOrAliases: false,
      type: null,
      isConcept: false,
    };
  }

  const doc = parseDocument(split.yamlText, {
    keepSourceTokens: true,
    uniqueKeys: true,
    strict: false,
  });

  let hasDuplicateKeys = false;
  let hasAnchorsOrAliases = false;

  for (const err of doc.errors) {
    const msg = err.message;
    if (/duplicate/i.test(msg) || err.code === "DUPLICATE_KEY") {
      hasDuplicateKeys = true;
      errors.push(`duplicate YAML key: ${msg}`);
    } else {
      errors.push(msg);
    }
  }

  for (const warn of doc.warnings) {
    warnings.push(warn.message);
  }

  visit(doc, {
    Pair(_, pair) {
      const key = pair.key as { anchor?: string } | null;
      const value = pair.value as { anchor?: string } | null;
      if (key && typeof key === "object" && key.anchor) {
        hasAnchorsOrAliases = true;
      }
      if (value && typeof value === "object" && value.anchor) {
        hasAnchorsOrAliases = true;
      }
    },
    Node(_, node) {
      if (isAlias(node) || node instanceof Alias) {
        hasAnchorsOrAliases = true;
      }
      const n = node as { anchor?: string };
      if (n && typeof n === "object" && n.anchor) {
        hasAnchorsOrAliases = true;
      }
    },
  });

  // Also scan raw YAML: yaml may resolve aliases away from the Document tree.
  if (!hasAnchorsOrAliases && hasYamlAnchorOrAliasSyntax(split.yamlText)) {
    hasAnchorsOrAliases = true;
  }

  if (hasAnchorsOrAliases) {
    errors.push("YAML anchors/aliases are not allowed on agent writes");
  }

  let data: Record<string, unknown> | null = null;
  if (doc.contents && isMap(doc.contents)) {
    try {
      const js = doc.toJS({
        maxAliasCount: hasAnchorsOrAliases ? 100 : 0,
      }) as unknown;
      if (js && typeof js === "object" && !Array.isArray(js)) {
        data = js as Record<string, unknown>;
      } else {
        errors.push("frontmatter root must be a YAML mapping");
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
      // Fall back to reading scalar `type` directly from the map
      try {
        const typeNode = doc.get("type", true);
        if (isScalar(typeNode) && typeof typeNode.value === "string") {
          data = { type: typeNode.value };
        }
      } catch {
        // ignore
      }
    }
  } else if (split.yamlText.trim() !== "") {
    errors.push("frontmatter root must be a YAML mapping");
  } else {
    data = {};
  }

  const typeVal = data?.type ?? (isMap(doc.contents) ? doc.get("type") : null);
  const type =
    typeof typeVal === "string" && typeVal.trim() !== "" ? typeVal.trim() : null;

  return {
    split,
    doc,
    data,
    errors,
    warnings,
    hasDuplicateKeys,
    hasAnchorsOrAliases,
    type,
    isConcept: type != null,
  };
}

export function assertWritableFrontmatter(parsed: FrontmatterParseResult): void {
  if (parsed.hasDuplicateKeys) {
    throw new Error("rejecting write: duplicate YAML keys");
  }
  if (parsed.hasAnchorsOrAliases) {
    throw new Error("rejecting write: YAML anchors/aliases are not allowed");
  }
  if (parsed.errors.length > 0 && !parsed.hasDuplicateKeys && !parsed.hasAnchorsOrAliases) {
    // Still allow read of mildly invalid; writes need a mapping
    if (!parsed.data) {
      throw new Error(`rejecting write: ${parsed.errors.join("; ")}`);
    }
  }
}

/**
 * Apply a shallow/nested frontmatter patch while preserving untouched YAML.
 * Uses Document.setIn / deleteIn so sibling nodes, comments, and style stay.
 */
export function patchFrontmatter(
  content: string,
  patch: Record<string, unknown>,
  options?: { deleteKeys?: string[] },
): string {
  const parsed = parseFrontmatter(content);
  if (!parsed.split.hasFrontmatter || !parsed.doc) {
    // Create new frontmatter
    const doc = parseDocument("{}", { keepSourceTokens: true });
    applyPatchToDoc(doc, patch, options?.deleteKeys);
    const yaml = String(doc).replace(/\n$/, "");
    const body = content;
    return `---\n${yaml}\n---\n${body}`;
  }

  assertWritableFrontmatter(parsed);
  applyPatchToDoc(parsed.doc, patch, options?.deleteKeys);
  const yaml = String(parsed.doc);
  // Preserve whether original yaml ended with newline
  const yamlOut = yaml.endsWith("\n") ? yaml : `${yaml}\n`;
  return `---\n${yamlOut}---\n${parsed.split.body.replace(/^\r?\n/, "") === parsed.split.body ? parsed.split.body : parsed.split.body}`;
}

/**
 * More careful reassembly: keep original body exactly as after closing ---.
 */
export function patchFrontmatterLossless(
  content: string,
  patch: Record<string, unknown>,
  options?: { deleteKeys?: string[] },
): string {
  const parsed = parseFrontmatter(content);
  if (!parsed.split.hasFrontmatter || !parsed.doc) {
    const doc = parseDocument("{}\n", { keepSourceTokens: true });
    applyPatchToDoc(doc, patch, options?.deleteKeys);
    const yaml = String(doc);
    return `---\n${yaml.endsWith("\n") ? yaml : `${yaml}\n`}---\n${content}`;
  }

  assertWritableFrontmatter(parsed);
  applyPatchToDoc(parsed.doc, patch, options?.deleteKeys);
  const yaml = String(parsed.doc);
  const yamlText = yaml.endsWith("\n") ? yaml : `${yaml}\n`;
  return `---\n${yamlText}---${parsed.split.body.startsWith("\n") || parsed.split.body === "" ? "" : "\n"}${parsed.split.body}`;
}

function applyPatchToDoc(
  doc: Document,
  patch: Record<string, unknown>,
  deleteKeys?: string[],
): void {
  if (!doc.contents) {
    Object.assign(doc, { contents: doc.createNode({}) });
  }
  for (const key of deleteKeys ?? []) {
    doc.deleteIn([key]);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      doc.deleteIn([key]);
      continue;
    }
    // Prefer updating existing scalar nodes in place to retain style
    if (isMap(doc.contents)) {
      const existing = doc.contents.get(key, true);
      if (existing && isScalar(existing) && isPlainScalar(value)) {
        existing.value = value as string | number | boolean | null;
        continue;
      }
    }
    doc.setIn([key], value);
  }
}

function isPlainScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** Detect `&anchor` / `*alias` tokens outside quoted scalars (best-effort). */
function hasYamlAnchorOrAliasSyntax(yamlText: string): boolean {
  // Strip simple quoted strings to reduce false positives
  const stripped = yamlText
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return /(?:^|[\s,{[-])[&*][A-Za-z0-9_-]+/.test(stripped);
}

/** Replace body while keeping frontmatter block bytes intact. */
export function replaceBody(content: string, newBody: string): string {
  const split = splitFrontmatter(content);
  if (!split.hasFrontmatter) {
    return newBody;
  }
  const body = newBody.startsWith("\n") ? newBody : `\n${newBody}`;
  return `${split.frontmatterBlock.replace(/\n$/, "\n")}${body.startsWith("\n") ? body.slice(1) : body}`;
}

/**
 * Apply a unified-style body patch: if `body` is set, replace entirely;
 * if `body_patch` with { find, replace } pairs, splice those strings.
 */
export function applyBodyPatch(
  content: string,
  opts: { body?: string; body_patch?: Array<{ find: string; replace: string }> },
): string {
  const split = splitFrontmatter(content);
  let body = split.hasFrontmatter ? split.body : content;

  if (opts.body != null) {
    body = opts.body.startsWith("\n") ? opts.body : `\n${opts.body}`;
    if (!body.endsWith("\n")) body += "\n";
  } else if (opts.body_patch) {
    for (const { find, replace } of opts.body_patch) {
      if (!body.includes(find)) {
        throw new Error(`body_patch find string not found`);
      }
      body = body.replace(find, replace);
    }
  }

  if (!split.hasFrontmatter) return body;
  return content.slice(0, split.bodyOffset) + body;
}
