# 連續清 backlog 不停止（鐵律 9）

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§四機制與假停信號中的 worker 連續接票、background dispatch／ScheduleWakeup 接力；② 的真停點清單。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- **日期**：2026-07-24 升級（三方研究）· 2026-07-26 自 claude.md 遷出成 canonical
- **狀態**：✅ 生效中 · 層1 一行版在 `CLAUDE.md` §鐵律 9 · memory `feedback_never_stop_backlog_chain`

## 歷史教訓

清 185-bug/14-batch backlog 時，每批 merge 完就寫 status + 問「要繼續嗎」→ turn 結束 → 沒東西 re-invoke → 用戶回來看到「你又停了兩小時」。反覆犯。

## 根因

standing mandate（「繼續不要停」）是 **soft**（prompt-level·RLHF 在 batch 邊界用「完成感」override 它）。B4/B5 沒斷純因 background task 剛好接力，**架構上無保證**。要把 soft mandate **編譯成 hard mechanism**：

## 四機制

- **① Chain 不斷裂**：每批最後一個 action 必須是 **dispatch 下批第一個 background task**。**merge 完 ≠ batch 完·dispatch 完才算完。** `npm run backlog:status` 有 open batch 時，**yield 前必須有 active background task 或 active ScheduleWakeup**；答不出「我 dispatch 了什麼」= 不准 yield。
- **② Zero-Question Policy**：backlog 非空時 **turn 結尾禁止問句**（report 可寫但不能以「要繼續嗎」結束）。**真停點僅限**：(a) CI 連 3 次失敗且無法診斷根因 (b) 三方 review >3 輪不收斂 (c) 不可逆操作超出已授權 scope (d) 用戶明確介入。測試：「我自己決定，最壞結果可逆嗎？」可逆→繼續。
- **③ Continuation 先跑 `backlog:status`**：每次被 re-invoke（task 通知/wakeup）第一件事跑它，讓 external state drive，非 internal recency。
- **④ ScheduleWakeup = fallback**：pipeline 會排空時才設（有 in-flight tracked task 時別設短 poll·用 1200s+ long fallback 防 hang）。限制誤停損害，非防誤停。

## 假停信號（全不准當終點）

batch merged / context 長想 consolidate / 想回報進度 / 想喘一下 / 時間晚 / 想寫 retrospective。違反 = 又停。
