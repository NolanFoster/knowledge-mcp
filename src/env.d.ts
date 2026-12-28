interface Env {
  BUNDLE_INDEX: DurableObjectNamespace;
  MCP_OBJECT: DurableObjectNamespace;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<{
    bundleId: string;
    path: string;
    hintEtag?: string;
    deleted?: boolean;
    generation?: number;
  }>;
  /** Optional: enables multi-tenant registry mode. */
  REGISTRY_DB?: D1Database;
  AUTH_TOKEN?: string;
  OKF_ALLOW_WRITES?: string;
  OKF_ALLOW_FEEDBACK?: string;
  OAUTH_AUDIENCE?: string;
  OAUTH_JWKS_URL?: string;
  OAUTH_UPGRADE_URL?: string;
  OAUTH_ISSUER?: string;
  OKF_ALLOWED_SUBJECTS?: string;
  /** OAuth client id of the /bundles page. Unset disables the page. */
  WEB_CLIENT_ID?: string;
  /** Token subjects that may manage catalog bundles on the /bundles page. */
  OKF_ADMIN_SUBJECTS?: string;
  /** "sha256" when the issuer's sub is the SHA-256 hex of the lowercase email. */
  OKF_SUBJECT_FROM_EMAIL?: string;
  OKF_BUNDLE_IDS?: string;
  OKF_DIRECT_WRITE_BUNDLES?: string;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
  OKF_REQUIRE_CREATE_SCOPE?: string;
  OKF_PUBLIC_ANONYMOUS_READ?: string;
  OKF_ADMIN_PRIVATE_READ?: string;
  OKF_DEFAULT_MAX_PRIVATE_BUNDLES?: string;
  OKF_DEFAULT_MAX_MEMBERS_PER_BUNDLE?: string;
  OKF_FEEDBACK_PER_HOUR?: string;
  OKF_LEGACY_IMPORT_VISIBILITY?: string;
  OKF_LEGACY_IMPORT_REQUIRED_SCOPE?: string;
  OKF_REQUIRE_AT_JWT?: string;
}
