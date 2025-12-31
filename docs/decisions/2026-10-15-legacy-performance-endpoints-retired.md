# 舊績效端點退役：`/api/portfolio-mdd`、`/api/portfolio-benchmark-zscore`（#1214）

- **日期**：2026-10-15(Thu)
- **狀態**：Proposed（Claude R3 逐列裁決＋實作；鐵律 17 跨模型複審 **PENDING**，Codex 複審簽字後改 Adopted，未簽前不得合併）。
- **上游**：[2026-09-09-holdings-price-index](2026-09-09-holdings-price-index.md) §4「legacy `/api/portfolio-mdd`、`/api/portfolio-benchmark-zscore` 不改，從使用者 surface 拔掉」——**本檔只修改這一條生命周期條款**（拔掉之後再把 route 本身退役），HPI 其餘契約不動。[2026-08-21-mdd-cash-flow-adjusted-basis](2026-08-21-mdd-cash-flow-adjusted-basis.md) 的 calculator containment 與 [2026-09-08-performance-basis-class-closure](2026-09-08-performance-basis-class-closure.md) §1 的 class 判定仍有效。
- **不影響**：[2026-09-08-performance-record-prerequisites](2026-09-08-performance-record-prerequisites.md) §5（2026-09-11 追加裁決）的未來 owner funding ledger＋certified total-return lane。那條 lane 要自己的欄位級 decision 與 reader 契約；退役的是兩個「永遠回 unavailable」的 transport，不是那條 lane。
- **討論全文**：`.tmp/p1-1214/discussion.md`（Codex R1 §2–§6 盤點與 D1–D13 提案、Claude R2、Claude R3 逐列裁決）；正式機有界唯讀收據：`.tmp/prod-readonly-1214/report.md`＋`receipt.json`（2026-10-15 本人授權的一次性盤點）。兩者都在本機 `.tmp/`，不進 git。

## 1. 決定

刪除 `api/portfolio-mdd.js` 與 `api/portfolio-benchmark-zscore.js` 兩個 handler，以及只為它們存在的 Vite 本機路由、測試與 smoke 忽略規則。VM 的 `scripts/vercel-api-server.mjs` 依 `api/` 檔案建立 route，檔案不在之後兩個 URI 由 router 回 JSON 404（不是 SPA 200、不是 auth 401）；本檔不另做 410 stub，不維護第二套 handler。

保留：`calculateMDD` 與它的 `cash_flow_unadjusted` containment（`check:mdd-cash-flow-contract`）、`isFullyPricedSnapshot`、`src/lib/x1ZScore.js`（HPI reader 在用）與它的 export fence、HPI 的 auth／storage-key 測試、hero／Daily 的 legacy-source fence、歷史事故 fixture 與 worker 事故註解。

## 2. 證據與界線

**repo（Codex R1 §2，附錄 A–E）**：58 行 literal 命中、42 行字串拼接候選逐一判讀，src／scripts／deploy／agent-bridge-standalone／.github 沒有任何應用或預設監控的呼叫鏈；`src/lib/apiEndpoints.js` 已無兩個常數，UI hook 已在 PR-HPI-6（#1209）刪除。

**正式機（有界唯讀收據，2026-10-15(Thu) 21:22–21:31 +0800）**：current release targetSha `215d851d`；`/var/log/nginx/*access*` 可讀的 15 份日誌、150,964 筆紀錄（2026-10-01(Thu) 00:00:09 UTC 至 2026-10-15(Thu) 13:27:25 UTC，解析失敗 0），兩個 URI **各 0 命中**；installed system／user units、drop-ins、cron 452 個檔案直接引用 0；API／Bridge／webhook 三個 PID 的啟動環境沒有設定 `DEPLOY_LOOPBACK_HEALTH_URL`／`DEPLOY_PUBLIC_HEALTH_URL`／`BRIDGE_TELEMETRY_URL`；live config 與 PM2 source 只見 `/healthz`、`/api/telemetry`。

**這不是「全域沒有 caller」**。收據本身列的缺口照抄：更早或未留存的日誌、不經 nginx 的直接 loopback 呼叫、程式內呼叫、間接排程、dotenv／記憶體內的有效 URL 覆寫（UNKNOWN）、repo 外 consumer。

**殘餘風險與有界退役裁決**（Codex R1 F1 修訂：不宣稱任何 UNKNOWN 都不可能是正常運作的 consumer）：

