/** BundleStore interface — storage backends for OKF bundles. */

export interface FileHead {
  path: string;
  size: number;
  etag: string;
  updatedAt?: string;
}

export interface FileContent extends FileHead {
  body: Uint8Array;
  text?: string;
}

export interface PutResult {
  path: string;
  etag: string;
  created: boolean;
}

export interface DeleteResult {
  path: string;
  deleted: boolean;
}

export interface ChangeEvent {
  path: string;
  etag?: string;
  deleted?: boolean;
  cursor: string;
}

export interface WatchHandle {
  cursor: string;
  changes: ChangeEvent[];
}

/** Options when staging a draft file outside the live bundle root. */
export interface PutDraftOptions {
  contentType?: string;
  /**
   * Live-file ETag this draft was based on.
   * - `string`: replace that revision on apply
   * - `null`: staged as a creation (no live file expected)
   * - omitted: no base recorded (apply requires explicit ifMatch if live exists)
   */
  baseEtag?: string | null;
}

/** Options when opening a new staged proposal. */
export interface OpenProposalOptions {
  /** Account (or principal) sub that staged this proposal. */
  createdBy?: string;
}

/** Recorded base revision for a staged draft path. */
export interface DraftBaseMeta {
  /** Live ETag at staging time, or null if the path did not exist. */
  baseEtag: string | null;
}

/** Per-proposal metadata stored alongside staged drafts. */
export interface ProposalMeta {
  createdBy?: string;
}

export interface ProposalHandle {
  proposalId: string;
  draftPrefix: string;
  putDraft(
    path: string,
    body: Uint8Array,
    opts?: PutDraftOptions | string,
  ): Promise<PutResult>;
  getDraft(path: string): Promise<FileContent | null>;
  listDrafts(): Promise<string[]>;
  /** Base revision recorded when the draft was staged, if any. */
  getDraftBase(path: string): Promise<DraftBaseMeta | null>;
}

/** Filename for per-proposal draft base-revision metadata (excluded from draft paths). */
export const DRAFT_BASE_META_FILENAME = "_okf_base.json";

/** Filename for per-proposal metadata such as created_by (excluded from draft paths). */
export const PROPOSAL_META_FILENAME = "_okf_proposal.json";

export type DraftBaseManifest = Record<string, DraftBaseMeta>;

/** Normalize putDraft's third argument (opts object or legacy contentType string). */
export function normalizePutDraftOpts(
  opts?: PutDraftOptions | string,
): PutDraftOptions {
  if (opts == null) return {};
  if (typeof opts === "string") return { contentType: opts };
  return opts;
}

export function isDraftMetaFilename(name: string): boolean {
  return name === DRAFT_BASE_META_FILENAME || name === PROPOSAL_META_FILENAME;
}

export function isDraftContentPath(rel: string): boolean {
  if (!rel) return false;
  if (isDraftMetaFilename(rel)) return false;
  const slash = rel.lastIndexOf("/");
  const base = slash >= 0 ? rel.slice(slash + 1) : rel;
  return !isDraftMetaFilename(base);
}

/** Staged draft proposal summary (outside the live bundle root). */
export interface ProposalSummary {
  proposalId: string;
  paths: string[];
  updatedAt: string;
  /** Present when the proposal was staged with a known creator. */
  createdBy?: string;
}

export type FeedbackKind =
  | "stale"
  | "inaccurate"
  | "missing"
  | "contradiction"
  | "other";

export type FeedbackStatus = "open" | "resolved";

/** Actionable feedback stored outside the live bundle root. */
export interface FeedbackRecord {
  id: string;
  bundle: string;
  concept_id?: string;
  path?: string;
  kind: FeedbackKind;
  summary: string;
  details?: string;
  suggested_sources?: unknown[];
  status: FeedbackStatus;
  submitted_by: string;
  created_at: string;
  resolved_at?: string | null;
  resolved_by?: string | null;
  resolution_note?: string | null;
}

export interface FeedbackListFilter {
  status?: FeedbackStatus | "all";
  concept_id?: string;
  kind?: FeedbackKind;
  submitted_by?: string;
  limit?: number;
  cursor?: string;
}

export interface FeedbackListResult {
  items: FeedbackRecord[];
  next_cursor: string | null;
  total: number;
}

export interface BundleStore {
  listBundles(): Promise<string[]>;
  listFiles(bundleId: string, prefix?: string): Promise<string[]>;
  headFile(bundleId: string, path: string): Promise<FileHead | null>;
  getFile(bundleId: string, path: string): Promise<FileContent | null>;
  putFile(
    bundleId: string,
    path: string,
    body: Uint8Array,
    opts?: { ifMatch?: string | null; contentType?: string },
  ): Promise<PutResult>;
  deleteFile(
    bundleId: string,
    path: string,
    opts?: { ifMatch?: string | null },
  ): Promise<DeleteResult>;
  getRevision(bundleId: string): Promise<string>;
  getCursor(bundleId: string): Promise<string>;
  watchChanges(bundleId: string, cursor?: string): Promise<WatchHandle>;
  openProposal?(
    bundleId: string,
    opts?: OpenProposalOptions,
  ): Promise<ProposalHandle>;

  /** List staged proposals for a bundle (outside live root). */
  listProposals?(bundleId: string): Promise<ProposalSummary[]>;
  /** Open an existing staged proposal by id (null if missing). */
  openProposalById?(
    bundleId: string,
    proposalId: string,
  ): Promise<ProposalHandle | null>;
  /** Delete a staged proposal (entire proposal or one path). */
  deleteProposal?(
    bundleId: string,
    proposalId: string,
    path?: string,
  ): Promise<{ deleted: string[] }>;

  /** Persist a feedback record outside the live bundle root. */
  putFeedback?(bundleId: string, record: FeedbackRecord): Promise<void>;
  getFeedback?(
    bundleId: string,
    feedbackId: string,
  ): Promise<FeedbackRecord | null>;
  listFeedback?(
    bundleId: string,
    filter?: FeedbackListFilter,
  ): Promise<FeedbackListResult>;
}

export class PreconditionFailedError extends Error {
  readonly code = "PRECONDITION_FAILED";
  constructor(message = "ifMatch precondition failed") {
    super(message);
    this.name = "PreconditionFailedError";
  }
}

export class NotFoundError extends Error {
  readonly code = "NOT_FOUND";
  constructor(message = "not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

/** Opaque ids used for proposals and feedback (no path separators). */
export function guardOpaqueId(id: string, label = "id"): string {
  if (typeof id !== "string" || !id) {
    throw new Error(`${label} is required`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) {
    throw new Error(`invalid ${label}`);
  }
  return id;
}

export const FEEDBACK_KINDS: FeedbackKind[] = [
  "stale",
  "inaccurate",
  "missing",
  "contradiction",
  "other",
];

/** Size bounds for feedback payload fields (UTF-8 bytes). */
export const FEEDBACK_BOUNDS = {
  summary: 2048,
  details: 16384,
  suggestedSourcesJson: 8192,
  resolutionNote: 4096,
} as const;
