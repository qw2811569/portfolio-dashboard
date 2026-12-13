# Decision Log 索引（主地圖）

- 2026-11-17(Tue) PD-35：[CI step budgets](./2026-10-04-ci-step-budgets.md) 與 [detection gate threat model](./2026-08-27-detection-gate-threat-model.md) 補自架標籤改為 `jcv-code-dev-ci`、hosted 恢復回切方式；第二輪 verify-local 自架預算比照 hosted，歷史收據保留。
- [2026-11-16-main-push-reuses-pr-tree-verification](./2026-11-16-main-push-reuses-pr-tree-verification.md) — PD-32：相同程式樹沿用完整 PR CI；watch 自行重驗，失敗維持完整跑。

- [2026-11-24-emergency-market-closure-overlay](./2026-11-24-emergency-market-closure-overlay.md) — #1598 步驟 1：臨時休市一市場一筆、兩邊都有正文證據才算休市；2026-10-23 兩市場都還缺可採用原件，資料列等本人一題；逐 consumer 答案與步驟 2 大綱。

- [2026-10-22-console-error-lint](./2026-10-22-console-error-lint.md) — #1278 的 lint／診斷遷移，本人核准，實作見 PR #1656（取代 #1498）。
- [2026-10-25-optimistic-merge](./2026-10-25-optimistic-merge.md) — 部分取代（2026-11-27）；保留 exact-head 證據要求與歷史教訓。
- [2026-11-17-global-path-lane-ci-wait-separate-from-merge-window](./2026-11-17-global-path-lane-ci-wait-separate-from-merge-window.md) — PD-34：多支全域 PR 各自等 CI，綠燈後才競爭合併窗口；沿用顯式 v1 遷移。
- [2026-10-13-small-batch-merge](./2026-10-13-small-batch-merge.md) — 部分取代（2026-11-27）；首版兩支／exact-head CI／tree 讀回與可續跑 runner。

**用途**：防止每次 session 重開舊討論。決議按**主題分子索引**，主索引只當地圖。

**規則**：

- 開新討論前先從對應主題子索引搜；已有 decision 就遵循，要推翻須新寫 decision 明示原因。
- 子索引頂部標 **⭐ umbrella authority**（同主題先讀它）；逐檔 **↳**=隸屬 umbrella · **🜕**=本檔有段落已死 · **⚰️**=本檔整份已死。
- **🜕/⚰️ 講的是「這一份自己還活不活」，不是「這一份取代了別人」**——取代別人不用標，去標**被取代的那一份**。
  兩個方向以前都有人用，讀到索引的人也分不出眼前這份是死是活。
- **標記必須同時出現在索引 marker cell 和該檔本文的 `>` 警語行**，兩邊 exact 相同，`npm run check:decisions-indexed` 擋。
  只標索引沒用：ripgrep 落在第 76 行的人不會回頭看索引（2026-08-23 就這樣賠掉一整輪）。
- 多 lane 主題（data-pipeline）無單一 authority，各 lane authority 在子索引內文標。
- 新增 `docs/decisions/YYYY-MM-DD-*.md` **必須**在某子索引有一筆主條目，否則 `check:decisions-indexed` 擋 CI。

## 🔴 開工前必讀（跨所有主題）

