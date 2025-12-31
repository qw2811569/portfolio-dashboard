#!/usr/bin/env bash
# Regression test for scripts/redact-secrets-stream.sh
# Per memory `feedback_codex_cli_inherits_env_leaks_token.md` + Round 5 mutual QA action.
# Run: bash scripts/redact-secrets-stream.test.sh
# Exit code 0 = all pass, non-zero = at least one case failed.

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"

PASS=0
FAIL=0
FAIL_DETAILS=()

# All token / secret values below are FAKE fixtures. Real-shape, real-length, but
# never copied from any production environment. Specifically chosen to NOT match
# any historical leaked digest.

assert_redacted() {
  local name="$1"
  local input="$2"
  local expect_pattern="$3"   # regex that MUST match the redacted output
  local must_not_contain="$4" # substring that MUST NOT appear (the secret)

  local out
  out="$(printf '%s\n' "$input" | bash "$REDACT")"

  local ok=1
  if ! echo "$out" | grep -E "$expect_pattern" >/dev/null; then
    ok=0
    FAIL_DETAILS+=("[$name] expected regex did not match: $expect_pattern")
  fi
  if [ -n "$must_not_contain" ] && echo "$out" | grep -F "$must_not_contain" >/dev/null; then
    ok=0
    FAIL_DETAILS+=("[$name] forbidden substring leaked: $must_not_contain (output: $out)")
  fi

  if [ "$ok" = 1 ]; then
    PASS=$((PASS + 1))
    printf '  ✓ %s\n' "$name"
  else
    FAIL=$((FAIL + 1))
    printf '  ✗ %s\n' "$name"
  fi
}

assert_kept() {
  local name="$1"
  local input="$2"
  local out
  out="$(printf '%s\n' "$input" | bash "$REDACT")"
  if [ "$out" = "$input" ]; then
    PASS=$((PASS + 1))
    printf '  ✓ %s (unchanged)\n' "$name"
  else
    FAIL=$((FAIL + 1))
    FAIL_DETAILS+=("[$name] unexpectedly modified: $input → $out")
    printf '  ✗ %s\n' "$name"
  fi
}

echo "redact-secrets-stream.sh regression tests"
echo "----------------------------------------"

# 1. Plain Bearer token
assert_redacted "bearer-plain" \
  "Authorization: Bearer abc123def456ghi789jkl012mno345pqr678stu" \
  "Bearer <REDACTED>" \
  "abc123def456ghi789jkl012mno345pqr678stu"

# 2. Bearer with backslash in tail (the key Codex critique case)
assert_redacted "bearer-backslash-tail" \
  "  -H 'Authorization: Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\\n'" \
  "Bearer <REDACTED>" \
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

# 3. Bearer with shell quote tail
assert_redacted "bearer-quote-tail" \
  "Authorization: Bearer xyz9876543210fedcba9876543210fedcba98765\"" \
  "Bearer <REDACTED>" \
  "xyz9876543210fedcba9876543210fedcba98765"

# 4. Vercel Blob token
assert_redacted "vercel-blob" \
  "BLOB_READ_WRITE_TOKEN=vercel_blob_rw_FAKE000000000000_FAKE111122223333" \
  "<REDACTED-vercel-blob>" \
  "vercel_blob_rw_FAKE000000000000_FAKE111122223333"

# 5. Anthropic API key
assert_redacted "sk-ant" \
  "ANTHROPIC_API_KEY=sk-ant-FAKE-deadbeef0000111122aaaa" \
  "<REDACTED-anthropic>" \
  "sk-ant-FAKE-deadbeef0000111122aaaa"

# 6. GitHub PAT (ghp_)
assert_redacted "gh-pat" \
  "GH_TOKEN=ghp_FAKEDEADBEEFCAFE1234567890ABCDEFGHIJ" \
  "<REDACTED-gh>" \
  "ghp_FAKEDEADBEEFCAFE1234567890ABCDEFGHIJ"

# 7. AWS access key
assert_redacted "aws-akia" \
  "AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE" \
  "<REDACTED-aws>" \
  "AKIAIOSFODNN7EXAMPLE"

# 8. BRIDGE_AUTH_TOKEN env-style with single quote
assert_redacted "bridge-auth-token-singlequote" \
  "BRIDGE_AUTH_TOKEN='fakehex64charstringabcdef0123456789'" \
  "BRIDGE_AUTH_TOKEN=" \
  "fakehex64charstringabcdef0123456789"

# 9. BRIDGE_DASHBOARD_PIN
assert_redacted "bridge-dashboard-pin" \
  "BRIDGE_DASHBOARD_PIN=1234" \
  "BRIDGE_DASHBOARD_PIN=" \
  "1234"

# 10. JWT
assert_redacted "jwt" \
  "JWT=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c" \
  "<REDACTED-jwt>" \
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"

# 11. _TOKEN= generic suffix
assert_redacted "generic-token-suffix" \
  "FOO_TOKEN=fakesecretvalueabcdef0123" \
  "_TOKEN=" \
  "fakesecretvalueabcdef0123"

