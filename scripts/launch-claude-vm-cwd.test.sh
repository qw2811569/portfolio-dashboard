#!/usr/bin/env bash
# Smoke test for launch-claude-vm.sh remote cwd contract (claude-md slim PR-A · Codex F7/F8/F9).
#
# Drives the real script with stubbed `ssh` (executes the remote heredoc locally)
# and stubbed `claude` (prints its cwd), asserting:
#   1. CLAUDE_VM_REPO_DIR travels as Base64 4th arg and the remote run cd's there
#   2. paths with spaces survive the SSH boundary
#   3. missing dir fails closed (exit 1, clear message)
#   4. option-like path (-P) is rejected by the absolute-path guard, not silently cd'ed to $HOME
#   5. --help / -h (direct, and via launch-claude.sh --remote-vm) print usage and never call ssh —
#      they used to run inside the read_brief subshell, so usage text was dispatched as the brief.
#      Any standalone argv counts (`brief.md --help`, `"" -h`, route flag in the middle), with or
#      without a key; a one-arg brief that merely mentions --help is still dispatched verbatim.
#   6. empty / whitespace-only briefs (stdin, arg, file) and a bare TTY never reach ssh
#
# Run: bash scripts/launch-claude-vm-cwd.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/launch-claude-vm.sh"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "launch-claude-vm.sh remote-cwd smoke"
echo "------------------------------------"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/home"

