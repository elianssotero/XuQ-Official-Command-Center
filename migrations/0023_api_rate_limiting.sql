PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS api_rate_limit_buckets (
  owner_id TEXT NOT NULL,
  route_key TEXT NOT NULL CHECK(length(route_key) BETWEEN 1 AND 40),
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 1 CHECK(request_count BETWEEN 1 AND 1000000),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(owner_id, route_key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_api_rate_limit_window ON api_rate_limit_buckets(window_start);

CREATE TRIGGER IF NOT EXISTS api_rate_limit_cleanup
AFTER INSERT ON api_rate_limit_buckets
BEGIN
  DELETE FROM api_rate_limit_buckets WHERE window_start < unixepoch() - 86400;
END;
