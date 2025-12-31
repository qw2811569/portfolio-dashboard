#!/usr/bin/env bash
# Narrow launcher regression: no real Claude, network, credentials, or GUI.
# Run: bash scripts/launch-claude-interactive.test.sh
set -euo pipefail

TEST_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
TEST_ROOT="$(cd "$(dirname "$TEST_SCRIPT")/.." && pwd)"

if [[ "${1:-}" == --case ]]; then
  TEST_DIR="$2"
  TEST_CASE="$3"
  shift 3

  # Source the real launcher in this shell. Functions win over its native PATH
  # preference without changing HOME or reading any authentication material.
  claude() {
    printf '%s\n' "$@" > "$TEST_DIR/$TEST_CASE.args"
    /bin/cat > "$TEST_DIR/$TEST_CASE.stdin"
    printf 'CLAUDE_TEST_STUB\n'
  }
  # Defense in depth: even a broken interactive guard cannot start a real CLI.
  # Keep this function in the current Bash: path-named functions cannot be
  # exported reliably to another Bash process on macOS.
  function /usr/bin/script() {
    printf 'UNEXPECTED_SCRIPT_CALL\n' > "$TEST_DIR/$TEST_CASE.script-call"
    return 97
  }
  if [[ "$(type -t claude)" != function || "$(type -t /usr/bin/script)" != function ]]; then
    printf 'test stub isolation unavailable\n' >&2
    exit 98
  fi
  MODEL_HANDOFF_WORKSPACE_ROOT="$TEST_DIR/workspace"
  MODEL_HANDOFF_RUNTIME_ROOT="$TEST_ROOT"
  unset MODEL_HANDOFF_IDENTITY_FD # 設成空字串也算要求身分 handoff（opt-in 看變數有沒有設）
  CLAUDE_LOCAL_PERMISSION_MODE=plan
  CLAUDE_MODEL=sonnet
  export MODEL_HANDOFF_WORKSPACE_ROOT MODEL_HANDOFF_RUNTIME_ROOT
  export CLAUDE_LOCAL_PERMISSION_MODE CLAUDE_MODEL
  # shellcheck disable=SC1091
  source "$TEST_ROOT/scripts/launch-claude.sh" "$@"
  exit
fi

TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/launch-claude-interactive-test.XXXXXX")"
cleanup() {
  case "$TEST_DIR" in
    */launch-claude-interactive-test.*) /bin/rm -rf -- "$TEST_DIR" ;;
    *) printf 'Refusing unexpected test cleanup path\n' >&2 ;;
  esac
}
trap cleanup EXIT
mkdir -p "$TEST_DIR/workspace/scripts"
# A missing activity helper is intentionally harmless: the launcher suppresses
# its failure. Its workspace root is isolated, so no real activity file changes.
printf '# Fixture\n\nINTERACTIVE_LAUNCHER_SENTINEL\n' > "$TEST_DIR/brief.md"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf 'PASS %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf 'FAIL %s\n' "$1"; }

run_case() {
  local case_name="$1"
  shift
  # Capture the status with set +e/-e, not an or-list assignment: the assignment always
  # returns 0, and the repo's shell corpus gate counts that shape as a swallowed error.
  set +e
  CASE_OUTPUT="$(/bin/bash "$TEST_SCRIPT" --case "$TEST_DIR" "$case_name" "$@" </dev/null 2>&1)"
  CASE_RC=$?
  set -e
}

assert_not_launched() {
  local case_name="$1"
  [[ ! -e "$TEST_DIR/$case_name.args" && ! -e "$TEST_DIR/$case_name.script-call" ]]
}

run_case non_tty --local --interactive "$TEST_DIR/brief.md"
if [[ "$CASE_RC" -ne 0 && "$CASE_OUTPUT" == *'requires macOS, a TTY, one readable brief file'* ]] && assert_not_launched non_tty; then
  ok 'interactive readable brief rejects non-TTY before dispatch'
else
  bad 'interactive non-TTY rejection'
fi

run_case missing_brief --local --interactive "$TEST_DIR/missing.md"
if [[ "$CASE_RC" -ne 0 && "$CASE_OUTPUT" == *'one readable brief file'* ]] && assert_not_launched missing_brief; then
  ok 'missing brief in non-TTY invocation fails closed'
else
  bad 'missing brief rejection'
fi

run_case remote --remote-vm --interactive "$TEST_DIR/brief.md"
if [[ "$CASE_RC" -ne 0 && "$CASE_OUTPUT" == *'--interactive requires --local'* ]] && assert_not_launched remote; then
  ok 'interactive remote combination rejects before dispatch'
else
  bad 'interactive remote rejection'
fi

