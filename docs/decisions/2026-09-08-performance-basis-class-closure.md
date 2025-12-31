# 持倉市值序列不是投資績效 — semantic class 關閉與 producer-owned 績效基準另案

- **日期**：2026-09-08(Tue)
- **狀態**：Adopted（PR-A containment · PR #1097；PR-B numeric restoration 為另案，本檔 §4 只是它的入口要求與未決問題清單，**不是 executable 契約**——契約由 PR-B 自己的 decision 定案）
- **觸發**：`docs/decisions/2026-08-21-mdd-cash-flow-adjusted-basis.md` 把 MDD 關進 `cash_flow_unadjusted`，但明文把 benchmark z-score 排除在 scope 外。同一條 `totalValue` 序列在 `api/portfolio-benchmark-zscore.js` 仍被當成日報酬餵給「今天漲跌正常嗎／對比大盤」；`src/lib/x1ZScore.js` 的 `#930` 啟發式只在 `totalCost` 變動那天丟棄：同成本換股、缺成本 leg 賣出、日內 sell/rebuy 都會讓總成本不動而市值腰斬 → 印出 −50% 的 anomaly／underperform verdict。
- **範圍**：一個 semantic class（持倉 `totalValue` **序列**被任何 consumer 當成投資績效），三條鏈：MDD（已關）、benchmark z-score（本檔關）、`anxietyMetrics` prop 死鏈（本檔拔）。

---

## 1. 總判

1. **INVARIANT**：任何「持倉市值序列」若沒有 producer-owned、可驗證的 cash-flow-adjusted 日報酬（TWR / unit NAV），不得被任何 consumer 當成投資績效輸出（MDD、對比大盤 z-score、anomaly verdict、年化）。沒有「成本沒變所以算安全」、schema 名稱、舊算法 fallback 這種例外。
2. z-score 端點：只要有 ≥2 個真實觀測列（`filledFromDate == null`），一律回 `status:'unavailable', reason:'performance_basis_missing'`，這是**不會自癒的 primary 原因**；少於兩筆真實觀測列回 `portfolio_history_missing`，文案明說「等待本身不會讓數字恢復」（第二筆進來只會變成上面那個結構性 blocker）。兩個出口都帶 `diagnostics:{observedRows, fullyPricedRows, certifiedBenchmarkRows}` 計數（永不帶值）：pull 側 readback 是 API payload 本身，push 側是 observed 日缺價或 benchmark 失去認證時的 `console.warn`（PM2 logs），兩側都有 witness。不 fallback `totalValue`，不保留 `#930` cost-equality 啟發式（整支 `buildReturnSeriesFromValueSnapshots` 刪除，export surface 由測試釘住）。
3. 拔掉 `usePortfolioPanelsContextComposer` → `DashboardPanel` 的 `anxietyMetrics` prop 鏈（#893：終點 `_anxietyMetrics` 從未被讀）。`src/lib/anxietyMetrics.js` 模組本身**保留**——刪整個模組超出本輪已簽 scope，另案 #1098。
4. hero 的 x1 通道：`dailyPrintPayload.js normalizeMarketBenchmark` 與 `DailyReportPanel.jsx` 列印 gate 本來就只在 `status:'ready'` 取值；`dashboardHeadlineEngine.js resolveReturns` 原本直接讀 `x1Benchmark.data` 不看 status（Codex R5 實跑：unavailable + 數值欄位仍產「持倉先往後退」verdict），本輪補上 hook state 與 payload 兩層都 `ready` 才取值的 consumer 側 fence，endpoint 的 key allowlist 是 producer 側。hero **另有**一日報酬來源 `usePortfolioLatestDailyPct`（`Σ latestClose×qty_today / Σ prevClose×qty_today − 1`，兩端同 qty，現金流抵銷，半倉平價賣出 = 0%）——那是「今天這個組合的一日價格報酬」，**不是**市值序列、不在本 class；它的歸因偏差（今天才買的部位吃到昨天的漲跌）另案 #1099。本輪沒有 UI 文案改動、不需 DESIGN-LOCK 修訂。
5. 恢復 numeric 只有一條路：producer 寫 certified total-return 日績效紀錄（§4）；不能只補一個欄位名稱、不能用 position-delta × 收盤價猜現金流。

## 2. 為什麼 z-score 也是同 class（Codex R1 校準）