# 12. _SECRET= generic suffix
assert_redacted "generic-secret-suffix" \
  "FOO_SECRET=fakesecretvalueabcdef0123" \
  "_SECRET=" \
  "fakesecretvalueabcdef0123"

# 13. Multiple secrets on one line
assert_redacted "multiple-secrets-one-line" \
  "Authorization: Bearer abc123def456ghi789jkl012mno345pqr678stu and ANTHROPIC_API_KEY=sk-ant-FAKE-1234567890abcdef0000" \
  "Bearer <REDACTED>.*<REDACTED-anthropic>" \
  "abc123def456ghi789jkl012mno345pqr678stu"

# 14. Unchanged: normal log line
assert_kept "plain-log" "Normal application log line, no secrets here."

# 15. Unchanged: short token below threshold (10 chars)
assert_kept "short-token-below-threshold" "Bearer abc123"

# 16. Bearer in middle of curl command (real-world scenario)
assert_redacted "bearer-in-curl" \
  "  curl -s -H 'Authorization: Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' https://example.com/api" \
  "Bearer <REDACTED>" \
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

# 17. Bare OpenAI project key (no API_KEY= label)
assert_redacted "openai-project-key-bare" \
  "request failed for sk-proj-FAKE0123456789abcdefghijklmnop" \
  "<REDACTED-api-key>" \
  "sk-proj-FAKE0123456789abcdefghijklmnop"

# 18. Bare Qwen/service-provider sk-sp key (no API_KEY= label)
assert_redacted "qwen-service-key-bare" \
  "upstream token sk-sp-FAKE0123456789abcdefghijklmnop" \
  "<REDACTED-api-key>" \
  "sk-sp-FAKE0123456789abcdefghijklmnop"

# 19. JavaScript-style lowercase/camelCase assignment
assert_redacted "camelcase-api-key" \
  "apiKey='fake-camel-case-secret-0123456789'" \
  "apiKey=" \
  "fake-camel-case-secret-0123456789"

# 20. Lowercase HTTP authorization scheme
assert_redacted "lowercase-bearer" \
  "authorization: bearer fake-lowercase-bearer-0123456789" \
  "bearer <REDACTED>" \
  "fake-lowercase-bearer-0123456789"

# 21. Bare Google API key
assert_redacted "google-api-key-bare" \
  "upstream key AIzaFAKE0123456789abcdefghijklmnop" \
  "<REDACTED-google-api-key>" \
  "AIzaFAKE0123456789abcdefghijklmnop"

# 22. Secret variable with a rotation suffix
assert_redacted "suffixed-secret-name" \
  "JCV_PROXY_SECRET_NEXT=fake-rotation-secret-0123456789" \
  "_SECRET_NEXT=" \
  "fake-rotation-secret-0123456789"

# 23. Quoted JSON env dump
assert_redacted "json-secret-suffix" \
  '{"JCV_PROXY_SECRET_NEXT":"fake-json-secret-0123456789"}' \
  '"JCV_PROXY_SECRET_NEXT":"<REDACTED>"' \
  "fake-json-secret-0123456789"

# 24. JSON camelCase API key
assert_redacted "json-camelcase-api-key" \
  '{"apiKey":"fake-json-api-key-0123456789"}' \
  '"apiKey":"<REDACTED>"' \
  "fake-json-api-key-0123456789"

# 25. JSON prefixed uppercase API key
assert_redacted "json-prefixed-api-key" \
  '{"OPENAI_API_KEY":"fake-openai-api-key-0123456789"}' \
  '"OPENAI_API_KEY":"<REDACTED>"' \
  "fake-openai-api-key-0123456789"

# 26. HTTP API key header
assert_redacted "http-x-api-key" \
  "X-API-Key: fake-http-api-key-0123456789" \
  "X-API-Key: <REDACTED>" \
  "fake-http-api-key-0123456789"

# 27. Bearer with multiple spaces
assert_redacted "bearer-multiple-spaces" \
  "Authorization: Bearer    fake-spaced-bearer-0123456789" \
  "Bearer    <REDACTED>" \
  "fake-spaced-bearer-0123456789"

# 28. A non-secret counter sharing the _TOKEN_ prefix must remain visible.
assert_kept "token-count-is-not-secret" "AUTH_TOKEN_COUNT=1234567890123456"

# 29. Quoted JSON bridge token
assert_redacted "json-bridge-token" \
  '{"BRIDGE_AUTH_TOKEN":"fake-bridge-json-secret-0123456789"}' \
  '"BRIDGE_AUTH_TOKEN":"<REDACTED>"' \
  "fake-bridge-json-secret-0123456789"

# 30. Quoted JSON cron secret
assert_redacted "json-cron-secret" \
  '{"CRON_SECRET":"fake-cron-json-secret-0123456789"}' \
  '"CRON_SECRET":"<REDACTED>"' \
  "fake-cron-json-secret-0123456789"

# 31-32. API key metadata/count fields are not credentials.
assert_kept "api-key-count-is-not-secret" "myApiKeyCount=1234567890123456"
assert_kept "api-key-rotation-count-is-not-secret" "apiKeyRotationCount=1234567890123456"

