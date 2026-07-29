-- npx wrangler d1 execute trade-journal --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS trades (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  sym           TEXT    NOT NULL,
  day           TEXT    NOT NULL,          -- YYYY-MM-DD, ET trading date
  qty           REAL    NOT NULL,
  entry_px      REAL    NOT NULL,
  exit_px       REAL,
  entry_at      TEXT    NOT NULL,          -- ISO, UTC
  exit_at       TEXT,
  usd_pnl       REAL,
  -- The two fields that carry most of the edge. Written BEFORE entry.
  reason        TEXT,                      -- one sentence: why is it moving
  planned_exit  TEXT,                      -- a clock time, not a feeling
  score         INTEGER,
  blocks        TEXT,                      -- JSON array, if he overrode them
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_trades_day_sym ON trades(day, sym);

-- Every scan is kept so the app can be graded on what it surfaced, not just on
-- what he traded. A scanner nobody audits drifts.
CREATE TABLE IF NOT EXISTS scans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  et_date    TEXT NOT NULL,
  et_minutes INTEGER NOT NULL,
  payload    TEXT NOT NULL,                -- JSON ScanResult
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_scans_date ON scans(et_date);