- 半倉平價賣出：`V 100k→50k`，`totalCost` 100k→50k → `#930` 丟棄該日，看似安全。
- 同成本換股／缺成本 leg 賣出：`totalCost` 不動、`V` 腰斬 → `x1ZScore.js:79`（舊）不丟，`returnPct = −50%` → anomaly。
- 入金公允價買入：`V 200k→300k, C 100k→200k` → 丟棄該日，同日真實市場報酬一起被遮蔽（不是修正是遮蔽）。
- benchmark 側是 `basis:'total-return', inputBasis:'adjusted'`（`api/_lib/benchmark-snapshots.js:181-182`，reader `:196-223` 只收這組）；組合側 raw book value 與它比是 basis 不相容，不是「差一點」。

## 3. PR-A（containment）實作

> 🜕 **本節關於 `api/portfolio-benchmark-zscore.js` 與它的兩支測試的條目已失效，勿引用。** endpoint 於 #1214 退役刪除、gate 檔案包改換，見 [2026-10-15-legacy-performance-endpoints-retired](./2026-10-15-legacy-performance-endpoints-retired.md)；§1 的 class 判定、x1ZScore export fence 與 §4 仍有效。

- `api/portfolio-benchmark-zscore.js`：auth → `portfolio_not_scoped`；讀 raw snapshots + benchmark；`observedRows`（排除 `filledFromDate`）`<2` → `portfolio_history_missing`；否則 → **`performance_basis_missing`** + `diagnostics:{observedRows, fullyPricedRows, certifiedBenchmarkRows}`（`certifiedBenchmarkRows` 走 `buildBenchmarkReturnSeries`，raw-basis 列不算）；storage 失敗 → `temporarily_unavailable`。`ready` path 整段移除。message：「現有快照未含可驗證的現金流調整，因此目前無法計算對比大盤；須先建立並驗證現金流調整後的日報酬資料。」
- `src/lib/x1ZScore.js`：刪 `buildReturnSeriesFromValueSnapshots`；`alignReturnSeries` / `calculateX1ZScore` / 統計保留給 PR-B 的 certified builder 重用。
- `src/hooks/usePortfolioPanelsContextComposer.js`、`src/components/overview/DashboardPanel.jsx`：拔 `derivedAnxietyMetrics` / `anxietyMetrics` prop（非視覺改動；`tests/design-fidelity/dashboard.test.jsx` 綠）。
- `src/lib/dashboardHeadlineEngine.js resolveReturns`：x1 payload 只在 hook state 與 payload 都 `ready` 時當報酬來源（consumer 側 fence）。
- tests：`tests/api/portfolio-benchmark-zscore.test.js` — aligned 20 日 fixture 現在斷言 `performance_basis_missing` + exact key allowlist（含 `diagnostics`）；同成本提款 incident witness（payload 不得含 `-50`／`zScore`）；flat day；corrupt row；短史；benchmark gap → diagnostics；raw-basis benchmark → `certifiedBenchmarkRows:0`；forward-filled 複製列 → `portfolio_history_missing`。`tests/api/portfolioBenchmarkZscoreHonesty.test.js` — partial-day／legacy flatline 改斷言 primary reason + `fullyPricedRows` 診斷。`tests/api/metric-storage-policy.test.js` — authorized exact-response（xiaokui）+ `9990` storage-key／policy-id 分離。`tests/lib/x1ZScore.test.js` — export-surface fence；三支 builder 契約刪除、三支 pipeline 改餵 return rows。
- gate：`npm run check:performance-basis-contract`（6 檔，接入 `verify:local:static`）。

### Semantic-class closure（鐵律 11）

- **DISCOVERY（語法型）**：`rg -n "buildReturnSeriesFromValueSnapshots|readRawPortfolioSnapshots|readPortfolioSnapshots|isFullyPricedSnapshot|calculateMDD" api src scripts agent-bridge-standalone --glob '!*test*'` → 把 snapshot 當時間序列的 consumer 僅 `portfolio-snapshots.js calculateMDD`、`portfolio-benchmark-zscore.js`、`x1ZScore.js`；其餘 `totalValue` 命中皆為當下市值點值；`usePortfolioLatestDailyPct` 是兩日收盤 × 同一 qty，不是序列（§1.4）。
- **SURFACES**：producer `api/cron/snapshot-portfolios.js buildPortfolioSnapshot` → `portfolio-snapshots` keyspace → `readRawPortfolioSnapshots` → z-score endpoint → `usePortfolioBenchmarkZScore` → hero headline（x1 通道）／daily print／daily panel 列印 gate。
- **BOUNDARY_MATRIX**：aligned 20 日、同成本提款 −50%、flat day、corrupt row、短史（3 列）、raw <2、benchmark 缺、benchmark raw basis、forward-filled 複製列、partial-day、legacy flatline、storage 失敗、cross-owner、authorized exact keys、`9990` alias。
- **MUTATION_EVIDENCE**（Codex R3 實跑 + Claude 復驗）：M-A1 endpoint 偽造 `ready`+`zScore:-50` → 6 witness 紅；M-A2 payload 偷帶 `zScore` → 3 紅（兩處 key allowlist + incident blacklist）；M-A3 message 換回「稍後再看」→ 2 紅；M-A4 重新 export builder 並呼叫但不改輸出 → **R3 版全綠（假宣稱「dead-invocations／lint 會抓」已撤）**，現由 `x1ZScore.test.js` export-surface fence 打紅。endpoint 內部呼叫若不改輸出屬 effect-redundant mutant，不宣稱能抓。

