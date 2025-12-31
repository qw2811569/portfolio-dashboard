#!/usr/bin/env bash
# ACTIONS_RUNNER_HOOK_JOB_STARTED —— 上一輪回收失敗時，擋下這一輪。
#
# 為什麼需要（2026-08-02 → 08-04，40 小時）：
# CI 被 concurrency cancel 時漏掉的 test server 以 PPID=1 存活，吃滿一顆核心
# 40 小時才被人工 SSH 發現。`job-completed-cleanup.sh` 現在會嘗試回收，
# 但**它永遠 exit 0**（刻意的：清理失敗不該讓已跑完的 job 變紅）。
#
# 於是「回收失敗」需要另一個出口，否則它只是 runner log 裡一行沒人看的字。
# 這支就是那個出口：上一輪留下 leak marker 就 fail-closed。
#
# ⚠ 這跟原本那支的設計刻意相反，兩邊都要保持：
#   - job-completed：非阻塞，永遠 exit 0
#   - job-started（本檔）：阻塞，有 marker 就非 0
#
# GitHub 官方行為：pre-job hook 非 0 會讓整個 job 失敗，且**不支援
# continue-on-error**。那正是我們要的——但也代表這支必須：
#   1. 訊息講清楚怎麼解除，不然人會直接把 hook 拔掉
#   2. 自己絕不因為讀不到東西而紅（fail-safe on unknown）
#   3. 有上限，不能 hang（hook 是同步執行的）
#
# 官方文件：https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/run-scripts
# ⚠️ `-e` **來自外層**。runner 用 `bash --noprofile --norc -e -o pipefail` 叫 hook，
# 而 `set -uo pipefail` 只設 u 與 pipefail，不會關掉 e。
# 這支的契約 #2 明寫「自己絕不因為讀不到東西而紅（fail-safe on unknown）」，
# 但下面那個 `find | head` 只要回非零（marker 目錄權限、掃到一半消失、或
# `head` 提早關閉管線造成 EPIPE），整支就在到達任何 `exit 0` 之前中止——
# 而 pre-job hook 非零會**擋掉整個 job**，代價比它要防的 orphan 高得多。
#
# 重現：
#   /bin/bash -e -o pipefail -c 'find(){ return 73; }; m=$(find /x -type f | head -20); echo ALLOW'
#   → rc=73，ALLOW 沒印出來
#
# 同型問題在 job-completed-cleanup.sh 上實際造成連續六次 CI 誤紅（issue #1088）。
set +e
set -uo pipefail

log() { printf '[job-started-guard] %s\n' "$*"; }

MARKER_DIR="${RUNNER_WORKSPACE:-/tmp}/../.leak-markers"

# 讀不到目錄＝沒有 marker＝放行。**不要因為環境不如預期就擋人**——
# 那會讓整台 runner 停擺，而停擺的成本遠高於多留一支 orphan 一輪。
if [ ! -d "$MARKER_DIR" ]; then
  exit 0
fi

markers=$(find "$MARKER_DIR" -maxdepth 1 -name '*.json' -type f 2>/dev/null | head -20)
if [ -z "$markers" ]; then
  exit 0
fi

count=$(printf '%s\n' "$markers" | grep -c .)

log "⛔ 偵測到 ${count} 個未處理的 leak marker —— 上一輪 CI 有殺不掉的殘留行程"
log ""
printf '%s\n' "$markers" | while IFS= read -r m; do
  [ -n "$m" ] || continue
  log "marker: $m"
  # 只印前 40 行，marker 再大也不能讓 hook 變慢
  head -40 "$m" 2>/dev/null | while IFS= read -r l; do log "  $l"; done
done

log ""
log "為什麼擋你：殘留行程會吃 CPU（2026-08-02 那次吃滿一顆核心 40 小時，"
log "4 核 VM 少掉 1/4，所有 CI 一起變慢），而且沒有任何東西會主動講。"
log ""
log "怎麼解除："
log "  1. ssh 進 runner，確認 marker 裡列的 pid 是否還在：ps -p <pid>"
log "  2. 還在就手動處理（先確認 cwd 不是 /var/www/app/current —— 那是 production）"
log "  3. 確認清乾淨後刪掉 marker：rm ${MARKER_DIR}/*.json"
log ""
log "⚠ 不要靠拔掉這支 hook 來解除。那會讓下一次洩漏再次無聲累積 40 小時。"

exit 1
