#!/usr/bin/env bash
# Regression tests for delivery-path Bash quoting and Markdown fences (#1162).
# Run: bash scripts/dispatch-supervise-delivery-quoting.test.sh
# No real agent runs: copy the real supervisor to a temporary ROOT_DIR and use
# launch-qwen.sh / launch-gemini.sh stubs, as dispatch-supervise.test.sh does.
# Check rendered blocks, bash -n, and actual here-doc writes independently.
# Legacy inline and legacy fenced fixtures calibrate the negative assertions.

set -uo pipefail

REAL_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REAL_ROOT/scripts/dispatch-supervise.sh"
PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); FAIL_DETAILS+=("$1: $2"); printf '  ✗ %s\n' "$1"; }
check() { # name expected actual
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected [$2] got [$3]"; fi
}

# An explicit /tmp template keeps fixtures out of the repo even if the caller
# has set TMPDIR to a repository-local directory. Put self-freeze snapshots in
# the same sandbox so EXIT cleanup covers every fixture.
if ! SANDBOX="$(mktemp -d /tmp/dispatch-delivery-quoting.XXXXXX)"; then exit 1; fi
trap 'rm -rf "$SANDBOX"' EXIT
if ! SANDBOX="$(cd "$SANDBOX" && pwd -P)"; then exit 1; fi
if ! mkdir -p "$SANDBOX/scripts" "$SANDBOX/tmp"; then exit 1; fi
export TMPDIR="$SANDBOX/tmp"
if ! cp "$SCRIPT" "$SANDBOX/scripts/dispatch-supervise.sh"; then exit 1; fi
SUP="$SANDBOX/scripts/dispatch-supervise.sh"
make_launcher() { # name body
  cat > "$SANDBOX/scripts/launch-$1.sh" <<EOF
#!/usr/bin/env bash
$2
EOF
  chmod +x "$SANDBOX/scripts/launch-$1.sh"
}
make_launcher qwen 'cp "$2" "$SEEN_BRIEF"; echo ok; exit 0'
make_launcher gemini 'cp "$2" "$SEEN_BRIEF"; echo ok; exit 0'
BRIEF="$SANDBOX/brief.md"
printf 'fake brief\n' > "$BRIEF"
EXPECTED="$SANDBOX/expected-delivery"
printf '…\n' > "$EXPECTED"

