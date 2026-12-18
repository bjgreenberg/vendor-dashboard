#!/bin/bash
# check.sh — the truth check, as ONE script both runners execute.
#
# The GitHub workflow (.github/workflows/truth-check.yml, every two hours —
# the external backstop) and hume's hourly launchd job (scripts/truth-check/
# hume.sh — the primary since 2026-09-25, because GitHub's cron dropped slots
# and the board read "Truth check overdue" on a scheduling miss) run these
# exact steps, so the two can never drift apart:
#
#   1. fetch the board's /api/status and compare it with each covered
#      vendor's own feed (run.mjs — a code path that shares nothing with the
#      adapters; see rules.mjs);
#   2. a false green (board operational, vendor says otherwise) is rechecked
#      after the board's next collection before anything is filed;
#   3. file / refresh one GitHub issue per confirmed false green, comment
#      and close the ones that agree again;
#   4. stamp the board (POST /api/truth-check) so verification is visible —
#      a stale stamp is itself the alarm (render.js: overdue after 3 h).
#
# Environment (the contract):
#   ORIGIN                       the board, e.g. https://…workers.dev/service-status
#   GITHUB_REPOSITORY            owner/repo whose issues carry the findings
#   GH_TOKEN                     what `gh` authenticates with (issues: write)
#   TRUTH_CHECK_TOKEN            optional; without it the stamp step is skipped
#   WATCHDOG_WEBHOOK_URL         optional Slack-compatible mirror for NEW findings
#   TRUTH_CHECK_CONFIRM_DELAY_S  seconds before the confirming pass (default 600)
#   TRUTH_CHECK_REPO_DIR         the checkout (default: this script's repo)
# Runs in the CURRENT directory, which the caller makes scratch; every file it
# writes (status.json, report*.json, body.md, summary.txt, …) lands there.
#
# Exit status — the runners key on it, so it is part of the contract:
#   0  the check completed; nothing new (clean, or known findings refreshed)
#   3  the check completed and filed at least one NEW disagreement
#   *  anything else is a failure of the check itself (board unreachable,
#      gh/jq/node error) — no stamp was, or should be, written
#
# Dependencies: bash 3.2+, curl, jq, node ≥ 22, gh (authenticated via GH_TOKEN).
set -euo pipefail

: "${ORIGIN:?ORIGIN is required: the board origin, .../service-status}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required (owner/repo)}"
: "${GH_TOKEN:?GH_TOKEN is required (gh authenticates with it)}"
CONFIRM_DELAY="${TRUTH_CHECK_CONFIRM_DELAY_S:-600}"
REPO_DIR="${TRUTH_CHECK_REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
readonly EXIT_NEW_DISAGREEMENT=3

for tool in curl jq node gh; do
  command -v "$tool" >/dev/null 2>&1 || { echo "ERROR: $tool is not on PATH — the truth check cannot run" >&2; exit 2; }
done

# ── 0. the label the findings carry ──────────────────────────────────────────
gh label create truth-check --repo "$GITHUB_REPOSITORY" \
  --description "The board and the vendor disagree" --color B60205 --force >/dev/null

# ── 1. compare the board with the vendors' own feeds ─────────────────────────
curl -sf --max-time 30 "$ORIGIN/api/status" -o status.json
node "$REPO_DIR/scripts/truth-check/run.mjs" status.json "$REPO_DIR/config/vendors.json" --out report.json | tee summary.txt

# ── 2. confirm any false green after the board's next collection ─────────────
if [ "$(jq '.falseGreen | length' report.json)" = "0" ]; then
  echo "no false green on the first pass — nothing to confirm"
else
  echo "first pass: $(jq -r '[.falseGreen[].vendor] | join(", ")' report.json) — rechecking in ${CONFIRM_DELAY}s"
  sleep "$CONFIRM_DELAY"
  curl -sf --max-time 30 "$ORIGIN/api/status" -o status.json
  node "$REPO_DIR/scripts/truth-check/run.mjs" status.json "$REPO_DIR/config/vendors.json" --out report2.json | tee summary.txt
  jq --slurpfile first report.json '
    ($first[0].falseGreen | map(.vendor)) as $keep
    | .falseGreen |= [ .[] | select(.vendor as $v | ($keep | index($v)) != null) ]
  ' report2.json > report.confirmed.json
  mv report.confirmed.json report.json
  echo "confirmed: $(jq -r '[.falseGreen[].vendor] | join(", ") | if . == "" then "none" else . end' report.json)"
fi

