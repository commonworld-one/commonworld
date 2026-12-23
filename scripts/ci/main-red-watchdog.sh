#!/usr/bin/env bash
# main-red-watchdog.sh — keep one issue open while the default branch stays red longer than the threshold.
#
# Why: main was red from 18 to 23 December 2026 and nobody noticed for five days, because nothing on the
# repository says "this branch has been broken since yesterday". This script reads the check runs of the
# commits on main, measures how long the current red run has lasted, and opens (or updates) a single issue
# with the label "main-red" once the threshold is passed. When the head of main is green again it closes
# that issue.
#
# Read-only on code: it never pushes, merges, re-runs a job or deploys. The only write is an issue.
#
# Environment:
#   REPO               owner/name (default: commonworld-one/commonworld)
#   GH_TOKEN           token with contents:read, checks:read, issues:write
#   DRY_RUN            1 = print what it would do, change nothing
#   COMMIT             evaluate this commit instead of the head of main (testing)
#   THRESHOLD_HOURS    override both the day and the night threshold (testing)
#   REQUIRED_CHECKS    pipe-separated check names that define "red" (default below)
#   NOW_EPOCH          pretend the current time is this epoch (testing replays)
#   LOOKBACK_COMMITS   how many commits back to walk (default 60)
set -euo pipefail

REPO="${REPO:-commonworld-one/commonworld}"
DRY_RUN_RAW="${DRY_RUN:-0}"
LOOKBACK_COMMITS="${LOOKBACK_COMMITS:-60}"
DAY_HOURS="${THRESHOLD_HOURS:-2}"
NIGHT_HOURS="${THRESHOLD_HOURS:-6}"
DAY_FROM_HOUR=8    # Europe/Riga
DAY_TO_HOUR=22     # Europe/Riga
LOCAL_TZ="Europe/Riga"
LABEL="main-red"
# The checks the "main" ruleset requires. A missing check run is ignored (dependency-review only runs on
# pull requests, for example), so this list may be ahead of the ruleset without creating false alarms.
REQUIRED_CHECKS="${REQUIRED_CHECKS:-atlas|trust|Forbidden-text check (trusted)|build|links-internal|dependency-review|platform}"

case "$DRY_RUN_RAW" in 1|true|True|yes) DRY_RUN=1 ;; *) DRY_RUN=0 ;; esac
NOW_EPOCH="${NOW_EPOCH:-$(date -u +%s)}"
NAMES_JSON=$(printf '%s' "$REQUIRED_CHECKS" | jq -R 'split("|")')

say() { printf '%s\n' "$*"; }
run() { if [ "$DRY_RUN" = 1 ]; then say "[dry-run] $*"; else "$@"; fi; }

iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ; }
iso_local() { TZ="$LOCAL_TZ" date -d "@$1" +"%Y-%m-%d %H:%M %Z"; }
epoch_of() { date -u -d "$1" +%s; }
human() {
  local s=$1 h m
  h=$((s / 3600)); m=$(((s % 3600) / 60))
  if [ "$h" -gt 0 ]; then printf '%dh %02dm' "$h" "$m"; else printf '%dm' "$m"; fi
}

