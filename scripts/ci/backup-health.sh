#!/usr/bin/env bash
# backup-health.sh - keep one issue open while the production D1 backup state is unhealthy.
#
# Why: the daily dump stopped on 2026-12-21 and nobody was told for three days; the only signal was
# GET /v1/admin/backups answering healthy:false. This script asks that endpoint (the same state the admin
# answer shows: newest dump age, newest restore check age, latest check result) and opens or updates one
# issue with the label "backup-health" while the answer is unhealthy, then closes it when it is healthy.
#
# Read-only on the site: the only write is an issue on this repository. It never runs a backup itself, so a
# scheduled run cannot hide the problem it reports.
#
# Environment:
#   REPO              owner/name (default: commonworld-one/commonworld)
#   GH_TOKEN          token with issues:write
#   CW_API_KEY        an admin API key for commonworld.one (repository secret BACKUP_STATUS_API_KEY)
#   CW_BASE_URL       default https://commonworld.one
#   DRY_RUN           1 = print what it would do, change nothing
#   STATUS_JSON       use this JSON instead of calling the API (testing)
set -euo pipefail

REPO="${REPO:-commonworld-one/commonworld}"
BASE="${CW_BASE_URL:-https://commonworld.one}"
DRY_RUN_RAW="${DRY_RUN:-0}"
LABEL="backup-health"
case "$DRY_RUN_RAW" in 1|true|True|yes) DRY_RUN=1 ;; *) DRY_RUN=0 ;; esac

say() { printf '%s\n' "$*"; }
run() { if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else "$@"; fi; }

if [ -n "${STATUS_JSON:-}" ]; then
  status="$STATUS_JSON"
else
  if [ -z "${CW_API_KEY:-}" ]; then
    say "backup-health: secret not configured (BACKUP_STATUS_API_KEY) - nothing checked, no issue touched"
    exit 0
  fi
  status=$(curl -sS -m 30 -H "Authorization: Bearer $CW_API_KEY" "$BASE/v1/admin/backups")
fi

healthy=$(printf '%s' "$status" | jq -r '.healthy | tostring')
if [ "$healthy" != "true" ] && [ "$healthy" != "false" ]; then
  say "backup-health: the endpoint did not answer with a backup status:"
  printf '%s\n' "$status" | head -c 400
  exit 1
fi
problems=$(printf '%s' "$status" | jq -r '(.problems // []) | join("; ")')
newest=$(printf '%s' "$status" | jq -r '.backups[0].key // "none"')
rows=$(printf '%s' "$status" | jq -r '.backups[0].total_rows // "?"')
check_ok=$(printf '%s' "$status" | jq -r 'if .latest_check.ok == null then "none" else (.latest_check.ok | tostring) end')
check_at=$(printf '%s' "$status" | jq -r '.latest_check.checked_at // "never"')


# gh issue create --label adds an existing label; it does not create one, and it fails when the label is
# missing. The label is provisioned here, before the first alert can need it (same as main-red-watchdog.sh).
ensure_label() {
  if ! gh label list --repo "$REPO" --limit 200 --json name --jq '.[].name' | grep -qx "$LABEL"; then
    run gh label create "$LABEL" --repo "$REPO" --color B60205 \
      --description "the production D1 backup state is unhealthy"
  fi
}

if [ "$DRY_RUN" = 1 ]; then
  open_issue=""
  say "[dry-run] would look up the open '$LABEL' issue"
else
  # A failed lookup is not "no open issue": creating a second alert on a transient API error would leave
  # two issues, and the recovery only closes one. Fail instead, so the run is red and says why.
  if ! open_issue=$(gh issue list --repo "$REPO" --label "$LABEL" --state open --json number --jq '.[0].number // empty'); then
    say "backup-health: could not read the open '$LABEL' issue - not touching the alert"
    exit 1
  fi
fi

if [ "$healthy" = "true" ]; then
  if [ -n "$open_issue" ]; then
    run gh issue close "$open_issue" --repo "$REPO" --comment "Healthy again: newest dump \`$newest\` ($rows rows), latest restore check ok=$check_ok at $check_at."
    say "backup-health: healthy, closed #$open_issue"
  else
    say "backup-health: healthy, nothing to do"
  fi
  exit 0
fi

body=$(cat <<EOF
The production backup state is unhealthy.

- problems: ${problems:-none reported}
- newest dump: \`$newest\` (${rows} rows)
- latest restore check: ok=$check_ok at $check_at

This issue is kept open by \`.github/workflows/backup-health.yml\` while \`GET /v1/admin/backups\` answers
\`healthy: false\`, and closed automatically when it is healthy again. Runbook: \`platform/docs/ops/BACKUP-RESTORE.md\`.
EOF
)
if [ -n "$open_issue" ]; then
  run gh issue comment "$open_issue" --repo "$REPO" --body "$body"
  say "backup-health: still unhealthy, updated #$open_issue"
else
  ensure_label
  run gh issue create --repo "$REPO" --label "$LABEL" --title "Production backups unhealthy: $problems" --body "$body"
  say "backup-health: unhealthy, opened an issue"
fi
