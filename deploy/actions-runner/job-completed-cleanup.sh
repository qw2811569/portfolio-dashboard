#!/usr/bin/env bash
# ACTIONS_RUNNER_HOOK_JOB_COMPLETED —— 每個 job 跑完後回收磁碟。
#
# 為什麼需要（2026-07-31 事故）：
# self-hosted runner **設計上不清 `_work`**，workspace 在 job 之間持久。
# 那天磁碟 100% 滿（49G/49G）→ runner 對 GitHub 顯示 offline →
# main 的 job 在 `Install dependencies` 中途被砍、三支 PR 排隊到跑不動。
# 手動清出 30G，但那是治標——沒有這支 hook 它必然再長回來
# （實測：清完當天幾次 CI 之後 `_work` 已經回到 2.9G）。
#
# 官方文件：https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/run-scripts
#
# 三個限制決定了這支的寫法：
#   1. **沒有 timeout 設定** → 自己包 `timeout`
#   2. pre-job hook 非 0 會讓整個 job 標記失敗、且不支援 continue-on-error
#      → 只掛 `_COMPLETED`，不掛 `_STARTED`
#   3. 同步執行會 block → 每一段都要有上限
#
# **這支永遠 exit 0**：清理失敗不該讓已經跑完的 job 變紅。
# 失敗會印出來（runner log 看得到），但不改變 job 結果。

# ⚠️ `-e` **來自外層**，不是這裡設的。runner 是這樣叫這支 hook 的
# （每個 job 的 log 都印得出來）：
#
#     shell: /usr/bin/bash --noprofile --norc -e -o pipefail {0}
#
# 而 `set -uo pipefail` 只設 u 與 pipefail，**不會關掉 e**。
# 於是下面任何一個 best-effort 步驟回非零，整支就在到達檔尾的 `exit 0` 之前中止，
# job 被標成失敗——跟這支的契約完全相反。
# 2026-09-03 實測：連續五個 job 都是「job 內每一步都綠、紅在 Complete runner」，
# log 停在 `cleared _work/_temp`，下一行的 `swept /tmp` 從沒印出來（issue #1088）。
set +e
set -uo pipefail

RUNNER_ROOT="${RUNNER_ROOT:-$HOME/actions-runner}"
WORK_DIR="${RUNNER_ROOT}/_work"
LOW_WATER_GB="${RUNNER_CLEANUP_LOW_WATER_GB:-15}"
STEP_TIMEOUT="${RUNNER_CLEANUP_STEP_TIMEOUT:-120}"

log() { echo "[job-completed-cleanup] $*"; }

avail_gb() { df -BG --output=avail / 2>/dev/null | tail -1 | tr -dc '0-9'; }

before="$(avail_gb)"
log "start · avail=${before}G · low-water=${LOW_WATER_GB}G"

