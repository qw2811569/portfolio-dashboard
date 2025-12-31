#!/usr/bin/env bash
# dispatch-parse-handoff.sh — extract + validate a machine-readable handoff block from an agent's
# section in a shared round-doc, so the orchestrator can branch on a structured verdict instead of
# grepping prose for "10/10" / "LGTM".
#
# Comms charter C-8. Reviewers append prose; deciding merge then relies on heuristic greps for a
# score or "LGTM" (fragile — a section that merely discusses "LGTM" or quotes "9/10" fools it).
# Instead each agent ends its section with a fenced ```json block of a fixed shape; this helper
# pulls the LAST such block in the named section, validates structure, and prints it (or one
# --field). Codex has --output-schema and Qwen has no schema flag, so a fenced convention is the
# only thing BOTH CLIs satisfy uniformly.
#
# Convention to put in the dispatch brief (the agent ends its section with exactly):
#   ```json
#   {"status":"lgtm|changes-requested|blocked",
#    "score":{"correctness":10,"robustness":10,"charter_fit":10},
#    "blockers":["..."],"summary":"one line"}
#   ```
#
# Usage:
#   dispatch-parse-handoff.sh <doc> <header> [--field <dotpath>] [--require-lgtm]
#     --field status | summary | score.correctness | blockers   (dot path into the object)
#     --require-lgtm   exit 1 unless status=="lgtm" AND every score dimension == 10
# Exit: 0 valid (and --require-lgtm satisfied if given) · 1 missing/malformed/not-lgtm · 2 usage.

set -uo pipefail

doc="" header="" field="" require_lgtm=0 positional=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --field) field="${2:-}"; [[ -z "$field" ]] && { echo "handoff: --field needs a path" >&2; exit 2; }; shift 2 ;;
    --require-lgtm) require_lgtm=1; shift ;;
    -*) echo "handoff: unknown flag '$1'" >&2; exit 2 ;;
    *) if [[ "$positional" -eq 0 ]]; then doc="$1"; positional=1; elif [[ "$positional" -eq 1 ]]; then header="$1"; positional=2; else echo "handoff: too many args ('$1')" >&2; exit 2; fi; shift ;;
  esac
done
if [[ -z "$doc" || -z "$header" ]]; then echo "handoff: usage: <doc> <header> [--field p] [--require-lgtm]" >&2; exit 2; fi
if [[ ! -f "$doc" ]]; then echo "handoff: FAIL — doc '$doc' does not exist" >&2; exit 1; fi

# Slice the agent's section: exact-line header (CRLF-tolerant) up to the next top-level "## " or EOF.
hdr_line="$(awk -v h="$header" '{ sub(/\r$/, ""); if ($0 == h) { print NR; exit } }' "$doc")"
if [[ -z "$hdr_line" ]]; then echo "handoff: FAIL — section header not found: '$header'" >&2; exit 1; fi
section="$(awk -v start="$hdr_line" 'NR>start { if (/^## /) exit } NR>=start { print }' "$doc")"

# Extract the LAST fenced ```json block in the section (agents may show example JSON earlier).
# F1 (Qwen): if the final fence is left OPEN (agent crashed mid-append), do NOT silently fall back
# to an earlier closed block — that would validate a stale verdict. Emit a sentinel so we FAIL loud
# ("truncated write"), matching C-3's loud-failure stance. NOTE (F2): the close-fence is matched on
# a line basis, so a literal ``` line inside a multi-line JSON string would close early; the brief's
# convention requires a COMPACT single-line JSON, which avoids it (a truncated parse fails closed).
json="$(printf '%s\n' "$section" | awk '
  /^[[:space:]]*```json[[:space:]]*$/ { injson=1; buf=""; next }
  /^[[:space:]]*```[[:space:]]*$/ && injson { injson=0; last=buf; next }
  injson { buf = buf $0 "\n" }
  END { if (injson==1) { print "\x01UNCLOSED"; } else { printf "%s", last } }
