import { parseFrontmatter, type FrontmatterParseResult } from "./frontmatter.js";
import { edgesFromConceptBody, edgesFromFrontmatter } from "./links.js";
import {
  attestationMetadata,
  computeTrustFreshness,
  isCurrentConcept,
  type TrustFreshness,
} from "./trust.js";
import {
  conceptIdFromPath,
  guardBundlePath,
  isReservedBasename,
} from "./paths.js";
import type { OkfCaps } from "./caps.js";
import { DEFAULT_CAPS } from "./caps.js";

export interface ConceptRecord {
  path: string;
  id: string;
  type: string;
  title: string | null;
  description: string | null;
  tags: string[];
  data: Record<string, unknown>;
  body: string;
  content: string;
  trust: TrustFreshness;
  attestation: Record<string, unknown> | null;
  sources: unknown[];
  parse: FrontmatterParseResult;
  oversized: boolean;
  warning?: string;
}

export function analyzeMarkdownFile(
  rawPath: string,
  content: string,
  caps: OkfCaps = DEFAULT_CAPS,
  nowMs: number = Date.now(),
): {
  path: string;
  reserved: boolean;
  concept: ConceptRecord | null;
  skippedReason?: string;
  warning?: string;
  parse: FrontmatterParseResult;
} {
  const path = guardBundlePath(rawPath);
  const reserved = isReservedBasename(path);
  const byteLen = new TextEncoder().encode(content).byteLength;

  if (byteLen > caps.maxFileBytes) {
    const warning = `file exceeds OKF_MAX_FILE_BYTES (${caps.maxFileBytes}); skipped`;
    return {
      path,
      reserved,
      concept: null,
      skippedReason: "oversized",
      warning,
      parse: parseFrontmatter(""),
    };
  }

  const parse = parseFrontmatter(content);
  if (parse.split.hasFrontmatter) {
    const fmBytes = new TextEncoder().encode(parse.split.yamlText).byteLength;
    if (fmBytes > caps.maxFrontmatterBytes) {
      const warning = `frontmatter exceeds OKF_MAX_FRONTMATTER_BYTES (${caps.maxFrontmatterBytes}); skipped`;
      return {
        path,
        reserved,
        concept: null,
        skippedReason: "oversized_frontmatter",
        warning,
        parse,
      };
    }
  }

  if (reserved || !parse.isConcept || !parse.type || !parse.data) {
    return {
      path,
      reserved,
      concept: null,
      skippedReason: reserved
        ? "reserved"
        : parse.split.hasFrontmatter
          ? "not_a_concept"
          : "no_frontmatter",
      parse,
    };
  }

  const tags = normalizeTags(parse.data.tags);
  const title =
    typeof parse.data.title === "string" ? parse.data.title : null;
  const description =
    typeof parse.data.description === "string"
      ? parse.data.description
      : null;

  const trust = computeTrustFreshness(parse.data, nowMs);
  const concept: ConceptRecord = {
    path,
    id: conceptIdFromPath(path),
    type: parse.type,
    title,
    description,
    tags,
    data: parse.data,
    body: parse.split.body,
    content,
    trust,
    attestation: attestationMetadata(parse.data),
    sources: normalizeSources(parse.data.sources),
    parse,
    oversized: false,
  };

  return { path, reserved, concept, parse };
}

export function collectEdges(
  path: string,
  data: Record<string, unknown>,
  body: string,
) {
  return [
    ...edgesFromFrontmatter(path, data),
    ...edgesFromConceptBody(path, body),
  ];
}

export { isCurrentConcept };

function normalizeTags(value: unknown): string[] {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value.map(String);
  return [String(value)];
}

function normalizeSources(value: unknown): unknown[] {
  if (value == null || value === "") return [];
  if (Array.isArray(value)) return value;
  return [value];
}
