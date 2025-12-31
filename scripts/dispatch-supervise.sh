#!/usr/bin/env bash
# dispatch-supervise.sh
# Wraps scripts/launch-{codex,qwen,gemini}.sh with the completion contract that
# the bare launchers do not provide.
#
# Why this exists (2026-08-07):
#   Session b954a421 dispatched four parallel lines to host sessions. All four
#   wedged on their first `Bash` call waiting for a permission prompt nobody
#   could answer, and produced zero output over 4.5 hours. Moving to the
#   headless `launch-*.sh` path fixes that specific wedge, but Codex's round-2
#   audit named the modes it does NOT fix:
#     - provider/network hang (Qwen returned EHOSTUNREACH mid-run once)
#     - final delivery only in the transcript tail, where it gets truncated
#     - no wall-clock ceiling, so a hung child blocks the batch forever
#     - no machine-readable "did this finish, and how" receipt
#
# Contract enforced here:
#   1. Hard wall-clock deadline. On expiry the whole process group is killed
#      (TERM, then KILL), not just the direct child.
#   2. Final delivery lands in its own file, never scraped from the transcript.
#      Codex gets CODEX_LAST_MESSAGE; for every other agent the write-to-file
#      instruction is appended to the brief here rather than left to whoever
#      wrote it. Either way we fail closed if no delivery appears.
#   3. Once the self-freeze and the argument and preflight checks have passed
#      -- a failure there ends this process with a message on stderr, a
#      non-zero exit (1 or 2 from the checks themselves) and no receipt -- a
#      receipt.json is written on every path this process can observe:
#      success, launcher failure, timeout, and HUP/INT/TERM (which also reap the
#      child tree; further HUP/INT/TERM during that cleanup are ignored and the
#      receipt records the first). SIGKILL and power loss cannot be covered and
#      are not claimed. Handlers are installed before output preparation and
#      before any launcher starts. A caught signal before the receipt path is
#      initialized exits 143 with an explicit stderr diagnostic and no receipt;
#      no launcher has started at that point. Once the path is set, early
#      receipts use launcherExit/stallSeconds null and zero output bytes if no
#      child has started. A receipt write failure is reported on stderr. Fatal
#      signals before handler installation remain outside this contract.
#      The receipt is JSON whatever
#      the label, brief or outdir hold (quotes, backslashes, control
#      characters), and its string fields read back byte for byte as long as
#      those are valid UTF-8. Bytes that are not valid UTF-8 are written as
#      they are, so then the file may not be valid JSON text and nothing is
#      promised about reading it back (#1158).
#   4. Heartbeat: log size is sampled every 5s while the child runs, and the
#      receipt reports `stallSeconds` — how long the log went silent before
#      the run ended. Separate from the delivery file on purpose: a run can
#      deliver and still have stalled for most of its wall clock.
#   5. Optional target-HEAD preflight happens before the launcher starts. A
#      stale review worktree therefore cannot consume a model run.
#   6. The supervisor re-execs a private snapshot before parsing work. Editing
#      this source file cannot corrupt an already-running receipt path.
#
# Deliberately NOT done here: retry. A rerun after partial work can double-write
# a worktree. The receipt records the failure class instead and the caller decides:
# `networkErrorSeen` (retry may help) and `quotaErrorSeen` (retry cannot help until
# the provider window rolls over) are separate flags for exactly that reason.
#
# Usage:
#   scripts/dispatch-supervise.sh --label P1-ase --agent codex \
#     --brief .tmp/session-cleanup-r2/P1/brief.md \
#     --outdir .tmp/session-cleanup-r2/P1 [--deadline 3600] \
#     [--expect-head <40-char-sha> [--target-worktree <path>]] \
#     [-- <extra launcher args>]
#
# Exit: 0 delivery present and launcher exited 0; 1 launcher failed;
#       124 deadline expired; 2 usage error; 3 launcher ok but no delivery.
#
# Tests: scripts/dispatch-supervise.test.sh

