# 每段落三方 retro + 自我進化（鐵律 10）

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§規則的每段落三方 retro 與固定開會節奏。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- **日期**：2026-07-24 升級 · 2026-07-26 自 claude.md 遷出成 canonical
- **狀態**：✅ 生效中 · 層1 一行版在 `CLAUDE.md` §鐵律 10 · memory `feedback_per_section_trio_retro_self_evolve`

## 歷史教訓

該 session 弄丟完整清單（把 git 185 當全部·實 249·差 64 只在 .tmp）、反覆停止、solo 偽三方、file-level 對帳誤標。用戶：「每修一個段落，你們要開會討論如何更有效溝通，與根因修復流程哪邊系統要優化…邊修邊自我進化，成為最強工程與視覺團隊。」

## 規則

**每修完一段落（batch/PR/milestone）→ 三方（Codex+Qwen+Claude）開 retro**（不 solo·含 meta），討論 (1) 溝通效率 (2) 根因修復流程系統優化 (3) 視覺（UI/圖卡/PDF）盲點，**當場落地 ≥1 具體 tooling/gate/rule**，規則升 CLAUDE.md（一行 trigger+pointer per 三層規則）、事實升 memory。

## Retro #1 已落地產出

- **Ground-truth packet（交接必附）**：`完整=N｜promoted=M｜gap｜gap_source｜hash｜三方 runtime 身分`。缺欄不得開工/宣稱完整。
- **completeness gate（已落地 backlog-tracker.mjs）**：`backlog:status` 印 `完整=249·worklist=185·+64 outside`，永不再把 worklist 當完整清單。raw sweep 未進 git 禁關任務。
  - 🜕 2026-10-24：上列為歷史輸出；現行改印 `cardinality difference N (not an open count…)`。清單筆數差不代表未修數，也不代表 worklist 外的逐項條數；現行判定讀 `outside-worklist-triage.json` 與 `npm run backlog:status`。
- **scope-packet dispatch（Qwen 反駁·關鍵）**：不只 solo-vs-trio，是 **dispatch 粒度**。vague「sweep hooks」即使派 Codex+Qwen 仍是 pseudo-parallel＝三個 solo。必 explicit `Codex:查X檔Y pattern·Qwen:查A檔B pattern`。**Claude Workflow subagent 一律計 Claude 單方。**
- **finding-level 對帳**（非 file-level）：每條 `finding→修復commit→證據→驗證`。file-level 對帳視為未完成。
- **visual-sweep**：hostile sweep 全邏輯/資料流·0 條驗圖卡數字vs API/PDF斷行 → 建 design finding manifest（綁 viewport/狀態/輸出格式）+ 截圖diff/溢位/字型/分頁 gate。