# --- 1. 一律清掉的：本次 job 的 temp -------------------------------------
# `_work/_temp` 是 runner 每個 job 的 scratch（`RUNNER_TEMP` 指向它）。
# 它本來就該是一次性的，無條件清。
if [ -d "${WORK_DIR}/_temp" ]; then
  timeout "${STEP_TIMEOUT}" rm -rf "${WORK_DIR}/_temp"/* 2>/dev/null
  log "cleared _work/_temp"
fi

# --- 2. 測試殘留（不等 #936 合併也要擋）----------------------------------
# `/tmp` 那 135,469 個 entry 是測試 mkdtemp 不清留下的。#936 從測試端修，
# 這裡是 runner 端的第二層——兩層都要，因為被砍的 worker 連 #936 的
# afterAll 都不會跑到。
#
# 只清**一天前**且屬於本使用者的，避免碰到正在跑的東西。
# ⚠️ 錯誤不要丟進 /dev/null。`find` 掃 `/tmp` 很容易回非零（entry 掃到一半消失、
# 或碰到別的 user 的目錄），而那正是上面那個 `-e` 事故的觸發點——
# 訊息被吞掉之後，現場只看得到一個沒有理由的 exit 1。
timeout "${STEP_TIMEOUT}" find /tmp -maxdepth 1 -user "$(id -un)" -mtime +0 \
  -exec rm -rf {} + 2>&1 | while IFS= read -r l; do log "sweep: $l"; done
# ⚠️ 要看 pipeline **第一段**的 rc，不是 `while` 迴圈的。舊版無條件印「swept」，
# 於是 silent timeout（rc=124）也會被報告成完成——把失敗說成事實。
sweep_rc="${PIPESTATUS[0]}"
if [ "${sweep_rc}" -eq 0 ]; then
  log "swept /tmp (user-owned, >24h)"
else
  log "sweep /tmp 沒有正常結束（rc=${sweep_rc}）—— 這一輪的 /tmp 可能沒清乾淨"
fi

# --- 3. 低水位才做的：重的回收 --------------------------------------------
# checkout 與 node_modules 重建成本高（npm ci 數分鐘），所以只在真的快滿時才砍。
now="$(avail_gb)"
if [ -n "${now}" ] && [ "${now}" -lt "${LOW_WATER_GB}" ]; then
  log "avail=${now}G < ${LOW_WATER_GB}G · 進入低水位回收"
  # 同上：錯誤走 log，不要丟 /dev/null——被吞掉的訊息正是 #1088 難查的原因。
  timeout "${STEP_TIMEOUT}" find "${WORK_DIR}" -maxdepth 2 -name node_modules -type d \
    -exec rm -rf {} + 2>&1 | while IFS= read -r l; do log "lowwater: $l"; done
  timeout "${STEP_TIMEOUT}" find "${RUNNER_ROOT}/_diag" -type f -mtime +7 -delete 2>&1 \
    | while IFS= read -r l; do log "lowwater: $l"; done
  timeout "${STEP_TIMEOUT}" sudo -n journalctl --vacuum-size=200M >/dev/null 2>&1 \
    || log "journal vacuum 跳過（沒有 NOPASSWD sudo）"
  log "低水位回收完成"
fi

# ── 行程回收（2026-08-05 加）─────────────────────────────────────────────
# 2026-08-02 事故：PR #921 的 CI 被 concurrency cancel 時，auth-tiers 測試起的
# bridge server 沒被回收，以 PPID=1 吃滿一顆核心 40 小時才被人工發現。
# 這支 hook 原本只清磁碟、完全不看行程；runner unit 又是 KillMode=process，
# restart 也不保證清整個 cgroup。
#
# 身分比對交給 Node 那支做（有測試、有 mutation tooth）。**禁止在這裡寫 pkill node**
# ——同一台 VM 上有 production PM2 的 agent-bridge / jcv-api / jcv-deploy-webhook。
REAPER="${GITHUB_WORKSPACE:-}/scripts/runner-reap-leaked-processes.mjs"
if [ -f "$REAPER" ]; then
  timeout "${STEP_TIMEOUT:-60}" node "$REAPER" \
    --run-id "${GITHUB_RUN_ID:-}" \
    --runner-root "${RUNNER_WORKSPACE:-}" \
    --marker-dir "${RUNNER_WORKSPACE:-/tmp}/../.leak-markers" 2>&1 | while IFS= read -r l; do log "$l"; done \
    || log "行程回收跳過（timeout 或 node 不可用）"
else
  # ⚠️ 大括號不可省。dollar 後面直接接全形括號時，那個全形字會被算進**變數名**
  # （非 ASCII byte 也是 bash 的 name 字元），於是它找的是一個不存在的變數，
  # `set -u` 下 fatal。這裡的中文訊息後面正好是全形右括號，所以一定要寫 `${REAPER}`。
  # 這條只在「找不到 reaper」那條分支才跑得到，所以在 runner 上一直沒炸——
  # 是拿 runner 的 flag 真的跑一次才現形的。
  log "找不到 reaper（${REAPER}）—— 跳過行程回收"
fi

after="$(avail_gb)"
log "done · avail=${before}G → ${after}G"

# 這支**仍然永遠 exit 0**。理由沒變：清理失敗不該讓已經跑完的 job 變紅。
# 「回收失敗」的可見性改由 leak marker ＋ pre-job guard 提供——
# 見 deploy/actions-runner/job-started-guard.sh。這兩半缺一不可：
# 只有回收沒有偵測，失敗就只是 log 裡一行沒人看的字。
exit 0
