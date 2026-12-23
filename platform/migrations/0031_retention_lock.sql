-- One row that says a retention run is in progress (src/retention-lock.ts). The cleanup cron and the manual
-- POST /v1/admin/retention/run fold, roll up and delete the same rows, so two runs at once could roll a day up twice and
-- overwrite visit_daily with numbers computed from the already folded rows. A run takes this row before it starts and
-- deletes it when it ends; a run whose row is older than the stale window may take it over, so a killed invocation
-- cannot block retention forever.
CREATE TABLE IF NOT EXISTS retention_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,
  started_at TEXT NOT NULL
);