# --- check runs of one commit -------------------------------------------------
# Prints: red|pending|green|unknown, then a line per required check that is failing or pending.
classify() {
  gh api "repos/$REPO/commits/$1/check-runs?per_page=100" \
    | jq -r --argjson names "$NAMES_JSON" '
      [.check_runs[] | select(.name as $n | $names | index($n))] as $runs
      | if ($runs | length) == 0 then "unknown"
        elif any($runs[]; .status != "completed") then "pending"
        elif any($runs[]; (.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure")) then "red"
        else "green" end'
}

details() {
  gh api "repos/$REPO/commits/$1/check-runs?per_page=100" \
    | jq -r --argjson names "$NAMES_JSON" '
      [.check_runs[] | select(.name as $n | $names | index($n))]
      | group_by(.name) | map(max_by(.started_at // "")) | .[]
      | select(.status != "completed" or (.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure"))
      | "- `\(.name)` — \(if .status == "completed" then .conclusion else "still \(.status)" end) — \(.html_url)"'
}

commit_date() { gh api "repos/$REPO/commits/$1" --jq '.commit.committer.date'; }
commit_subject() { gh api "repos/$REPO/commits/$1" --jq '.commit.message | split("\n")[0]'; }

# --- issue bookkeeping --------------------------------------------------------
open_issues() {
  gh issue list --repo "$REPO" --label "$LABEL" --state open --json number --jq '.[].number'
}

ensure_label() {
  if ! gh label list --repo "$REPO" --limit 200 --json name --jq '.[].name' | grep -qx "$LABEL"; then
    run gh label create "$LABEL" --repo "$REPO" --color B60205 \
      --description "main is red on its required checks"
  fi
}

# --- main --------------------------------------------------------------------
HEAD_SHA="${COMMIT:-$(gh api "repos/$REPO/commits/main" --jq .sha)}"
say "repo: $REPO"
say "head: $HEAD_SHA$( [ -n "${COMMIT:-}" ] && printf ' (forced for this run)')"

HEAD_CLASS=$(classify "$HEAD_SHA")
say "head state: $HEAD_CLASS"

case "$HEAD_CLASS" in
  unknown)
    say "no required check run reported yet; nothing to do"
    exit 0 ;;
  pending)
    say "checks still running on the head of main; nothing to do"
    exit 0 ;;
  green)
    say "main is green"
    nums=$(open_issues || true)
    if [ -z "${nums:-}" ]; then
      say "no open $LABEL issue; nothing to close"
      exit 0
    fi
    for n in $nums; do
      say "closing issue #$n: main is green again at $HEAD_SHA"
      run gh issue close "$n" --repo "$REPO" --comment "main is green again at $HEAD_SHA ($(iso_local "$NOW_EPOCH")). Closing automatically; the watchdog reopens a new issue if it goes red again."
    done
    exit 0 ;;
esac

# Red. Walk back over the commits of main while they are red too: the oldest red commit in the run is
# when the current red streak started. A green or pending ancestor ends the walk (pending: cannot prove).
RED_SINCE_SHA="$HEAD_SHA"
RED_SINCE_DATE=$(commit_date "$HEAD_SHA")
mapfile -t SHAS < <(gh api "repos/$REPO/commits?sha=$HEAD_SHA&per_page=$LOOKBACK_COMMITS" --jq '.[].sha')
for sha in "${SHAS[@]:1}"; do
  [ "$sha" = "$HEAD_SHA" ] && continue
  cls=$(classify "$sha")
  say "  ancestor ${sha:0:8}: $cls"
  if [ "$cls" = "red" ]; then
    RED_SINCE_SHA="$sha"
    RED_SINCE_DATE=$(commit_date "$sha")
  else
    break
  fi
done

RED_SINCE_EPOCH=$(epoch_of "$RED_SINCE_DATE")
AGE=$((NOW_EPOCH - RED_SINCE_EPOCH))
LOCAL_HOUR=$(TZ="$LOCAL_TZ" date -d "@$NOW_EPOCH" +%-H)
if [ "$LOCAL_HOUR" -ge "$DAY_FROM_HOUR" ] && [ "$LOCAL_HOUR" -lt "$DAY_TO_HOUR" ]; then
  THRESHOLD_HOURS="$DAY_HOURS"; WINDOW="daytime"
else
  THRESHOLD_HOURS="$NIGHT_HOURS"; WINDOW="night"
fi
THRESHOLD_SECONDS=$((THRESHOLD_HOURS * 3600))

say "red since: $RED_SINCE_SHA ($(iso_local "$RED_SINCE_EPOCH"))"
say "red for: $(human "$AGE")"
say "threshold: ${THRESHOLD_HOURS}h ($WINDOW, $LOCAL_TZ)"

if [ "$AGE" -lt "$THRESHOLD_SECONDS" ]; then
  say "below the threshold; nothing to do"
  exit 0
fi

FAILING=$(details "$HEAD_SHA")
SUBJECT=$(commit_subject "$HEAD_SHA")
FAILING_NAMES=$(printf '%s\n' "$FAILING" | sed -n 's/^- `\([^`]*\)`.*/\1/p' | paste -sd '|' - | sed 's/|/, /g')
TITLE="main red for $(human "$AGE"): $FAILING_NAMES"
BODY_FILE=$(mktemp)
{
  printf 'The default branch has been red for **%s** (threshold %sh, %s, %s).\n\n' "$(human "$AGE")" "$THRESHOLD_HOURS" "$WINDOW" "$LOCAL_TZ"
  printf '## Failing required checks on the head of main\n\n'
  printf '%s\n\n' "$FAILING"
  printf '## Where\n\n'
  printf -- '- head of main: `%s` — %s\n' "$HEAD_SHA" "$SUBJECT"
  printf -- '- first red commit in this run: `%s` (%s)\n' "$RED_SINCE_SHA" "$(iso "$RED_SINCE_EPOCH")"
  printf -- '- commit: https://github.com/%s/commit/%s\n' "$REPO" "$HEAD_SHA"
  printf -- '- checks: https://github.com/%s/commit/%s/checks\n\n' "$REPO" "$HEAD_SHA"
  printf '## What to do\n\n'
  printf '1. Open the failing job from the link above. If it looks like a flake (a timeout, a network error in a third-party action, a runner that died), re-run that job first; a real failure survives a re-run.\n'
  printf '2. Fix or revert on a branch and merge as usual. Nothing here blocks a merge: this issue is the only signal.\n'
  printf '3. The watchdog closes this issue by itself as soon as the head of main is green.\n\n'
  printf '_Written by `.github/workflows/main-red-watchdog.yml` (label `%s`). One issue per incident: it is updated, not duplicated._\n' "$LABEL"
} > "$BODY_FILE"

ensure_label
EXISTING=$(open_issues 2>/dev/null | head -1 || true)
if [ -n "$EXISTING" ]; then
  say "updating open issue #$EXISTING"
  run gh issue edit "$EXISTING" --repo "$REPO" --title "$TITLE" --body-file "$BODY_FILE"
  say "issue: https://github.com/$REPO/issues/$EXISTING"
else
  say "opening a new issue"
  if [ "$DRY_RUN" = 1 ]; then
    say "[dry-run] gh issue create --title \"$TITLE\" --label $LABEL"
    say "--- body ---"; cat "$BODY_FILE"; say "------------"
  else
    gh issue create --repo "$REPO" --title "$TITLE" --body-file "$BODY_FILE" --label "$LABEL"
  fi
fi
rm -f "$BODY_FILE"
