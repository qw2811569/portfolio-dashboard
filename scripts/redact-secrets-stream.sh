#!/usr/bin/env bash
# redact-secrets-stream.sh
# Pipes stdin → sed → stdout, redacting common secret patterns.
# Used by launch-codex.sh / launch-qwen.sh / launch-gemini.sh to scrub
# Bearer tokens / API keys from CLI stdout before they hit logs/context.
#
# 2026-05-05 added per memory `feedback_codex_cli_inherits_env_leaks_token.md`.
# 2026-05-05 R5 hardened per Codex Round 2 audit (Accuracy 9.40 → 10):
#   token value class now uses blanket negative bracket — matches everything
#   that's NOT whitespace / quote / backtick / shell-operator. This catches
#   backslash / other shell-sensitive characters inside token tails, which the
#   old `[A-Za-z0-9._~+/=_-]` charset stopped at.
# 2026-08-07 added Notion `ntn_` / `secret_` token shapes. These deliberately use
#   the tight `[A-Za-z0-9]{40,}` charset instead of TOK_TAIL: `secret_` is also an
#   ordinary source identifier prefix, and TOK_TAIL would swallow underscores and
#   redact things like `secret_key_rotation_interval_seconds`. A real Notion token
#   is one unbroken alphanumeric run (ntn_ + 46, legacy secret_ + 43).
#
# 2026-10-03 added Google OAuth shapes (client secret GOCSPX-, access token ya29.,
#   refresh token 1//0…). A Codex task wired a personal OAuth client into rclone and
#   none of the existing rules covered those shapes.
#
# Test fixtures: scripts/redact-secrets-stream.test.sh

# Token tail terminator class: stops at whitespace, single/double quote,
# backtick, semicolon, pipe, ampersand, parentheses, angle brackets.
# Inside character class for sed -E.
TOK_TAIL='[^[:space:]'\''"\`;|&()<>]'

exec sed -E "
  s/([Bb][Ee][Aa][Rr][Ee][Rr][[:space:]]+)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/vercel_blob_rw_${TOK_TAIL}{16,}/<REDACTED-vercel-blob>/g
  s/sk-ant-${TOK_TAIL}{16,}/<REDACTED-anthropic>/g
  s/sk-(sp|proj)-${TOK_TAIL}{16,}/<REDACTED-api-key>/g
  s/AIza${TOK_TAIL}{16,}/<REDACTED-google-api-key>/g
  s/(ghp|gho|ghu|ghr|ghs)_${TOK_TAIL}{16,}/<REDACTED-gh>/g
  s/ntn_[A-Za-z0-9]{40,}/<REDACTED-notion>/g
  s/secret_[A-Za-z0-9]{40,}/<REDACTED-notion>/g
  s/(AKIA|ASIA)[A-Z0-9]{16}/<REDACTED-aws>/g
  s/(BRIDGE[_A-Z]*TOKEN(_(NEXT|PREVIOUS|PREVIEW|OLD|NEW|CURRENT|PRIMARY|SECONDARY|V[0-9]+))?[ =:][ ]*['\''\"]*)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/(BRIDGE[_A-Z]*PIN[ =:][ ]*['\''\"]*)[0-9]{4,}/\1<REDACTED>/g
  s/([Xx]-[Aa][Pp][Ii]-[Kk][Ee][Yy][[:space:]]*:[[:space:]]*['\''\"]*)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/(['\''\"]?[A-Za-z0-9_]*[Aa][Pp][Ii][_-]?[Kk][Ee][Yy]((_((NEXT|PREVIOUS|PREVIEW|OLD|NEW|CURRENT|PRIMARY|SECONDARY|V[0-9]+)))|([Nn][Ee][Xx][Tt]|[Pp][Rr][Ee][Vv][Ii][Oo][Uu][Ss]|[Pp][Rr][Ee][Vv][Ii][Ee][Ww]|[Oo][Ll][Dd]|[Nn][Ee][Ww]|[Cc][Uu][Rr][Rr][Ee][Nn][Tt]|[Pp][Rr][Ii][Mm][Aa][Rr][Yy]|[Ss][Ee][Cc][Oo][Nn][Dd][Aa][Rr][Yy]|[Vv][0-9]+))?['\''\"]?[[:space:]]*[:=][[:space:]]*['\''\"]*)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/(['\''\"]?[A-Z][A-Z0-9_]*_TOKEN(_(NEXT|PREVIOUS|PREVIEW|OLD|NEW|CURRENT|PRIMARY|SECONDARY|V[0-9]+))?['\''\"]?[[:space:]]*[:=][[:space:]]*['\''\"]*)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/(['\''\"]?[A-Z][A-Z0-9_]*_SECRET(_(NEXT|PREVIOUS|PREVIEW|OLD|NEW|CURRENT|PRIMARY|SECONDARY|KEY|V[0-9]+))?['\''\"]?[[:space:]]*[:=][[:space:]]*['\''\"]*)${TOK_TAIL}{16,}/\1<REDACTED>/g
  s/eyJ${TOK_TAIL}{16,}\.${TOK_TAIL}{16,}\.${TOK_TAIL}{16,}/<REDACTED-jwt>/g
  s/GOCSPX-[A-Za-z0-9_-]{20,}/<REDACTED-google-oauth-secret>/g
  s/ya29\.[A-Za-z0-9._-]{20,}/<REDACTED-google-access-token>/g
  s#1//0[A-Za-z0-9_-]{30,}#<REDACTED-google-refresh-token>#g
"
