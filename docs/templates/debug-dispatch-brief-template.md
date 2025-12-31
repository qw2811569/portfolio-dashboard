# Debug dispatch brief — 範本（P0-P5 內建 · 照填就不漏）

> 派 Codex/Qwen 處理 bug 時用這個。準則全文：`docs/decisions/2026-06-14-debug-protocol.md`。
> 跟 `multi-llm-dispatch-brief-template.md`（deep-consensus）同套路，但專為 debug。

## STATE（ground-truth packet · 必填 · agent read-only 看不到 git）

- Branch + HEAD sha：
- 用戶回報的**症狀原文**（一字不改）：
- 已知事實（grep / curl 驗過的 file:line / API 回應）：
- 已排除的假設（避免 agent 重走）：

## P0 · 在現實重現（必填）

- 重現方式：□ 本地直連 □ prod-derived replay（snapshot 注入 + 録下 API response + time-travel）
- repro fixture 路徑（`tests/e2e/bug-repros/<bug-id>/`）：
- 「重現成功」的判準（看到什麼 = 症狀重現）：

## P1 · 根因（必填 · 先 read-only，不急補丁）

- 要 agent 給 **file:line + 真資料證據**的根因，根因沒證實不准修。
- 提醒：3 個 fix 沒解就停下重讀 code path。

## P2 · 對抗（必填）

- 要另一方**逐條反駁**這個根因（不是各自獨白）。
- 每個 finding apply 前 grep / 真資料 verify（不盲信嚴格 review）。
- 若根因／修法涉及跨程序狀態與動作時序，派工前先完成 `docs/templates/multi-llm-dispatch-brief-template.md`「另一程序處於 S 時發生 X」自檢；審查方建議也適用。

## P3 · 修完 lived-experience 驗收（必填）

- 重跑**原始症狀路徑**在真資料/真裝置（含 375px 手機）證明症狀消失。
- **用眼睛看產出物**對現實（PDF/卡片/報告截圖）。
- Dogfood Gate 分級（L1/L2/L3，見準則 §5）：
- 附 artifact 路徑（截圖/PDF/playwright-evidence.json）：

## P4 · 反模式掃描（必填 · 逐項勾）

- □ 沒有 mock/fallback 在正式 render path 冒充真資料
- □ 合計指標沒貼單一標籤（如外資 vs 三大法人合計）
- □ 沒有舊資料標成新鮮
- □ 不是只驗 code-truth（有撞真實輸入/裝置）
- □ 測試不是只鏡射我們的假設（用了真實使用者輸入）

## P5 · capture

- 新型 recurrence → 寫 memory；結構性 → 升級 CLAUDE.md。

## 交付規範（dispatch hygiene · 違反退回）

- **不 commit、不 push、不 `git add -f`、不出現在 PR diff**（除非明確要 agent 開 PR）。
- agent 必 `cat >>` append 到指定共享檔，**結尾印 `<AGENT>_WRITTEN_OK`**。
- **派工指令不要 `2>&1 | tail -N`**（會截斷 deliverable）；派完**驗有沒有進檔**，沒進檔從 log 救回。
- **不收 agent 自寫的「對方評分」**——每方評分各自親自產出。
- 新 `src/**` 檔第 1 行 `// @ts-check`。
- 三方互評需全 10.0 才 LGTM。

有機械禁讀要求時，在實際 raw brief 加完整行 `<!-- JCV_DENY_READ_REQUIRED:v1 -->`，並依 `.claude/skills/dispatch-agents/SKILL.md` 帶有效 manifest；範本中的 code 不代表啟用保護。