set -uo pipefail

# Freeze the implementation before doing any real work. Bash reads script files
# incrementally; rewriting the source while a long-running child is active can
# move the reader offset into new bytes (the 2026-08-10 incident surfaced as
# `line 203: o: command not found`) and skip the receipt path. Re-executing an
# isolated snapshot makes the active run independent of later source edits.
SUPERVISOR_SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)" || exit 1
SUPERVISOR_SOURCE_PATH="$SUPERVISOR_SOURCE_DIR/$(basename "${BASH_SOURCE[0]}")"
if [ "${DISPATCH_SUPERVISE_SNAPSHOT_PATH:-}" != "$SUPERVISOR_SOURCE_PATH" ]; then
  SUPERVISOR_SNAPSHOT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dispatch-supervise.XXXXXX")" || {
    printf 'dispatch-supervise: could not create self-freeze directory\n' >&2
    exit 1
  }
  # macOS exposes the same temp root as both /var and /private/var. Canonicalize
  # before exporting the re-exec marker or the snapshot mistakes itself for the
  # original and recursively snapshots forever.
  SUPERVISOR_SNAPSHOT_DIR="$(cd "$SUPERVISOR_SNAPSHOT_DIR" && pwd -P)"
  SUPERVISOR_SNAPSHOT_PATH="$SUPERVISOR_SNAPSHOT_DIR/dispatch-supervise.sh"
  if ! cp "$SUPERVISOR_SOURCE_PATH" "$SUPERVISOR_SNAPSHOT_PATH"; then
    rmdir "$SUPERVISOR_SNAPSHOT_DIR" 2>/dev/null || true
    printf 'dispatch-supervise: could not create self-freeze snapshot\n' >&2
    exit 1
  fi
  export DISPATCH_SUPERVISE_SNAPSHOT_PATH="$SUPERVISOR_SNAPSHOT_PATH"
  export DISPATCH_SUPERVISE_SNAPSHOT_DIR="$SUPERVISOR_SNAPSHOT_DIR"
  export DISPATCH_SUPERVISE_ORIGINAL_ROOT="$(cd "$SUPERVISOR_SOURCE_DIR/.." && pwd)"
  exec bash "$SUPERVISOR_SNAPSHOT_PATH" "$@"
  SNAPSHOT_EXEC_EXIT=$?
  rm -f "$SUPERVISOR_SNAPSHOT_PATH"
  rmdir "$SUPERVISOR_SNAPSHOT_DIR" 2>/dev/null || true
  printf 'dispatch-supervise: could not execute self-freeze snapshot\n' >&2
  exit "$SNAPSHOT_EXEC_EXIT"
fi

SUPERVISOR_TEMP_ROOT="$(cd "${TMPDIR:-/tmp}" && pwd -P)" || exit 1
if [ -z "${DISPATCH_SUPERVISE_SNAPSHOT_DIR:-}" ] ||
   [ -z "${DISPATCH_SUPERVISE_ORIGINAL_ROOT:-}" ] ||
   [ "$DISPATCH_SUPERVISE_SNAPSHOT_DIR" != "$SUPERVISOR_SOURCE_DIR" ]; then
  printf 'dispatch-supervise: invalid self-freeze environment\n' >&2
  exit 1
fi
case "$SUPERVISOR_SOURCE_DIR" in
  "$SUPERVISOR_TEMP_ROOT"/dispatch-supervise.??????) ;;
  *)
    printf 'dispatch-supervise: unsafe self-freeze snapshot path: %s\n' "$SUPERVISOR_SOURCE_DIR" >&2
    exit 1
    ;;
esac
cleanup_supervisor_snapshot() {
  rm -f "$DISPATCH_SUPERVISE_SNAPSHOT_PATH"
  rmdir "$DISPATCH_SUPERVISE_SNAPSHOT_DIR" 2>/dev/null || true
}
trap cleanup_supervisor_snapshot EXIT