## 4. PR-B 入口要求（numeric restoration · 另案 · **本節不是 executable 契約**）

本節只做兩件事：(a) 記下 Codex R1/R3/R5/R7/R9 已收斂的**硬要求**，PR-B 的 decision 不得退讓；(b) 記下 R9 指出的**未決經濟模型問題**——這些不定案，任何 reader admission 都只是把可驗證的欄位外觀包在錯的模型上。PR-B 要先寫自己的 decision（把 (b) 逐條定案），再談 producer／reader 程式。

### 4.1 硬要求（已收斂，PR-B 不得退讓）

- producer-owned：同 keyspace 同列 `performance` block（schema v2）；reader 只吃 exact raw admission（在任何 normalize 前檢查 raw `snapshot.schemaVersion === 2`；`Math.trunc(Number())` 洗白不算）。
- `filledFromDate == null` 明拒（forward-fill 列會繼承整個 block）；外層 `missingPriceCount===0 && pricing.degraded!==true && pricing.missingCodes.length===0` 交叉驗，不信 block 內自我宣告。
- `observationDate === pricing.asOf` 當 economic key 去重（03:00 timer 用 storage date，週末列共享 `asOf`）。
- linked 列：`prevDate` 精確等於前一個 distinct observation、`prevPerformanceHash === prev.inputHash`、`unitNav_t ≈ unitNav_prev × (1 + r_t)`（容差 1e-9）；同一 `seriesId` 中段禁 `unitNav===1` 重設，要重設就換 `seriesId`。
- lineage：canonicalized `inputHash` + previous hash；`seriesId` deterministic；`calcVersion` reader 只認單一字串。
- 冪等：predecessor 只能是 `observationDate < current` 的最後一個 certified row；同 `inputHash` no-op；不同 → `same_day_input_conflict`；修歷史必 rebuild 並中止 descendants；寫入走 `hybrid-store.js writeIfVersion` CAS；live 與 backfill 共用 lock。
- basis 必是 total-return（含股息與 corporate action certificate）；price-return 只能另名另 endpoint。
- 壞列（pricing 不完整／flow 對不上／corporate action 無 certificate）**不寫 performance，寫 tombstone**；tombstone 永不當 NAV baseline。
- MDD：交易日 authority 判 coverage，未覆蓋 → `coverage_incomplete`，不取 segment max；`observationCount`／`linkedReturnCount` 分開回；不回 absolute peak/trough。z-score：最新一段連續、basis-matched、exact period 對齊的 20 個 one-period returns。
- backfill：input 完整讀取、升序、`2026-06-15(Mon)–2026-07-16(Thu)` tombstone hard-refuse、同 CAS；coverage 未證前不得寫 v2。
- trade row 的 `price` 必須有來源標記（`tradeParseUtils.js:358` 的 `close`/`currentPrice` fallback 不能冒充成交價）。

### 4.2 未決經濟模型問題（Codex R9 §9.2；PR-B decision 必逐條定案，否則 NO-GO）