run_case print_file --local "$TEST_DIR/brief.md"
if [[ "$CASE_RC" -eq 0 && "$CASE_OUTPUT" == *CLAUDE_TEST_STUB* ]] &&
  [[ ! -e "$TEST_DIR/print_file.script-call" ]] &&
  /usr/bin/grep -qx -- '--print' "$TEST_DIR/print_file.args" &&
  /usr/bin/grep -qx -- '--no-session-persistence' "$TEST_DIR/print_file.args" &&
  /usr/bin/grep -qx -- 'plan' "$TEST_DIR/print_file.args" &&
  /usr/bin/grep -qx -- 'sonnet' "$TEST_DIR/print_file.args"; then
  ok 'default file path retains print, no-session-persistence, permission, and model'
else
  bad 'default file print arguments'
fi

if [[ -r "$TEST_DIR/print_file.stdin" ]] &&
  /usr/bin/grep -q '禁手算 epoch' "$TEST_DIR/print_file.stdin" &&
  /usr/bin/grep -q 'INTERACTIVE_LAUNCHER_SENTINEL' "$TEST_DIR/print_file.stdin"; then
  preamble_line="$(/usr/bin/grep -n -m1 '禁手算 epoch' "$TEST_DIR/print_file.stdin" | cut -d: -f1)"
  brief_line="$(/usr/bin/grep -n -m1 'INTERACTIVE_LAUNCHER_SENTINEL' "$TEST_DIR/print_file.stdin" | cut -d: -f1)"
  if [[ "$preamble_line" -lt "$brief_line" ]]; then
    ok 'default file stdin preserves preamble before original brief'
  else
    bad 'default file preamble order'
  fi
else
  bad 'default file preamble and body'
fi

run_case print_inline --local 'INLINE_PRINT_SENTINEL'
if [[ "$CASE_RC" -eq 0 && "$CASE_OUTPUT" == *CLAUDE_TEST_STUB* ]] &&
  /usr/bin/grep -qx -- '--print' "$TEST_DIR/print_inline.args" &&
  /usr/bin/grep -q '禁手算 epoch' "$TEST_DIR/print_inline.stdin" &&
  /usr/bin/grep -q 'INLINE_PRINT_SENTINEL' "$TEST_DIR/print_inline.stdin" &&
  [[ ! -e "$TEST_DIR/print_inline.script-call" ]]; then
  ok 'default inline brief still uses print with preamble'
else
  bad 'default inline print path'
fi

# ── Real PTY success path (macOS only) ──────────────────────────────────────
# The cases above stub `claude` as a shell function, which cannot cross into the
# child that /usr/bin/script starts. Here the stub is a real executable, HOME is
# an empty directory (so ~/.local/bin/claude is never put first on PATH), and an
# outer Python pty gives the launcher a real TTY. Every assertion is observed
# from outside the launcher: the stub's own record, the redacted output, the
# exit status.
if [[ "$(uname -s)" == Darwin ]]; then
  PTY_HOME="$TEST_DIR/pty-home"
  PTY_BIN="$TEST_DIR/pty-bin"
  mkdir -p "$PTY_HOME" "$PTY_BIN"
  cat > "$PTY_BIN/claude" <<'STUB'
#!/bin/bash
record="$PTY_STUB_DIR/$PTY_STUB_CASE"
printf '%s\n' "$@" > "$record.args"
# Measure the descriptors before any redirect: inside `{ ...; } > file`, fd 1 is the file.
if [ -t 0 ]; then stdin_kind=tty; else stdin_kind=notty; fi
if [ -t 1 ]; then stdout_kind=tty; else stdout_kind=notty; fi
printf 'stdin=%s\nstdout=%s\nartifact_auto_open=%s\n' \
  "$stdin_kind" "$stdout_kind" "${CLAUDE_CODE_ARTIFACT_AUTO_OPEN-unset}" > "$record.env"
printf 'PTY_STUB_OUTPUT sk-ant-api03-%s\n' AbCdEfGhIjKlMnOpQrStUvWxYz0123456789
exit "${PTY_STUB_EXIT:-0}"
STUB
  chmod +x "$PTY_BIN/claude"

  # pty.spawn() hangs on macOS once the child exits (select never reports the
  # master readable), so drive the pty by hand: poll the child with WNOHANG,
  # drain what is left, and give up after 30 s with exit 124.
  PTY_HARNESS='
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
out, status, deadline = bytearray(), None, time.monotonic() + 30
while True:
    if status is None:
        done, raw = os.waitpid(pid, os.WNOHANG)
        if done:
            status = raw
    ready, _, _ = select.select([fd], [], [], 0.05)
    if ready:
        try:
            data = os.read(fd, 4096)
        except OSError:
            data = b""
        if data:
            out.extend(data)
            continue
    if status is not None:
        break
    if time.monotonic() > deadline:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
        sys.stdout.buffer.write(bytes(out) + b"\nPTY_HARNESS_TIMEOUT\n")
        sys.exit(124)