')"
if [[ "$json" == $'\x01UNCLOSED'* ]]; then
  echo "handoff: FAIL — final \`\`\`json fence is unclosed (truncated/crashed write); refusing to fall back to a stale earlier block" >&2; exit 1
fi
if [[ -z "${json//[[:space:]]/}" ]]; then
  echo "handoff: FAIL — no \`\`\`json handoff block in section '$header'" >&2; exit 1
fi

# Validate structure + (optionally) extract a field / enforce LGTM, via python3 (no jq dependency).
printf '%s' "$json" | FIELD="$field" REQUIRE_LGTM="$require_lgtm" HEADER="$header" python3 -c '
import json, os, sys
try:
    d = json.load(sys.stdin)
except Exception as e:
    sys.stderr.write("handoff: FAIL — invalid JSON in %s: %s\n" % (os.environ.get("HEADER",""), e)); sys.exit(1)
if not isinstance(d, dict):
    sys.stderr.write("handoff: FAIL — handoff is not a JSON object\n"); sys.exit(1)
for k in ("status", "score", "blockers", "summary"):
    if k not in d:
        sys.stderr.write("handoff: FAIL — missing key: %s\n" % k); sys.exit(1)
if d["status"] not in ("lgtm", "changes-requested", "blocked"):
    sys.stderr.write("handoff: FAIL — status must be lgtm|changes-requested|blocked, got %r\n" % d["status"]); sys.exit(1)
sc = d["score"]
# Codex-R2: require the EXACT three score keys — extra dims (e.g. security:9) must not be silently
# ignored, or a verdict with a low extra dim would pass --require-lgtm as a clean 10/10/10.
EXPECTED_DIMS = {"correctness", "robustness", "charter_fit"}
if not isinstance(sc, dict) or set(sc.keys()) != EXPECTED_DIMS:
    sys.stderr.write("handoff: FAIL — score must be exactly {correctness, robustness, charter_fit}, got %r\n"
                     % (sorted(sc.keys()) if isinstance(sc, dict) else sc)); sys.exit(1)
for k, v in sc.items():
    # Codex-F1: reject booleans explicitly — in Python isinstance(True, int) is True, so a bool
    # score would otherwise pass 0<=v<=10 and let a malformed lgtm satisfy the merge gate.
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not (0 <= v <= 10):
        sys.stderr.write("handoff: FAIL — score.%s must be a number 0..10 (not a bool), got %r\n" % (k, v)); sys.exit(1)
# Codex-F1: a merge-gating verdict must be well-typed — blockers a list OF STRINGS, summary a
# non-empty string. Otherwise blockers:[123] / summary:123 sail through as a valid lgtm.
if not isinstance(d["blockers"], list) or not all(isinstance(b, str) for b in d["blockers"]):
    sys.stderr.write("handoff: FAIL — blockers must be a list of strings\n"); sys.exit(1)
if not isinstance(d["summary"], str) or not d["summary"].strip():
    sys.stderr.write("handoff: FAIL — summary must be a non-empty string\n"); sys.exit(1)

if os.environ.get("REQUIRE_LGTM") == "1":
    if d["status"] != "lgtm":
        sys.stderr.write("handoff: NOT-LGTM — status=%s, blockers=%r\n" % (d["status"], d["blockers"])); sys.exit(1)
    if not all(float(sc[k]) >= 10 for k in ("correctness", "robustness", "charter_fit")):
        sys.stderr.write("handoff: NOT-LGTM — status=lgtm but a score dim < 10: %r\n" % sc); sys.exit(1)

field = os.environ.get("FIELD", "")
if field:
    cur = d
    for part in field.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            sys.stderr.write("handoff: FAIL — no such field: %s\n" % field); sys.exit(1)
    print(cur if not isinstance(cur, (dict, list)) else json.dumps(cur, ensure_ascii=False))
else:
    print(json.dumps(d, ensure_ascii=False))
'
