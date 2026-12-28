-- D1 REGISTRY_DB schema for multi-tenant bundle registry (PR #3).
CREATE TABLE bundles (
  id              TEXT PRIMARY KEY,
  slug            TEXT,
  visibility      TEXT NOT NULL CHECK (visibility IN ('public','shared','private')),
  owner_sub       TEXT,
  title           TEXT,
  description     TEXT,
  required_scope  TEXT,
  legacy_write    INTEGER NOT NULL DEFAULT 0 CHECK (legacy_write IN (0,1)),
  direct_write    INTEGER NOT NULL DEFAULT 0 CHECK (direct_write IN (0,1)),
  status          TEXT NOT NULL DEFAULT 'provisioning'
                  CHECK (status IN ('provisioning','active','suspended','deleting','deleted')),
  generation      INTEGER NOT NULL DEFAULT 1,
  index_status    TEXT,
  index_revision  TEXT,
  index_generation INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  purge_after     INTEGER,
  CHECK ((visibility = 'private') = (owner_sub IS NOT NULL)),
  CHECK (visibility <> 'shared' OR required_scope IS NOT NULL),
  CHECK (visibility = 'private' OR slug IS NULL OR slug = id)
);

CREATE UNIQUE INDEX bundles_slug_unique ON bundles(slug) WHERE slug IS NOT NULL;
CREATE INDEX bundles_owner ON bundles(owner_sub, status, id);
CREATE INDEX bundles_visibility ON bundles(visibility, status, id);
CREATE INDEX bundles_purge ON bundles(status, purge_after);

CREATE TABLE bundle_members (
  bundle_id   TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  sub         TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner','editor','contributor','reader')),
  granted_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (bundle_id, sub)
);
CREATE INDEX bundle_members_sub ON bundle_members(sub, bundle_id);

CREATE TABLE account_limits (
  sub                    TEXT PRIMARY KEY,
  max_private_bundles    INTEGER,
  max_members_per_bundle INTEGER,
  updated_at             INTEGER NOT NULL
);

CREATE TABLE registry_audit (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  actor_sub  TEXT NOT NULL,
  bundle_id  TEXT,
  action     TEXT NOT NULL,
  detail     TEXT
);
CREATE INDEX registry_audit_bundle ON registry_audit(bundle_id, at);

CREATE TABLE feedback_rate (
  sub           TEXT PRIMARY KEY,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL
);