# Minimal CommonMark backtick-fence parser for these top-level fixtures:
# opening indentation 0..3 spaces, >=3 backticks, info without backticks;
# closing indentation 0..3 spaces, >=opening length, then only spaces/tabs.
# A shorter run or a run followed by non-whitespace stays literal content.
# Require an explicit close (CommonMark also allows an unclosed block at EOF,
# but that does not satisfy this task's complete-block delivery contract).
parse_blocks() { # markdown-file; outputs arrays and PARSE_OK / BLOCK_COUNT
  local line inside=0 width=0 body='' info='' run
  local open_re='^ {0,3}(`{3,})([^`]*)$'
  local close_re=$'^ {0,3}(`{3,})[ \t]*$'
  BLOCK_CONTENT=('') BLOCK_INFO=('') BLOCK_WIDTH=(0)
  BLOCK_COUNT=0 PARSE_OK=0
  if [ ! -f "$1" ]; then return; fi
  # Read the whole file (the x sentinel keeps trailing newlines), then feed it back through a
  # here-string: a final line without a newline is still read, without an or-list in the loop head.
  local content
  content=$(cat "$1"; printf x)
  content=${content%x}
  while IFS= read -r line; do
    if [ "$inside" = 1 ]; then
      if [[ "$line" =~ $close_re ]]; then
        run=${BASH_REMATCH[1]}
        if [ "${#run}" -ge "$width" ]; then
          BLOCK_CONTENT[BLOCK_COUNT]=$body
          BLOCK_INFO[BLOCK_COUNT]=$info
          BLOCK_WIDTH[BLOCK_COUNT]=$width
          BLOCK_COUNT=$((BLOCK_COUNT + 1))
          inside=0
          continue
        fi
      fi
      body+="$line"$'\n'
    elif [[ "$line" =~ $open_re ]]; then
      run=${BASH_REMATCH[1]}
      width=${#run}
      info=${BASH_REMATCH[2]}
      body=''
      inside=1
    fi
  done <<< "${content%$'\n'}"
  [ "$inside" = 0 ] && PARSE_OK=1
}

# Independent of production's character-by-character fence builder: consume
# regex matches to measure runs, including runs not at the start of a line.
longest_ticks() { # content; outputs LONGEST
  local rest="$1" run re='`+'
  LONGEST=0
  while [[ "$rest" =~ $re ]]; do
    run=${BASH_REMATCH[0]}
    if [ "${#run}" -gt "$LONGEST" ]; then LONGEST=${#run}; fi
    rest=${rest#*"$run"}
  done
}

probe_brief() { # markdown-file delivery-path work-directory
  local md="$1" delivery="$2" work="$3" shell='' p q found rc
  local before=(sentinel) after=(sentinel) unchanged=1
  FENCE_OK=0 SYNTAX_OK=0 WRITE_OK=0
  mkdir -p "$work/cwd"
  rm -f "$delivery"
  parse_blocks "$md"
  if [ "$PARSE_OK" = 1 ] && [ "$BLOCK_COUNT" = 2 ]; then
    # Preserve every embedded newline; only the mandatory block-ending newline
    # is added to the expected path. No command substitution strips its bytes.
    if [ "${BLOCK_CONTENT[0]}" = "$delivery"$'\n' ] &&
       [ -z "${BLOCK_INFO[0]}" ] && [ "${BLOCK_INFO[1]}" = bash ]; then
      longest_ticks "${BLOCK_CONTENT[0]}"
      if [ "${BLOCK_WIDTH[0]}" -gt "$LONGEST" ]; then
        longest_ticks "${BLOCK_CONTENT[1]}"
        if [ "${BLOCK_WIDTH[1]}" -gt "$LONGEST" ]; then FENCE_OK=1; fi
      fi
    fi
    if [ "${BLOCK_INFO[1]}" = bash ]; then shell=${BLOCK_CONTENT[1]}; fi
  fi
  # Missing shell blocks must fail, not pass bash -n on an empty file.
  if [ -z "$shell" ]; then return 0; fi
  printf '%s' "$shell" > "$work/snippet"
  if bash -n "$work/snippet" > "$work/syntax.stdout" 2> "$work/syntax.stderr"; then
    SYNTAX_OK=1
  else
    return 0
  fi
  : > "$work/execute.stdout"
  : > "$work/execute.stderr"
  # NUL-delimited inventories do not split spaces, tabs or newlines in names.
  # All bookkeeping files exist before the inventory. Check the entire sandbox,
  # not just OUTDIR: a wrong quote can redirect into a sibling or the cwd.
  while IFS= read -r -d '' p; do
    if [ "$p" != "$delivery" ]; then before+=("$p"); fi
  done < <(find "$SANDBOX" -type f -print0)
  (cd "$work/cwd" && bash "$work/snippet") > "$work/execute.stdout" 2> "$work/execute.stderr"
  rc=$?
  while IFS= read -r -d '' p; do
    if [ "$p" != "$delivery" ]; then after+=("$p"); fi
  done < <(find "$SANDBOX" -type f -print0)
  if [ "${#before[@]}" != "${#after[@]}" ]; then unchanged=0; fi
  for p in "${after[@]}"; do
    found=0
    for q in "${before[@]}"; do if [ "$p" = "$q" ]; then found=1; fi; done
    if [ "$found" != 1 ]; then unchanged=0; fi
  done
  if [ "$rc" = 0 ] && [ -f "$delivery" ] && cmp -s "$EXPECTED" "$delivery" && [ "$unchanged" = 1 ]; then
    WRITE_OK=1
  fi
}

# Exact old representation: triple-backtick path block, unsafe single-quoted
# path inside inline code. Also support a fenced-shell variant which changes
# ONLY presentation; it exposes the quoting bug without a missing-block failure
# masking it, and gives ordinary/space/newline fixtures a true green control.
old_brief() { # file delivery inline|fenced
  local file="$1" delivery="$2" format="$3"
  cat > "$file" <<EOF
fake brief

---

## 交付落檔（由派工監督器注入 · 不可省略）

把上面要求的完整交付**寫進這個檔案**：

\`\`\`
$delivery
\`\`\`
EOF
  if [ "$format" = inline ]; then
    cat >> "$file" <<EOF

- 用你的檔案寫入工具或 \`cat > '$delivery' <<'EOF' … EOF\` 寫入。
EOF
  else
    cat >> "$file" <<LEGACY

\`\`\`bash
cat > '$delivery' <<'EOF'
…
EOF
\`\`\`
LEGACY
  fi
}

# Calibrate the parser: a short closer and a non-whitespace suffix must stay
# inside the block, while a longer closer with trailing whitespace must close.
CALIBRATION="$SANDBOX/parser.md"
printf '````bash\n```\n````not-a-close\n````` \t\n' > "$CALIBRATION"
parse_blocks "$CALIBRATION"
check parser-complete 1 "$PARSE_OK"
check parser-one-block 1 "$BLOCK_COUNT"
check parser-literal-content $'```\n````not-a-close\n' "${BLOCK_CONTENT[0]}"
printf '```bad`info\nnot-a-block\n' > "$CALIBRATION"
parse_blocks "$CALIBRATION"
check parser-rejects-backtick-info 0 "$BLOCK_COUNT"

NAMES=(quote backtick triple space newline dollar tab cr ordinary)
PARTS=("a'b" 'a`b' 'a```b' 'a b' $'a\nb' 'a$HOME$(x)b' $'a\tb' $'a\rb' ordinary)
echo 'dispatch-supervise delivery quoting tests'
echo '------------------------------------------'
for agent in qwen gemini; do
  for ((i = 0; i < ${#NAMES[@]}; i++)); do
    name=${NAMES[i]}
    out="$SANDBOX/$agent/${PARTS[i]}"
    work="$SANDBOX/check-$agent-$name"
    mkdir -p "$work"
    export SEEN_BRIEF="$work/seen-brief.md"
    bash "$SUP" --label "$agent-$name" --agent "$agent" --brief "$BRIEF" --outdir "$out" --deadline 30 > "$work/supervisor.stdout" 2> "$work/supervisor.stderr"
    check "$agent-$name-stub-no-delivery-exit" 3 "$?"
    if [ -f "$out/brief.effective.md" ] && cmp -s "$out/brief.effective.md" "$SEEN_BRIEF"; then
      ok "$agent-$name-stub-received-effective-brief"
    else
      bad "$agent-$name-stub-received-effective-brief" 'effective brief missing or different'
    fi
    probe_brief "$out/brief.effective.md" "$out/delivery.md" "$work"
    check "$agent-$name-complete-fences-and-exact-path" 1 "$FENCE_OK"
    check "$agent-$name-bash-n" 1 "$SYNTAX_OK"
    check "$agent-$name-exact-delivery-and-no-other-files" 1 "$WRITE_OK"
  done
done
unset SEEN_BRIEF

# Extra adversarial path: a standalone closing-fence line really would terminate
# the old Markdown block (mid-line backticks alone do not close CommonMark).
out="$SANDBOX/extra/"$'a\n```\nb'
work="$SANDBOX/check-fence-line"
mkdir -p "$work"
export SEEN_BRIEF="$work/seen-brief.md"
bash "$SUP" --label fence-line --agent qwen --brief "$BRIEF" --outdir "$out" --deadline 30 > "$work/supervisor.stdout" 2> "$work/supervisor.stderr"
check fence-line-stub-exit 3 "$?"
probe_brief "$out/brief.effective.md" "$out/delivery.md" "$work"
check fence-line-complete-blocks 1 "$FENCE_OK"
check fence-line-bash-n 1 "$SYNTAX_OK"
check fence-line-exact-write 1 "$WRITE_OK"
unset SEEN_BRIEF
old_brief "$work/legacy.md" "$out/delivery.md" fenced
probe_brief "$work/legacy.md" "$out/delivery.md" "$work/legacy"
check legacy-fence-line-rejected 0 "$FENCE_OK"

# The exact old inline form fails the new fenced-shell contract for ALL cases;
# explicitly check quote/backtick/triple too, rather than assuming a red result.
# The legacy fenced variant isolates the two bugs: quote => syntax/write fail;
# triple => fence-length fail; other cases => all pass. A single mid-line tick
# is harmless in a fenced block and in shell single quotes (but not inline code).
for ((i = 0; i < ${#NAMES[@]}; i++)); do
  name=${NAMES[i]}
  out="$SANDBOX/legacy/${PARTS[i]}"
  work="$SANDBOX/check-legacy-$name"
  mkdir -p "$out" "$work"
  old_brief "$work/inline.md" "$out/delivery.md" inline
  probe_brief "$work/inline.md" "$out/delivery.md" "$work/inline"
  check "legacy-inline-$name-fences-rejected" 0 "$FENCE_OK"
  check "legacy-inline-$name-no-extractable-shell" 0 "$SYNTAX_OK"
  check "legacy-inline-$name-no-write" 0 "$WRITE_OK"
  old_brief "$work/fenced.md" "$out/delivery.md" fenced
  probe_brief "$work/fenced.md" "$out/delivery.md" "$work/fenced"
  want_fence=1 want_syntax=1 want_write=1
  case "$name" in
    quote) want_syntax=0; want_write=0 ;;
    triple) want_fence=0 ;;
  esac
  check "legacy-fenced-$name-fence-result" "$want_fence" "$FENCE_OK"
  check "legacy-fenced-$name-bash-n-result" "$want_syntax" "$SYNTAX_OK"
  check "legacy-fenced-$name-write-result" "$want_write" "$WRITE_OK"
done

echo '------------------------------------------'
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '\nFailure details:\n'
  for d in "${FAIL_DETAILS[@]}"; do printf '  - %s\n' "$d"; done
  exit 1
fi
exit 0
