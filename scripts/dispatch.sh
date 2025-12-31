#!/usr/bin/env bash
# dispatch.sh — one-call integrated multi-LLM dispatch that composes the four comms-charter helpers
# AROUND the existing launch scripts, without modifying them (launch-codex.sh / launch-qwen.sh stay
# load-bearing-pristine, so wiring can never break the raw dispatch path the orchestrator relies on).
#
#   C-1  dispatch-state-packet.sh   prepend a facts-only STATE block to the brief (anti-stale-reproposal)
#   ——   launch-<agent>.sh --local  run the real agent CLI (redaction filter intact)
#   C-9  dispatch-status.sh         classify the mechanical outcome from (exit code, log tail)
#   C-3  dispatch-append-proof.sh   prove the agent actually appended its section (if --doc/--header)
#   C-8  dispatch-parse-handoff.sh  extract + validate the structured verdict (if --doc/--header)
#
# Usage:
#   dispatch.sh --agent codex|qwen --brief <file> [--doc <round-doc> --header '<section header>']
#               [--state-doc <doc>] [--require-lgtm] [--log <path>]
# The brief is fed to the agent UNCHANGED except for the prepended STATE block. Output streams to
# stdout (redacted by the launch script) and is also captured for C-9/C-3/C-8. Exit: the agent's
# exit code (0 = ran); a nonzero agent exit or a failed --require-lgtm gate is surfaced on stderr.

set -uo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

agent="" brief="" doc="" header="" state_doc="" require_lgtm=0 log=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    # Codex-B1: every value flag needs an argument — a trailing "--agent" with no value would
    # otherwise `shift 2` out of range, leave $1 unchanged, and spin forever. Guard once here.
    --agent|--brief|--doc|--header|--state-doc|--log)
      [[ $# -ge 2 ]] || { echo "dispatch: $1 needs a value" >&2; exit 2; }
      case "$1" in
        --agent) agent="$2" ;; --brief) brief="$2" ;; --doc) doc="$2" ;;
        --header) header="$2" ;; --state-doc) state_doc="$2" ;; --log) log="$2" ;;
      esac
      shift 2 ;;
    --require-lgtm) require_lgtm=1; shift ;;
    *) echo "dispatch: unknown arg '$1'" >&2; exit 2 ;;
  esac
done
case "$agent" in codex|qwen|gemini) ;; *) echo "dispatch: --agent must be codex|qwen|gemini, got '$agent'" >&2; exit 2 ;; esac
if [[ -z "$brief" || ! -f "$brief" ]]; then echo "dispatch: --brief <file> must exist, got '$brief'" >&2; exit 2; fi
if [[ -n "$doc" && -z "$header" ]] || [[ -z "$doc" && -n "$header" ]]; then
  echo "dispatch: --doc and --header must be given together" >&2; exit 2
fi

state_pkt="$ROOT_DIR/scripts/dispatch-state-packet.sh"
status_sh="$ROOT_DIR/scripts/dispatch-status.sh"
append_sh="$ROOT_DIR/scripts/dispatch-append-proof.sh"
handoff_sh="$ROOT_DIR/scripts/dispatch-parse-handoff.sh"
launch="$ROOT_DIR/scripts/launch-${agent}.sh"
[[ -x "$launch" || -f "$launch" ]] || { echo "dispatch: no launcher at $launch" >&2; exit 2; }

# Codex-B2: abort if the scratch files can't be created — never dispatch with a half-built brief.
tmp_brief="$(mktemp "${TMPDIR:-/tmp}/dispatch-brief.XXXXXX")" || { echo "dispatch: mktemp (brief) failed" >&2; exit 1; }
tmp_log="$(mktemp "${TMPDIR:-/tmp}/dispatch-log.XXXXXX")" || { echo "dispatch: mktemp (log) failed" >&2; rm -f "$tmp_brief"; exit 1; }
cleanup() { rm -f "$tmp_brief" "$tmp_log"; }
trap cleanup EXIT

# C-1: prepend a fresh STATE packet (facts-only) ahead of the brief. Best-effort — if the packet
# generator fails we still dispatch the raw brief (never block a dispatch on the prelude).
if bash "$state_pkt" ${state_doc:+--doc "$state_doc"} ${doc:+--doc "$doc"} > "$tmp_brief" 2>/dev/null; then
  printf '\n' >> "$tmp_brief"
else
  : > "$tmp_brief"
fi
# Codex-B2: the brief itself MUST make it in — a failed read here would dispatch only the STATE
# block (a contentless brief), so abort loudly instead.
cat "$brief" >> "$tmp_brief" || { echo "dispatch: failed to read brief '$brief' into the dispatch brief" >&2; exit 1; }

# Pre-dispatch baseline for C-3 (did the doc actually grow?).
since=""
[[ -n "$doc" ]] && since="$(bash "$append_sh" --count "$doc" 2>/dev/null || echo 0)"

# Run the real launcher (its own redaction filter applies). tee so C-9/C-3/C-8 can inspect the
# output without re-reading the caller's redirected stdout. PIPESTATUS[0] keeps the agent's code.
bash "$launch" --local "$tmp_brief" 2>&1 | tee "$tmp_log"
rc="${PIPESTATUS[0]}"
[[ -n "$log" ]] && cp "$tmp_log" "$log" 2>/dev/null || true

# C-9: mechanical outcome.
status_line="$(bash "$status_sh" --exit "$rc" --log "$tmp_log" 2>/dev/null || true)"
echo "dispatch[$agent]: status=${status_line:-unknown}" >&2

# C-3 + C-8: only when a round-doc + header were declared.
verdict_rc=0
if [[ -n "$doc" && -n "$header" ]]; then
  if bash "$append_sh" --verify "$doc" --header "$header" ${since:+--since "$since"} >&2 2>&1; then
    if [[ "$require_lgtm" -eq 1 ]]; then
      if bash "$handoff_sh" "$doc" "$header" --require-lgtm >/dev/null 2>&1; then
        echo "dispatch[$agent]: handoff=LGTM (machine-verified 10/10/10)" >&2
      else
        echo "dispatch[$agent]: handoff=NOT-LGTM — $(bash "$handoff_sh" "$doc" "$header" 2>&1 | tail -1)" >&2
        verdict_rc=1
      fi
    else
      v="$(bash "$handoff_sh" "$doc" "$header" --field status 2>/dev/null || echo '?')"
      echo "dispatch[$agent]: handoff status=$v" >&2
    fi
  else
    echo "dispatch[$agent]: append-proof FAILED — agent did not append '$header' to $doc" >&2
    verdict_rc=1
  fi
fi

# Exit: agent failure dominates; else the verdict gate (when --require-lgtm) ; else ok.
if [[ "$rc" -ne 0 ]]; then exit "$rc"; fi
exit "$verdict_rc"
