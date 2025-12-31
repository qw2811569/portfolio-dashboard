# MDD 現金流調整口徑與 legacy fail-closed

**日期**：2026-08-21(Fri)  
**狀態**：Adopted（P1 stop-bleeding containment；TWR producer 尚未完成）  
**觸發**：`api/_lib/portfolio-snapshots.js` 以持倉 `totalValue` 直接算 MDD，把平價減倉 100k→50k 顯示成「最大回撤 -50.0%」。  
**範圍**：只處理 MDD calculator → API → Overview KPI 顯示；不改 benchmark z-score、Dashboard、其他 KPI finding 或 snapshot pricing guard。

---

## 1. 總判

1. 使用者看到的 generic「最大回撤」必須算在 **cash-flow-adjusted TWR wealth index / unit NAV** 上。
2. `totalValue / totalCost` 是剩餘持倉相對 book cost 的未實現損益 proxy，不是 TWR，拒絕採用。
3. 只偵測 `totalCost` 變動後重設 peak／切 segment，只能當 blocker，不能產生正確 generic MDD；aggregate cost 不變也不能證明沒有交易或提款。
4. 現有 canonical snapshot schema v1 沒有可重建 TWR 的資料。所有 positive-value v1 history 一律回 `mdd:null, reason:'cash_flow_unadjusted'`，不得 fallback 舊 `totalValue` 演算法。
5. 本輪曾試作一條 self-declared schema-v2 unit-NAV admission；sequential hostile review 找到 forward-fill、degraded-gap、schema coercion、coverage 與 lineage false-admission，故已撤掉 calculator、endpoint 與 UI 的 numeric path。**目前沒有任何 payload 可輸出或顯示 numeric MDD。**
6. UI 顯示 neutral／disabled「暫不可用」，明說現有快照未含可驗證現金流調整；不是 `0%`、不是舊百分比，也不是「再等 N/7 天」。

這是停止印錯數字的 containment，不是宣稱 TWR producer 已完成。

---

## 2. 口徑裁決

### A. TWR wealth index / unit NAV — 採用為 canonical 口徑

TWR 的目的，是把使用者可控制的 external cash flow 從投資表現中移除。每次 external flow 時要有對應估值，計算 sub-period return，再 geometric link 成同一條 wealth index，最後在該 index 上找 peak-to-trough drawdown。GIPS 官方 calculation methodology 與 handbook 都採這個原則：

