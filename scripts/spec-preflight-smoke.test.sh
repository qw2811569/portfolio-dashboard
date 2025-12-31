#!/usr/bin/env bash
# Smoke test for the spec-preflight skill discovery snippet (claude-md slim PR-A · Codex confirm F5).
#
# Extracts the `spec-preflight:discovery` fenced block VERBATIM from the skill doc and runs
# it against fixture trees, so the documented commands and the tested commands cannot drift.
# Asserts (per Codex confirm-round spec):
#   1. docs/specs exists + docs/plans absent → exit 0, still searches docs/specs
#   2. neither dir exists (fresh-clone-like) → exit 0
#   3. keyword with zero matches → exit 0 (grep no-match is a legal outcome)
#
# Run: bash scripts/spec-preflight-smoke.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILL="$ROOT_DIR/.claude/skills/spec-preflight/SKILL.md"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "spec-preflight discovery-snippet smoke"
echo "--------------------------------------"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# ── extract the discovery fence from the skill doc ─────────────────────────
SNIPPET="$TMP/snippet.sh"
awk '/# spec-preflight:discovery/{flag=1; next} /^```/{if (flag) exit} flag' "$SKILL" > "$SNIPPET"
if [ -s "$SNIPPET" ]; then
  ok "discovery snippet extracted from SKILL.md"
else
  bad "discovery snippet not found in SKILL.md (marker '# spec-preflight:discovery')"
  echo "pass=$PASS fail=$FAIL"
  exit 1
fi

run_snippet() {
  local workdir="$1" keyword="$2"
  (cd "$workdir" && sed "s/<核心名詞>/$keyword/g" "$SNIPPET" | bash)
}

# ── 1. docs/specs exists, docs/plans absent → exit 0 + grep finds match ────
# 斷言 grep 才會印的完整相對路徑（-Fxq 整行精確比對）；`ls` 只印 bare filename，
# 假冒不了這行 — grep 沒真的跑或零輸出時本案必紅（Codex confirm2 F10）。
T1="$TMP/t1"
mkdir -p "$T1/docs/specs"
echo "多組合切換器 spec" > "$T1/docs/specs/2026-03-23-multi-portfolio.md"
out="$(run_snippet "$T1" "多組合")"; code=$?
if [ "$code" -eq 0 ] && printf '%s\n' "$out" | grep -Fxq "docs/specs/2026-03-23-multi-portfolio.md"; then
  ok "specs-only tree: exit 0 and grep (not ls) found the match path"
else
  bad "specs-only tree: expected exit 0 + grep full path, got exit=$code out=$out"
fi

# ── 2. neither dir exists → exit 0 ─────────────────────────────────────────
T2="$TMP/t2"
mkdir -p "$T2"
out="$(run_snippet "$T2" "任意詞")"; code=$?
if [ "$code" -eq 0 ]; then
  ok "no-dirs tree (fresh-clone-like): exit 0"
else
  bad "no-dirs tree: expected exit 0, got exit=$code out=$out"
fi

# ── 3. dirs exist but keyword has zero matches → exit 0 ────────────────────
T3="$TMP/t3"
mkdir -p "$T3/docs/specs" "$T3/docs/plans"
echo "unrelated" > "$T3/docs/specs/misc.md"
out="$(run_snippet "$T3" "絕不存在的詞")"; code=$?
if [ "$code" -eq 0 ]; then
  ok "zero-match keyword: exit 0 (grep no-match is legal)"
else
  bad "zero-match keyword: expected exit 0, got exit=$code out=$out"
fi

# ── 「兩個必跑 discovery probe」那個 fence 也要真的跑得動 ────────────────────
#
# 2026-08-25 事故：CLAUDE.md §情境觸發與本 skill 的第二支 probe 寫的是
#   `ls src/components/ src/hooks/useRoute*Page.js`
# 而 route hook family 已於 PR #889 整族刪除。zsh 的 nomatch 讓**整條 ls 不執行**，
# 連前半段 src/components/ 都列不出來 —— 這支「真實頁面數」probe 的產出是 0 行。
#
# 而這支 smoke test 當時只抽 `# spec-preflight:discovery` 那個 fence，
# 抽不到這一個，所以壞了三個月沒有任何 gate 變紅
#（docs/decisions/2026-08-22-weekly-scheduled-portfolio-research.md:99 有 agent 撞上並自行繞過）。
#
# 這一段的作用就是不讓它再壞：**每一支 probe 都真的跑一次，且必須有輸出。**
PROBES="$TMP/probes.sh"
awk '/## 兩個必跑 discovery probe/{seen=1} seen && /^```bash/{flag=1; next} flag && /^```/{exit} flag' \
  "$SKILL" > "$PROBES"

if [ -s "$PROBES" ]; then
  ok "必跑 probe fence extracted from SKILL.md"
else
  bad "必跑 probe fence not found in SKILL.md（改了標題？）"
fi

# 用哪個 shell 跑：原本的 bug 是 zsh 特有的（nomatch 讓整條指令不執行），所以本機優先用 zsh
# 重現真實環境。但 CI runner 是 Linux、沒有 /bin/zsh —— 第一版寫死 `/bin/zsh -c` 讓三支 probe
# 全部 exit=127（command not found），**gate 自己壞在 runner 上**。
# bash 對同一個壞 probe 也會非零離開（`ls: No such file or directory`），所以 fallback 仍有牙。
PROBE_SHELL="${PROBE_SHELL_OVERRIDE:-$(command -v zsh || command -v bash)}"  # override 只給測試模擬 Linux runner 用
if [ -n "$PROBE_SHELL" ]; then
  ok "probe shell = $PROBE_SHELL"
else
  bad "找不到 zsh 或 bash，無法實跑 probe"
fi

probe_n=0
while IFS= read -r line; do
  case "$line" in ''|'#'*) continue;; esac
  probe_n=$((probe_n + 1))
  out="$(cd "$ROOT_DIR" && "$PROBE_SHELL" -c "$line" 2>&1)"
  code=$?
  if [ "$code" -ne 0 ]; then
    bad "probe $probe_n 非零離開 (exit=$code)：$line
      輸出：$out"
  elif [ -z "$out" ]; then
    bad "probe $probe_n 產出 0 行 —— 它宣稱要回答的問題沒有被回答：$line"
  else
    ok "probe $probe_n 跑得動且有輸出（$(printf '%s' "$out" | wc -l | tr -d ' ') 行）"
  fi
done < "$PROBES"

if [ "$probe_n" -lt 2 ]; then
  bad "只抽到 $probe_n 支 probe，SKILL.md 宣稱「兩個必跑」"
fi

echo "--------------------------------------"
echo "pass=$PASS fail=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'FAILED: %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
