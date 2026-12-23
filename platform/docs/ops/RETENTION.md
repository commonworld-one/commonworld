# Retention: visit logs, dumps, and the switch that turns deletion on

Owner decision 2026-12-23. Two of the jobs below delete data that cannot be brought back, so the code ships with them
**off** and nothing is deleted until the switch is set. Merging and deploying this change deletes nothing.

## The switch

`RETENTION_MODE` (a plain var in `wrangler.toml`, read by `src/retention-mode.ts`):

| value | what the jobs do |
|---|---|
| unset, `off` or anything unrecognised | nothing at all: no roll-up, no deletion, no dry run |
| `dry-run` | compute what they would delete, write one log line, delete nothing |
| `on` | delete |

Production runs `RETENTION_MODE = "on"` (owner go-ahead 2026-12-23: the scheme is approved as a whole and nothing is
older than the 90-day window before 2027-01-18, so the first runs only fold the long tail). Staging runs `dry-run`, so
its cron logs what it would delete and deletes nothing.

The window is `VISIT_RETENTION_DAYS = "90"` in both environments (unset means the old 400 days). One run at a time: both
the cron and the manual trigger take the single row in `retention_lock` (migration 0031, `src/retention-lock.ts`), so a
manual run during the nightly one is refused with `409 retention_running` instead of rolling a day up twice; a row older
than two hours is treated as a run that died and is taken over.

`POST /v1/admin/retention/run` (admin, same functions and the same mode as the cron) runs the three jobs by hand:
`{"mode": "on", "compact": {...}, "visits": {...}, "backups": {...}}`. The cleanup cron (`17 3 * * *` UTC,
`src/index.ts`) runs the same jobs and logs one line each:

```
visit logs {"mode":"dry-run","retention_days":90,"cutoff_day":"2026-09-24","days":0,"rows":0,"rolled":0,"deleted":0}
backup retention {"mode":"dry-run","kept":16,"deleted":0,"would_delete":["prod/d1/2025-11-02T030010Z.manifest.json", ...]}
```

## Visit logs (raw 90 days, daily aggregates forever)

Raw tables: `ai_bot_visits` (named AI bots) and `unnamed_agent_visits` (heuristic "unnamed agents"). Both are counters
per UTC day, bot/family, path and status; no IPs, no User-Agents, no query strings.

`pruneVisitLogs()` (`src/ai-bots.ts`), in the cleanup cron:

1. takes every day older than `VISIT_RETENTION_DAYS` (unset = 400, the old behaviour; **90** is the agreed value);
2. for each day, writes one `visit_daily` row first: hits (named and unnamed), distinct bots, distinct families,
   distinct paths, the 2xx/4xx/5xx split of the named hits, and the top 20 paths as JSON;
3. only then deletes that day's raw rows, for that day only;
4. at most 60 days per run, so one invocation stays short.

`visit_daily` is never pruned: one row per day is a few hundred bytes (ten years, about a megabyte). The roll-up is
idempotent: a day whose raw rows are gone is not rolled up again.

### What a day keeps

Owner decision 2026-12-23, the stronger variant:

* **Named AI bots** (`ai_bot_visits`): full detail, one row per bot, verified flag, category, path and status. Bounded by
  the site's real paths.
* **Unnamed clients** (`unnamed_agent_visits`): only the day's **top 20 paths** by hits. Everything else is folded into
  one `(other)` row per class, family and status, so the table does not depend on the long tail.
* **Non-200 for unnamed clients**: never a path. The request is stored as `(non-200)` with its status when it is written,
  so scanners (random 404 paths) cannot grow the table at all.

The fold happens after the day ends: `compactUnnamedVisits()` (`src/ai-bots.ts`), in the cleanup cron, takes every
finished day of `unnamed_agent_visits` that is not in `visit_compacted` yet (up to 7 days back), keeps its top 20 paths,
writes the `(other)` rows, deletes the tail, and records the day in `visit_compacted` so it is never compacted twice.
It deletes rows, so it is gated by the same `RETENTION_MODE`.

**Measured effect** (production, 2026-12-22): 5,199 unnamed rows that day, 4,941 distinct paths, 3,303 of the week's
paths seen exactly once; after the fold the day keeps 39 rows on the top 20 paths, 6 `(other)` rows and 13 `(non-200)`
rows - about 58 rows instead of 5,199. The named table that day was 3,106 rows and keeps all of them. So the inflow goes
from about 6,760 rows a day across both tables (and growing with the long tail) to about 3,100-3,200 rows a day, most of
it named bots, which is bounded by the site's own paths: a 90-day window settles near 280,000-300,000 rows instead of
passing a million at 400 days.

**What the first run frees.** Nothing today: the oldest day in both tables is 2026-10-20, so with a 90-day window the
cut-off (2026-09-24) is before the first row. The rule starts deleting around 2027-01-18. At about 3,300 rows a day the
logs settle near 300,000 rows instead of growing to 400 days.

**Unique visitors are not tracked.** Both tables are counters; nothing identifies a visitor. What the aggregates can say
is hits, distinct bots, distinct families, distinct paths, the status split and the top paths - not unique people.

## Dumps (14 days, 8 weeks, 12 months)

`pruneBackups()` (`src/backup.ts`), in the cleanup cron, works on `<env>/d1/`:

* every run of the last **14 days**;
* the newest run of each of the last **8 weeks**;
* the newest run of each of the last **12 months**;
* the newest run is never deleted, and a run's `.sql.gz` and `.manifest.json` are deleted together.

This is code, not an R2 lifecycle rule: a lifecycle rule cannot say "keep the newest of each week". The bucket rule is
still there as a backstop and **has to be raised from 35 days to about 400 days** before monthly dumps can survive a
year (owner action in the Cloudflare dashboard, with a go). Until then the 35-day rule deletes anything older, whatever
the code keeps.

## What is not covered

`daily_usage`, `idempotency_keys`, `login_links`, `sessions` keep their existing 30-day rule (`pruneOldRecords`,
`src/retention.ts`), unchanged by this decision and not gated by `RETENTION_MODE`.
