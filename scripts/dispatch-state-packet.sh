#!/usr/bin/env bash
# dispatch-state-packet.sh — emit a facts-only STATE block to prepend to a multi-LLM brief.
#
# Comms charter C-1 (2026-06-26, docs/decisions/2026-06-04-workflow-discipline.md): a read-only
# agent cannot run `git log`, so without a STATE packet it re-proposes already-merged work (the
# R19-R24 + missing-price retro lesson). This emits the ground truth at dispatch time — branch,
# HEAD, base, dirty status, recent merged PRs, and (optionally) target-doc line counts + grep
# evidence — so every brief carries a bounded, current snapshot. Facts only: no conclusions.
#
# Usage:
#   bash scripts/dispatch-state-packet.sh [--doc <path>]... [--grep <pattern> <path>]...
#   bash scripts/dispatch-state-packet.sh --doc .tmp/foo.md          # include a target-doc line count
# Output goes to stdout; pipe/prepend it into the brief.

set -uo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

docs=()
greps_pat=()
greps_file=()
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --doc) # F4: missing-arg guard
      if [[ -z "${2:-}" ]]; then echo "dispatch-state-packet: --doc needs a path" >&2; exit 2; fi
      docs+=("$2"); shift 2 ;;
    --grep) # F4 + F5: parallel arrays so a '|' inside the pattern can't corrupt the split
      if [[ -z "${2:-}" || -z "${3:-}" ]]; then echo "dispatch-state-packet: --grep needs <pattern> <file>" >&2; exit 2; fi
      greps_pat+=("$2"); greps_file+=("$3"); shift 3 ;;
    *) echo "dispatch-state-packet: unknown flag '$1' (a typo would silently produce an incomplete packet)" >&2; exit 2 ;;
  esac
done

g() { git -C "$ROOT_DIR" "$@" 2>/dev/null; }
# F6: loud, not silent — a STATE packet from a non-repo would be worse than no packet.
if ! g rev-parse --git-dir >/dev/null; then
  echo "dispatch-state-packet: not a git repo at $ROOT_DIR" >&2; exit 3
fi

# B1: fetch BEFORE resolving the base, so the base SHA and the merged list are computed from the
# SAME fresh ref state. Resolving base first (then fetching) could print a stale base SHA next to
# a fresh merged list — an internally contradictory packet, the exact failure this helper prevents.
g fetch origin main --quiet 2>/dev/null || true

branch="$(g branch --show-current)"
head_sha="$(g rev-parse --short HEAD)"
# F1: label the base by what actually resolved (don't claim origin/main when only local main exists)
if base_sha="$(g rev-parse --short origin/main)"; then base_ref="origin/main"; base_log="origin/main"
elif base_sha="$(g rev-parse --short main)"; then base_ref="main (local · origin/main absent)"; base_log="main"
else base_sha="?"; base_ref="main (unresolved)"; base_log=""; fi
dirty_count="$(g status --short | grep -c .)"
# "recent commits (this branch)" = commits on HEAD but not the base, so it doesn't echo base
# history; fall back to a plain log when HEAD == base (nothing branch-only) or base is unresolved.
recent="$([[ -n "$base_log" ]] && g log "${base_log}..HEAD" --oneline -6 --no-decorate | sed 's/^/    /')"
[[ -z "$recent" ]] && recent="$(g log --oneline -6 --no-decorate | sed 's/^/    /')"
# F2 + F3: "recently merged" reads the actual base history (NOT HEAD) — correct on a long-lived
# feature branch and catches squash-merged PRs (which have no "Merge pull request" commit).
merged="$([[ -n "$base_log" ]] && g log "$base_log" --oneline -8 --no-decorate | head -8 | sed 's/^/    /')"

echo "<!-- STATE -->"
echo "## STATE packet (facts-only · auto-generated · do not act on stale state)"
echo "- cwd: $ROOT_DIR ($(cd "$ROOT_DIR" && pwd -P))"
echo "- branch: ${branch:-<detached>} @ ${head_sha:-?}  ·  base ${base_ref} @ ${base_sha}"
echo "- dirty worktree: ${dirty_count} changed file(s)"
echo "- recent commits (this branch):"
echo "${recent:-    (none)}"
if [[ -n "$merged" ]]; then
  echo "- recently merged to ${base_ref} (do NOT re-propose these as new work):"
  echo "$merged"
fi
if [[ "${#docs[@]}" -gt 0 ]]; then
  echo "- target docs (pre-dispatch line count — append AFTER this, engage prior rounds):"
  for d in "${docs[@]}"; do
    if [[ -f "$ROOT_DIR/$d" || -f "$d" ]]; then
      path="$d"; [[ -f "$ROOT_DIR/$d" ]] && path="$ROOT_DIR/$d"
      echo "    $d — $(wc -l < "$path" | tr -d ' ') lines"
    else
      echo "    $d — (absent)"
    fi
  done
fi
if [[ "${#greps_pat[@]}" -gt 0 ]]; then
  echo "- file:line evidence:"
  REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"
  for i in "${!greps_pat[@]}"; do
    pat="${greps_pat[$i]}"; file="${greps_file[$i]}"
    # B2: this output is prompt-bound — a redaction boundary, per every launch-*.sh. Refuse
    # out-of-repo and secret-bearing paths, and pipe matches through the shared redactor so a
    # stray `--grep '.*' .env.local` can't leak credentials into the receiving model's brief.
    # B2-residual: match case-INSENSITIVELY (lowercase the path first) so TOKEN.txt / CERT.PEM /
    # id_rsa.KEY are refused just like their lowercase forms.
    flc="$(printf '%s' "$file" | tr '[:upper:]' '[:lower:]')"
    case "$flc" in
      /*|*..*) echo "    refused '$file' — must be a repo-relative path"; continue ;;
      *.env|*.env.*|.env*|*secret*|*credential*|*token*|*apikey*|*api_key*|*passwd*|*password*|\
      *.pem|*.key|*.crt|*.cer|*.p12|*.pfx|*.jks|*.keystore|*.ppk|*id_rsa*|*id_ed25519*|*id_dsa*|*id_ecdsa*|*.asc|*.gpg)
        echo "    refused '$file' — secret-bearing path"; continue ;;
    esac
    echo "    grep -n '$pat' $file:"
    if [[ -f "$ROOT_DIR/$file" ]]; then
      # `--` so a pattern starting with '-' stays a pattern; redact before it reaches the brief.
      ev="$(grep -nE -- "$pat" "$ROOT_DIR/$file" 2>/dev/null | head -8 \
            | { [[ -x "$REDACT" || -f "$REDACT" ]] && bash "$REDACT" 2>/dev/null || cat; })"
      if [[ -n "$ev" ]]; then printf '%s\n' "$ev" | sed 's/^/      /'; else echo "      (no match)"; fi
    else
      echo "      (file absent)"
    fi
  done
fi
echo "<!-- /STATE -->"