# fake ssh: skip ssh-ish argv until `bash`, then exec it locally with the heredoc on stdin.
cat > "$TMP/bin/ssh" <<'STUB'
#!/usr/bin/env bash
while [ $# -gt 0 ] && [ "$1" != "bash" ]; do shift; done
[ $# -gt 0 ] || { echo "stub-ssh: no bash command" >&2; exit 97; }
shift
exec bash "$@"
STUB

# fake claude: auth status says logged in; --print echoes its cwd marker.
cat > "$TMP/bin/claude" <<'STUB'
#!/usr/bin/env bash
if [ "${1:-}" = "auth" ]; then
  echo '{"loggedIn": true}'
  exit 0
fi
cat > /dev/null
echo "CLAUDE_STUB_CWD=$PWD"
STUB

chmod +x "$TMP/bin/ssh" "$TMP/bin/claude"
: > "$TMP/fake_key"

run_case() {
  local repo_dir="$1"
  # AI activity 導進 $TMP、清空 status webhook：smoke 不准寫真 docs/status/ 或外送假 start event
  #
  # HOME 也要換掉：$SCRIPT source 的 scripts/ai-git-identity.sh 會無條件
  # `export PATH="${HOME}/.local/bin:${PATH}"`，把這裡的 stub 目錄擠到第二位。
  # 任何用官方安裝路徑裝了 claude 的機器（~/.local/bin/claude）都會因此跑到真的
  # CLI —— 這支 smoke 會真的送出四次請求、燒 token，然後因為輸出不是
  # CLAUDE_STUB_CWD 而判紅。CI 綠只是因為 runner 使用者沒裝 claude。
  # 指定一個空的 $HOME 讓那個 prepend 找不到目錄，stub 才贏得了 PATH。
  PATH="$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" \
    GCE_SSH_KEY="$TMP/fake_key" CLAUDE_VM_REPO_DIR="$repo_dir" \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    bash "$SCRIPT" "smoke brief" 2>&1
}

# ── 1. static: 4th arg is the Base64 repo dir ──────────────────────────────
if grep -q '"\$BRIEF_B64" "\$REPO_DIR_B64"' "$SCRIPT"; then
  ok "ssh invocation passes REPO_DIR_B64 as 4th arg"
else
  bad "4th arg REPO_DIR_B64 missing from ssh invocation"
fi

# Read all matching output: grep -q can close early and give printf SIGPIPE
# under pipefail. Preserve the same match assertion without that early-close race.
# ── 2. valid dir → remote run cd's there ───────────────────────────────────
GOOD_DIR="$TMP/repo"
mkdir -p "$GOOD_DIR"
out="$(run_case "$GOOD_DIR")"; code=$?
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "CLAUDE_STUB_CWD=$GOOD_DIR" >/dev/null; then
  ok "valid dir: claude runs with cwd=\$CLAUDE_VM_REPO_DIR"
else
  bad "valid dir: expected cwd=$GOOD_DIR exit 0, got exit=$code out=$out"
fi

# ── 3. dir with space survives the SSH boundary ────────────────────────────
SPACE_DIR="$TMP/repo with space"
mkdir -p "$SPACE_DIR"
out="$(run_case "$SPACE_DIR")"; code=$?
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "CLAUDE_STUB_CWD=$SPACE_DIR" >/dev/null; then
  ok "space path: Base64 keeps it one argv, cwd correct"
else
  bad "space path: expected cwd=$SPACE_DIR exit 0, got exit=$code out=$out"
fi

# ── 4. missing dir → fail closed ───────────────────────────────────────────
out="$(run_case "$TMP/definitely-not-here")"; code=$?
if [ "$code" -ne 0 ] && printf '%s' "$out" | grep "repo dir missing on VM" >/dev/null; then
  ok "missing dir: exit non-zero with clear message"
else
  bad "missing dir: expected fail-closed, got exit=$code out=$out"
fi

# ── 5. option-like path (-P) → rejected by absolute-path guard ─────────────
out="$(run_case "-P")"; code=$?
if [ "$code" -ne 0 ] && printf '%s' "$out" | grep "must be an absolute path" >/dev/null; then
  ok "-P path: rejected (no silent cd to HOME)"
else
  bad "-P path: expected absolute-path rejection, got exit=$code out=$out"
fi

# ── 6. --help／-h：印說明、不派工（不碰 ssh，也不需要 SSH key）──────────────
# 記錄型 ssh stub：被叫到就留下標記檔。用不存在的 key，證明說明不經過 preflight。
mkdir -p "$TMP/bin-rec"
cat > "$TMP/bin-rec/ssh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$SSH_CALLED_MARKER"
cat > /dev/null
exit 0
STUB
chmod +x "$TMP/bin-rec/ssh"
# 從記錄下來的 ssh argv 取出送上 VM 的 brief：`… bash -s -- <auth> <perm> <brief_b64> <repo_b64>`
sent_brief() {
  awk 'seen { n++; if (n == 3) { print; exit } } $0 == "--" { seen = 1 }' "$TMP/ssh-called" | base64 -d
}
help_case() {
  rm -f "$TMP/ssh-called"
  PATH="$TMP/bin-rec:/usr/bin:/bin" HOME="$TMP/home" SSH_CALLED_MARKER="$TMP/ssh-called" \
    GCE_SSH_KEY="$1" \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    bash "${@:2}" 2>&1
}
for flag in --help -h; do
  out="$(help_case "$TMP/no-such-key" "$SCRIPT" "$flag")"; code=$?
  called=no
  if [ -e "$TMP/ssh-called" ]; then called=yes; fi
  if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "^Usage:" >/dev/null && [ "$called" = no ]; then
    ok "$flag: prints usage, exit 0, ssh never called"
  else
    bad "$flag: expected usage + exit 0 + no ssh, got exit=$code ssh_called=$called out=$out"
  fi
done
out="$(help_case "$TMP/no-such-key" "$ROOT_DIR/scripts/launch-claude.sh" --remote-vm --help)"; code=$?
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "^Usage:" >/dev/null && [ ! -e "$TMP/ssh-called" ]; then
  ok "launch-claude.sh --remote-vm --help: usage, no ssh"
else
  bad "launch-claude.sh --remote-vm --help: expected usage + no ssh, got exit=$code out=$out"
fi
# 有 SSH key 時也一樣不派工（舊版就是這條：key 在、preflight 過了，說明文字被當 brief 送上 VM）
out="$(help_case "$TMP/fake_key" "$SCRIPT" --help)"; code=$?
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "^Usage:" >/dev/null && [ ! -e "$TMP/ssh-called" ]; then
  ok "--help with a valid key: usage, ssh never called"
else
  bad "--help with a valid key: expected no ssh, got exit=$code out=$out"
fi
# 後置的獨立 help 參數（Codex #1260 R1-F1）：brief 檔在前、路由參數在中間、空參數在前，有沒有 key 都一樣
printf 'a real brief file\n' > "$TMP/brief.md"
expect_help() {
  local label="$1"; shift
  out="$(help_case "$@")"; code=$?
  called=no
  if [ -e "$TMP/ssh-called" ]; then called=yes; fi
  if [ "$code" -eq 0 ] && printf '%s' "$out" | grep "^Usage:" >/dev/null && [ "$called" = no ]; then
    ok "$label: usage, exit 0, ssh never called"
  else
    bad "$label: expected usage + exit 0 + no ssh, got exit=$code ssh_called=$called out=$out"
  fi
}
for flag in --help -h; do
  for key in "$TMP/fake_key" "$TMP/no-such-key"; do
    keylabel=key
    if [ "$key" != "$TMP/fake_key" ]; then keylabel=no-key; fi
    expect_help "brief.md $flag ($keylabel)" "$key" "$SCRIPT" "$TMP/brief.md" "$flag"
    expect_help "\"\" $flag ($keylabel)" "$key" "$SCRIPT" "" "$flag"
    expect_help "launch-claude.sh --remote-vm brief.md $flag ($keylabel)" "$key" "$ROOT_DIR/scripts/launch-claude.sh" --remote-vm "$TMP/brief.md" "$flag"
    expect_help "launch-claude.sh brief.md --remote-vm $flag ($keylabel)" "$key" "$ROOT_DIR/scripts/launch-claude.sh" "$TMP/brief.md" --remote-vm "$flag"
  done
done

# 正控：真的 brief 會叫到 ssh、exit 0、送出去的就是那段文字——證明上面「沒叫到」不是 stub 看不到
expect_dispatch() {
  local label="$1" want="$2"; shift 2
  out="$(help_case "$@")"; code=$?
  if [ ! -e "$TMP/ssh-called" ]; then
    bad "$label: expected ssh to be called, got exit=$code out=$out"
    return
  fi
  got="$(sent_brief)"
  if [ "$code" -eq 0 ] && [ "$got" = "$want" ]; then
    ok "$label: reaches ssh, exit 0, payload intact"
  else
    bad "$label: expected exit 0 + payload [$want], got exit=$code payload=[$got] out=$out"
  fi
}
expect_dispatch "positive control: inline brief" "real brief" "$TMP/fake_key" "$SCRIPT" "real brief"
expect_dispatch "positive control: one-arg brief mentioning --help" "please explain --help for this program" \
  "$TMP/fake_key" "$SCRIPT" "please explain --help for this program"
expect_dispatch "positive control: brief file" "$(cat "$TMP/brief.md")" "$TMP/fake_key" "$SCRIPT" "$TMP/brief.md"
expect_dispatch "positive control: remote wrapper" "real brief" "$TMP/fake_key" "$ROOT_DIR/scripts/launch-claude.sh" --remote-vm "real brief"

# ── 7. 空／純空白的 brief 與沒有輸入的 TTY：拒絕、不派工（擴大參數掃描後不能鬆掉）──────────
expect_reject() {
  local label="$1" input="$2"; shift 2
  out="$(printf '%s' "$input" | help_case "$@")"; code=$?
  called=no
  if [ -e "$TMP/ssh-called" ]; then called=yes; fi
  if [ "$code" -eq 1 ] && [ "$called" = no ]; then
    ok "$label: exit 1, ssh never called"
  else
    bad "$label: expected exit 1 + no ssh, got exit=$code ssh_called=$called out=$out"
  fi
}
: > "$TMP/empty.md"
printf ' \n\t \n' > "$TMP/blank.md"
expect_reject "empty stdin" "" "$TMP/fake_key" "$SCRIPT"
expect_reject "whitespace stdin" $' \n\t ' "$TMP/fake_key" "$SCRIPT"
expect_reject "empty arg" "" "$TMP/fake_key" "$SCRIPT" ""
expect_reject "whitespace arg" "" "$TMP/fake_key" "$SCRIPT" $' \t '
expect_reject "empty file" "" "$TMP/fake_key" "$SCRIPT" "$TMP/empty.md"
expect_reject "whitespace file" "" "$TMP/fake_key" "$SCRIPT" "$TMP/blank.md"
expect_reject "remote wrapper, whitespace stdin" $' \n' "$TMP/fake_key" "$ROOT_DIR/scripts/launch-claude.sh" --remote-vm
# stdin 是真的 TTY、沒有參數：印說明到 stderr、exit 1、不派工
tty_case() {
  rm -f "$TMP/ssh-called"
  PATH="$TMP/bin-rec:/usr/bin:/bin" HOME="$TMP/home" SSH_CALLED_MARKER="$TMP/ssh-called" \
    GCE_SSH_KEY="$TMP/fake_key" \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    python3 -c '
import os, subprocess, sys
master, slave = os.openpty()
p = subprocess.run(sys.argv[1:], stdin=slave, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
os.close(slave)
os.close(master)
sys.stdout.write(p.stdout.decode())
sys.exit(p.returncode)
' bash "$@" 2>&1
}
for entry in "$SCRIPT" "$ROOT_DIR/scripts/launch-claude.sh --remote-vm"; do
  out="$(tty_case ${entry})"; code=$?
  called=no
  if [ -e "$TMP/ssh-called" ]; then called=yes; fi
  if [ "$code" -eq 1 ] && printf '%s' "$out" | grep "^Usage:" >/dev/null && [ "$called" = no ]; then
    ok "TTY stdin, no args ($(basename "${entry%% *}")): usage, exit 1, ssh never called"
  else
    bad "TTY stdin, no args ($entry): expected usage + exit 1 + no ssh, got exit=$code ssh_called=$called out=$out"
  fi
done

echo "------------------------------------"
echo "pass=$PASS fail=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'FAILED: %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
