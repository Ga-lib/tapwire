CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

-- The secret, reply and forwarding settings live in the endpoint's Durable Object.
CREATE TABLE endpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX endpoints_by_workspace ON endpoints(workspace_id);

CREATE TABLE monitors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  request TEXT NOT NULL,
  assertions TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL,
  alert_url TEXT,
  is_public INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending',
  failures INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX monitors_by_workspace ON monitors(workspace_id);
CREATE INDEX monitors_due ON monitors(next_run_at);

-- No rowid: one write per check, stored in the order it is read back.
CREATE TABLE checks (
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  status INTEGER,
  ms INTEGER,
  reason TEXT,
  PRIMARY KEY (monitor_id, at)
) WITHOUT ROWID;

CREATE TABLE incidents (
  id TEXT PRIMARY KEY,
  monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  reason TEXT NOT NULL
);
CREATE INDEX incidents_by_monitor ON incidents(monitor_id, started_at);