ROOT_DIR="$DISPATCH_SUPERVISE_ORIGINAL_ROOT"

LABEL=""
AGENT=""
BRIEF=""
OUTDIR=""
DEADLINE=3600
EXPECT_HEAD=""
TARGET_WORKTREE=""
EXTRA=()

while [ $# -gt 0 ]; do
  case "$1" in
    --label) LABEL="${2:-}"; shift 2 ;;
    --agent) AGENT="${2:-}"; shift 2 ;;
    --brief) BRIEF="${2:-}"; shift 2 ;;
    --outdir) OUTDIR="${2:-}"; shift 2 ;;
    --deadline) DEADLINE="${2:-}"; shift 2 ;;
    --expect-head) EXPECT_HEAD="${2:-}"; shift 2 ;;
    --target-worktree) TARGET_WORKTREE="${2:-}"; shift 2 ;;
    --) shift; EXTRA=("$@"); break ;;
    *) printf 'dispatch-supervise: unknown argument %s\n' "$1" >&2; exit 2 ;;
  esac
done

for required in LABEL AGENT BRIEF OUTDIR; do
  if [ -z "${!required}" ]; then
    printf 'dispatch-supervise: --%s is required\n' "$(echo "$required" | tr 'A-Z' 'a-z')" >&2
    exit 2
  fi
done

case "$AGENT" in
  codex|qwen|gemini) ;;
  *) printf 'dispatch-supervise: --agent must be codex|qwen|gemini, got %s\n' "$AGENT" >&2; exit 2 ;;
esac

if [ ! -f "$BRIEF" ]; then
  printf 'dispatch-supervise: brief not found: %s\n' "$BRIEF" >&2
  exit 2
fi

case "$DEADLINE" in
  ''|*[!0-9]*) printf 'dispatch-supervise: --deadline must be integer seconds, got %s\n' "$DEADLINE" >&2; exit 2 ;;
esac
# JSON numbers take no leading zeros, so `007` is written as 7 (#1158). Nine
# digits is policy: it keeps `10#` far from overflowing bash arithmetic.
if [ "${#DEADLINE}" -gt 9 ]; then
  printf 'dispatch-supervise: --deadline must be at most 9 digits (policy), got %s\n' "$DEADLINE" >&2
  exit 2
fi
DEADLINE=$((10#$DEADLINE))

if [ -n "$TARGET_WORKTREE" ] && [ -z "$EXPECT_HEAD" ]; then
  printf 'dispatch-supervise: --target-worktree requires --expect-head\n' >&2
  exit 2
fi

if [ -n "$EXPECT_HEAD" ]; then
  EXPECT_HEAD="$(printf '%s' "$EXPECT_HEAD" | tr 'A-F' 'a-f')"
  case "$EXPECT_HEAD" in
    *[!0-9a-f]*)
      printf 'dispatch-supervise: --expect-head must be a 40-character hexadecimal commit SHA, got %s\n' "$EXPECT_HEAD" >&2
      exit 2
      ;;
  esac
  if [ "${#EXPECT_HEAD}" -ne 40 ]; then
    printf 'dispatch-supervise: --expect-head must be a 40-character hexadecimal commit SHA, got %s\n' "$EXPECT_HEAD" >&2
    exit 2
  fi

  if [ -z "$TARGET_WORKTREE" ]; then
    TARGET_WORKTREE="$PWD"
  fi
  if [ ! -d "$TARGET_WORKTREE" ]; then
    printf 'dispatch-supervise: target worktree not found: %s\n' "$TARGET_WORKTREE" >&2
    exit 2
  fi
  TARGET_WORKTREE="$(cd "$TARGET_WORKTREE" && pwd)"
  ACTUAL_HEAD="$(git -C "$TARGET_WORKTREE" rev-parse --verify HEAD 2>/dev/null)" || {
    printf 'dispatch-supervise: target is not a readable git worktree: %s\n' "$TARGET_WORKTREE" >&2
    exit 2
  }
  if [ "$ACTUAL_HEAD" != "$EXPECT_HEAD" ]; then
    printf 'dispatch-supervise: target HEAD mismatch; expected %s, actual %s, target %s\n' \
      "$EXPECT_HEAD" "$ACTUAL_HEAD" "$TARGET_WORKTREE" >&2
    exit 2
  fi
fi

LAUNCHER="$ROOT_DIR/scripts/launch-$AGENT.sh"
if [ ! -f "$LAUNCHER" ]; then
  printf 'dispatch-supervise: launcher not found: %s\n' "$LAUNCHER" >&2
  exit 2
fi

# #1361: preflight deny manifests against the actual delivery/log paths before truncation.
DENY_DISPATCH=0
for deny_arg in "${EXTRA[@]+"${EXTRA[@]}"}"; do
  case "$deny_arg" in --manifest|--manifest=*|--deny-read|--deny-read=*) DENY_DISPATCH=1 ;; esac
