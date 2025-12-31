#!/usr/bin/env bash
# dispatch-status.sh — classify the MECHANICAL outcome of a dispatch (did the agent CLI run at
# all?), distinct from C-3 (did it append?) and C-8 (what's the verdict?).
#
# Comms charter C-9. When launch-codex/launch-qwen exit nonzero (quota gone, auth, network,
# timeout, crash) the round silently produces no verdict and the orchestrator can't tell why. This
# maps (exit code, log tail) → a small status vocabulary + a retryable hint, so the orchestrator
# can branch: retry transient (rate-limited/timeout/network), switch model/escalate on persistent
# (quota-exhausted/auth-failed), or investigate (dispatch-failed).
#
# IMPORTANT (learned from auditing real logs): "quota"/"401"/"429"/"rate limit" appear THOUSANDS of
# times in normal agent output (reviews discussing rate-limit handling, briefs mentioning quota).
# So classification gates on the EXIT CODE first — exit 0 is `ok` no matter what the body says — and
# only scans the LAST few lines (where a CLI's fatal error lands) when the exit code is nonzero.
#
# Usage:
#   dispatch-status.sh --exit <code> --log <file> [--field status|reason|retryable] [--tail N]
# Exit: 0 when status==ok · 1 when not ok (a failure was classified) · 2 usage error.
# Default output: "<status>\t<retryable>\t<reason>".

set -uo pipefail

code="" log="" field="" tail_n=15 have_code=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --exit) [[ -z "${2:-}" ]] && { echo "dispatch-status: --exit needs a number" >&2; exit 2; }; code="$2"; have_code=1; shift 2 ;;  # Codex-B1
    --log)  log="${2:-}"; [[ -z "$log" ]] && { echo "dispatch-status: --log needs a path" >&2; exit 2; }; shift 2 ;;
    --field) field="${2:-}"; [[ -z "$field" ]] && { echo "dispatch-status: --field needs status|reason|retryable" >&2; exit 2; }; shift 2 ;;
    --tail) [[ -z "${2:-}" ]] && { echo "dispatch-status: --tail needs a number" >&2; exit 2; }; tail_n="$2"; shift 2 ;;  # Codex-B1
    *) echo "dispatch-status: unknown arg '$1'" >&2; exit 2 ;;
  esac
done
if [[ "$have_code" -eq 0 || -z "$code" ]]; then echo "dispatch-status: --exit <code> is required" >&2; exit 2; fi
if ! [[ "$code" =~ ^[0-9]+$ ]]; then echo "dispatch-status: --exit must be a number, got '$code'" >&2; exit 2; fi
# Codex-B2: a non-numeric --tail would make `tail -n` fail → empty scan → silently downgrade a real
# fatal signature to dispatch-failed. Reject it up front.
if ! [[ "$tail_n" =~ ^[1-9][0-9]*$ ]]; then echo "dispatch-status: --tail must be a positive integer, got '$tail_n'" >&2; exit 2; fi

status="" reason="" retryable=""

if [[ "$code" -eq 0 ]]; then
  status="ok"; retryable="no"; reason="dispatch completed (exit 0)"
else
  # Only the tail — a CLI's fatal message lands at the end; the body is the agent's own content.
  tail_txt=""
  [[ -n "$log" && -f "$log" ]] && tail_txt="$(tail -n "$tail_n" "$log" 2>/dev/null)"
  shopt -s nocasematch
  if   [[ "$tail_txt" =~ unpurchased|insufficient_quota|insufficientquota|quota[[:space:]]*(exceeded|exhausted)|out[[:space:]]*of[[:space:]]*quota|billing ]]; then
    status="quota-exhausted"; retryable="no";  reason="quota/billing exhausted — switch model or top up"
  # Qwen-F1 + Codex-R2-residual: a bare 429/401/403 must NOT match a line number ("line 429: too
  # many parser frames"), a stack ref ("parser.js:401: client state"), a URL path ("/v403/"), or
  # "1429ms". Match the FULL status phrases standalone (they're unambiguous: "too many requests",
  # "unauthorized", "forbidden"); a bare code counts ONLY with explicit http/status/code/response
  # context. The loose "code + (too|client)" alternative was redundant (the full phrase already
  # matches "429 Too Many Requests") and is what produced the "429: too"/"401: client" false hits,
  # so it is removed. Anything else falls through to dispatch-failed.
  elif [[ "$tail_txt" =~ rate[[:space:]_-]*limit|too[[:space:]]*many[[:space:]]*requests|(http|status|code|response)[^0-9a-zA-Z]+429([^0-9a-zA-Z]|$) ]]; then
    status="rate-limited";    retryable="yes"; reason="rate limited (429) — back off and retry"
  elif [[ "$tail_txt" =~ unauthorized|access[[:space:]]*denied|accessdenied|invalid[[:space:]]*api[[:space:]]*key|authentication[[:space:]]*fail|forbidden|(http|status|code|response)[^0-9a-zA-Z]+(401|403)([^0-9a-zA-Z]|$) ]]; then
    status="auth-failed";     retryable="no";  reason="auth/permission failure — check token"
  elif [[ "$tail_txt" =~ timed[[:space:]]*out|timeout|etimedout|deadline[[:space:]]*exceeded ]]; then
    status="timeout";         retryable="yes"; reason="dispatch timed out — retry"
  elif [[ "$tail_txt" =~ econnrefused|enotfound|getaddrinfo|socket[[:space:]]*hang[[:space:]]*up|network[[:space:]]*error|connection[[:space:]]*reset ]]; then
    status="network-error";   retryable="yes"; reason="network error — retry"
  else
    # Qwen-F2: unknown failure is fail-safe NON-retryable — force investigation, never silently
    # auto-retry an unclassified failure (retryable=maybe was not a branchable answer).
    status="dispatch-failed"; retryable="no"; reason="nonzero exit ($code), no known signature — investigate the log (not auto-retried)"
  fi
  shopt -u nocasematch
fi

case "$field" in
  status)    printf '%s\n' "$status" ;;
  reason)    printf '%s\n' "$reason" ;;
  retryable) printf '%s\n' "$retryable" ;;
  "")        printf '%s\t%s\t%s\n' "$status" "$retryable" "$reason" ;;
  *) echo "dispatch-status: --field must be status|reason|retryable, got '$field'" >&2; exit 2 ;;
esac

[[ "$status" == "ok" ]] && exit 0 || exit 1
