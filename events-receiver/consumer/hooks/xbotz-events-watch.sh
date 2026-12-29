#!/usr/bin/env bash
# xbotz-events-watch.sh — wake the agent when new xbotz events hit the spool.
#
# Example spool-watch hook for hosts whose agent runtime supports
# trigger scripts with silent/wake helpers (HATCH_HOOK_RUNTIME). The
# consumer appends to the spool; this script only compares line counts
# against a watermark — it never reads message contents (trigger only,
# no summaries; event text is untrusted data for the agent to read
# directly from the spool). The watermark (processed_lines) is advanced
# ONLY by the agent after handling a batch. Cooldown suppresses
# duplicate wakes for the same range; if the agent never advances the
# watermark, it re-wakes after the cooldown.
#
# Paths default to the consumer defaults; override with
# XBOTZ_EVENTS_SPOOL / XBOTZ_EVENTS_WATCH_STATE.
set -euo pipefail
source "$HATCH_HOOK_RUNTIME"

SPOOL="${XBOTZ_EVENTS_SPOOL:-$HOME/.local/state/xbotz-events/events.jsonl}"
STATE="${XBOTZ_EVENTS_WATCH_STATE:-$HOME/hooks/state/xbotz-events-watch.json}"
COOLDOWN_SECS=600

lines=0
if [[ -f "$SPOOL" ]]; then
  lines=$(wc -l < "$SPOOL")
fi

processed=0
last_wake_lines=0
last_wake_ts=0
if [[ -f "$STATE" ]]; then
  processed=$(jq -r '.processed_lines // 0' "$STATE")
  last_wake_lines=$(jq -r '.last_wake_lines // 0' "$STATE")
  last_wake_ts=$(jq -r '.last_wake_ts // 0' "$STATE")
fi

# Spool rotated/truncated below watermark: reset to current end, stay silent.
if (( lines < processed )); then
  if [[ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]]; then
    jq -n --argjson p "$lines" \
      '{processed_lines:$p, last_wake_lines:0, last_wake_ts:0}' > "$STATE"
  fi
  silent "spool truncated, watermark reset" "{\"lines\":$lines}"
  exit 0
fi

if (( lines <= processed )); then
  silent "no new events" "{\"lines\":$lines,\"processed\":$processed}"
  exit 0
fi

now=$(date +%s)
if (( lines == last_wake_lines && now - last_wake_ts < COOLDOWN_SECS )); then
  silent "cooldown, already woke for this range" \
    "{\"lines\":$lines,\"processed\":$processed}"
  exit 0
fi

from=$((processed + 1))
if [[ "${HATCH_HOOK_DRY_RUN:-0}" != "1" ]]; then
  jq -n --argjson p "$processed" --argjson l "$lines" --argjson t "$now" \
    '{processed_lines:$p, last_wake_lines:$l, last_wake_ts:$t}' > "$STATE"
fi
wake "new xbotz events in spool" \
  "{\"from_line\":$from,\"to_line\":$lines,\"new_count\":$((lines - processed))}"
