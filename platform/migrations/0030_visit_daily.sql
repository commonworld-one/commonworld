-- Daily visit aggregates (owner decision 2026-12-23): the raw visit logs (ai_bot_visits, unnamed_agent_visits) are
-- pruned after a retention window, and what they said about a day is kept here forever. One row per UTC day, a few
-- hundred bytes, so ten years is about a megabyte. Written by the roll-up in src/ai-bots.ts, which runs on the day
-- before that day's raw rows are deleted (nothing is deleted unless its aggregate is written first).
CREATE TABLE IF NOT EXISTS visit_daily (
  day TEXT PRIMARY KEY,             -- YYYY-MM-DD (UTC)
  named_hits INTEGER NOT NULL,      -- ai_bot_visits.count summed over the day (named AI bots)
  unnamed_hits INTEGER NOT NULL,    -- unnamed_agent_visits.count summed over the day (heuristic "unnamed agents")
  bots INTEGER NOT NULL,            -- distinct named bots seen that day
  families INTEGER NOT NULL,        -- distinct HTTP-client families among the unnamed visitors
  paths INTEGER NOT NULL,           -- distinct paths, both tables, before the day was compacted
  status_2xx INTEGER NOT NULL,      -- named hits answered 2xx
  status_4xx INTEGER NOT NULL,      -- named hits answered 4xx
  status_5xx INTEGER NOT NULL,      -- named hits answered 5xx
  top_paths TEXT NOT NULL,          -- JSON array [{path, hits}], at most 20, highest first
  rolled_at TEXT NOT NULL           -- ISO 8601 UTC, when this row was written
);

-- Which days of unnamed_agent_visits have already been compacted (src/ai-bots.ts compactUnnamedVisits): the day's top
-- paths stay, the long tail becomes one '(other)' row per class, family and status, so a finished day never grows and
-- is never compacted twice.
CREATE TABLE IF NOT EXISTS visit_compacted (
  day TEXT PRIMARY KEY,             -- YYYY-MM-DD (UTC)
  rows_before INTEGER NOT NULL,
  rows_after INTEGER NOT NULL,
  compacted_at TEXT NOT NULL
);