- [GIPS Guidance Statement on Calculation Methodology](https://www.gipsstandards.org/wp-content/uploads/2021/03/calculation_methodology_gs_2011.pdf)
- [GIPS Standards Handbook for Asset Owners](https://www.gipsstandards.org/standards/gips-standards-for-asset-owners/gips-standards-handbook-for-asset-owners/)

所需資料至少包括：

- securities + cash + accrued income 的 total economic value；
- external flow 金額、時點及 actual/BOD/EOD valuation policy；
- unit issuance/redemption 或可重建的 units outstanding / unit NAV；
- dividends/interest、fees/tax、currency、gross/net policy；
- continuous series ID、calculation version、pricing completeness、producer lineage 與 coverage。

### B. `totalValue / totalCost` — 拒絕

`totalCost` 是現存持倉的成本加總，不是入出金 ledger。即使市場沒跌，原持倉 `V=200k,C=100k` 後再投入 100k 以 fair value 買入，會變成 `V=300k,C=200k`；ratio 從 2.0 降到 1.5，假造 25% drawdown。它也缺 realized proceeds、cash、dividend、fees/tax，zero-cost/gifted shares 更無可靠分母。

### C. cost-change detector + segment — 只可阻擋，不可當答案

- `totalCost` 改變是「有 boundary risk」的充分警報。
- `totalCost` 不變不是「沒有 cash flow」的證明：等成本換股、同 code 日內 sell/rebuy、offsetting trades、賣出 missing-cost leg 都可維持 aggregate cost。
- 各 segment reset peak 再取 max 會低估 generic MDD：兩段各跌 10%，linked wealth 是 `0.9 × 0.9 = 0.81`，整體 MDD 是 19%，不是 10%。

因此本輪不採「看起來 cost 穩定就回 raw MDD」的折衷。

---

## 3. 既有 snapshot 能否回算

### 欄位與歷史

- `totalCost` 在 code 初版 `eb88e1a1…` 的 `2026-04-18(Sat)` writer 已存在。
- canonical daily producer 到 `daf0cc57…` 的 `2026-06-17(Wed)` 才正式接入 worker；同日 `506639bf…` 加 portfolio-state backfill。
- `2026-07-20(Mon)` 前的 reader 曾把 missing `totalCost` coerce 成 0；現在才保留 null。`schemaVersion:1` 本身不保證 cost 存在或完整。
- `totalCost = Σ cost × qty`；單檔 missing cost 可被成本 helper 折成 0，snapshot 沒有 cost coverage、position signature、cash 或 flow ledger。

### 2026-08-21(Fri) 唯讀 coverage 稽核

唯讀 direct-GCS list/read（避開會 promote fallback 的 hybrid store）與 portfolio-state 重算交叉結果：

- 目前 canonical 有 33 筆，涵蓋 `2026-07-17(Fri)` 至 `2026-08-21(Fri)`；全為 schema v1、finite aggregate `totalCost`、pricing metadata 完整。
- 33 個 overlap 日期由 portfolio-state holdings 重算 aggregate cost 全相符，且 observed aggregate cost 沒有 transition。
- 這只證明現存 aggregate bytes 一致，**不證明沒有 cash flow、cash、dividend 或日內交易**；live tradeLog 為空也不是受約束的「無交易」證明。
- 已依 `project_mdd_flatline_guard_2026-07-18` 刪除的 `2026-06-15(Mon)` 至 `2026-07-16(Thu)` 32 筆 canonical 假平線不得 backfill 復活。

### 裁決

- 舊資料不能回算 true TWR。
- missing cost、stable positive cost、schema v1 都不能授權 numeric MDD。
- 不退回舊算法；顯示 structural unavailable。
- 未來若要恢復數字，另案實作 producer-owned TWR/unitization、exact raw schema admission、distinct persisted observations、contiguous pricing/series coverage、reconciliation 與 API coverage discriminator；不能只補一個 `unitNav` 欄位名稱。

---

## 4. 顯示契約

Freshness R4 原文：

> **R4 空狀態僅限真正零歷史**：只有「完全沒有任何歷史快照」（新使用者）才顯示空狀態。今天/本期缺資料時**禁止**顯示空白 /「資料更新中」/「尚未產出」/「資料未齊」/ null——要退回上一個完整交易日。

本題不是「今天缺一列」；上一交易日同樣沒有 TWR basis，因此不能拿舊日 raw value 補假數字。顯示矩陣：

| API 狀態                                | Overview 最大回撤卡                                     |
| --------------------------------------- | ------------------------------------------------------- |
| `cash_flow_unadjusted`                  | `暫不可用`、neutral、disabled；解釋現金流調整缺口       |
| `pricing_incomplete`                    | 保留既有 `暫不可用` 定價文案                            |
| `zero_peak`                             | 保留 `不適用`                                           |
| explicit `insufficient_history`         | 唯一可顯示 `需要歷史快照 N/7` 的 path                   |
| unknown/missing reason、invalid numeric | generic `暫不可用`；不得猜 N/7                          |
| numeric + blocking reason               | reason 優先，不顯示百分比                               |
| bare 或 self-declared ready numeric     | 本 containment 一律 `暫不可用`；不接受 payload 自我證明 |

對應 Overview DESIGN-LOCK：

> 當 `/api/portfolio-mdd` 回傳 `mdd:null` 與 `reason:"cash_flow_unadjusted"` 時，`[data-kpi-label="最大回撤"]` 必須顯示「暫不可用」，維持 neutral／disabled；tooltip 必須明說現有歷史快照未含可驗證的現金流調整、無法排除買賣或成本基準變動，且暫停顯示是為了避免把減倉誤算成虧損。

版型不改：KPI grid、spacing、字體、色票、responsive 沿用既有 neutral disabled card。

---

## 5. 實作與檔案

> 🜕 **本節與 §4、§6 中關於 `api/portfolio-mdd.js` endpoint 及「calculator→endpoint→Overview」鏈的部分已失效，勿引用。** 「最大回撤」卡已由 PR-HPI-6（OVERVIEW 契約 4）移除，endpoint 於 #1214 退役刪除，見 [2026-10-15-legacy-performance-endpoints-retired](./2026-10-15-legacy-performance-endpoints-retired.md)；§2 口徑裁決與 calculator containment 仍有效。

- `api/_lib/portfolio-snapshots.js`
  - positive-value history 在 history/pricing 分流前就無條件回 `cash_flow_unadjusted`；不允許 partial-pricing 落回 N/7。
  - 保留 pricing-incomplete 與 all-zero `zero_peak` guard。
- `api/portfolio-mdd.js`
  - endpoint 獨立強制 `mdd:null`；即使 calculator 意外回 numeric 也不得外洩。
- `src/components/overview/KpiCards.jsx`
  - 新增 cash-flow structural unavailable card。
  - reason-first dispatch；unknown/null/malformed/bare/self-declared-ready numeric 全 fail closed。
- `tests/api/portfolio-snapshots.test.js`
  - original calibration、same-cost、partial-missing-cost、segment-19% counterexample、endpoint forwarding、calculator→endpoint→Overview incident witness。
- `tests/api/metric-storage-policy.test.js`
  - calculator 刻意 mock 成 numeric，驗證 endpoint 仍強制 `mdd:null` 且 response 不外洩該數字。
- `tests/components/kpiCards.test.jsx`
  - structural/unknown/contradictory/invalid/bare/self-declared-ready numeric UI contract。
- `tests/scripts/backfill-portfolio-snapshots.test.js`
  - backfill 產出的 positive legacy rows 也必須回 cash-flow primary reason，不得繞過 calculator contract。
- `docs/design-handoff/2026-06-09設計交接檔/project/v2/OVERVIEW-PAGE-DESIGN-LOCK.md`
- `tests/design-fidelity/overview.test.jsx`
- `tests/e2e/mddCashFlowUnavailable.spec.mjs`
- `tests/e2e/bug-repros/mdd-cash-flow-unadjusted/`（2026-08-23 補進版控：原本只存在於某一台機器的工作樹、未被 git 追蹤，任何人 clone 下來都驗不了這條證據）
- `docs/decisions/2026-08-21-mdd-cash-flow-adjusted-basis.md`
- `docs/decisions/by-topic/data-integrity.md` 與 `docs/decisions/index.md`
- `package.json`
  - `check:mdd-cash-flow-contract` 包含 calculator/API/UI/design/backfill/storage-policy direct consumers，並接入 `verify:local:static`。

沒有修改 `DashboardPanel.jsx`、dashboard lock、benchmark z-score、`src/lib/portfolioMetrics.js` 的 test-only helper，或 peak/trough tooltip 的相鄰 finding。

---

## 6. Calibration 與測試證據

### Synthetic calibration（非市場資料）

| 日期              | `totalValue` | `totalCost` | 舊結果    | 新結果                             |
| ----------------- | -----------: | ----------: | --------- | ---------------------------------- |
| `2026-08-05(Wed)` |      100,000 |     100,000 | peak      | unavailable                        |
| `2026-08-06(Thu)` |       50,000 |      50,000 | `mdd:0.5` | `mdd:null`, `cash_flow_unadjusted` |
| `2026-08-07(Fri)` |       50,000 |      50,000 | —         | unavailable                        |
| `2026-08-08(Sat)` |       50,000 |      50,000 | —         | unavailable                        |
| `2026-08-09(Sun)` |       50,000 |      50,000 | —         | unavailable                        |
| `2026-08-10(Mon)` |       50,000 |      50,000 | —         | unavailable                        |
| `2026-08-11(Tue)` |       50,000 |      50,000 | —         | unavailable                        |

API JSON 不含 `0.5`；Overview 卡顯示「暫不可用」，不含 `-50.0%`、`0.0%` 或 `N/7 天`。

### Executable evidence

- Distinguishing RED：在只擋 aggregate-cost-change 的候選上，same-cost fixture 實際收到 `mdd:0.5`，測試 1 fail；證明 test 不是只鎖 known shape。
- Targeted calculator/API/component/design gate：`npx vitest run tests/api/portfolio-snapshots.test.js tests/components/kpiCards.test.jsx tests/design-fidelity/overview.test.jsx` → 3 files / 99 tests passed。
- Expanded direct-consumer gate：`npm run check:mdd-cash-flow-contract` → 5 files / 118 tests passed。
- Required design gate：`npx vitest run tests/design-fidelity/overview.test.jsx` → 1 file / 5 tests passed。
- Browser mock replay：desktop `1440×900` 與 mobile `375×812` 各一；2 tests passed，皆無 page/card horizontal overflow，文案可讀。這是 lived renderer/layout 驗收，不冒充 full-HTTP calculator E2E。
- E2E command：`PORTFOLIO_BASE_URL=http://127.0.0.1:3002 npx playwright test tests/e2e/mddCashFlowUnavailable.spec.mjs --project=chromium --reporter=line --output=.tmp/mdd-cashflow-fix/playwright-output`。
- CI/static gate：`check:mdd-cash-flow-contract` 已接入 `verify:local:static`。

以上 counts 都來自移除 latent v2 numeric path 後的最終 containment；沒有拿較早 95-test candidate 或漏掉 backfill direct consumer 的 99-test 綠燈冒充最終結果。

---

## 7. Semantic-class closure

**INVARIANT**  
任何 positive holdings-value series，若沒有 production-proven cash-flow-adjusted TWR wealth index，不得輸出 numeric generic MDD；不存在 stable-cost、schema 名稱或舊算法 fallback 例外。

**DISCOVERY（syntax）**  
`rg -n "calculateMDD|portfolio-mdd|buildMddCard|cash_flow_unadjusted" api src tests package.json` 關閉 calculator、endpoint、hook、Overview renderer、tests 與 gate；`KpiCards` 的 production mount 是 `OverviewPanel`，不是 `DashboardPanel`。

**SURFACES**  
`snapshot writer → portfolio-snapshots calculator → portfolio-mdd endpoint → usePortfolioMdd → Overview KpiCards`；calculator→endpoint→component 的同一 synthetic payload 已有 executable witness。

**BOUNDARY_MATRIX**  
涵蓋 known half-sale、same aggregate cost withdrawal、partial missing cost、missing/zero cost、positive partial-pricing under 7 days、unpriced boundary、segment reset undercount、all-zero、pricing incomplete、unknown/null/contradictory/invalid/bare/self-declared-ready numeric UI。

**MUTATION_EVIDENCE**  
在 strict containment 前，same-cost test 以實際 `mdd:0.5` 打紅；strict positive-history fail-closed 後轉綠。若恢復 raw `totalValue` loop、endpoint numeric passthrough 或 UI bare-numeric dispatch，對應 tests 會獨立打紅。

---

## 8. 既有顯示影響與誠實邊界

### 會動到的既有顯示

- 會。現有 production canonical 全是 schema v1；positive-value portfolio 的 MDD 會從百分比改成「暫不可用」。
- 這不是短暫等 7 天會自癒。現行 default window 是 365 天，且本輪沒有 TWR producer；數字不會自動恢復。
- 持倉讀寫、其他 KPI、zero-peak/portfolio-scope 專用狀態不受影響。Pricing completeness 仍會追蹤，但 positive legacy 必須先顯示更根本的 cash-flow basis 缺口。

### 尚未完成、不得誇大的部分

- 沒有完成 TWR/unit-NAV producer、cash ledger、flow timing、cash/dividend/fee/tax reconciliation。
- raw close 尚未成為 total-return basis；除權息現金不在 holdings-only wealth 時，不能把未來 raw-price series宣稱成完整投資回撤。
- 沒有從 v1 backfill TWR，也不復活已刪假平線。
- 未來恢復 numeric MDD 必須另做 producer-to-reader chain witness、coverage disclosure 與新的 decision；不能只把 schema version 加一。

---

## 9. Consensus sign-off

- Round 1：拒絕 aggregate-cost-change candidate；same-cost／partial-missing-cost 打穿 proxy。
- Round 2：確認 canonical TWR、legacy v1 fail closed、UI unknown/contradictory fail closed；要求 exact producer/coverage contract。
- Round 3：legacy/API/UI containment GO；找出 latent v2 false-admission，future numeric NO-GO。
- Round 4：找出 positive partial-pricing 仍會誤落 N/7，以及 UI self-declared ready latent admission；兩者皆判 NO-GO。
- Round 5：擴展 direct-consumer 後找出 backfill 舊 expectation 與 endpoint mutation coverage 缺口；修後 5 files / 118 tests 全綠，Standards/Spec 皆 GO。
- 最終採納 Round 4–5 反駁：本輪移除 calculator、endpoint、UI 全部 numeric admission，只交付 stop-bleeding containment。

Working tree 原有其他 concurrent dirty changes；`package.json` 只有 `check:mdd-cash-flow-contract` 與其 `verify:local:static` 接線歸屬本題，model-handoff、podcast 等 hunks 不在本交付 allowlist。

**發布裁決**：containment GO；TWR numeric restoration NOT DONE。  
**Git**：本輪不 commit、不 push。
