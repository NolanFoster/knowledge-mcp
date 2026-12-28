interface Env {
  BUNDLE_INDEX: DurableObjectNamespace;
  MCP_OBJECT: DurableObjectNamespace;
  BUNDLES: R2Bucket;
  DIRTY_PATHS?: Queue<{
    bundleId: string;
    path: string;
    hintEtag?: string;
    deleted?: boolean;
  }>;
  AUTH_TOKEN?: string;
  OKF_ALLOW_WRITES?: string;
  OKF_ALLOW_FEEDBACK?: string;
  OAUTH_AUDIENCE?: string;
  OAUTH_JWKS_URL?: string;
  OAUTH_UPGRADE_URL?: string;
  OAUTH_ISSUER?: string;
  OKF_ALLOWED_SUBJECTS?: string;
  OKF_BUNDLE_IDS?: string;
  OKF_MAX_FRONTMATTER_BYTES?: string;
  OKF_MAX_FILE_BYTES?: string;
  OKF_MAX_BUNDLE_BYTES?: string;
  OKF_MAX_BUNDLE_FILES?: string;
}
