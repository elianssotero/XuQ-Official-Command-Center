PRAGMA foreign_keys = ON;

-- Provider accounts are connection records, not individual resources.
-- Credential values are intentionally NOT stored here. credential_ref may only
-- reference a future approved encrypted secret-store integration.
CREATE TABLE IF NOT EXISTS provider_connections (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  provider_key TEXT NOT NULL CHECK(length(provider_key) BETWEEN 2 AND 64),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  external_account_id TEXT NOT NULL CHECK(length(external_account_id) BETWEEN 1 AND 200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'connected', 'needs_reauthorization', 'degraded', 'disconnected')),
  scopes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(scopes_json)),
  credential_ref TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, provider_key, external_account_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_connections_owner_status
  ON provider_connections(owner_id, status, provider_key);

-- Normalized references to provider-owned resources. Provider remains the
-- source of truth; this table stores identity, safe metadata and cached status.
CREATE TABLE IF NOT EXISTS resource_inventory (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  connection_id TEXT REFERENCES provider_connections(id) ON DELETE SET NULL,
  provider_key TEXT NOT NULL CHECK(length(provider_key) BETWEEN 2 AND 64),
  resource_type TEXT NOT NULL CHECK(length(resource_type) BETWEEN 1 AND 100),
  external_resource_id TEXT NOT NULL CHECK(length(external_resource_id) BETWEEN 1 AND 240),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '',
  canonical_url TEXT,
  environment TEXT NOT NULL DEFAULT 'other' CHECK(environment IN ('production', 'staging', 'development', 'administration', 'documentation', 'other')),
  lifecycle TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle IN ('active', 'paused', 'archived')),
  status TEXT NOT NULL DEFAULT 'unknown' CHECK(status IN ('healthy', 'degraded', 'down', 'unknown', 'attention')),
  capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(capabilities_json)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  last_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_inventory_external_identity
  ON resource_inventory(owner_id, connection_id, provider_key, resource_type, external_resource_id)
  WHERE connection_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_inventory_native_identity
  ON resource_inventory(owner_id, provider_key, resource_type, external_resource_id)
  WHERE connection_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_resource_inventory_owner_workspace
  ON resource_inventory(owner_id, workspace_id, provider_key, resource_type);

CREATE INDEX IF NOT EXISTS idx_resource_inventory_owner_status
  ON resource_inventory(owner_id, status, lifecycle);

-- Sync state is separate from resource metadata so refresh cursors and failures
-- can be updated without rewriting the inventory.
CREATE TABLE IF NOT EXISTS provider_sync_state (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
  resource_type TEXT NOT NULL,
  cursor TEXT,
  status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle', 'running', 'succeeded', 'partial', 'failed')),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error_code TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(owner_id, connection_id, resource_type)
);

CREATE INDEX IF NOT EXISTS idx_provider_sync_owner_status
  ON provider_sync_state(owner_id, status, connection_id);

-- Append-only operational audit history. The application must redact details
-- before insert; database triggers prevent later mutation or deletion.
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(length(action) BETWEEN 1 AND 120),
  target_type TEXT NOT NULL CHECK(length(target_type) BETWEEN 1 AND 100),
  target_id TEXT,
  provider_key TEXT,
  result TEXT NOT NULL CHECK(result IN ('succeeded', 'failed', 'denied')),
  correlation_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_events_owner_created
  ON audit_events(owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_events_owner_target
  ON audit_events(owner_id, target_type, target_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only');
END;


-- Enforce tenant ownership across workspace/resource/connection relationships.
-- A valid foreign key alone is insufficient because each provider connection
-- and workspace is also partitioned by owner_id.
CREATE TRIGGER IF NOT EXISTS resource_inventory_owner_insert
BEFORE INSERT ON resource_inventory
WHEN
  (NEW.workspace_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM projects WHERE id = NEW.workspace_id AND owner_id = NEW.owner_id
  ))
  OR
  (NEW.connection_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM provider_connections WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
  ))
BEGIN
  SELECT RAISE(ABORT, 'resource inventory owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS resource_inventory_owner_update
BEFORE UPDATE OF owner_id, workspace_id, connection_id ON resource_inventory
WHEN
  (NEW.workspace_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM projects WHERE id = NEW.workspace_id AND owner_id = NEW.owner_id
  ))
  OR
  (NEW.connection_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM provider_connections WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
  ))
BEGIN
  SELECT RAISE(ABORT, 'resource inventory owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_sync_owner_insert
BEFORE INSERT ON provider_sync_state
WHEN NOT EXISTS (
  SELECT 1 FROM provider_connections WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider sync owner mismatch');
END;

CREATE TRIGGER IF NOT EXISTS provider_sync_owner_update
BEFORE UPDATE OF owner_id, connection_id ON provider_sync_state
WHEN NOT EXISTS (
  SELECT 1 FROM provider_connections WHERE id = NEW.connection_id AND owner_id = NEW.owner_id
)
BEGIN
  SELECT RAISE(ABORT, 'provider sync owner mismatch');
END;