1. **未知 caller 可能依賴舊回應**。#1097 之後 z-score 對任何歷史都回 `unavailable`，MDD 對任何正值歷史都強制 `mdd:null`，所以任何呼叫者都拿不到績效數字；但舊 handler 在合法授權＋完整（unmapped）id 時回 **soft-200** 並帶 `reason` 與計數型 diagnostics（Codex 在本機以 synthetic token 對 base handler 實測兩支都回 200／`portfolio_not_scoped`）。這些 reason／counts 本身是 pricing／benchmark 缺口的 operational readback，**有相容性價值**；退役後改回 404，依賴它們的未知 caller 會中斷。本裁決**承認這個風險**，不以「沒有績效數字」消去它。
2. **已排除的只限實際驗收器**：webhook 部署的**完整驗收**（`scripts/vm-deploy-state.mjs` 要 status／ok／SHA／release／pid）不會被兩個舊 body 通過，所以它們不可能被當作部署健康檢查而「正常運作」。這個排除**不外推**到任意 diagnostics 或 telemetry consumer：例如 Bridge dashboard snapshot 對非 2xx 才走 error，200 body 缺欄位時會預設成空值，錯形 200 不一定被拒。
3. **正式盤點是有界負證據**：所讀 15 份 nginx 日誌內兩個 exact pathname 零命中，installed 排程零引用；收據本身不保證日誌連續完整、未合併尾斜線／encoding、未查直接 loopback。所以**不宣稱** z-score 的 ops warn 在這段期間「沒有觸發機會」。
4. **裁決理由**：現有盤點（repo＋有界正式盤點）未找到任何 caller、產品 UI surface 已在 #1209 移除、`git revert` 本 PR 即恢復兩個檔案與 route（無資料、keyspace 或 schema 變動）——以此作**有界風險裁決**而退役。revert 能恢復 source，**不能**補回中斷期間沒取得的 diagnostics。

**停止條件（任何一項成立就改保留、寫明 owner 與用途）**：找到 runtime caller、找到要求保留同一 URI 的未來契約、或真 server 仍分派舊 route。本輪查過：`docs/specs/`、`docs/decisions/` 沒有任何未來契約要求保留這兩個 URI（2026-09-11 追加裁決的 lane 順序第 (2) 步欄位級 decision 尚未寫）；W-HTTP 證明 route 已不分派。

## 3. 不變式去向

| 舊 gate 釘住的東西                                                                                                                                            | 現在由誰守                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| z-score／MDD endpoint 對 schema-v1 history 不出數字、exact key allowlist、soft-200、三計數 diagnostics、latest-only warn（Codex R1 P1–P12 的 transport 部分） | **退休**，隨 route 消失；不宣稱 HPI 與它等價。HPI 是 price-return，合法時本來就該出數字。                                                                                                                                                                                                                                                                                                                   |
| 同成本半倉被印成 −50%（#1097 事故形狀）                                                                                                                       | W-QTY：`tests/api/legacy-performance-endpoints-retired.test.js` 以 golden link envelope 價格不動、持股全減半 → `dailyReturnPct` `0.00000000`、index 不動、權重是前一日 qty；以及 golden 價格變動下只賣 2330 的一半，回報仍是手算的 +0.07142857%（用今天的持股量會是 −0.05555556%），也等於 golden byte oracle。calculator 端仍由 `tests/api/portfolio-snapshots.test.js` 的 flat half-sale calibration 守。 |
| 帳面市值序列不得變成報酬（class 本身）                                                                                                                        | `tests/lib/x1ZScore.test.js` export fence（`buildReturnSeriesFromValueSnapshots` 不得回來，P13）＋ W-RAW：HPI handler 在 head 缺時回 `head_missing`、legacy reader 全部設成一呼叫就丟錯且都沒被呼叫。                                                                                                                                                                                                       |
| 缺價日的總值塌陷（−100%／−38.8%）                                                                                                                             | predicate 五組斷言原樣搬到 `tests/api/_lib/snapshotPricingQuality.test.js`（只改 import 與 describe 名）；HPI 端由 `tests/api/_lib/holdings-price-index-record.test.js` 的 `price_evidence_incomplete` 整列拒絕守。                                                                                                                                                                                         |
| 兩個 route 的 IDOR 斷言（#901／#919）                                                                                                                         | route 不存在：W-HTTP 對真 `scripts/vercel-api-server.mjs` 子程序斷言 router 404（帶 query、帶尾斜線、不帶參數）。**不是**「HPI 的 auth 覆蓋了舊 IDOR」；HPI 自己的 owner／storage-key 斷言在 `tests/api/metric-storage-policy.test.js` 原樣保留。                                                                                                                                                           |
| UI 不得再打這兩條                                                                                                                                             | W-UI：`tests/e2e/hpiConsumersEndToEnd.spec.mjs`（CI 會跑）對 Overview／Dashboard hero／Daily 列印三個畫面、四種 HPI 狀態，攔截兩個 URI、記錄並回 404，斷言 0 次；`tests/e2e/mddCashFlowUnavailable.spec.mjs` 原本就有 desktop＋375px 的 0 次斷言。                                                                                                                                                          |

`check:performance-basis-contract` 保留名稱與 `verify:local:static` 接線，檔案包改成：本檔的 witness 檔、`snapshotPricingQuality`、x1ZScore、dashboardHeadlineEngine、metric-storage-policy、dashboard fidelity，加 HPI 核心（API、hostile、record builder、admission、Daily 的 HPI admission）。檔案從清單被拿掉時 named gate 不會變紅（它只是不再跑那個檔），所以 witness 檔另有一條斷言釘住清單必含的檔；那條斷言在完整測試步驟裡仍會跑到。

