#!/usr/bin/env bash
# Smoke test for comms charter C-4 (redaction parity · 2026-06-25).
#
# launch-codex.sh / launch-qwen.sh pipe their CLI stdout through
# redact-secrets-stream.sh, but launch-claude-vm.sh's REMOTE VM stdout used to come
# back unredacted. This test drives the real script with a stubbed `ssh` that emits
# leak-shaped output (the kind a remote `claude --print` error / env dump could echo)
# and asserts the script's OWN stdout is scrubbed — i.e. the remote stdout actually
# flows through the redactor now.
#
# Run: bash scripts/launch-claude-vm-redaction.test.sh   (0 = pass)
#
# All token values are FAKE fixtures (real-shape, never copied from production).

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

echo "launch-claude-vm.sh redaction-parity smoke"
echo "------------------------------------------"

# ── 1. Static wiring assertions ────────────────────────────────────────────
if grep -qE 'REDACT="\$ROOT_DIR/scripts/redact-secrets-stream\.sh"' "$SCRIPT"; then
  ok "REDACT points at redact-secrets-stream.sh"
else
  bad "REDACT definition missing"
fi

if grep -qE "<<'EOF' 2>&1 \| bash \"\\\$REDACT\"" "$SCRIPT"; then
  ok "remote ssh stdout+stderr piped through \$REDACT"
else
  bad "ssh heredoc is NOT piped through the redactor"
fi

# ── 2. End-to-end: stub ssh, leak fake tokens, assert script stdout is redacted ──
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Fake SSH key so launch_preflight_require_file passes.
FAKE_KEY="$TMP/fake_key"
printf 'FAKE-PRIVATE-KEY\n' > "$FAKE_KEY"

# A real-shape Anthropic key + Bearer header the remote side might echo on error.
LEAK_KEY="sk-ant-FAKE-deadbeef0000111122aaaa3333"
LEAK_BEARER="abc123def456ghi789jkl012mno345pqr678stu"

# Stub `ssh`: drain stdin (the heredoc) then emit leak-shaped output and exit 0.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/ssh" <<STUB
#!/usr/bin/env bash
cat >/dev/null 2>&1 || true
printf 'remote claude error dump:\n'
printf 'ANTHROPIC_API_KEY=%s\n' "$LEAK_KEY"
printf 'Authorization: Bearer %s\n' "$LEAK_BEARER"
exit 0
STUB
chmod +x "$TMP/bin/ssh"

# AI activity 導進 $TMP、清空 status webhook：smoke 不准寫真 docs/status/ 或外送假 start event
OUT="$(PATH="$TMP/bin:$PATH" GCE_SSH_KEY="$FAKE_KEY" CLAUDE_VM_AUTH_MODE=claude-auth \
  AI_ACTIVITY_FILE="$TMP/ai-activity.json" AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
  VM_STATUS_URL= VM_STATUS_TOKEN= \
  bash "$SCRIPT" "smoke brief" 2>/dev/null)" || true

if printf '%s' "$OUT" | grep -F "$LEAK_KEY" >/dev/null; then
  bad "raw sk-ant key leaked through to local stdout: $OUT"
else
  ok "raw sk-ant key not present in local stdout"
fi
if printf '%s' "$OUT" | grep -F "$LEAK_BEARER" >/dev/null; then
  bad "raw Bearer token leaked through to local stdout"
else
  ok "raw Bearer token not present in local stdout"
fi
if printf '%s' "$OUT" | grep -E "<REDACTED-anthropic>|Bearer <REDACTED>" >/dev/null; then
  ok "redaction markers present in script stdout"
else
  bad "no redaction markers found (was the remote stdout actually piped?): $OUT"
fi

echo "------------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '\nFailure details:\n'
  for d in "${FAIL_DETAILS[@]}"; do printf '  - %s\n' "$d"; done
  exit 1
fi
exit 0
