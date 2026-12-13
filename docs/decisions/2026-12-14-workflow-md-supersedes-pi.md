# 持倉看板派工、審查與合併改依 WORKFLOW.md

- 生效日期為 2026-12-14(Mon)，依據為 HA 於 2026-12-13 更新的共通工作規則。
- 現行權威為 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。

## 取代原因與範圍

開發 VM 已於 2026-11-25 停機，`jcv-agent-bridge` 不再維護。原有派工入口及自動生成的規則無法再同步。

本決策推翻下列兩份決策中的派工、審查與合併規則，包括舊流程的優先順序。兩份原文留作歷史，其餘領域與證據要求繼續適用。

- [2026-11-27 派工流程](./2026-11-27-pi-workflow.md)
- [2026-11-13 Herdr 工作流](./2026-11-13-herdr-workflow.md)

2026-11-13、2026-11-27 兩份決策先前取代的舊 decision 段落一律維持取代、不恢復。

- [2026-10-04-pi-collaboration-entry.md](./2026-10-04-pi-collaboration-entry.md)（§1、§2、§4 中兩份決策列明的部分）
- [2026-06-13-deep-multi-llm-consensus-protocol.md](./2026-06-13-deep-multi-llm-consensus-protocol.md)
- [2026-06-04-workflow-discipline.md](./2026-06-04-workflow-discipline.md)
- [2026-05-11-mutual-qa-10-10.md](./2026-05-11-mutual-qa-10-10.md)
- [2026-07-26-mutual-review-must-be-mutual.md](./2026-07-26-mutual-review-must-be-mutual.md)
- [2026-07-24-backlog-chain-no-stop.md](./2026-07-24-backlog-chain-no-stop.md)
- [2026-07-24-per-section-trio-retro.md](./2026-07-24-per-section-trio-retro.md)
- [2026-06-14-debug-protocol.md](./2026-06-14-debug-protocol.md)（§3 P2 的固定三方對抗及 P3 的三方 10/10 形式）
- [2026-08-25-turn-contract-stop-veto.md](./2026-08-25-turn-contract-stop-veto.md)
- [2026-08-23-bridge-dispatch-not-default-local-first.md](./2026-08-23-bridge-dispatch-not-default-local-first.md)
- [2026-05-05-agent-bridge-dogfood-revival.md](./2026-05-05-agent-bridge-dogfood-revival.md)
- [2026-07-27-agent-brief-preamble-injection.md](./2026-07-27-agent-brief-preamble-injection.md)
- [2026-08-05-trio-consensus-decides.md](./2026-08-05-trio-consensus-decides.md)

2026-11-27 已停用的合併方式不恢復。[不重疊合併](./2026-10-25-optimistic-merge.md) 的免更新例外及舊回退途徑、[小批次合併](./2026-10-13-small-batch-merge.md) 的批次入口及舊合併路徑仍停用。兩份決策的同一 head 證據、對帳要求與歷史教訓保留，現行合併流程依 `WORKFLOW.md` 與鐵律 4。

## 本專案保留的規則

`CLAUDE.md` 鐵律 4 的合併紀律、各領域驗收門及鐵律 17 的破壞性裁決跨模型複審仍須遵守。