sys.stdout.buffer.write(bytes(out))
sys.exit(os.waitstatus_to_exitcode(status))
'

  run_pty_case() {
    local case_name="$1" child_exit="$2"
    shift 2 # 其餘參數是額外的 VAR=value，交給 env
    set +e
    PTY_OUTPUT="$(env -i HOME="$PTY_HOME" PATH="$PTY_BIN:/usr/bin:/bin" TERM=dumb \
      PTY_STUB_DIR="$TEST_DIR" PTY_STUB_CASE="$case_name" PTY_STUB_EXIT="$child_exit" \
      MODEL_HANDOFF_WORKSPACE_ROOT="$TEST_DIR/workspace" MODEL_HANDOFF_RUNTIME_ROOT="$TEST_ROOT" \
      CLAUDE_LOCAL_PERMISSION_MODE=plan CLAUDE_MODEL=sonnet ${@+"$@"} \
      /usr/bin/python3 -c "$PTY_HARNESS" \
      /bin/bash "$TEST_ROOT/scripts/launch-claude.sh" --local --interactive "$TEST_DIR/brief.md" </dev/null 2>&1)"
    PTY_RC=$?
    set -e
  }

  run_pty_case pty_ok 0
  if [[ "$PTY_RC" -eq 0 ]] &&
    /usr/bin/grep -qx 'stdin=tty' "$TEST_DIR/pty_ok.env" &&
    /usr/bin/grep -qx 'stdout=tty' "$TEST_DIR/pty_ok.env" &&
    /usr/bin/grep -qx 'artifact_auto_open=0' "$TEST_DIR/pty_ok.env"; then
    ok 'PTY path runs the real CLI stub on a child TTY with artifact auto-open off'
  else
    bad "PTY success path (rc=$PTY_RC; stub saw: $(tr '\n' ' ' < "$TEST_DIR/pty_ok.env" 2>/dev/null))"
  fi

  if [[ -r "$TEST_DIR/pty_ok.args" ]] &&
    /usr/bin/grep -qx -- '--ax-screen-reader' "$TEST_DIR/pty_ok.args" &&
    /usr/bin/grep -qx -- '--permission-mode' "$TEST_DIR/pty_ok.args" &&
    /usr/bin/grep -qx -- 'plan' "$TEST_DIR/pty_ok.args" &&
    /usr/bin/grep -qx -- 'sonnet' "$TEST_DIR/pty_ok.args" &&
    ! /usr/bin/grep -qx -- '--print' "$TEST_DIR/pty_ok.args"; then
    preamble_line="$(/usr/bin/grep -n -m1 '禁手算 epoch' "$TEST_DIR/pty_ok.args" | cut -d: -f1)"
    brief_line="$(/usr/bin/grep -n -m1 'INTERACTIVE_LAUNCHER_SENTINEL' "$TEST_DIR/pty_ok.args" | cut -d: -f1)"
    if [[ -n "$preamble_line" && -n "$brief_line" && "$preamble_line" -lt "$brief_line" ]]; then
      ok 'PTY path passes interactive flags and the composed brief (preamble first) as the prompt'
    else
      bad 'PTY path brief composition'
    fi
  else
    bad 'PTY path arguments'
  fi

  if [[ "$PTY_OUTPUT" == *PTY_STUB_OUTPUT* && "$PTY_OUTPUT" == *'<REDACTED-anthropic>'* &&
    "$PTY_OUTPUT" != *AbCdEfGhIjKlMnOpQrStUvWxYz* ]]; then
    ok 'PTY output is redacted before it leaves the launcher'
  else
    bad 'PTY output redaction'
  fi

  # 真的有 TTY 時，前面的 `! -t 0` 不會先擋；設成空字串的 identity fd 也要讓互動模式拒絕（Codex R14）
  run_pty_case pty_identity_empty 0 MODEL_HANDOFF_IDENTITY_FD=
  if [[ "$PTY_RC" -eq 2 && "$PTY_OUTPUT" == *'identity handoff 不支援 --interactive'* && ! -e "$TEST_DIR/pty_identity_empty.args" ]]; then
    ok 'PTY path refuses an identity handoff even when MODEL_HANDOFF_IDENTITY_FD is an empty string'
  else
    bad "PTY empty identity fd (rc=$PTY_RC)"
  fi

  run_pty_case pty_child_fails 7
  if [[ "$PTY_RC" -eq 7 && -e "$TEST_DIR/pty_child_fails.args" ]]; then
    ok 'PTY path propagates the CLI exit status (7)'
  else
    bad "PTY child exit status (rc=$PTY_RC, want 7)"
  fi
else
  printf 'SKIP PTY success path: needs macOS /usr/bin/script\n'
fi

printf 'pass=%s fail=%s\n' "$PASS" "$FAIL"
[[ "$FAIL" -eq 0 ]]
