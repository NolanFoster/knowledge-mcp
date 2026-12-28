/** Trust tier & freshness computed at read time from OKF frontmatter. */

export type TrustTier = "unverified" | "machine-confirmed" | "human-reviewed";
export type Freshness = "fresh" | "stale" | "unknown" | "malformed";
export type ConceptStatus = "draft" | "stable" | "deprecated" | string;

export interface VerificationEvent {
  by: string;
  at: string;
  atMs: number | null;
}

export interface TrustFreshness {
  trustTier: TrustTier;
  freshness: Freshness;
  staleAfter: string | null;
  status: ConceptStatus;
  supersededBy: string | null;
  generatedAt: string | null;
  currentVerifications: VerificationEvent[];
  isCurrent: boolean;
}

export function parseOkfTimestamp(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string") return null;
  const s = value.trim();
  // full-date → start of day UTC
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = Date.parse(`${s}T00:00:00Z`);
    return Number.isFinite(t) ? t : null;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

export function computeTrustFreshness(
  data: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now(),
): TrustFreshness {
  const statusRaw = data?.status;
  let status: ConceptStatus = "stable";
  if (statusRaw != null && statusRaw !== "") {
    status = String(statusRaw);
  }

  const supersededBy =
    typeof data?.superseded_by === "string" && data.superseded_by.trim() !== ""
      ? data.superseded_by.trim()
      : null;

  const generated = data?.generated;
  let generatedAt: string | null = null;
  let generatedAtMs: number | null = null;
  if (generated && typeof generated === "object") {
    const at = (generated as Record<string, unknown>).at;
    if (at != null && at !== "") {
      generatedAt = String(at);
      generatedAtMs = parseOkfTimestamp(at);
    }
  }

  const verifiedList = normalizeVerified(data?.verified);
  const currentVerifications: VerificationEvent[] = [];
  for (const ev of verifiedList) {
    if (!ev.by || !ev.at) continue;
    const atMs = parseOkfTimestamp(ev.at);
    const current =
      generatedAtMs == null || (atMs != null && atMs >= generatedAtMs);
    if (current) {
      currentVerifications.push({ by: ev.by, at: ev.at, atMs });
    }
  }

  let trustTier: TrustTier = "unverified";
  if (currentVerifications.length > 0) {
    const hasHuman = currentVerifications.some((v) =>
      v.by.startsWith("human:"),
    );
    trustTier = hasHuman ? "human-reviewed" : "machine-confirmed";
  }

  const staleRaw = data?.stale_after;
  let freshness: Freshness = "unknown";
  let staleAfter: string | null = null;
  if (staleRaw != null && staleRaw !== "") {
    staleAfter = String(staleRaw);
    const staleMs = parseOkfTimestamp(staleRaw);
    if (staleMs == null) {
      freshness = "malformed";
    } else if (nowMs >= staleMs) {
      freshness = "stale";
    } else {
      freshness = "fresh";
    }
  }

  // Absent status ⇒ stable (current). Unknown status is not current.
  const isCurrent =
    statusRaw == null || statusRaw === "" ? true : status === "stable";

  return {
    trustTier,
    freshness,
    staleAfter,
    status,
    supersededBy,
    generatedAt,
    currentVerifications,
    isCurrent,
  };
}

/** current_only: exclude draft/deprecated/unknown-status; follow superseded_by. */
export function isCurrentConcept(
  data: Record<string, unknown> | null | undefined,
): boolean {
  const statusRaw = data?.status;
  if (statusRaw == null || statusRaw === "") return true;
  return String(statusRaw) === "stable";
}

function normalizeVerified(
  value: unknown,
): Array<{ by: string; at: string }> {
  if (value == null || value === "") return [];
  const list = Array.isArray(value) ? value : [value];
  const out: Array<{ by: string; at: string }> = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.by == null || rec.at == null) continue;
    out.push({ by: String(rec.by), at: String(rec.at) });
  }
  return out;
}

export function isAttestedComputation(
  data: Record<string, unknown> | null | undefined,
): boolean {
  return data?.type === "Attested Computation";
}

/** Non-executing attestation metadata projection. */
export function attestationMetadata(
  data: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!isAttestedComputation(data)) return null;
  const d = data!;
  return {
    type: "Attested Computation",
    runtime: d.runtime ?? null,
    parameters: d.parameters ?? null,
    computation: d.computation ?? null,
    executor: d.executor ?? null,
    attester: d.attester ?? null,
    note: "Metadata only — this server never executes attested computations.",
  };
}