done
if [ "$DENY_DISPATCH" = 1 ]; then
  if [ "$AGENT" != codex ]; then
    echo 'DENY_UNSUPPORTED_MODE' >&2
    exit 2
  fi
  LOG="$OUTDIR/run.log" DELIVERY="$OUTDIR/delivery.md" CODEX_LAST_MESSAGE="$OUTDIR/delivery.md" \
    /usr/bin/python3 -I "$ROOT_DIR/scripts/launcher-deny-read.py" preflight --local "$BRIEF" "${EXTRA[@]}" || exit $?
fi

# Puts "$1", escaped for the inside of a JSON string, in JSON_ESCAPED: backslash
# and quote first, then every byte below 0x20. Bytes from 0x80 up pass through,
# so valid UTF-8 stays valid. LC_ALL=C comes before any matching -- in a UTF-8
# locale the control range misses tab through CR. No command substitution, and
# the three receipt strings are escaped before the child starts, so the normal
# signal path does no serializing (#1158). The early path must finish escaping
# before it can publish a receipt (#1164).
json_escape() {
  local LC_ALL=C
  local s="$1" out="" c i n
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  case "$s" in
    *[$'\001'-$'\037']*) ;;
    *) JSON_ESCAPED=$s; return ;;
  esac
  n=${#s}
  for ((i = 0; i < n; i++)); do
    c=${s:i:1}
    case "$c" in
      $'\n') out+='\n' ;;
      $'\r') out+='\r' ;;
      $'\t') out+='\t' ;;
      [$'\001'-$'\037']) printf -v c '\\u%04x' "'$c"; out+=$c ;;
      *) out+=$c ;;
    esac
  done
  JSON_ESCAPED=$out
}

