/**
 * Shared path guard run BEFORE any BundleStore adapter.
 * Rejects null bytes, backslashes, `..` (including percent-encoded),
 * and dot-paths (`.git`, `.env`, draft prefixes that start with `.`).
 */

export class PathGuardError extends Error {
  readonly code = "PATH_GUARD";
  constructor(message: string) {
    super(message);
    this.name = "PathGuardError";
  }
}

const RESERVED_BASENAMES = new Set(["index.md", "log.md"]);

/** Decode percent-encoding repeatedly until stable (cap iterations). */
export function fullyPercentDecode(input: string): string {
  let cur = input;
  for (let i = 0; i < 8; i++) {
    try {
      const next = decodeURIComponent(cur.replace(/\+/g, "%20"));
      if (next === cur) return next;
      cur = next;
    } catch {
      return cur;
    }
  }
  return cur;
}

/**
 * Normalize and validate a bundle-relative path.
 * Returns a posix path without leading slash, using `/` separators.
 */
export function guardBundlePath(raw: string): string {
  if (raw == null) {
    throw new PathGuardError("path is required");
  }
  if (typeof raw !== "string") {
    throw new PathGuardError("path must be a string");
  }
  if (raw.includes("\0")) {
    throw new PathGuardError("path contains null byte");
  }
  if (raw.includes("\\")) {
    throw new PathGuardError("path contains backslash");
  }

  let path = fullyPercentDecode(raw.trim());
  if (path.includes("\0") || path.includes("\\")) {
    throw new PathGuardError("path contains forbidden characters after decode");
  }

  // Strip query / fragment for storage paths (link resolver handles fragments).
  const q = path.indexOf("?");
  if (q >= 0) path = path.slice(0, q);
  const h = path.indexOf("#");
  if (h >= 0) path = path.slice(0, h);

  path = path.replace(/^\/+/, "");

  if (path === "") {
    throw new PathGuardError("empty path");
  }

  const segments = path.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === ".") {
      // empty from double slash, or current-dir — normalize away later
      continue;
    }
    if (seg === "..") {
      throw new PathGuardError("path contains parent segment '..'");
    }
    const decoded = fullyPercentDecode(seg);
    if (decoded === ".." || decoded.includes("..")) {
      // Reject encoded parent traversal like %2e%2e
      if (decoded === ".." || /^(\.\.)+$/.test(decoded)) {
        throw new PathGuardError("path contains encoded parent segment");
      }
    }
    if (decoded.startsWith(".")) {
      throw new PathGuardError(`dot-path segment not allowed: ${seg}`);
    }
    if (decoded.includes("\0") || decoded.includes("\\") || decoded.includes("/")) {
      throw new PathGuardError("invalid path segment after decode");
    }
  }

  const normalized = normalizePosix(path);
  if (normalized === "" || normalized === ".") {
    throw new PathGuardError("empty path after normalize");
  }
  if (normalized.startsWith("../") || normalized === "..") {
    throw new PathGuardError("path escapes bundle root");
  }
  for (const seg of normalized.split("/")) {
    if (seg.startsWith(".")) {
      throw new PathGuardError(`dot-path segment not allowed: ${seg}`);
    }
  }
  return normalized;
}

/** Collapse `.` and reject `..` that would escape. */
export function normalizePosix(path: string): string {
  const parts: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) {
        return "..";
      }
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}

export function isReservedBasename(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  return RESERVED_BASENAMES.has(base);
}

export function conceptIdFromPath(path: string): string {
  const p = path.replace(/^\/+/, "");
  if (p.toLowerCase().endsWith(".md")) {
    return p.slice(0, -3);
  }
  return p;
}

export function pathFromConceptId(id: string): string {
  const clean = id.replace(/^\/+/, "");
  return clean.endsWith(".md") ? clean : `${clean}.md`;
}

/**
 * Resolve a link/path field target relative to a source file directory.
 * Returns { kind: 'external' } for absolute URLs / escapes, or an in-bundle path.
 */
export function resolveBundleRef(
  target: string,
  fromFilePath: string,
):
  | { kind: "external"; href: string }
  | { kind: "internal"; path: string; anchor?: string } {
  const raw = target.trim();
  if (!raw) {
    return { kind: "external", href: raw };
  }

  // Absolute URI with scheme
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    return { kind: "external", href: raw };
  }

  let href = raw;
  // Ignore query strings
  const q = href.indexOf("?");
  if (q >= 0) href = href.slice(0, q);

  let anchor: string | undefined;
  const hash = href.indexOf("#");
  if (hash >= 0) {
    anchor = fullyPercentDecode(href.slice(hash + 1));
    href = href.slice(0, hash);
  }

  href = fullyPercentDecode(href);

  if (href.includes("\0") || href.includes("\\")) {
    return { kind: "external", href: raw };
  }

  const fromDir = fromFilePath.includes("/")
    ? fromFilePath.slice(0, fromFilePath.lastIndexOf("/"))
    : "";

  let joined: string;
  if (href.startsWith("/")) {
    joined = href.replace(/^\/+/, "");
  } else {
    joined = fromDir ? `${fromDir}/${href}` : href;
  }

  const normalized = normalizePosix(joined);
  if (normalized === ".." || normalized.startsWith("../")) {
    return { kind: "external", href: raw };
  }

  try {
    const path = guardBundlePath(normalized);
    return anchor != null && anchor !== ""
      ? { kind: "internal", path, anchor }
      : { kind: "internal", path };
  } catch {
    return { kind: "external", href: raw };
  }
}
