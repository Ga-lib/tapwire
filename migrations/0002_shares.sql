-- A public, read-only link to one captured request.
CREATE TABLE shares (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (endpoint_id, request_id)
);