## 4. D1–D13 處置

| ID  | 處置   | 內容                                                                                                                                                                                                                                                                                                                                             |
| --- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | 刪     | `api/portfolio-mdd.js`                                                                                                                                                                                                                                                                                                                           |
| D2  | 刪     | `api/portfolio-benchmark-zscore.js`                                                                                                                                                                                                                                                                                                              |
| D3  | 改     | `vite.config.js` 刪兩條 `LOCAL_API_ROUTE_MODULES`。Vite dev 對未登記的 `/api/*` 走 SPA fallback（回 HTML 200，與 VM 的 JSON 404 不同）；這是所有未登記路由的既有行為，dev 端的 tooth 是 W-UI 攔截器。                                                                                                                                            |
| D4  | 改     | `scripts/ui-smoke.cjs` 不再忽略 z-score；對 VM 跑 smoke 時，再打它會拿到 404 並失敗。                                                                                                                                                                                                                                                            |
| D5  | 刪     | `tests/api/portfolio-benchmark-zscore.test.js`（不變式去向見 §3）。                                                                                                                                                                                                                                                                              |
| D6  | 搬＋刪 | predicate 五組斷言搬到 `tests/api/_lib/snapshotPricingQuality.test.js`；`tests/api/portfolioBenchmarkZscoreHonesty.test.js` 的 handler diagnostics／warn 契約退休，檔案刪除。                                                                                                                                                                    |
| D7  | 改     | `tests/api/metric-storage-policy.test.js` 刪兩個舊 route 的 describe 與只為它們存在的 mock；mapping 與 HPI 區塊不動。                                                                                                                                                                                                                            |
| D8  | 改     | `tests/api/portfolio-snapshots.test.js` 的 `api/portfolio-mdd` describe 逐條處置：400、405 只屬 handler，隨 route 退休；短正值 legacy、未定價 legacy、half-sale 轉送、self-asserted unit NAV、`zero_peak` 帶日期、GCS list 失敗降級，calculator 層已有同義斷言（同檔上方 describe）；事故見證改寫成 calculator＋Overview 卡兩端，不經 endpoint。 |
| D9  | 改     | 兩份 e2e 的舊樁換成攔截器（記錄、回 404、afterEach 斷言 0 次）。`tests/e2e/anxietyMetricsPanel.spec.mjs` 在現行 main 已無對應面板（`anxiety-metrics-panel` 在 src 0 命中），本來就跑不綠；它的去留是另一個刪除裁決，不在本檔。                                                                                                                   |
| D10 | 不改   | `tests/e2e/mddCashFlowUnavailable.spec.mjs` 已有攔截器與 0 次斷言；它回放的 `api/portfolio-mdd.json` 只會在「不該發生的請求」時送出，不是 HPI 的 oracle。fixture 保留為歷史事故證據。                                                                                                                                                            |
| D11 | 改     | `check:performance-basis-contract` 檔案包（§3 末段）；名稱與 static 接線不變。                                                                                                                                                                                                                                                                   |
| D12 | 改     | `config/unreachable-src-modules.json` 的 x1ZScore importer 改為 `api/holdings-price-index.js`、`api/_lib/holdings-price-index-reader.js`（route 入口與直接 import 各一，gate 逐個驗可達）。                                                                                                                                                      |
| D13 | 改     | 五筆 LIVE triage anchor 遷移（§5）；本檔與子索引條目；上游三份 decision 加 🜕 banner。                                                                                                                                                                                                                                                            |

## 5. 五筆 finding 的處置

身分欄（`file`／`title`／`sev`）與 `already-fixed` 不改：缺陷在 merged main 上不存在，原修法（#901、#919、#1097）是歷史事實，照原文保留在 evidence 裡。只改 anchor 與 evidence 的開頭一句，說明「當時已修；現因 #1214 退役，舊入口不存在」。這不是把舊 finding 判成 HPI COVERED。

- **#47** z-score 把入出金當市場報酬（P1）：route 已不存在（W-HTTP）；class 由 x1ZScore export fence 與 W-RAW 守；事故形狀（同成本半倉 −50%）由 W-QTY 在 HPI builder 上釘成 0%。
- **#48** portfolio-mdd IDOR（P1）：route 已不存在（W-HTTP）；同 storage-key／policy-id 分離的 HPI 斷言在 metric-storage-policy 保留。
- **#49** portfolio-benchmark-zscore IDOR（P1）：同 #48。
- **#50** 缺價日被當 −100% 報酬（P1）：predicate 仍在（`api/_lib/snapshotPricingQuality.js`），斷言搬到它自己的測試檔；z-score 路徑已不存在（W-HTTP），HPI 缺價整列拒絕。
- **#58** 缺價總值造成假波動（P2）：同 #47／#50。

## 6. 重開條件

之後若出現 caller：先由 owner 說明需求。要 total-return 或舊 diagnostics 的，不能直接改接 HPI price-return；走 2026-09-11 lane 的欄位級 decision，契約自己定 URI。要回復現狀只需 revert 本 PR。