# ── 3. file or refresh an issue per false green; close the agreed ones ───────
: > newly-filed.txt
jq -c '.falseGreen[]' report.json | while IFS= read -r fg; do
  vendor=$(jq -r '.vendor' <<<"$fg")
  {
    echo "The board renders **$vendor** as \`$(jq -r '.rendered' <<<"$fg")\` while the vendor's own feed says otherwise (truth-check $(jq -r '.checkedAt' report.json))."
    echo
    echo "Vendor evidence, read by the second-opinion rule (not the adapter):"
    echo
    jq -r '.evidence[] | "- " + .' <<<"$fg"
    echo
    jq -r '.urls[] | "- source: " + .' <<<"$fg"
    echo
    echo "What the board rendered:"
    echo
    echo '```json'
    jq --arg v "$vendor" '.records[] | select(.vendor == $v) | {severity, incidentName, description, checkedAt}' status.json
    echo '```'
    echo
    echo "_Filed automatically by the truth check. It will comment and close this issue when the board and the vendor agree again._"
  } > body.md
  number=$(gh issue list --repo "$GITHUB_REPOSITORY" --label truth-check --state open \
             --search "\"truth-check: $vendor\" in:title" --json number --jq '.[0].number // empty')
  if [ -n "$number" ]; then
    gh issue comment "$number" --repo "$GITHUB_REPOSITORY" --body-file body.md >/dev/null
    echo "refreshed #$number for $vendor"
  else
    url=$(gh issue create --repo "$GITHUB_REPOSITORY" --label truth-check \
            --title "truth-check: $vendor" --body-file body.md)
    echo "filed $url"
    echo "$vendor" >> newly-filed.txt
    if [ -n "${WATCHDOG_WEBHOOK_URL:-}" ]; then
      jq -n --arg v "$vendor" --arg u "$url" \
        '{text: "vendor-dashboard truth-check: the board says \($v) is operational; the vendor disagrees — \($u)"}' |
        curl -sf --max-time 15 -X POST -H 'Content-type: application/json' --data @- "$WATCHDOG_WEBHOOK_URL" >/dev/null \
        || echo "webhook post failed (non-fatal)"
    fi
  fi
done
gh issue list --repo "$GITHUB_REPOSITORY" --label truth-check --state open \
  --json number,title --jq '.[] | "\(.number)\t\(.title)"' |