- [2026-11-27-vitest-shadow-nightly](./2026-11-27-vitest-shadow-nightly.md)：Vitest 選測先觀察兩週；PR 與 main 原驗證保留，另加夜間完整驗證。
- [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md) — PD-34：派工、審查、合併改依 `WORKFLOW.md`，本專案的合併紀律與驗收門保留。
- 🜕 [2026-11-27-pi-workflow](./2026-11-27-pi-workflow.md) — 派工、審查、合併規則已被 2026-12-14 取代。
- 🜕 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md) — 派工、審查、合併規則已被 2026-12-14 取代，其餘領域與證據規則保留。
- [2026-06-13-deep-multi-llm-consensus-protocol](./2026-06-13-deep-multi-llm-consensus-protocol.md) — 深度 multi-LLM 共識準則(6 條):STATE ground-truth packet、sequential 交叉詰問取代平行 append、分歧
- [2026-06-14-debug-protocol](./2026-06-14-debug-protocol.md) — 說「debug」/收到 bug 回報強制三方 P0-P5 流程（現實重現→根因→對抗診斷→lived-experience 驗收→反模式掃描→capture
- [2026-06-14-post-close-data-freshness-contract](./2026-06-14-post-close-data-freshness-contract.md) — 盤後資料新鮮度契約 R1-R6：所有時間性頁面退回最新完整交易日(不抓 today-exact/不回 null)、只給盤後完整資料、asOf 必填、空狀態僅
- [2026-06-21-deep-root-cause-fix](./2026-06-21-deep-root-cause-fix.md) — 停止修剪樹葉改裝會擋 CI 的 enforcement gate:6 大樹根(null-as-zero/無單一 market-data 組裝/canonic
- [2026-06-11-design-fidelity-gate](./2026-06-11-design-fidelity-gate.md) — 設計漂移結構修復:每頁 DESIGN-LOCK.md 視覺契約(selector+期望值)+design-fidelity unit test+CLAUDE
- [2026-06-04-workflow-discipline](./2026-06-04-workflow-discipline.md) — W3+ PR 走 3-way mutual QA + risk-class gates:R0-R∞ round 結構、按 risk class(Logic/
- [2026-05-03-stop-rule](./2026-05-03-stop-rule.md) — Codebase charter 的 stop rule:4 個 trigger(deep-scan 頻率/learnings 條數/fix commit

## 📂 主題子索引

| 主題                       | 子索引                                                       | 數量 | ⭐ umbrella authority                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------ | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🧭 流程治理 Governance     | [`by-topic/governance.md`](./by-topic/governance.md)         | 51   | [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)（派工、審查與合併）<br>[2026-07-25-claude-md-three-layer-slim](./2026-07-25-claude-md-three-layer-slim.md)<br>[2026-06-13-deep-multi-llm-consensus-protocol](./2026-06-13-deep-multi-llm-consensus-protocol.md)<br>[2026-06-14-debug-protocol](./2026-06-14-debug-protocol.md)                                                                                               |
| 🛡️ 資料誠實 Data-Integrity | [`by-topic/data-integrity.md`](./by-topic/data-integrity.md) | 23   | [2026-06-21-deep-root-cause-fix](./2026-06-21-deep-root-cause-fix.md)                                                                                                                                                                                                                                                                                                                                                                                          |
| 🕘 盤後新鮮度 Freshness    | [`by-topic/freshness.md`](./by-topic/freshness.md)           | 12   | [2026-06-14-post-close-data-freshness-contract](./2026-06-14-post-close-data-freshness-contract.md)<br>[2026-06-03-daily-surface-selector](./2026-06-03-daily-surface-selector.md)                                                                                                                                                                                                                                                                             |
| 🎨 UI 設計契約 UI-Fidelity | [`by-topic/ui-fidelity.md`](./by-topic/ui-fidelity.md)       | 16   | [2026-06-11-design-fidelity-gate](./2026-06-11-design-fidelity-gate.md)（→ per-page DESIGN-LOCK）                                                                                                                                                                                                                                                                                                                                                              |
| 🔌 資料 Pipeline           | [`by-topic/data-pipeline.md`](./by-topic/data-pipeline.md)   | 13   | （多 lane·見子索引內文）                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ⚙️ 部署/Runtime Ops        | [`by-topic/ops.md`](./by-topic/ops.md)                       | 20   | [2026-04-25-vercel-full-decoupling](./2026-04-25-vercel-full-decoupling.md)<br>[2026-06-06-vm-address-not-centralized](./2026-06-06-vm-address-not-centralized.md)                                                                                                                                                                                                                                                                                             |
| 🧱 產品方向 Product        | [`by-topic/product.md`](./by-topic/product.md)               | 8    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 🎙️ Podcast / 自媒體        | [`by-topic/podcast.md`](./by-topic/podcast.md)               | 21   | 文件入口 [`docs/podcast/INDEX.md`](../podcast/INDEX.md)；廣義內容在獨立 self-media repo（見 memory `project_podcast_format_system`）。報酬對帳表含息還原基準＝ `2026-07-22-podcast-total-return-basis`；B2 官方 ledger oracle 設計＝ `2026-07-22-pr3b-official-ledger-design`；資產與換股＝ `2026-07-27-podcast-asset-architecture`；產製能力與集型＝ `2026-07-27-wed-fri-production-capability`；誰先表態四格門檻＝ `2026-08-09-biaotai-quadrant-share-ratio` |

**合計 166 個 decision 檔**。舊標記沿用歷史審查。

## ⚠️ 開新討論前必做

1. 先搜對應主題子索引：主題有沒有已存在 decision？
2. 有 → 讀那份（先讀 ⭐ authority），**遵循它**；🜕 看清哪段仍 live；要推翻 = 新寫 decision 說明為何。
3. 沒有 → 可開新討論，結束後**回寫 decision** 並在對應子索引加一筆主條目（否則 CI 擋）。

## 本輪待複簽候選

- [PD-45 示範乙的瀏覽器組合如何接上伺服器身分（草案）](./draft-pd-45-portfolio-identity-binding.md)，涵蓋 #1477 硬化前的遷移與 #900 回歸驗收。
- [QS-R official witness rule（DRAFT／DISABLED）](./2026-10-10-qs-r-official-witness-rule.md)：主條目在 [data-pipeline](./by-topic/data-pipeline.md)，尚未 LOCK／啟用。

## 被取代的舊工作流（僅列明段落）

- 🜕 [2026-11-27-pi-workflow](./2026-11-27-pi-workflow.md) — **被取代（僅限派工、審查與合併規則）**。見 [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)。其餘契約與歷史證據保留。
- 🜕 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md) — **被取代（僅限派工、審查與合併規則）**。見 [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)。其餘契約與歷史證據保留。
- 🜕 [2026-10-04-pi-collaboration-entry](./2026-10-04-pi-collaboration-entry.md)：部分取代（2026-11-27） — §1 的唯讀／舊 launcher 派工與 §4 對應落點；§2 的 repo 助理與簽字入口。先前退役的 MCP pi 必問規則不恢復；查碼及同模型簽字邊界保留。
- 🜕 [2026-06-13-deep-multi-llm-consensus-protocol](./2026-06-13-deep-multi-llm-consensus-protocol.md)：**被取代** — §R2–R4、R6、depth test 與適用範圍的固定 sequential／shared doc／逐 agent sign-off；R5 的 10/10/10 門；其餘保留。
- 🜕 [2026-06-04-workflow-discipline](./2026-06-04-workflow-discipline.md)：**被取代** — §1–4、§6–7 的固定三方／指定模型 lane、10/10/10 與互評輪次；其餘保留。
- 🜕 [2026-05-11-mutual-qa-10-10](./2026-05-11-mutual-qa-10-10.md)：**被取代** — §規則的必須全部 10.0、無上限重審、回頭補歷史分數與 brief 滿分門；其餘保留。
- 🜕 [2026-07-26-mutual-review-must-be-mutual](./2026-07-26-mutual-review-must-be-mutual.md)：**被取代** — §鐵律的 shared append-only doc 唯一介面與雙向簽字流程；其餘保留。
- 🜕 [2026-07-24-backlog-chain-no-stop](./2026-07-24-backlog-chain-no-stop.md)：**被取代** — §四機制與假停信號中的 worker 連續接票、background dispatch／ScheduleWakeup 接力；② 的真停點清單；其餘保留。
- 🜕 [2026-07-24-per-section-trio-retro](./2026-07-24-per-section-trio-retro.md)：**被取代** — §規則的每段落三方 retro 與固定開會節奏；其餘保留。
- 🜕 [2026-06-14-debug-protocol](./2026-06-14-debug-protocol.md)：**被取代** — §3 P2 的固定三方對抗，以及 P3 的三方 10/10 形式；其餘保留。
- 🜕 [2026-08-25-turn-contract-stop-veto](./2026-08-25-turn-contract-stop-veto.md)：**被取代** — Herdr worktree 的鐵律 19 收尾與 Stop guard 安裝／terminal reason 要求；其餘保留。
- 🜕 [2026-08-23-bridge-dispatch-not-default-local-first](./2026-08-23-bridge-dispatch-not-default-local-first.md)：**被取代** — §1、§4.1 一般互動派工走 launcher／Bridge 的預設入口；其餘保留。
- 🜕 [2026-05-05-agent-bridge-dogfood-revival](./2026-05-05-agent-bridge-dogfood-revival.md)：**被取代** — §S6 的互動任務佇列權威、§S8 與 Canonical runtime contract 的互動派工入口；其餘保留。
- 🜕 [2026-07-27-agent-brief-preamble-injection](./2026-07-27-agent-brief-preamble-injection.md)：**被取代** — §D1–D3 對 Herdr 互動 brief 亦自動注入的適用範圍；其餘保留。
- 🜕 [2026-08-05-trio-consensus-decides](./2026-08-05-trio-consensus-decides.md)：**被取代** — §3.1–3.2 三輪未簽字後仍須裁決、不得問 user 的強制流程，以及 §4 對應自測；§11 對鐵律 9 的「review 超過 3 輪不收斂→開裁決輪、不是停點」修改；其餘保留。

上述歷史取代依據見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)。現行派工、審查與合併見 [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)。
