#!/usr/bin/env bash
# dispatch-append-proof.sh — prove a dispatched agent actually appended its section to a shared
# round-doc, instead of silently writing only to stdout or dying mid-write.
#
# Comms charter C-3 (2026-06-26). The multi-LLM "shared doc append" model breaks silently when an
# agent (notably Qwen) emits its review to stdout but never `cat >>`s the doc, or dies after the
# header line. The orchestrator then believes a round happened when the doc is unchanged. This
# helper makes the append falsifiable:
#   (a) the doc grew vs a pre-dispatch baseline line count,
#   (b) the agent's section header appears EXACTLY once (not zero = no append, not twice = the
#       brief was double-run / a prior round wasn't cleaned),
#   (c) optionally the section is at least --min-lines long (a header with no body = a stub), and
#   (d) optionally a handoff trailer marker is present in the section.
#
# Usage (two-phase — capture a baseline, dispatch, then verify):
#   pre="$(bash scripts/dispatch-append-proof.sh --count path/to/round-doc.md)"
#   ...dispatch the agent (it should append "## reconfirm2 · Codex ...")...
#   bash scripts/dispatch-append-proof.sh --verify path/to/round-doc.md \
#        --header '## reconfirm2 · Codex' [--since "$pre"] [--min-lines 8] [--trailer]
#
# Exit: 0 = append proven · 1 = not proven (with a specific reason on stderr) · 2 = usage error.

set -uo pipefail

mode="" doc="" header="" since="" min_lines=0 want_trailer=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --count)  mode=count;  doc="${2:-}"; [[ -z "$doc" ]] && { echo "append-proof: --count needs a doc path" >&2; exit 2; }; shift 2 ;;
    --verify) mode=verify; doc="${2:-}"; [[ -z "$doc" ]] && { echo "append-proof: --verify needs a doc path" >&2; exit 2; }; shift 2 ;;
    --header) header="${2:-}"; [[ -z "$header" ]] && { echo "append-proof: --header needs a string" >&2; exit 2; }; shift 2 ;;
    --since)  since="${2:-}"; shift 2 ;;
    --min-lines) min_lines="${2:-0}"; shift 2 ;;
    --trailer) want_trailer=1; shift ;;
    *) echo "append-proof: unknown arg '$1'" >&2; exit 2 ;;
  esac
done

# awk END NR is a robust line count: 0 for empty, correct even without a trailing newline, and
# always exits 0 (grep -c exits 1 on zero matches, which an `|| echo 0` would turn into "0\n0").
lines_of() { if [[ -f "$1" ]]; then awk 'END{print NR+0}' "$1"; else echo 0; fi; }

if [[ "$mode" == count ]]; then
  lines_of "$doc"
  exit 0
fi

if [[ "$mode" != verify ]]; then
  echo "append-proof: need --count <doc> or --verify <doc> --header <str>" >&2; exit 2
fi
if [[ -z "$header" ]]; then
  echo "append-proof: --verify needs --header <str>" >&2; exit 2
fi
if [[ ! -f "$doc" ]]; then
  echo "append-proof: FAIL — doc '$doc' does not exist (agent never wrote it)" >&2; exit 1
fi

now="$(lines_of "$doc")"

# (a) grew vs baseline
if [[ -n "$since" ]]; then
  if ! [[ "$since" =~ ^[0-9]+$ ]]; then echo "append-proof: --since must be a number, got '$since'" >&2; exit 2; fi
  if [[ "$now" -le "$since" ]]; then
    echo "append-proof: FAIL — doc did not grow ($since → $now lines); agent likely wrote only to stdout" >&2; exit 1
  fi
fi

# (b) header appears exactly once, as a COMPLETE line (Codex-F2). A substring match (grep -Fc)
# would accept "## Header extended" for "## Header", and could false-reject a body that quotes the
# header. awk's exact compare also treats regex/markdown chars literally; sub(/\r$/) lets CRLF docs
# match (Codex-F2/F3). c+0 forces a clean numeric (no "0\n0" from grep -c's nonzero exit).
hits="$(awk -v h="$header" '{ sub(/\r$/, ""); if ($0 == h) c++ } END { print c+0 }' "$doc")"
if [[ "$hits" -eq 0 ]]; then
  echo "append-proof: FAIL — section header not found: '$header' (no append)" >&2; exit 1
fi
if [[ "$hits" -gt 1 ]]; then
  echo "append-proof: FAIL — section header appears $hits times: '$header' (double-run or stale round not cleaned)" >&2; exit 1
fi

# First exact-line occurrence of the header.
hdr_line="$(awk -v h="$header" '{ sub(/\r$/, ""); if ($0 == h) { print NR; exit } }' "$doc")"

# Codex-F1: with --since, the header must appear in the POST-baseline suffix (hdr_line > since).
# Otherwise a stale header that predates the dispatch, plus an unrelated append elsewhere (so the
# doc grew), would falsely "prove" this round's agent appended — the exact failure C-3 exists to
# catch (global growth + a pre-existing header is NOT proof of this append).
if [[ -n "$since" && "$hdr_line" -le "$since" ]]; then
  echo "append-proof: FAIL — header '$header' is at line $hdr_line (<= baseline $since); it predates this dispatch — the growth came from another write, not this append" >&2; exit 1
fi

# Slice the section: from the header line up to the next top-level "## " header (or EOF).
section="$(awk -v start="$hdr_line" 'NR>start { if (/^## /) exit } NR>=start { print }' "$doc")"
section_lines="$(printf '%s\n' "$section" | awk 'END{print NR+0}')"

# (c) min section length
if [[ "$min_lines" -gt 0 && "$section_lines" -lt "$min_lines" ]]; then
  echo "append-proof: FAIL — section is $section_lines lines (< --min-lines $min_lines); looks like a stub/truncated write" >&2; exit 1
fi

# (d) handoff trailer / verdict present. F1 (Qwen): require a CONCRETE completion signal — a score
# fraction (N/10, NN/30, allowing a decimal) or an explicit LGTM verdict — not a bare word like
# "trailer"/"score"/"verdict", which false-positives on prose that merely mentions them. The
# score denominators are anchored to /10 and /30 (our 3-dim×10 convention) so a date or "1/2"
# can't masquerade as a score.
if [[ "$want_trailer" -eq 1 ]]; then
  # A real score is <num>/<den> with den in {10,30}, num within range, NOT part of a longer number
  # or a date. Leading (^|[^0-9/]) and trailing ([^0-9/]|$) reject a digit or '/' on either side, so
  # 2026/10/01 (Codex residual) and 9/100 can't masquerade; numerator ranges keep /10≤10, /30≤30.
  score_re='(^|[^0-9/])(10|[0-9])(\.[0-9]+)?/10([^0-9/]|$)|(^|[^0-9/])(30|[12][0-9]|[0-9])(\.[0-9]+)?/30([^0-9/]|$)'
  if ! printf '%s\n' "$section" | grep -qiE "${score_re}|\\b(NOT )?LGTM\\b"; then
    echo "append-proof: FAIL — no score (N/10 or NN/30) or LGTM verdict in the section (incomplete deliverable)" >&2; exit 1
  fi
fi

# Braces + ASCII arrow: a bare `$since→` makes bash read the multibyte arrow as part of the var
# name and trip `set -u`; "${since}->${now}" is unambiguous.
echo "append-proof: OK — '$header' appended once, section ${section_lines} lines${since:+ (grew ${since}->${now})}"
exit 0