1. **wealth 定義**：08-21 canonical 要求 total economic value = securities + cash + accrued income；現行 `totalValue = getPortfolioValue(normalizedHoldings)`（`api/cron/snapshot-portfolios.js:447-464`）是 holdings-only。股息留現金或再投入時，holdings-only 市值不能當 `prevValue`／wealth。要定：cash ledger 從哪來、accrued income 怎麼記、`economicValue` 欄位與其 certificate。
2. **external flow 定義**：買賣證券在含 cash 的 wealth 裡是資產內部轉換，不是 owner contribution/withdrawal；`Σ(qty×price±fee/tax)` 是 money-weighted XIRR 的口徑（`src/lib/portfolioMetrics.js:209-230,304-342` 明標 `basis:'money-weighted'`），不能升格成 TWR external-flow certificate。要定：owner funding ledger（入金／出金）從哪來；沒有 ledger 時 flow 只能 `unattributable`。
3. **flow timing 與公式**：BOD／EOD／實際時點估值政策、daily-return 公式、gross/net（fee/tax 進不進 return）。
4. **corporate-action 下的 qty identity**：股票分割／股票股利合法改 qty，「`flowSource:'none' ⇒ 逐檔 qty 相等`」會把它 tombstone；要定 certificate-adjusted quantity identity（例：以 certificate 的 ratio 正規化後比對）。
5. **tombstone state machine**：tombstone 的 outer schemaVersion、exact key set、與 `performance` XOR、`observationDate` 與外層 storage `date` 及 `pricing.asOf` 的關係（週末列 storage date ≠ economic key，tombstone 要用哪一個去重）、是否進 lineage；tombstone 後第一個 clean observation **必**開新 `seriesId`（`linked:false`、prev refs null、`unitNav===1`）——要寫成 state transition，不靠推論。
6. **trade-log vintage**：`tradeLog.json` 是當日 checkpoint 整份 log，不是 append ledger；補登舊交易可能到較晚 snapshot 才出現；空陣列不是「無交易」certificate。要定 stable entry id + diff 規則。

### 4.3 候選欄位（僅供 PR-B 起草，不是契約）

Round 8 草擬的 16-key exact set（`observed`／`observationDate`／`seriesId`／`linked`／`breakReason`／`prevDate`／`prevValue`／`prevPerformanceHash`／`inputHash`／`externalFlow`／`flowSource`／`flowValuation`／`dailyReturnPct`／`unitNav`／`basis`／`calcVersion`）保留在 `.tmp/mdd-twr-class/discussion.md` Round 8；其中 `prevValue`、`externalFlow`、`flowSource:'none'` 的定義依 4.2 重寫後才有效。

## 5. 顯示影響與誠實邊界

- 會動到：所有 schema-v1 帳戶的「今天漲跌正常嗎／對比大盤」從（可能錯的）數字變 unavailable；hero headline 的 x1 通道在非 ready 時不取值（本輪補的 consumer fence），退回 `usePortfolioLatestDailyPct` 等一日來源（§1.4；歸因偏差 #1099）；daily print 不印 benchmark subline。
- 不會動到：MDD（已 containment）、持倉、其他 KPI。
- 沒有做：TWR producer、cash ledger、dividend/fee/tax reconciliation、backfill、`anxietyMetrics` 模組退役（#1098）。這些不會自癒，要等 PR-B／另案。

## 6. Consensus

- Round 0（Claude）提案 producer schema v2＋position-delta EOD fallback＋price-return 首發。
- Round 1（Codex）六條 breakage 全部有 file:line 且可重現；反駁 EOD fallback、price-return、斷鏈規則、backfill；提出「先 containment、numeric 另案」。
- Round 2（Claude）逐條 concede；補 trade price provenance；採兩段切法。
- Round 3（Codex）對 PR-A diff 打 7.5/8.0/7.0：hero 另一條序列、reason 順序、M-A4 無 fence、decision 不實宣稱、模組刪除超出 scope、三個 hostile boundary。
- Round 4（Claude）採 fix 2-6；fix 1 判為不同 class（§1.4）並開 #1099 留收據。
- Round 5（Codex）9.0/9.0/9.0：concede fix 1 的 class 分界，但抓到 `dashboardHeadlineEngine` 不看 status、`<2` 分支「稍後再看」仍是假自癒、`diagnostics` 無 consumer、PR-B enum 沒列值。
- Round 6（Claude）三條全採：engine 雙層 ready gate + hostile witness；`portfolio_history_missing` 誠實文案 + counts + ops warn witness；§4 enum。
- Round 7（Codex）9.0/8.5/8.5：warn 對舊缺口重複、witness 不 exact、§4 key set／segment 邊界不完整。Round 8（Claude）採：warn 只看最新觀測日、exact witness、§4 重寫。
- Round 9（Codex）8.5/9.5/9.0：sort 無 mutation tooth；§4 的 holdings-only wealth／trade 當 external flow／split 會被 tombstone 與 08-21 canonical 衝突。Round 10（Claude）採：倒序 fixture 永久化（M-A11 紅）；§4 改成「硬要求 + 未決模型問題 + 候選欄位」，**明文不是 executable 契約**，完整契約留給 PR-B 自己的 decision。
- 討論全文：`.tmp/mdd-twr-class/discussion.md`（不進 git）。
