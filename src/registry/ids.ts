/**
 * Bundle id grammar and private-bundle allocator.
 * Every request-controlled string that reaches R2 keys or DO names must pass
 * guardBundleId before registry lookup and authorization.
 */

export class BundleIdError extends Error {
  readonly code = "BUNDLE_ID_GUARD";
  constructor(message: string) {
    super(message);
    this.name = "BundleIdError";
  }
}

/** `/^[a-z0-9][a-z0-9_-]{0,62}$/` — 1..63 chars. */
export const BUNDLE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export function isValidBundleId(id: unknown): id is string {
  return typeof id === "string" && BUNDLE_ID_RE.test(id);
}

/**
 * Validates a bundle id. Throws BundleIdError on failure.
 * Callers that must not leak existence map this to the hidden unknown-bundle error.
 */
export function guardBundleId(id: unknown): string {
  if (typeof id !== "string") {
    throw new BundleIdError("bundle id must be a string");
  }
  if (!BUNDLE_ID_RE.test(id)) {
    throw new BundleIdError(
      `invalid bundle id: must match ${BUNDLE_ID_RE.source}`,
    );
  }
  return id;
}

/** Crockford base32 alphabet (lowercase), no I/L/O/U. */
const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

/**
 * Server-generated private bundle id: `pb-` + 26 Crockford base32 chars
 * from 128 bits of crypto.getRandomValues.
 */
export function allocatePrivateBundleId(
  randomBytes: (n: number) => Uint8Array = defaultRandom,
): string {
  const bytes = randomBytes(16);
  let bits = 0n;
  for (const b of bytes) bits = (bits << 8n) | BigInt(b);
  let out = "";
  for (let i = 0; i < 26; i++) {
    const idx = Number(bits & 0x1fn);
    out = CROCKFORD[idx]! + out;
    bits >>= 5n;
  }
  return `pb-${out}`;
}

function defaultRandom(n: number): Uint8Array {
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return buf;
}

export const RESERVED_SUBS = new Set(["unknown", "anonymous", "gateway"]);

export function isReservedSub(sub: string): boolean {
  return RESERVED_SUBS.has(sub);
}

/** Catalog ids must not start with the private-bundle prefix. */
export function assertCatalogBundleId(id: string): string {
  const guarded = guardBundleId(id);
  if (guarded.startsWith("pb-")) {
    throw new BundleIdError("catalog bundle id must not start with pb-");
  }
  return guarded;
}

const PER_BUNDLE_SCOPE_RE =
  /^okf:bundle:([a-z0-9][a-z0-9_-]{0,62}):(read|feedback|propose|write)$/;

export type PerBundlePerm = "read" | "feedback" | "propose" | "write";

export function parsePerBundleScope(
  scope: string,
): { bundleId: string; perm: PerBundlePerm } | null {
  const m = scope.match(PER_BUNDLE_SCOPE_RE);
  if (!m) return null;
  return { bundleId: m[1]!, perm: m[2] as PerBundlePerm };
}

/** Decode a list_bundles cursor (base64url of last id). Invalid → null. */
export function decodeListCursor(cursor: string): string | null {
  try {
    const padded =
      cursor + "=".repeat((4 - (cursor.length % 4)) % 4);
    const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    if (!isValidBundleId(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

export function encodeListCursor(id: string): string {
  const b64 = btoa(id);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
