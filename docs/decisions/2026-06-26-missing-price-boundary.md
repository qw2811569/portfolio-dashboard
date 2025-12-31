# 2026-06-26 · Missing-price boundary（缺價持股 -100% 假蒸發根治）

**狀態**：✅ 決議 + ROOT 已 ship（PR #612, main 516f0307）· 殘餘走 staged X4

**取代**：root-validation 當時的 in-flight 共識「不准動 getter 契約」（`.tmp/rootcause/next-phase-consensus.md` Round 4）。該前提被 6 輪三方 review 證偽——resolver-per-consumer 關不掉 30+ 個面，只有改 getter 契約（root chokepoint）能一次關。

## 問題
持股的價格 feed 沒撈到時，`normalizeHoldingMetrics` 把它正規化成 price=0 / value=0 / pnl=-cost / pct=-100，`integrityIssue='missing-price'` 只是旁邊 metadata 非 gate。30+ 個 consumer 信任這些捏造數字 → 持倉頁、Dashboard hero、晨報/研究/daily 三條 AI prompt、weekly PDF、winners-losers、action rail、集中度、年化報酬 全都吐 user/AI-visible 的 **-100% 假蒸發 / +0.00% / 0**。

## 決議（兩個 root + enforcement）
1. **PART A**（`holdings.js` normalizeHoldingMetrics）：qty>0 且無可解析價 → value/pnl/pct emit **null**（源頭止血）。qty<=0 保留合法 0。
2. **root #1 — getter chokepoint**（`getHoldingMarketValue/UnrealizedPnl/ReturnPct`）：缺價回 **null**（非 0/-cost/-100%）。missing 檢查在 pre-computed shortcut 之前，stale 數字無法重新捏造。失敗變 loud（null→`—`/caught crash）不是 silent lie。
3. **PART B — 整合層**（`holdingDisplayMetrics.js`）：`getHoldingDisplayMetric`（integrity-first resolver）· `aggregateHoldingMetrics`（缺價排除出 priced 總額 + 計數，never NaN，retPct 無 cost basis 回 null）· `isMissingPriceLike`（結構性，用 toNullableNumber 拒 boolean）· `formatPortfolioReturnPct`（all-missing → `—`）· `MISSING_PRICE_PROMPT_NOTE`。
4. **root #2 — raw-read consumer**（getter 關不到 `.value/.price`+`||0`）：逐面遷 honest-null（research JSON、晨報昨收、api/research prompt、weekly PDF narrative+KPI columns、concentration AI+calc、annualized return）。
5. **enforcement gate**：`eslint-rules/no-raw-holding-metric-reads`（禁 getter call + raw `.pnl/.pct/.marketValue` read + destructure），staged `error` scope（先 usePortfolioDerivedData + routeRuntime read-eliminated path，逐批擴張）。config-gate test 證 severity-2。

## 鐵律（改任何讀持股 metric 的 consumer 前）
- 缺價 = **unknown 非 0**。UI 顯示 `—`、AI prompt 顯示「此持股無收盤價·損益無法計算」、聚合**排除**並揭露「N 檔未計價」。
- 永不 `getHolding*() || 0` / `Number(holding.value) || 0` 把 null 吃成 0。
- 加新讀 metric 的面，過 `getHoldingDisplayMetric` / `aggregateHoldingMetrics`，別碰 getter / raw `.pnl`。

## 教訓（為何 6 輪不是 2 輪 · 結構性預防）
- **cross-cutting bug 先修單一 producer/chokepoint，再碰 consumer**。這次先做 resolver-per-consumer（逐面）= 打地鼠，三方逐輪挖到新漏。改 getter 契約（chokepoint）一次關掉大部分。
- **gate-first**：修 value-integrity boundary，先寫 enforcement rule 跑 inventory 列舉全部站，修 chokepoint，gate 機械追剩下。
- 不准 LOCK「不在 root 修」的決議，除非先壓測「per-consumer 替代真能關全部站」。
  （詳見 docs/decisions/2026-06-14-debug-protocol.md 的 chokepoint-first 補充。）

## 殘餘（staged X4 · gate-backed 分批）
- rule scope 擴 `src/components/**` + 剩 lib → 機械 flag 91 站 / 26 檔的 getter/`.pnl` read，逐批遷移/grandfather（guarded-safe 站給 reason）。
- A1 OverviewPanel `總資產` / A3 HoldingsSummary `總市值` / A5 AggregateOnlyPanel `組合市值`：`.value`-aggregate 顯示，rule 抓不到（`.value` 太泛）→ 需 targeted all-missing 顯示 pass。
- F12-F22 concentration/allocation weighting（無 user/AI-visible 數字）。
- A4 年化報酬已在 #612 修（producer-level，排除缺價）。

見 [[project_c1_missing_price_consumer_honesty]] · 全程 6-cycle trio review 紀錄 `.tmp/rootcause/review-root-pr.md`。