while IFS=$'\t' read -r number title; do
  [ -n "$number" ] || continue
  vendor=${title#truth-check: }
  if ! jq -e --arg v "$vendor" '.falseGreen[] | select(.vendor == $v)' report.json >/dev/null; then
    gh issue comment "$number" --repo "$GITHUB_REPOSITORY" \
      --body "Agreed again at $(jq -r '.checkedAt' report.json): the board and $vendor's own feed now say the same thing. Closing."
    gh issue close "$number" --repo "$GITHUB_REPOSITORY"
  fi
done
new=$(wc -l < newly-filed.txt | tr -d ' ')

# ── 4. stamp the board ───────────────────────────────────────────────────────
if [ -z "${TRUTH_CHECK_TOKEN:-}" ]; then
  echo "TRUTH_CHECK_TOKEN not configured — the board keeps reading 'Not yet truth-checked'"
else
  jq '{checkedAt, covered, total, agreed, disagreements: (.falseGreen | length), falseGreen: [.falseGreen[].vendor], uncovered: (.uncovered // []), unreadable: (if (.unreadable | type) == "array" then (.unreadable | length) else null end)}' report.json > stamp.json
  code=$(curl -s --max-time 30 -o stamp-response.txt -w '%{http_code}' -X POST \
           -H "Authorization: Bearer $TRUTH_CHECK_TOKEN" -H 'Content-Type: application/json' \
           --data @stamp.json "$ORIGIN/api/truth-check")
  echo "stamp HTTP $code"; cat stamp-response.txt; echo
  [ "$code" = "204" ]
fi

# ── 4b. an alert when a vendor stays unreadable (#340, Brian 2026-11-16) ─────
# The page keeps a partly-read stamp hidden (Brian's "340 H"), so a feed the
# second opinion cannot read alerts here instead: one GitHub issue per vendor
# once it has been unreadable for UNREADABLE_ALERT_RUNS runs in a row (a
# threshold, not every miss: Discord misses about one run in four), closed when
# it reads again. The streak needs state that survives runs, so only a runner
# with TRUTH_CHECK_STATE_DIR (hume) alerts; the GitHub backstop says so and
# leaves it. Never exit 3: an unreadable feed is not a disagreement. It runs
# AFTER the stamp, so a GitHub hiccup here never withholds the board's stamp;
# under set -e it still fails the job, so health-monitor hears of it
# (HUME-MC on #197). Feed text goes into the issue as code spans, so an
# @handle inside an error message never pings anyone.
# A vendor counts when ANY of its feeds could not be read: `unreadable` (the
# verdict itself) plus `partlyUnreadable` (a source dark beside a sibling in
# trouble, which outranks it in the verdict). Counting the verdict alone reset
# the streak and closed the alert while the feed was still dark (ai-review
# 37269c9a, Codex 2026-11-17). Neither list changes the stamp above.
UNREADABLE_ALERT_RUNS="${UNREADABLE_ALERT_RUNS:-3}"
if [ -z "${TRUTH_CHECK_STATE_DIR:-}" ]; then
  echo "no TRUTH_CHECK_STATE_DIR: unreadable-feed alerts are left to the hume runner"
elif ! jq -e '.unreadable | type == "array"' report.json >/dev/null; then
  # a report with no unreadable list would reset every streak and "close on
  # recovery" every open alert: a false recovery (HUME-MC on #197)
  echo "report has no unreadable list: unreadable-feed alerts skipped this run"
elif ! jq -e '.partlyUnreadable | type == "array"' report.json >/dev/null; then
  # the same false recovery for a vendor read only in part (ai-review 37269c9a)
  echo "report has no partlyUnreadable list: unreadable-feed alerts skipped this run"
else
  mkdir -p "$TRUTH_CHECK_STATE_DIR"
  streaks="$TRUTH_CHECK_STATE_DIR/unreadable-streaks.json"
  [ -s "$streaks" ] || echo '{}' > "$streaks"
  # this run's vendors with a feed it could not read add one; every other
  # vendor drops out (reset)
  jq --slurpfile r report.json '
    . as $old
    | ($r[0].unreadable + [$r[0].partlyUnreadable[].vendor]) | unique
    | map({key: ., value: (($old[.] // 0) + 1)}) | from_entries
  ' "$streaks" > "$streaks.new"
  mv "$streaks.new" "$streaks"
  jq -r 'to_entries[] | "unreadable streak: \(.key) \(.value)"' "$streaks"
  gh label create truth-check-unreadable --repo "$GITHUB_REPOSITORY" \
    --description "A vendor's own feed could not be read for several runs" --color FBCA04 --force >/dev/null
  open_alerts=$(gh issue list --repo "$GITHUB_REPOSITORY" --label truth-check-unreadable --state open --limit 200 \
                  --json number,title --jq '.[] | "\(.number)\t\(.title)"')
  jq -r --argjson n "$UNREADABLE_ALERT_RUNS" 'to_entries[] | select(.value >= $n) | .key' "$streaks" |
  while IFS= read -r vendor; do
    [ -n "$vendor" ] || continue
    if printf '%s\n' "$open_alerts" | awk -F'\t' -v t="truth-check unreadable: $vendor" '$2 == t {f=1} END {exit !f}'; then
      continue  # already alerted; it closes when the vendor reads again
    fi
    runs=$(jq -r --arg v "$vendor" '.[$v]' "$streaks")
    {
      echo "The truth check could not read **$vendor**'s own status feed, or one of its feeds, in the last $runs runs in a row (latest $(jq -r '.checkedAt' report.json)), so the board's row for it is not being fully double-checked."
      echo
      echo "Why, from the latest run:"
      echo
      jq -r --arg v "$vendor" '((.unreadableDetail // []) + .partlyUnreadable)[] | select(.vendor == $v) | (.evidence[] | "- `" + gsub("`"; "\u0027") | gsub("\\s+"; " ") + "`"), (.urls[] | "- source: `" + gsub("`"; "\u0027") | gsub("\\s+"; " ") + "`")' report.json
      echo
      echo "_Filed automatically by the truth check after $UNREADABLE_ALERT_RUNS unreadable runs in a row. It will comment and close this issue when the feed reads again._"
    } > unreadable-body.md
    url=$(gh issue create --repo "$GITHUB_REPOSITORY" --label truth-check-unreadable \
            --title "truth-check unreadable: $vendor" --body-file unreadable-body.md)
    echo "alert filed: $url ($vendor unreadable $runs runs in a row)"
  done
  printf '%s\n' "$open_alerts" | while IFS=$'\t' read -r number title; do
    [ -n "$number" ] || continue
    vendor=${title#truth-check unreadable: }
    # Close only on a READ: on the board, covered, and no feed of it unreadable
    # (a dark source beside a sibling in trouble keeps its streak). A vendor
    # gone from config AND board closes as "no longer monitored"; one that is
    # uncovered, off the board or still unreadable stays open (Codex on #197).
    if jq -e --arg v "$vendor" 'has($v)' "$streaks" >/dev/null; then
      continue
    elif jq -e --arg v "$vendor" 'any(.records[]?; .vendor == $v)' status.json >/dev/null \
         && ! jq -e --arg v "$vendor" '(.uncovered // []) | index($v)' report.json >/dev/null; then
      gh issue comment "$number" --repo "$GITHUB_REPOSITORY" \
        --body "Read again at $(jq -r '.checkedAt' report.json): $vendor's own feed answered. Closing."
      gh issue close "$number" --repo "$GITHUB_REPOSITORY"
    elif ! jq -e --arg v "$vendor" '((.notOnBoard // []) + (.uncovered // [])) | index($v)' report.json >/dev/null; then
      gh issue comment "$number" --repo "$GITHUB_REPOSITORY" \
        --body "$vendor is no longer monitored (not in config, not on the board) at $(jq -r '.checkedAt' report.json). Closing without a read."
      gh issue close "$number" --repo "$GITHUB_REPOSITORY"
    fi
  done
fi

# ── 5. one loud line per NEW false green; the exit status carries it ─────────
if [ "$new" != "0" ]; then
  echo "$new new disagreement(s) filed — see the truth-check issues"
  cat summary.txt
  exit "$EXIT_NEW_DISAGREEMENT"
fi
exit 0