# Belt and braces for the no-group-leader path: collect descendants by walking
# ppid links, deepest first, so a kill cannot orphan a subtree.
descendants_of() {
  local root="$1" queue=("$1") out=() cur kids
  while [ ${#queue[@]} -gt 0 ]; do
    cur="${queue[0]}"
    queue=("${queue[@]:1}")
    kids=$(ps -eo pid,ppid | awk -v p="$cur" '$2==p{print $1}')
    for k in $kids; do
      out+=("$k")
      queue+=("$k")
    done
  done
  # deepest last in discovery order → reverse so children die before parents
  local i
  for ((i = ${#out[@]} - 1; i >= 0; i--)); do printf '%s\n' "${out[i]}"; done
}

kill_tree() { # signal
  local sig="$1" pid
  if [ "$GROUP_LEADER" = 1 ]; then
    kill "-$sig" "-$CHILD" 2>/dev/null && return 0
  fi
  for pid in $(descendants_of "$CHILD"); do
    kill "-$sig" "$pid" 2>/dev/null
  done
  kill "-$sig" "$CHILD" 2>/dev/null
}

# Install these handlers before output preparation and launcher startup.
# They handle an unknown receipt path and a launcher not yet started (#1164).
#
# Later fatal signals are ignored, not reset, from the handler's first
# statement on (#1157). `trap -` restored the default action, so a second
# signal of another kind during the grace period below -- a Ctrl-C followed
# by closing the terminal, or a batch system sending TERM after INT -- killed
# the supervisor outright: no receipt, no KILL escalation, a TERM-resistant
# tree left running. A repeat of the same signal was harmless only because
# bash blocks it while that signal's own trap runs. Nothing is restored before
# `exit 143`: the EXIT cleanup runs after the receipt, and a default action
# there would reopen the window. Helpers the handler starts inherit the
# ignore, so a terminal's second Ctrl-C to the whole group cannot cut the
# grace sleep short either -- with a no-op trap instead, it would. The receipt
# records the first signal.
on_fatal_signal() {
  trap '' HUP INT TERM
  local sig="$1" pending_child="${!:-}" ended logb=0 delb=0
  # A signal can arrive after `&` but before CHILD=$!. Before spawn, $! is
  # empty or still the previous asynchronous pid; neither belongs to this run.
  if [ -z "$CHILD" ] && [ "$LAUNCHING" = 1 ] &&
     [ -n "$pending_child" ] && [ "$pending_child" != "$PREVIOUS_ASYNC_PID" ]; then
    CHILD=$pending_child
  fi
  if [ -n "$CHILD" ]; then
    kill_tree TERM 2>/dev/null
    sleep 2
    kill_tree KILL 2>/dev/null
  fi
  if [ -z "$RECEIPT" ]; then
    printf '[dispatch-supervise] status=signalled(%s) — launcher not started; receipt unavailable before output path initialization\n' "$sig" >&2
    exit 143
  fi
  # The path may be known before the normal escaper has finished. Further
  # signals are already ignored, so partial serialized fields are never used.
  if [ "$RECEIPT_JSON_READY" != 1 ]; then
    json_escape "$LABEL"; LABEL_JSON=$JSON_ESCAPED
    json_escape "$BRIEF"; BRIEF_JSON=$JSON_ESCAPED
    json_escape "$DELIVERY"; DELIVERY_JSON=$JSON_ESCAPED
  fi
  ended=$(date +%s)
  # No launcher means no output from this run, even if a previous run left
  # delivery/log files that startup has not cleared yet.
  if [ -n "$CHILD" ]; then
    [ -f "$LOG" ] && logb=$(wc -c < "$LOG" | tr -d ' ')
    [ -f "$DELIVERY" ] && delb=$(wc -c < "$DELIVERY" | tr -d ' ')
  fi
  if ! cat > "$RECEIPT" <<JSON
{
  "label": "$LABEL_JSON",
  "agent": "$AGENT",
  "brief": "$BRIEF_JSON",
  "status": "signalled",
  "signal": "$sig",
  "exitCode": 143,
  "launcherExit": null,
  "timedOut": false,
  "deadlineSeconds": $DEADLINE,
  "durationSeconds": $((ended - STARTED_EPOCH)),
  "deliveryFile": "$DELIVERY_JSON",
  "deliveryBytes": $delb,
  "logBytes": $logb,
  "networkErrorSeen": false,
  "quotaErrorSeen": false,
  "stallSeconds": null
}
JSON
  then
    printf '[dispatch-supervise] status=signalled(%s) — receipt write failed: %s\n' "$sig" "$RECEIPT" >&2
    exit 143
  fi
  printf '[dispatch-supervise] %s %s status=signalled(%s) — receipt written\n' \
    "$LABEL" "$AGENT" "$sig" >&2
  exit 143
}

CHILD=""
GROUP_LEADER=0
LAUNCHING=0
PREVIOUS_ASYNC_PID="${!:-}"
RECEIPT=""
LOG=""
DELIVERY=""
RECEIPT_JSON_READY=0
LABEL_JSON=""
BRIEF_JSON=""
DELIVERY_JSON=""
STARTED_EPOCH=$(date +%s)

trap 'on_fatal_signal HUP' HUP
trap 'on_fatal_signal INT' INT
trap 'on_fatal_signal TERM' TERM

mkdir -p "$OUTDIR"
LOG="$OUTDIR/run.log"
DELIVERY="$OUTDIR/delivery.md"
RECEIPT="$OUTDIR/receipt.json"

json_escape "$LABEL"; LABEL_JSON=$JSON_ESCAPED
json_escape "$BRIEF"; BRIEF_JSON=$JSON_ESCAPED
json_escape "$DELIVERY"; DELIVERY_JSON=$JSON_ESCAPED
RECEIPT_JSON_READY=1
# Kept from the launcher: had the caller exported one of these names, the
# assignments above would have kept the export and handed it on.
export -n JSON_ESCAPED LABEL_JSON BRIEF_JSON DELIVERY_JSON

# Never inherit a stale delivery from an earlier attempt — that is exactly how a
# rerun starts looking like a success it did not earn.
rm -f "$DELIVERY"
: > "$LOG"

# Keep the normal run clock at its original boundary; the earlier value is
# only for signals received during output initialization.
STARTED_EPOCH=$(date +%s)

# Getting the final delivery into a file, per agent:
#
#   codex — writes it itself when CODEX_LAST_MESSAGE is set (#945).
#   others — no equivalent flag, so the instruction has to reach the model. The
#     first version left that to the brief author. That failed on the very first
#     qwen dispatch (2026-08-07): a 34-minute review produced 13 KB of real
#     analysis, the launcher exited 0, and the run was still scored
#     `no_delivery` because the brief never said where to write. The content was
#     only recoverable because the log happened to capture stdout.
#
# So the instruction is injected here instead of trusted to whoever wrote the
# brief. Appended, not prepended: the brief's own framing should still be the
# first thing the model reads.
EFFECTIVE_BRIEF="$BRIEF"
if [ "$AGENT" = codex ]; then
  export CODEX_LAST_MESSAGE="$DELIVERY"
else
  EFFECTIVE_BRIEF="$OUTDIR/brief.effective.md"
  # Paths can contain quotes, newlines and backticks: quote for Bash, then
  # fence each literal block beyond its longest backtick run (#1162).
  delivery_fence() {
    local text="$1" fence='```' run='' c i
    for ((i = 0; i < ${#text}; i++)); do
      c=${text:i:1}
      if [ "$c" = '`' ]; then
        run+='`'
        if [ "${#run}" -ge "${#fence}" ]; then fence="$run"'`'; fi
      else
        run=''
      fi
    done
    DELIVERY_FENCE=$fence
  }
  printf -v DELIVERY_QUOTED '%q' "$DELIVERY"
  printf -v DELIVERY_SHELL "cat > %s <<'EOF'\n…\nEOF" "$DELIVERY_QUOTED"
  delivery_fence "$DELIVERY"; DELIVERY_PATH_FENCE=$DELIVERY_FENCE
  delivery_fence "$DELIVERY_SHELL"; DELIVERY_SHELL_FENCE=$DELIVERY_FENCE
  cat "$BRIEF" > "$EFFECTIVE_BRIEF"
  cat >> "$EFFECTIVE_BRIEF" <<EOF

---

## 交付落檔（由派工監督器注入 · 不可省略）

把上面要求的完整交付**寫進這個檔案**：

$DELIVERY_PATH_FENCE
$DELIVERY
$DELIVERY_PATH_FENCE

只印在畫面上不算交付 —— 這輪會被判定失敗（\`no_delivery\`），內容也可能因為輸出緩衝而遺失。

- 用你的檔案寫入工具或以下 shell 片段寫入。

${DELIVERY_SHELL_FENCE}bash
$DELIVERY_SHELL
$DELIVERY_SHELL_FENCE

- **這是唯一允許的寫入路徑**；本工單其他地方的唯讀限制不受此例外影響。
- 寫完自己驗一次檔案存在且非空，再結束。
EOF
fi

# The launcher must lead its own process group, otherwise the deadline reaps
# only the direct child and orphans the model binary underneath it.
#
# macOS has no `setsid` (this is what the first version of this script got
# wrong — the test caught a `sleep 600` grandchild outliving a 5s deadline).
# perl's setpgrp is present on both macOS and the Linux CI runner, so it is the
# primary path and setsid is the fallback, not the other way round.
LAUNCHING=1
if command -v perl >/dev/null 2>&1; then
  GROUP_LEADER=1
  perl -e 'setpgrp(0,0); exec @ARGV or die "exec failed: $!\n"' \
    bash "$LAUNCHER" --local "$EFFECTIVE_BRIEF" "${EXTRA[@]+"${EXTRA[@]}"}" >>"$LOG" 2>&1 &
elif command -v setsid >/dev/null 2>&1; then
  GROUP_LEADER=1
  setsid bash "$LAUNCHER" --local "$EFFECTIVE_BRIEF" "${EXTRA[@]+"${EXTRA[@]}"}" >>"$LOG" 2>&1 &
else
  bash "$LAUNCHER" --local "$EFFECTIVE_BRIEF" "${EXTRA[@]+"${EXTRA[@]}"}" >>"$LOG" 2>&1 &
fi
CHILD=$!
LAUNCHING=0

TIMED_OUT=0
WAITED=0
# Heartbeat: sample log growth while the child runs.
#
# The docblock has claimed "Heartbeat (log size over time)" since this script was
# written, but nothing implemented it — log size was measured exactly once, at
# the end, which cannot distinguish "worked the whole hour" from "died silently
# at minute two and held the slot until the deadline". That distinction is the
# whole failure mode behind the 2026-08-06 wedge (four sessions parked ~9.2h on
# a permission prompt nobody could answer) and prime-agent #1214, whose reporter
# called an unbounded silent hang "disqualifying for unattended background use".
#
# A stalled-but-alive child still burns the full deadline here — killing early on
# silence would be wrong, since a long provider call legitimately emits nothing.
# What the receipt can do is say how long the silence lasted, so the caller stops
# reading "hit the deadline" as "worked until the deadline".
# Two corrections after a third-party review (2026-08-20):
#   - the loop used a nominal counter, so the 5s TERM grace after a timeout was
#     never counted. A deadline=5 run whose child fell silent at t+1 reported
#     stallSeconds=0 while the real tail silence was ~10s. Wall clock is now
#     read from the clock, not accumulated.
#   - growth was `-gt` against a high-water mark, so a truncated-then-regrown log
#     stayed invisible until it passed the old size. Any CHANGE counts now.
LOG_LAST_SIZE=$(wc -c < "$LOG" 2>/dev/null | tr -d ' ' || echo 0)
LOG_LAST_GROWTH_EPOCH=$STARTED_EPOCH
while kill -0 "$CHILD" 2>/dev/null; do
  if [ "$WAITED" -ge "$DEADLINE" ]; then
    TIMED_OUT=1
    kill_tree TERM
    sleep 5
    kill_tree KILL
    break
  fi
  sleep 5
  WAITED=$(( $(date +%s) - STARTED_EPOCH ))
  LOG_NOW_SIZE=$(wc -c < "$LOG" 2>/dev/null | tr -d ' ' || echo 0)
  if [ "${LOG_NOW_SIZE:-0}" != "${LOG_LAST_SIZE:-0}" ]; then
    LOG_LAST_SIZE=$LOG_NOW_SIZE
    LOG_LAST_GROWTH_EPOCH=$(date +%s)
  fi
done

wait "$CHILD" 2>/dev/null
CHILD_EXIT=$?

ENDED_EPOCH=$(date +%s)
DURATION=$((ENDED_EPOCH - STARTED_EPOCH))
STALL_SECONDS=$((ENDED_EPOCH - LOG_LAST_GROWTH_EPOCH))
[ "$STALL_SECONDS" -lt 0 ] && STALL_SECONDS=0

DELIVERY_BYTES=0
if [ -f "$DELIVERY" ]; then
  DELIVERY_BYTES=$(wc -c < "$DELIVERY" | tr -d ' ')
fi
LOG_BYTES=$(wc -c < "$LOG" | tr -d ' ')

# A network failure is not the same as a refusal; record it so the caller does
# not rerun blind into a half-written worktree.
NETWORK_ERROR=0
if grep -qE 'EHOSTUNREACH|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|getaddrinfo' "$LOG" 2>/dev/null; then
  NETWORK_ERROR=1
fi

# Provider quota exhaustion is a DIFFERENT retry class from a network failure and
# must not collapse into networkErrorSeen. A network blip is worth retrying in
# minutes; an exhausted quota is not retryable until the provider's window rolls
# over (the 2026-08-19 codex run said "try again at Aug 20th, 2026 11:29 AM"), so
# a caller that cannot tell them apart burns the batch re-running a launcher that
# cannot succeed. That run classified as networkErrorSeen:false with no other
# signal, which is what motivated splitting this out.
#
# Patterns are the literal provider strings, not the bare word "quota": this
# greps the whole log, and an agent discussing quota in its own analysis would
# otherwise set the flag.
# Only scanned on the failure path. The first cut grepped the whole merged
# transcript regardless of outcome, so a run that merely QUOTED a quota error —
# reading this repo's own test fixtures, for instance — came back
# `status:"ok"` with `quotaErrorSeen:true`. Witnessed on the 2026-08-20 Codex
# verification run: 49 hits, all of them the fixture string in
# dispatch-supervise.test.sh. A flag that fires on success is worse than no flag:
# it teaches the reader to ignore the field.
QUOTA_ERROR=0
if [ "$CHILD_EXIT" != 0 ] && grep -qE "usage limit|insufficient_quota|RESOURCE_EXHAUSTED|quota exceeded|rate limit exceeded" "$LOG" 2>/dev/null; then
  QUOTA_ERROR=1
fi

if [ "$DENY_DISPATCH" = 1 ] && [ -f "$DELIVERY" ] && head -c 8 "$DELIVERY" | grep -q '^TAINTED:'; then
  CHILD_EXIT=3
fi

if [ "$TIMED_OUT" = 1 ]; then
  STATUS=timeout
  EXIT_CODE=124
elif [ "$CHILD_EXIT" != 0 ]; then
  STATUS=launcher_failed
  EXIT_CODE=1
elif [ "$DELIVERY_BYTES" -eq 0 ]; then
  STATUS=no_delivery
  EXIT_CODE=3
else
  STATUS=ok
  EXIT_CODE=0
fi

cat > "$RECEIPT" <<JSON
{
  "label": "$LABEL_JSON",
  "agent": "$AGENT",
  "brief": "$BRIEF_JSON",
  "status": "$STATUS",
  "exitCode": $EXIT_CODE,
  "launcherExit": $CHILD_EXIT,
  "timedOut": $([ "$TIMED_OUT" = 1 ] && echo true || echo false),
  "deadlineSeconds": $DEADLINE,
  "durationSeconds": $DURATION,
  "deliveryFile": "$DELIVERY_JSON",
  "deliveryBytes": $DELIVERY_BYTES,
  "logBytes": $LOG_BYTES,
  "networkErrorSeen": $([ "$NETWORK_ERROR" = 1 ] && echo true || echo false),
  "quotaErrorSeen": $([ "$QUOTA_ERROR" = 1 ] && echo true || echo false),
  "stallSeconds": ${STALL_SECONDS:-0}
}
JSON

printf '[dispatch-supervise] %s %s status=%s exit=%d duration=%ds delivery=%dB log=%dB\n' \
  "$LABEL" "$AGENT" "$STATUS" "$EXIT_CODE" "$DURATION" "$DELIVERY_BYTES" "$LOG_BYTES"

exit "$EXIT_CODE"
