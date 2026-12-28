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
