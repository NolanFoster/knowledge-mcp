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

export interface ProposalHandle {
  proposalId: string;
  draftPrefix: string;
  putDraft(path: string, body: Uint8Array, contentType?: string): Promise<PutResult>;
  getDraft(path: string): Promise<FileContent | null>;
  listDrafts(): Promise<string[]>;
}

/** Staged draft proposal summary (outside the live bundle root). */
export interface ProposalSummary {
  proposalId: string;
  paths: string[];
  updatedAt: string;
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
  openProposal?(bundleId: string): Promise<ProposalHandle>;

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
