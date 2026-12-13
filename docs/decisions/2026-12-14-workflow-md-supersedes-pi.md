# 持倉看板派工、審查與合併改依 WORKFLOW.md

- 生效日期為 2026-12-14(Mon)，依據為 HA 於 2026-12-13 更新的共通工作規則。
- 現行權威為 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。

## 版本核對

每個 session 首次依共通規則行事前，核對 `WORKFLOW.md` 2026-12-13 版的 SHA-256（`962ea0bc62bdae35ad66cdef1a109ddaaed0f05e95291644699810e4a390c9a0`）。同一 session 不必每次操作都重驗。

- 助理派工時在工作樹根目錄執行 `mkdir -p .tmp` 和 `cp /Volumes/JCV-Projects/tools/WORKFLOW.md .tmp/WORKFLOW.md`，副本不提交。
- 能讀原檔時執行 `shasum -a 256 /Volumes/JCV-Projects/tools/WORKFLOW.md`。只有無法讀取原檔時才改用 `shasum -a 256 .tmp/WORKFLOW.md`。雜湊不符或無法核對時，停止相關操作並回報。
- HA 發布新版後，由本專案助理核對原檔、安排同步更新本決策與 `AGENTS.md`、`CLAUDE.md` 的版次和雜湊，並更新工作樹副本。

## 取代原因與範圍

開發 VM 已於 2026-11-25 停機，`jcv-agent-bridge` 不再維護。原有派工入口及自動生成的規則無法再同步。

本決策推翻下列兩份決策中的派工、審查與合併規則，包括舊流程的優先順序。兩份原文留作歷史，其餘領域與證據要求繼續適用。

- [2026-11-27 派工流程](./2026-11-27-pi-workflow.md)
- [2026-11-13 Herdr 工作流](./2026-11-13-herdr-workflow.md)

2026-11-27 已停用的合併方式不恢復。[不重疊合併](./2026-10-25-optimistic-merge.md) 的免更新例外及舊回退途徑、[小批次合併](./2026-10-13-small-batch-merge.md) 的批次入口及舊合併路徑仍停用。兩份決策的同一 head 證據、對帳要求與歷史教訓保留，現行合併流程依 `WORKFLOW.md` 與鐵律 4。

## 本專案保留的規則

`CLAUDE.md` 鐵律 4 的合併紀律、各領域驗收門及鐵律 17 的破壞性裁決跨模型複審仍須遵守。
