# OVERVIEW · 後台總覽 顯示契約 · LOCK

**Authority**:

- `docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R4
- `docs/decisions/2026-09-09-holdings-price-index.md` §1.1、§5，v32，v33
- `src/components/overview/KpiCards.jsx`（`持股價格回撤` live renderer）
- `docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md`（契約 5）
- `docs/decisions/2026-08-29-redesign-owner-decisions.md` D8（契約 5 的填位句禁令）

**Last reconciled**: 2027-01-02(Sat) by agy（PD-105：契約 7 補各組合報價日不同時總損益印「—」並於摘要格旁以真實資料日顯示「各組合的報價不是同一天（M/D、M/D），先不合計」，不露出只看合計組合的代號或股數）； 2026-12-23(Wed)（新增契約 7 合計的涵蓋檔數）； 2026-10-10(Sat)（#1170 目標日期／來源目標契約，後續 PR 落地）； 2026-10-01（#1099 PR-b：契約 5 生效，compare strip 退役）；2026-09-30（PR-HPI-6a：契約 4 生效，依其生效範圍刪除舊 `最大回撤` 卡的契約 1–3 與紅線 1–3）
**Test**: `tests/design-fidelity/overview.test.jsx`
**Trigger**（歷史）：舊 MDD 只以 `totalValue` 跨越減倉邊界，會把 100k/100k 平價減倉為 50k/50k 顯示成「最大回撤 -50.0%」；2026-08-21 起 fail closed，PR-HPI-6a 以持股價格指數取代。

---

## 必過的顯示契約

### 契約 4 · 持股價格回撤卡（PR-HPI-6 生效）

**生效範圍**：本契約在 PR-HPI-6 merge 時生效；同一支 PR 刪除契約 1–3 與只適用舊卡的紅線 1–3。PR-HPI-6 之前，live UI 仍受契約 1–3 約束，本契約不得被解讀為現行畫面的要求。

**Authority**：HPI decision `docs/decisions/2026-09-09-holdings-price-index.md` §1.1、§1.2、§1.3、§4、§5，v32（分讀數 admission、`coverage.excludedWarrantCount`），v33（本 LOCK 的 consumer 條款）。

**資料路徑**：`useHoldingsPriceIndex(activePortfolioId)`，`activePortfolioId` 與 hero、Daily 同一來源（`usePortfolioPanelsContextComposer` 傳入的現行組合；owner「我」與「示範乙」9990 皆同一路徑）。`KpiCards` 不得自選組合、不得 fetch `/api/portfolio-mdd`。只看 `admitHoldingsPriceIndex(state).drawdown`；vsBenchmark 不可用不影響本卡。

**Selector**：`[data-kpi-label="持股價格回撤"]`；label 逐字「持股價格回撤」。全站不得再有 `[data-kpi-label="最大回撤"]`；本卡（含 tooltip）不得以「最大回撤」「對比大盤」「年化報酬」描述持股價格指數（§1.1「禁：任何使用者可見文字…以『最大回撤』『對比大盤』『年化報酬』描述 HPI」）。同列既有的 XIRR「年化報酬」卡不是 HPI 讀數，不受本條約束。

**ready（`drawdown.admitted === true`）**：

- value：`payload.drawdown.drawdownPct` 一位小數、帶負號（`-12.3%`；0 印 `0.0%`）。
- caption：`<AsOfLabel>` 印 `截至 M/D`，日期＝`payload.asOf`（不得用 hero 的 TAIEX 日期或 `new Date()`）。
- tooltip 依序：
  1. 「高點 {peakDate} → 低點 {troughDate}」
  2. 「目前距高點 {currentDrawdownPct}」（一位小數、帶負號）
  3. §1.1 四句，各自一個文字節點、token 固定順序、mapping 右側逐字；`{excludedWarrantCount}` 只填 `payload.coverage.excludedWarrantCount`。
  4. 覆蓋行（不是 disclosure token）：link 時「本段價格變動以前一交易日（{index.previousDate}）持有的 {coverage.eligibleCount}／{coverage.heldCount} 檔證券計算。」；seed 時「指數起點納入 {coverage.eligibleCount}／{coverage.heldCount} 檔證券；尚無本段價格變動。」任一欄缺或不是非負整數／有效日期時不印此行，不補 0。
- §1.1 四個 token 必須恰各一次、順序正確；缺失、重複、未知或順序錯誤，以及 `excludedWarrantCount` 不是非負整數，均使本卡不可用（「暫不可用」；§1.1「unknown token → 該讀數 unavailable」）。admission 函式不驗 disclosures，這一條由本卡自己 gate。

**不 ready**：neutral 樣式，不印任何百分比、不倒數、不寫 `N/7`。

**狀態判斷順序**：先看 hook.status；`loading`／`idle` 顯示載入，`error` 顯示可 retry 的錯誤。hook.status 為 `unavailable` 時讀 `state.data.reason` 分 top reason（`head_missing`、`stale_pending`、`storage_unavailable`、`portfolio_not_scoped`、§3.4 daily rejection）；不得用 admission 的 `payload_unavailable` 覆蓋 top reason。hook.status 為 `ready` 時先讀 `admitHoldingsPriceIndex(state).drawdown.reason`；只有 reason 為 `layer_unavailable` **且** `state.data.drawdown.reason === 'insufficient_history'` 才顯示 `累積中`；`coverage_incomplete`、`basis_mismatch` 及其他 admission reason 均優先顯示 `暫不可用`。缺失或未知欄位 fail closed。

| 條件                                                                                                      | value                     | tooltip                                                                   |
| --------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------- |
| hook `loading`                                                                                            | `—`（`aria-busy="true"`） | 無                                                                        |
| hook `error`                                                                                              | `暫不可用`                | 「暫時讀不到持股價格指數。」＋保留 retry 動作（transient，不設 disabled） |
| top `head_missing`                                                                                        | `暫不可用`                | 「目前沒有可顯示的持股價格指數。」                                        |
| top `stale_pending`                                                                                       | `暫停顯示`                | 「持股價格指數正在重新核對，完成前暫停顯示。」                            |
| top `storage_unavailable`                                                                                 | `暫不可用`                | 「暫時讀不到持股價格指數。」                                              |
| top `portfolio_not_scoped`                                                                                | `不適用`                  | 「這個組合未納入持股價格指數。」                                          |
| top 每日 rejection（§3.4 任一 reason）                                                                    | `暫停顯示`                | 「最新一筆持股價格記錄未通過核對，暫停顯示。」                            |
| admission `layer_unavailable` 且 `state.data.drawdown.reason === 'insufficient_history'`                  | `累積中`                  | 「這段持股價格記錄尚不足 7 筆、6 段連續變動，暫不計算。」                 |
| admission `coverage_incomplete`／`basis_mismatch`、其他 `layer_unavailable`、未知 reason、disclosure 不合 | `暫不可用`                | 「目前無法確認這筆持股價格指數，暫停顯示。」                              |

- `head_missing`／`stale_pending`／rejection 都不得說「資料更新中」「尚未產出」「資料未齊」（freshness R4）。
- 沿用既有 neutral card 的 grid、spacing、字體、色票與 responsive；只改狀態語意。

**Test（PR-HPI-6）**：`tests/design-fidelity/overview.test.jsx` 以真 DOM 斷言上表每一列（owner 與 9990 各一組 ready）、ready 的 value／caption／tooltip 全文與順序、`excludedWarrantCount` 為 0／1／2、只有 index 排除時覆蓋行、`/api/portfolio-mdd` 從未被 fetch、vsBenchmark unavailable 時本卡仍 ready。

**紅線（PR-HPI-6 起）**：

1. 不得用 `0.0%`、舊 MDD、或任何 `totalValue` 數字當 fallback。
2. 不得從持股清單或 `coverage.excluded` 自數權證。
3. 不得把覆蓋行寫成今日持倉（link 是 `H_{t−1}`）。

### 契約 5 · 總覽 headline 不做跨組合今日比較（#1099 PR-b 生效）

**生效範圍**：本契約在 #1099 PR-b merge 時生效。PR-b 之前 live UI 仍會印 compare strip 產生的句子；本契約不得被解讀為現行畫面已符合。

**Authority**：`docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md`（用戶 2026-10-01 裁決，D7 的例外；§4 裁決、§5 INVARIANT、§6 範圍）；`docs/decisions/2026-08-29-redesign-owner-decisions.md` D8；freshness contract R4。

**資料路徑**：`buildOverviewDashboardHeadline`（`src/lib/overviewCompare.js`）→ `usePortfolioPanelsContextComposer` 的 `dashboardHeadline` → `OverviewPanel` → `OverviewHeader`。headline 只由待處理事件數與重複部位數決定；不得讀 compare strip、`todayRetPct` 或任何兩組的今日報酬。

**Selector**：`[data-testid="overview-dashboard-headline"]`

**headline 規則**（資料分支；依序取第一個成立的）：

| 條件               | headline                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| 待處理事件數 > 0   | 事件句：說出待處理事件數 N（例：現行「跨組合還有 {N} 件事件排隊 · 先看哪組需要先打開」）            |
| 否則重複部位數 > 0 | 重複部位句：說出重複檔數 N（例：現行「{N} 檔重複部位疊在一起 · 可以先看投資理由有沒有說同一件事」） |
| 兩者皆無           | 不渲染（selector count 0）；總資產與其餘區塊照常                                                    |

- 表中文案是例句。鎖的是來源、優先順序與語意；措辭可依原語意調整，測試驗來源、狀態與禁句，不逐字釘全文。
- **空資料分支**（`overview-empty-state`：沒有組合，或沒有持股且總值為 0）：headline 不渲染，即使有待處理事件或重複部位；它們照舊只在下方清單呈現。這是現行行為，本契約不改（decision §4.1）。
- 兩者皆無時，不得用「N 組先擺一起看」「這裡先看跨組合節奏」或其他沒有判斷依據的句子填位。
  依據是 D8（巨大頁名那一條）：大字版位要承載資訊。
- 任何狀態下（盤中、收盤後、假日；一組或兩組有今日資料；組合數 1／2／3），都不得出現：兩個組合的今日相對判斷或差值（快、更穩、節奏接近、今日差距、pp 差）；「更新中」「補齊後會自動切換」類承諾；compare strip 帶來的「今日休市」「盤前」句。
- `OverviewPanel` 不得有 `compareStrip?.insightText` 或任何 compare strip 後備入口；上層即使傳入帶 `insightText` 的舊 `compareStrip` prop，也不得進 DOM。
- 以後要做跨組合比較，須另寫 decision 與 admission 契約（兩組同一觀察日的可比證據），並修改本契約；不因 HPI 可用就自動開啟。

**範圍**：上面的規則是人工審查範圍，適用於所有由總覽資料組出、使用者讀得到的文字，包括日後新增的 renderer 與措辭。機械 gate `check:no-cross-portfolio-today-verdict`（PR-b）只偵測其中的子集：`src/` 退役 symbol、`src/` 已知字面（行級 ALLOWED）、`tests/e2e/` 退役 symbol 與 testid。換說法、alias 相減、新 renderer 要靠 review 對照本契約（decision §6）。

**Test（PR-b）**：`tests/design-fidelity/overview.test.jsx` 以真 DOM 斷言：資料分支三種狀態的來源與順序（事件句帶事件數、重複部位句帶檔數、兩者皆無時不存在）；空資料分支有待處理事件時 headline 仍不存在、清單仍在；傳入舊 `compareStrip` prop 時不進 DOM；任何狀態都沒有禁句。`tests/lib/overviewCompare.test.js` 覆蓋 decision §5 的 BOUNDARY_MATRIX。

**紅線（PR-b 起）**：

1. 不得把兩組的 `todayRetPct`（或任何以今日持股算的今日報酬）拿來相比、相減後印給使用者。
2. 不得承諾一個不會出現的比較（freshness R4）。
3. headline 版位不得放沒有判斷依據的填位句（D8）。

---

### 契約 6 · 總覽「需要補充」與 headline 的目標存在性（#1170）

**Authority**：HOLDINGS LOCK 契約 9；本人 2026-10-10(Sat) 裁決。以下為後續讀側 PR 目標；契約4、5照常。

總覽沒有 OperatingContextCard，也沒有 holdings action rail；實際出口是 `OverviewPanel` 的「需要補充」格（missingTargetCount＝actionableRefreshRows.length）及 overview-dashboard-headline。reference-only不列目標missing計數、不叫尚未取得／待補齊；none與真正抓取失敗依既有明確原因分列，不用採集時間字串當 freshness 等級。headline仍只由契約5指定來源決定，不新增target或跨組合判斷。

**Selector／oracle**：`overview-summary-metrics-grid` 的「需要補充」格與 `overview-dashboard-headline` 真 DOM；後續可給原數字加 overview-target-backlog-count，不新建卡。unknown-only不增缺口數；混合fixture只改未知值、date或isNew，該格不變；none與獨立缺基本面／缺價按各自原來源檢查，不把所有未知資料視為沒有資料。owner／示範乙、桌面／375px皆驗。

---

### 契約 7 · 合計只算有當天報價的持股，並說出少了幾檔（2026-12-23）

總資產、總市值、總損益與每個組合列都用四頁共用的 `src/lib/dayValuation.js`（規則見 NAV／HEADER 契約 4「當天報價的共用算法」）。

- 合計旁必有 `[data-testid="overview-quote-coverage"]`：「17/20 檔有報價 · 截至 12/22 · 3 檔沒有當天報價，沒算在裡面」；若有持股（含整組）股數讀不到，同一份未計入檔數也於此句揭露（「N 檔股數讀不到，沒算在裡面」，與缺當天報價並存時合併為「M 檔沒有當天報價、N 檔股數讀不到，沒算在裡面」），即使全部持股股數都讀不到（可報價檔數為 0）仍保留該句。
- 組合列有排除時附 `[data-testid="overview-left-out-<portfolioId>"]`：「3 檔沒有當天報價，沒算在裡面」。
- 沒有任何報價時合計印「—」，不印 0。
- 各組合報價日不同時，總損益印「—」（不把不同日的損益加總），並在摘要格旁以 `[data-testid="overview-different-dates-note"]` 顯示「各組合的報價不是同一天（M/D、M/D），先不合計」（沿用 `moneyCoverage.reason === 'different-dates'` 同一理由機制，日期取自各組合真實資料日、不准用今天、不在 `[data-testid="overview-quote-coverage"]` 硬押單一共同日期；只看合計的組合不准因此露出代號或股數）。
- 不放「本週損益」「本月損益」兩格：前端沒有算得出來的資料，永遠印「未提供」等於沒有內容。要放回來，得先有每個組合逐日的總市值、當日損益與進出金額，至少涵蓋一個月。

**Test**：`tests/hooks/dayValuationFourPlaces.test.jsx`、`tests/components/overviewPanel.test.jsx`。

---

## Refs

- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Freshness contract: `docs/decisions/2026-06-14-post-close-data-freshness-contract.md` R4
- Audit: `docs/audits/2026-08-21-holdings-product-security-correctness-audit.md`
- 契約 5 decision: `docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md`