# 33-34. camelCase API key rotation suffixes
assert_redacted "camelcase-api-key-v2" \
  '{"apiKeyV2":"fake-versioned-api-key-0123456789"}' \
  '"apiKeyV2":"<REDACTED>"' \
  "fake-versioned-api-key-0123456789"
assert_redacted "camelcase-api-key-next" \
  '{"apiKeyNext":"fake-next-api-key-0123456789"}' \
  '"apiKeyNext":"<REDACTED>"' \
  "fake-next-api-key-0123456789"

# 35-36. Current repo credential names with semantic suffixes
assert_redacted "bridge-preview-token" \
  "BRIDGE_AUTH_TOKEN_PREVIEW=fake-preview-secret-0123456789" \
  "BRIDGE_AUTH_TOKEN_PREVIEW=<REDACTED>" \
  "fake-preview-secret-0123456789"
assert_redacted "json-bridge-preview-token" \
  '{"BRIDGE_AUTH_TOKEN_PREVIEW":"fake-preview-json-secret-0123456789"}' \
  '"BRIDGE_AUTH_TOKEN_PREVIEW":"<REDACTED>"' \
  "fake-preview-json-secret-0123456789"

# 37-38. Broker credential uses the established _SECRET_KEY name.
assert_redacted "shioaji-secret-key" \
  "SHIOAJI_SECRET_KEY=fake-shioaji-secret-0123456789" \
  "SHIOAJI_SECRET_KEY=<REDACTED>" \
  "fake-shioaji-secret-0123456789"
assert_redacted "json-shioaji-secret-key" \
  '{"SHIOAJI_SECRET_KEY":"fake-shioaji-json-secret-0123456789"}' \
  '"SHIOAJI_SECRET_KEY":"<REDACTED>"' \
  "fake-shioaji-json-secret-0123456789"

# 39-42. Notion integration tokens. The Bearer / _TOKEN= rules only catch these
# when they appear behind a recognised label; a bare token in prose or in a
# `--header` fragment slipped through until 2026-08-07.
assert_redacted "notion-ntn-bare" \
  "connecting with ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345" \
  "<REDACTED-notion>" \
  "ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345"
assert_redacted "notion-secret-bare" \
  "legacy integration secret_FAKE0123456789abcdefghijklmnopqrstuvwxyz01" \
  "<REDACTED-notion>" \
  "secret_FAKE0123456789abcdefghijklmnopqrstuvwxyz01"
assert_redacted "notion-ntn-in-json-header-blob" \
  '"OPENAPI_MCP_HEADERS": "{\"Authorization\":\"Bearer ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345\",\"Notion-Version\":\"2022-06-28\"}"' \
  "<REDACTED" \
  "ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345"
assert_redacted "notion-ntn-in-curl-header" \
  "  --header \"Authorization: Bearer ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345\"" \
  "<REDACTED" \
  "ntn_FAKE0123456789abcdefghijklmnopqrstuvwxyz012345"

# 43-45. `secret_` is an ordinary identifier prefix in source code. Only the
# Notion token shape (long unbroken alphanumeric run) may be redacted.
assert_kept "secret-underscore-identifier" "const secret_key_rotation_interval_seconds = 3600;"
assert_kept "secret-short-value" "secret_abc123"
assert_kept "ntn-lookalike-identifier" "ntn_handler_registry_lookup_table = {}"

# 46-51. Google OAuth (2026-10-03). A desktop OAuth client wired into rclone puts
# the client secret, access token and refresh token in logs and rclone.conf.
assert_redacted "google-oauth-client-secret-bare" \
  "client secret is GOCSPX-FAKEabcdefghijklmnop0123456789" \
  "<REDACTED-google-oauth-secret>" \
  "GOCSPX-FAKEabcdefghijklmnop0123456789"
assert_redacted "google-oauth-client-secret-json" \
  '{"installed":{"client_id":"123-abc.apps.googleusercontent.com","client_secret":"GOCSPX-FAKEabcdefghijklmnop0123456789"}}' \
  "<REDACTED-google-oauth-secret>" \
  "GOCSPX-FAKEabcdefghijklmnop0123456789"
assert_redacted "google-access-token-rclone-conf" \
  'token = {"access_token":"ya29.FAKE-a0ARrdaM_abcdefghijklmnopqrstuvwxyz0123456789","token_type":"Bearer"}' \
  "<REDACTED-google-access-token>" \
  "ya29.FAKE-a0ARrdaM_abcdefghijklmnopqrstuvwxyz0123456789"
assert_redacted "google-refresh-token-rclone-conf" \
  '"refresh_token":"1//0gFAKEabcdefghijklmnopqrstuvwxyz0123456789-_"' \
  "<REDACTED-google-refresh-token>" \
  "1//0gFAKEabcdefghijklmnopqrstuvwxyz0123456789-_"
assert_kept "google-ya29-word-without-token" "the prefix ya29 marks a Google access token"
assert_kept "url-with-double-slash" "see https://example.com/a1//b and file:///Users/x"

echo "----------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '\nFailure details:\n'
  for d in "${FAIL_DETAILS[@]}"; do
    printf '  - %s\n' "$d"
  done
  exit 1
fi
exit 0
