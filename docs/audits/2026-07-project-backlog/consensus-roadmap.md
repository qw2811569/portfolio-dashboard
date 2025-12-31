# 共識 Roadmap · 185 待處理 findings 修復方式與順序（三方交叉詰問）

> 基準 origin/main=b6ae37da8 · 2026-07-18 · Deep Multi-LLM Consensus Protocol
> Round 1 各自提案 → Round 2 交叉詰問 → Claude 合成 → 三方簽字

## Round 1 · Codex · 2026-07-18 23:55 CST

### 結論先行

- 我把 185 項重排成 **14 個 batch**，並以「原分族字母 + finding 編號」作唯一 ID，例如 `P1-#10` 是 z-score IDOR、`A-#10` 是 brain global read；原 brief 的裸 `#10/#14/#16/#18` 會撞號，若不加 namespace，PR、測試與 close ledger 會關錯 finding（`.tmp/bug-reverify/worklist-full.md:5-29`）。機械校驗結果是 `185 actual / 185 planned / 185 unique / 0 missing / 0 duplicate`。
- **IDOR batch 是依賴圖的 Gate 0，但不是現在第一個 PR。** 現有 identity 只有 `me→xiaokui` 與 `demoinsider→demoinsider-chairwoman` policy（`api/_lib/portfolio-policy.js:3-16`），bootstrap 只把代理登入者簽成一個 owner（`api/session/bootstrap.js:136-149`），而 dynamic `p-*` 沒有 server ownership registry。直接在 MDD/z-score/trade-audit 加 `requirePortfolio`，會和 tracked-stocks 一樣把示範乙路徑打成 404/403（`api/tracked-stocks.js:66-120`；`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:14-31`）。
- **第一個可合併 PR：Batch 7a（P1 財務輸入正規化）**。先修 `P1-#18` 的 Q3 9M EPS decumulate（`src/lib/finmindPeriodUtils.js:123`）與 `P1-#16` 的除權息復權起算（`scripts/lib/podcast-return-reconciliation.mjs:47`），因為兩者現在直接製造約 3 倍 EPS/PER 與假報酬，而且同一 adjusted-return 契約會解鎖 benchmark/podcast 後續（`api/_lib/benchmark-snapshots.js:20`、`scripts/lib/podcast-scoring.mjs:309`、`scripts/podcast-momentum-backtest.mjs:167`）。它不依賴 identity，不會擋後面；反而替 Batch 7b/7c 提供 canonical producer。

### 我沒有重造、應直接沿用的 canonical 元件

- Portfolio auth 已有 `requirePortfolio` 與 signed claim 驗證（`api/_lib/require-portfolio.js:17-54`、`api/_lib/portfolio-policy.js:152-178`）；缺的是「owner + dynamic client id → canonical storage namespace」resolver，不是再寫一份 endpoint-local allowlist。
- 缺價 consumer 已有 `isMissingPriceLike` / `getHoldingDisplayMetric`（`src/lib/holdingDisplayMetrics.js:43-61,116-148`），snapshot 已有 `isFullyPricedSnapshot`（`api/_lib/snapshotPricingQuality.js:25-30`）；剩下是 producer/consumer sweep，不該再發明第三個 `price === 0` 判斷。
- Freshness 已有 `readLatestAvailableSnapshot`（`api/_lib/snapshot-walkback.js:45-94`）、`normalizeReportDateKey`（`src/lib/reportUtils.js:24`）與 `<AsOfLabel>`；剩下是 strict date、typed error policy、adopter wiring（`docs/decisions/2026-06-14-post-close-data-freshness-contract.md:29-48`）。
- Cron lock 已有可重用 primitive 與 race tests（`tests/api/_lib/cron-lock.test.js:1`、`tests/api/_lib/cron-lock.race.test.js:1`）；問題是 collection crons 沒採用，不是缺鎖實作（`api/cron/collect-chips.js:329,635`）。
- UI 修復必守既有 fidelity locks：Chips（`docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md:44-74`）、Daily（`docs/design-handoff/2026-06-09設計交接檔/project/v2/DAILY-PAGE-DESIGN-LOCK.md:23-34`）、Holdings（`docs/design-handoff/2026-06-09設計交接檔/project/v2/HOLDINGS-PAGE-DESIGN-LOCK.md:14-45`），不能為修 truth bug 又漂掉視覺契約。

### 依賴圖

```text
Gate 0: B1 canonical portfolio identity（需 owner/multi-persona 決策）
   ├──> B11 trade-audit API scope
   └──> B13 non-primary chips focus / tracked namespace

B5 strict date + walk-back + asOf
   ├──> B10 Daily/research honesty
   ├──> B12 Events/news/watchlist
   └──> B13 Chips producer/cache/consumer

B6 missing-price aggregate contract ──> B10 Daily aggregate/render
B7 financial semantics ──> B8 adapter producer contract
B9 trade draft/apply contract ──> B11 audit/log render

B2/B3/B4 are independent safety lanes; B14 waits until live/dead runtime authority is decided.
```

## Fix batches

### Batch 1 · Canonical portfolio identity + IDOR 原子收口（Gate 0）

- **Findings（9）**：`P1-#9 P1-#10 P1-#14`；`A-#10 A-#12 A-#18 A-#148 A-#194`；`D-#123`（`.tmp/bug-reverify/worklist-full.md:7-9,20-37,102-103`）。
- **根修 approach**：建立唯一 `resolvePortfolioIdentity(req,{clientPortfolioId,policyId}) → {ownerId,canonicalPortfolioId,storageKey,complianceMode}`；`storageKey` 必由已驗 claim owner + stable portfolio UUID/policy 衍生，禁止 body/query raw id 直接當全域 key。多-persona auth、既有 dynamic namespace 遷移、front-end 傳 canonical identity、所有 read/write 在 I/O 前 authorize，要在 **一個原子 PR** 內完成（`api/_lib/require-portfolio.js:17-54`、`api/portfolio-mdd.js:19-25`、`api/portfolio-benchmark-zscore.js:68-80`、`api/trade-audit.js:16-31`）。
- **Touched files**：`api/_lib/portfolio-policy.js:3-16`、`api/_lib/require-portfolio.js:17-54`、`api/session/bootstrap.js:136-149`、`api/portfolio-mdd.js:19-25`、`api/portfolio-benchmark-zscore.js:68-80`、`api/trade-audit.js:16-31`、`api/_lib/trade-audit.js:148-179`、`api/brain.js:380-468`、`api/silent-drop-mute.js:62`、`api/_lib/finmind-snapshot-fallback.js:105`、`api/report.js:313-337`；遷移必同時處理 `api/tracked-stocks.js:66-120`，但不重做已 ship 的 DF-C counter（`api/tracked-stocks.js:15-59`）。
- **具體 blocker/breakage**：`xiaokui + clientPortfolioId=p-mabc + policyId=demoinsider` 若只加 `requirePortfolio(p-mabc)` → 404；若改查 `demoinsider` → owner 是 `demoinsider-chairwoman`，claim 是 `xiaokui` → 403；若再 fallback `{owner:rawPid}` → IDOR 原封不動（`api/_lib/portfolio-policy.js:10-14`、`api/_lib/require-portfolio.js:27-51`、`api/tracked-stocks.js:70-82`）。既有 111 個 `tracked-stocks/p-*` 無法靠 id 猜 owner，遷移需 client 重新註冊或一次性 owner mapping，不能自動臆測（`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:23-31`）。
- **Verification**：unit/integration 必斷 exact 結果：owner request=200 且只讀 canonical key；另一 principal 對同 raw id=403 且 store read 次數為 0；缺 id=400；未知 id=404；trade-audit 空 id=400（不是全 persona rows）；遷移後 unknown `p-*` 不出現在 reader。沿用 `tests/api/portfolio-auth-contract.test.js:50-158`、`tests/api/portfolio-benchmark-zscore.test.js:1`、`tests/api/trade-audit.test.js:1`，補 multi-persona fixture。**要 VM dogfood**：兩個真 claim 各自寫/讀 MDD、z-score、trade log、示範乙 tracked-stocks；單靠 mock 不足。
- **PR / 成本 / 依賴**：1 個 atomic PR；**L3**；依賴 owner 對多-persona auth 的既有 trigger/拍板，未觸發前不開 PR。B11 的 API scope與 B13 的 non-primary focus 等它。

### Batch 2 · Server trust-boundary hardening（auth / diagnostics / path / telemetry）

- **Findings（8）**：`A-#14 A-#15 A-#19 B-#20`；`Z-#11 Z-#16 Z-#17 Z-#183`（`.tmp/bug-reverify/worklist-full.md:24-31,39-40,231-238,341-342`）。
- **根修 approach**：把 secret compare、test bypass、operator-only diagnostics、path containment、telemetry tenancy 做成共享 trust-boundary primitive：production 不認 `process.env.VITEST`、secret 用 length-check + `timingSafeEqual`、path 用 `path.relative`/allowlist、diagnostic GET 用 operator claim、telemetry POST 做 schema/rate/tenant scope（`api/_lib/auth-middleware.js:50-91`、`api/debug-bridge-auth.js:13`、`api/telemetry.js:304-325`）。
- **Touched files**：`api/_lib/auth-middleware.js:50-91`、`api/debug-bridge-auth.js:13`、`api/daily-snapshot-status.js:36`、`scripts/redact-secrets-stream.sh:25`、`api/knowledge.js:118`、`api/telemetry.js:304-325`、`api/gemini-research.js:22`。
- **具體 failure**：VM 誤帶 `VITEST=1` 時，無 cookie/token request 會在 token 驗證前直接授權（`api/_lib/auth-middleware.js:91`）；`category=../../api/pwn` 會把 knowledge write 指向 allowlisted directory 外（`api/knowledge.js:118`）；`gemini-research-evil/file` 因 prefix 相同可通過裸 `startsWith`（`api/gemini-research.js:22`）。
- **Verification**：`NODE_ENV=production,VITEST=1` + 無 claim 必為 401；正確 internal token=200、同長錯 token=401；`../`、absolute、same-prefix sibling 都=400/403 且目標檔不存在；principal A 的 telemetry GET 不含 principal B stack/context。沿用 `tests/api/auth-middleware.test.js:1`、`tests/api/telemetry-auth.test.js:1`，斷 response/status/body，不以 `toHaveBeenCalled` 代替。無需真裝置；diag/operator role 要做一輪 VM curl，輸出不得含 secret。
- **PR / 成本 / 依賴**：2 PR（2a auth/diagnostics/redaction；2b path/telemetry）；**L2**；無 Batch 1 依賴，operator health 不應硬套 portfolio owner（`api/daily-snapshot-status.js:36`）。

### Batch 3 · Cron / deploy control plane：fail-closed auth、shared lock、可恢復 outcome

- **Findings（10）**：`B-#97 C-#7 D-#136 D-#137 D-#138 E-#140 F-#87 F-#132 F-#133 Z-#13`（`.tmp/bug-reverify/worklist-full.md:42-43,48-49,106-111,117-118,146-169,232-233`）。
- **根修 approach**：所有 cron 共用 `requireCronAuth`（secret 未配置=503，不是放行）+ cross-process `withCronLock` + structured per-item outcome；deploy 用明確 state machine 保存 pre-deploy commit/stash ref，失敗時只在可安全 fast-restore 時自動還原，否則回報可執行 recovery ref，不能靜默留 stash（`api/cron/collect-daily-events.js:123-125`、`api/cron/collect-chips.js:170,329,635`、`scripts/vm-deploy-webhook.mjs:409-429`）。
- **Touched files**：`api/cron/snapshot-portfolios.js:550-553`、`api/cron/collect-daily-events.js:123-125`、`api/cron/collect-chips.js:39,170,329,635`、`api/cron/collect-target-prices.js:296-342`、`api/cron/finmind-health.js:60-62`、`deploy/systemd/jcv-warm-finmind-dataset@.service:25`、`scripts/lib/podcast-cron-history.mjs:56`、`scripts/vm-deploy-webhook.mjs:236-265,409-429`。
- **具體 failure**：`CRON_SECRET=''` + public POST 現在可啟動昂貴 snapshot/chips job（`api/cron/snapshot-portfolios.js:550-553`、`api/cron/collect-chips.js:170`）；兩個 timer overlap 可同時寫同 key、較慢舊結果覆蓋新結果（`api/cron/collect-chips.js:329,635`）；同日 3 次 retry 被當 3 個連續壞日，過早升 L3（`scripts/lib/podcast-cron-history.mjs:56`）。
- **Verification**：unset secret=503、wrong=401、right=200；兩個 concurrent run 只有一個取得 lock，另一個回明確 `locked` 且不寫 snapshot；單股失敗回 `{status:'partial',failed:1,succeeded:N}`，不把已成功資料標成全局失敗；同日 3 retries + 次日 1 failure 的 consecutive day count=2；`systemd-analyze verify` 需看到 StartLimit 在 `[Unit]`。**必須 VM 驗證** timer、PM2 webhook、失敗後 worktree/stash 恢復。
- **PR / 成本 / 依賴**：2 PR（cron auth/lock/outcome；deploy/systemd/history）；**L3**；無前置。
- **重要 disposition**：`C-#7` **不改 code、應 close 為漏抓誤報**。既有 decision 明定 report >168h stale、missing first-run、parse error 都不永久擋 deploy（`docs/decisions/2026-05-14-webhook-blocks-deploy-gate.md:8-16`）；改成 fail-closed 的 input 是「fresh VM 沒 latest.json」→ 所有 deploy 被擋，連修 deep-scan 的 PR 也進不去。真正要修的是 fresh `blocksDeploy=true` 的 gate 與 recovery，不是推翻 stale/missing policy（`scripts/vm-deploy-webhook.mjs:236-265`）。

### Batch 4 · Persistent-state transaction + storage authority

- **Findings（12）**：`P1-#5 A-#8 D-#45 F-#176 F-#219`；`Z-#168 Z-#169 Z-#173 Z-#174 Z-#178 Z-#185 Z-#218`（`.tmp/bug-reverify/worklist-full.md:6,18-19,91-92,163-164,315-340`）。
- **根修 approach**：定義一個 versioned state transaction：read 回 server generation/version，write 帶 expected version + mutation id；merge 不信任 client wall-clock；empty/seed overwrite 走同一 guard；cloud commit 成功後才 mutate local UI；list 排除 temp/sidecar；backup/import 對 plain/encrypted key 做 canonical round-trip（`src/lib/holdings.js:285`、`api/brain.js:380-426`、`src/hooks/useResearchWorkflow.js:402-405`、`src/lib/portfolioUtils.js:262`）。
- **Touched files**：`src/lib/holdings.js:285`、`api/brain.js:380-426`、`src/lib/dailyReportHelpers.js:221-233`、`api/_lib/hybrid-store.js:1567`、`src/hooks/useLocalBackupWorkflow.js:227`、`api/_lib/chips-snapshot-store.js:66`及同 policy stores、`api/_lib/local-json-store.js:259,439`、`api/_lib/brain-store.js:157-184`、`src/hooks/useResearchWorkflow.js:402-405`、`src/lib/portfolioUtils.js:262`、`api/brain.js:385`。
- **具體 failure**：Mac 時鐘快 10 分鐘時，naive `updatedAt` LWW 會讓舊 local 永遠壓過新 cloud；remote `list()` 合法回 `[]` 時 fallback local 會復活已刪資料（`api/_lib/hybrid-store.js:1567`）；import 新 plaintext note 但舊 `.encrypted` 未刪，encrypted-first read 仍顯示舊 note（`src/hooks/useLocalBackupWorkflow.js:227`）；cloud save 500 後 local brain 已改，UI卻報失敗（`src/hooks/useResearchWorkflow.js:402-405`）。
- **Verification**：version 7 write 後 version 6 write=409 且 payload仍是 v7；remote authoritative empty list 必回 `[]`；`foo.json.tmp` 永不出現在 list key；cloud failure 後 local brain deep-equal before；全 portfolio encrypted notes export→clear→import 後逐 byte/semantic equal；garbage analysis 缺 id/date=400 且 index 無新 key。需 GCS/local adapter integration；backup 要真瀏覽器 dogfood兩個 portfolio。
- **PR / 成本 / 依賴**：3 PR（version/authority；brain/state atomicity；backup/encryption）；**L3**；無前置，但 Batch 1 namespace migration之後必重跑同一 CAS/backup suite。

### Batch 5 · Strict date + typed walk-back + asOf/retry contract

- **Findings（12）**：`B-#175 C-#52 C-#57 D-#160`；`F-#95 F-#156 F-#167 F-#224`；`Z-#98 Z-#162 Z-#163 Z-#225`（`.tmp/bug-reverify/worklist-full.md:45,57-59,113-114,154-173,277-278,309-310,363-364`）。
- **根修 approach**：一個 strict ISO parser（parse 後 year/month/day round-trip）、一個 typed walk-back policy（not-found/blocked day 可繼續；remote transient 只能切明示 alternate authority並標 degraded，不能吞掉）、一個 newest-N range enumerator、一個 `resolvedTradingDay/isFallback/perMetricAsOf` response；ritual/heal key 只在成功後 commit（`api/_lib/snapshot-walkback.js:9-16,45-94`、`docs/decisions/2026-06-14-post-close-data-freshness-contract.md:13-25`）。
- **Touched files**：`api/_lib/snapshot-walkback.js:9-94`、`src/components/overview/DashboardPanel.jsx:1069,1192`、`src/lib/overviewCompare.js:117-138`、`src/lib/dataAdapters/finmindTargetsMapper.js:53-56`、`api/morning-note.js:67,141`、`api/_lib/twse-market-data.js:457`、`api/close-price.js:51,100`、`src/hooks/usePostCloseSilentSync.js:28`、`src/hooks/useMorningNoteRuntime.js:97-114`、`src/lib/dataAdapters/twseOfficialUtils.js:324`、`src/lib/dataAdapters/twseShareholdingAdapter.js:257`、`src/hooks/usePostCloseSelfHealSync.js:18`。
- **具體 failure**：`2026-02-31` 現在被 `Date.UTC` 正規化成 2026-03-03，可能讀/標錯日（`api/_lib/snapshot-walkback.js:9-16`）；週六 exact BWIBBU 回空就錯誤降級 FinMind（`api/_lib/twse-market-data.js:457`）；GCS 一次 ECONNRESET 直接 500 而本地有 last-good close（`api/close-price.js:100`）；heal 在 await 前設 key，第一次 503 後當日永不重試（`src/hooks/usePostCloseSelfHealSync.js:18`）。
- **Verification**：`2026-02-29/2026-13-01` 必 reject；`2026-07-18(Sat)` resolve `2026-07-17(Fri)` 且 `isFallback=true`；holiday exact query接受 walk-back row且 asOf 為 row date；remote transient + valid local 回 200/degraded/last-good，remote+local 都失敗回明確錯誤；第一次 sync reject 後 key 不存在、第二次成功才寫。沿用 `tests/api/_lib/snapshot-walkback.test.js:11-98`、`tests/api/close-price.test.js:87-126`。**要週末/假日真畫面 dogfood**，每列顯示完整西元日與 asOf。
- **PR / 成本 / 依賴**：2 PR（strict primitives；adopter/retry sweep）；**L3**；B10/B12/B13 必等 primitives。

### Batch 6 · Missing-price tri-state aggregate + holdings honesty sweep

- **Findings（12）**：`C-#23 C-#25 C-#37 C-#40 C-#60 C-#62 C-#63 C-#201 C-#203`；`Z-#22 Z-#192 Z-#249`（`.tmp/bug-reverify/worklist-full.md:50-56,60-69,82-83,239-240,345-346,393-394`）。
- **根修 approach**：所有 consumer 只吃 canonical tri-state `{status:'complete'|'partial'|'missing', value:null|number, pricedCount, missingCount}`；holding 先走 `isMissingPriceLike/getHoldingDisplayMetric`，snapshot 才走 `isFullyPricedSnapshot`。partial 可以顯示「已定價子集 + 缺 N 檔」，all-missing 必為 null/`—`，不能 `||0`；無 history 不造 sin path（`src/lib/holdingDisplayMetrics.js:54-61,124-148`、`api/_lib/snapshotPricingQuality.js:25-30`）。
- **Touched files**：`src/components/holdings/HoldingDetailPane.jsx:1829,1881`、`src/components/holdings/HoldingsGlanceViews.jsx:56-64,279-329`、`api/cron/generate-daily-analysis.js:2435,2475`、`src/lib/dailyReportHelpers.js:157-159`、`src/lib/concentrationMetrics.js:72-86`、`src/hooks/usePortfolioDerivedData.js:1361,1456,1498`、`src/lib/dailyPrintPayload.js:720`、`src/components/holdings/HoldingSparkline.jsx:59-62`、`src/lib/market.js:42-51`、`src/index.css:995-1017`。
- **具體 failure**：持股 `{qty:1000,cost:100,price:null}` 若 raw getter fallback，會重建成 `-100000/-100%`；aggregate 若 `Number(null)||0` 又變成「追蹤 1 檔、今日 0 元」，兩種都是假數字（`src/lib/holdingDisplayMetrics.js:5-15`、`api/cron/generate-daily-analysis.js:2475`）。375px agate `min-width:390px` 會讓風險/合計欄滑出 viewport（`src/index.css:995-1017`）。
- **Verification**：all-unpriced two holdings → `value/pnl/retPct=null`、label=`—`、missingCount=2；1 priced + 1 missing → sum只含 priced且明示 `1/2 priced`；legit 0 price-change仍顯示 0，`'--'` change顯示 `—`；sparkline history=[] 不含任何 `<path>` data；industry narrative不得出現「2檔合計 X」而要「已定價1/2檔」。沿用 `tests/lib/sweep41-unpriced-aggregate-honesty.test.js:1-143`、`tests/components/HoldingsGlanceViews.spectrum-missing.test.jsx:1`。**要 320/375px 真畫面**。
- **PR / 成本 / 依賴**：2 PR（aggregate producer/predicate；UI/export consumers）；**L3**；B10 aggregate 等它。

### Batch 7 · Adjusted-return + 財務口徑 normalization（第一個可合併 batch）

- **Findings（17）**：`P1-#16 P1-#18 B-#149 C-#59`；`D-#56 D-#61 D-#153 D-#181`；`E-#134 E-#139 E-#141`；`G-#55 G-#64`；`Z-#28 Z-#82 Z-#83 Z-#154`（`.tmp/bug-reverify/worklist-full.md:10-11,44,60-61,93-101,115-120,199-202,241-246,286-287`）。
- **根修 approach**：建立有 provenance 的 financial-series contract：price point 明示 `basis:'raw'|'adjusted'|'total-return'`，報酬比較只能同 basis；季度 flow 先 decumulate；金額先 unit normalize；不同大戶/法人 definition 不跨日相減；portfolio annualized return 只有 trade cash-flow 完整時算 XIRR，否則 N/A，不再用 oldest lot 對整本 CAGR（`scripts/lib/podcast-return-reconciliation.mjs:47`、`src/lib/finmindPeriodUtils.js:123`、`src/lib/portfolioMetrics.js:89-123`）。
- **Touched files**：`scripts/lib/podcast-return-reconciliation.mjs:47`、`src/lib/finmindPeriodUtils.js:123`、`api/_lib/benchmark-snapshots.js:20`、`src/lib/anxietyMetrics.js:434-471,599-621`、`src/lib/portfolioMetrics.js:89-123`、`src/lib/dataAdapters/finmindFundamentalsMapper.js:106,310`、`src/lib/stockSignalsBatch.js:241`、`scripts/lib/podcast-scoring.mjs:309`、`scripts/podcast-walk-forward-smoke.mjs:54,170-171`、`scripts/podcast-momentum-backtest.mjs:167`、`src/components/overview/KpiCards.jsx:27-47,333`、`src/components/overview/OverviewPanel.jsx:113,133-134`、`src/hooks/useHolding52wRange.js:79-92`、`src/lib/seasonalityMetrics.js:99-131`、`api/mops-revenue.js:374`。
- **具體 failure**：Q1/Q2/Q3 累計 EPS `2/5/9` 若把 Q3=9，推 annual EPS≈12；正確單季 Q3=4，後續 PER 可能被壓到約 1/3（`src/lib/finmindPeriodUtils.js:123`）。0050 除息 raw close -2% 會被 z-score 當 benchmark crash（`api/_lib/benchmark-snapshots.js:20`）。一檔持 3 年、一檔昨天買，整本用 oldest date annualize會把新資金當持有 3 年（`src/lib/portfolioMetrics.js:110-122`）。
- **Verification**：cumulative EPS `[2,5,9,12]` → quarters `[2,3,4,3]`；除息前100、息2、除息後98的 total return=0%，raw=-2%；XIRR fixture用已知 cash flows斷到容差；不同 holder-definition輸入回 `status:'incomparable'`，不是 delta；5個月份 best/worst 不重疊；MOPS `123 仟元`=123000元；close-only 52w label必為「52週收盤區間」。Podcast smoke要以 tracked universe且 <6 檔時集合不 overlap。需要真資料 replay，不必真裝置。
- **PR / 成本 / 依賴**：3 PR（**7a P1 EPS + adjusted-return provider，第一個 PR**；7b benchmark/podcast/XIRR；7c labels/seasonality/overview）；**L3**；B8 可在 schema 定稿後採用。

### Batch 8 · External adapter range / nullable / provenance contract

- **Findings（11）**：`C-#145 C-#195`；`D-#144 D-#158 D-#165`；`Z-#147 Z-#155 Z-#157 Z-#161 Z-#164 Z-#200`（`.tmp/bug-reverify/worklist-full.md:76-79,112-113,279-308,347-348`）。
- **根修 approach**：所有 adapter 回 typed result `{rows,asOf,source,isPartial,missingFields,errors}`；nullable level 不得 `null→0`；range 用 bounded concurrency + `allSettled` 保留成功日、date dedupe、newest-N window；fallback reason 以有邊界/有優先序的分類器產生（`src/lib/dataAdapters/twseShareholdingAdapter.js:31,189,232-257`、`src/lib/dataAdapters/sourceAdapter.js:132`）。
- **Touched files**：`src/lib/dataAdapters/twseShareholdingAdapter.js:31,189,232-257`、`api/finmind.js:318`、`src/lib/dataAdapters/finmindRevenueAdapter.js:55`、`src/lib/dataAdapters/finmindValuationAdapter.js:326`、`src/lib/dataAdapters/twseInstitutionalAdapter.js:329-350`、`src/lib/dataAdapters/sourceAdapter.js:132`、`src/lib/dataAdapters/twseRiskAdapter.js:116`、`api/twse-institutional.js:120-128`。
- **具體 failure**：92-day sequential range第 47 日 503會丟掉前46日成功資料（`src/lib/dataAdapters/twseShareholdingAdapter.js:232-244`）；`'--' foreignShares` 被轉 0，等於宣稱外資持股清零（`src/lib/dataAdapters/twseShareholdingAdapter.js:31`）；in-range echoed latest row沒 dedupe會在5日合計算兩次（`src/lib/dataAdapters/twseInstitutionalAdapter.js:329-343`）。
- **Verification**：92-day中1日reject → 91日 rows + `isPartial=true` + exact error date；duplicate date只留按 source priority/newer row；`null/'--'/'-'`保持 null，字串 `'0'`才是0；long range最後一筆一定是 endDate；parse error文字含`500`不得分類成 http-5xx；過期注意股 `isActive=false`。沿用 `tests/lib/dataAdapters/twseShareholdingAdapter.test.js:1`、`twseInstitutionalAdapter-fanout.test.js:1`、`sourceAdapter.test.js:1`。不需真裝置，需官方 fixture/replay。
- **PR / 成本 / 依賴**：2 PR（range/concurrency/dedup；nullability/provenance/cache）；**L3**；依賴 B5 date helper、B7 financial schema。

### Batch 9 · TradeDraft parser → chronological preview → explicit apply/audit outcome

- **Findings（14）**：`C-#114 D-#105 F-#101`；`Z-#100 Z-#102 Z-#103 Z-#104 Z-#106 Z-#107 Z-#109 Z-#110 Z-#111 Z-#112 Z-#113`（`.tmp/bug-reverify/worklist-full.md:70-71,96-97,158-159,263-278`）。
- **根修 approach**：CSV/OCR/manual 全部先 normalize 成帶 `sourceRowId/sourceIndex/date/action/qtyUnit` 的 `TradeDraft`；Unicode數字/逗號先正規化、header 用精確優先表、signed qty 決定 action、CSV quote state 嚴格；preview/apply 按日期+source order穩定排序。套用維持交易原子性，無聲 partial apply 禁止；每列錯誤回可選取清單，使用者明確排除後才重送（`src/lib/tradeCsvParser.js:74,161,242-279`、`src/lib/tradeApply.js:70-106,233-279`）。
- **Touched files**：`src/lib/tradeCsvParser.js:74,161,242-282`、`src/lib/tradeParser.js:16,79-91`、`src/lib/tradeApply.js:70-115,233-300`、`api/parse.js:181-200`、`src/components/trade/TradePanel.jsx:788`、`src/components/trade/TradeWizardStep3Preview.jsx:131-143`。
- **具體 failure**：raw陣列 `[sell 7/18,buy 7/17]` 現在先賣而 false overshoot（`src/lib/tradeApply.js:79-103`）；cell `備註"錯字,後欄` 會吞後續逗號/換行（`src/lib/tradeCsvParser.js:161`）；`-1000` sell 被 qty<=0 gate丟掉（`src/lib/tradeCsvParser.js:279`）。
- **Verification**：buy 7/17 + sell 7/18無論輸入順序都得到同 holdings/cost；`1，２３４`正規化=1234；「剩餘股數,成交股數」qty取成交欄；lone quote只讓該row structured error、不吞下一row；negative sell保留 action/abs qty；hold-only image回 `{kind:'holdings-only',applied:false}` 明確訊息；audit POST失敗回 `{applied:true,auditSaved:false,retryable:true}`，不是假裝全成功。沿用 `tests/lib/tradeParser.test.js:1`、`tests/lib/tradeApply.test.js:130-160`。**要用真券商CSV/OCR與手機 trade wizard dogfood**。
- **PR / 成本 / 依賴**：2 PR（parser/draft；apply/UI/audit outcome）；**L3**；B11 consumer等 schema，API owner scope另等B1。
- **Brief challenge**：`F-#101` 不可解成「自動套用其餘有效列」。input含1筆 stale sell + 9筆 buy若偷偷部分成功，使用者重送整批會把9筆 buy重複套用；正確是整批無副作用 + 明確 per-row error，或使用者明確確認 filtered batch（`src/lib/tradeApply.js:251-277`）。

### Batch 10 · Daily/research producer→prompt→READY/SSE honesty

- **Findings（10）**：`C-#36 C-#182`；`F-#38 F-#39 F-#41 F-#43 F-#44 F-#212`；`Z-#179 Z-#186`（`.tmp/bug-reverify/worklist-full.md:52-53,80-81,126-143,331-344`）。
- **根修 approach**：accuracy、freshness、visibility都用不可由「dismiss UI」改寫的 domain state；日期先 `normalizeReportDateKey`；summary/prompt 用 nullable formatter，不猜 prediction；injection guard只掃 untrusted slices且隔離引用，不掃已組裝 system prompt；SSE headers送出後錯誤只能送 typed `event:error`，不能再 `res.status().json()`（`src/components/reports/DailyReadyState.jsx:558,686-689`、`api/research.js:896-903,1157-1185`）。
- **Touched files**：`src/components/reports/DailyReadyState.jsx:558,686-689`、`src/hooks/useDailyAnalysisWorkflow.js:703,751`、`src/lib/dailyReportDiff.js:96,102`、`src/lib/dailyReportVisibility.js:131-146`、`src/lib/dailyReportComposer.js:246`、`api/research.js:870-903,1157-1185`、`api/analyze.js:44-47`。
- **具體 failure**：accuracy fail被 dismiss後 prop變null，READY badge從 fail變綠✓（`src/components/reports/DailyReadyState.jsx:686-689`）；history `prediction=null,pnl=null` 會變成「跌 / null」送進校準（`api/research.js:896-903`）；SSE已flush後零結果呼叫422 JSON，產生 headers-sent exception（`api/research.js:883-888,1185`）。
- **Verification**：dismiss只隱藏modal，badge仍`failed`且無✓；`2026/07/18`與`marketDate=2026-07-18`能配同日；notes內masked股票完全消失；同日t0/t1 hit-rate只算1次；prediction missing輸出「方向未知」、P&L missing不含字面`null/undefined`；TWSE timeout在固定deadline回可恢復狀態；SSE零結果收到一個`event:error`且server無headers-sent。Prompt變更加 eval case並跑 `node scripts/eval_brain.mjs`；**要真收盤分析畫面 dogfood**。
- **PR / 成本 / 依賴**：2 PR（Daily state/date/visibility；research prompt/SSE/timeout）；**L3**；依賴B5/B6。

### Batch 11 · Trade-audit schema / cursor + LogPanel truthful projection

- **Findings（9）**：`C-#119 F-#116`；`G-#118 G-#120 G-#122 G-#124 G-#125 G-#126`；`Z-#121`（`.tmp/bug-reverify/worklist-full.md:72-73,160-161,203-215,275-276`）。
- **根修 approach**：audit entry是 tagged union，不含 `appendedTradeLogEntries` 就顯示 audit event而非合成 trade；GET回 server-side summary + cursor，UI selection只從 visible filtered list取；sync status由 request state衍生；新trade的 audit version/key進effect dependency（`src/components/log/LogPanel.jsx:197-275,515-631`）。
- **Touched files**：`src/components/log/LogPanel.jsx:8-9,101-102,197-275,515-631`、`src/index.css:6610-6611`；API scope/empty id在B1的 `api/trade-audit.js:16-31`、`api/_lib/trade-audit.js:148-179`。
- **具體 failure**：audit只有before/after、沒有appended entries時，UI造出 `BUY / Trade Audit / 0×$0`（`src/components/log/LogPanel.jsx:262-275`）；搜尋後selected id不在visible rows，detail仍顯示被濾掉交易（`src/components/log/LogPanel.jsx:586-597`）；80筆上限直接算「今年總筆數」會低報重度交易者（`src/components/log/LogPanel.jsx:8-9,615`）。
- **Verification**：audit-only entry顯示「稽核事件」且沒有BUY/0×$0；missing qty/price顯示`—`；filter排除selected後detail=null/選首個visible；server summary 200 rows時 yearTotal=200，即使首頁80；audit fetch reject時不得出現`✓ 即時`；375px layout單欄。沿用 `tests/components/logPanel.test.jsx:1`、`tests/e2e/logPanel.spec.mjs:1`。**要 desktop + 375px dogfood**。
- **PR / 成本 / 依賴**：2 PR（API cursor/summary在B1之後；UI projection/layout可先做）；**L3**；依賴B1+B9。

### Batch 12 · Events / news / watchlist single time-and-identity pipeline

- **Findings（19）**：`D-#70 D-#94`；`F-#77 F-#78 F-#84 F-#92`；`G-#74 G-#80 G-#90`；`Z-#68 Z-#69 Z-#71 Z-#73 Z-#75 Z-#81 Z-#85 Z-#88 Z-#91 Z-#96`（`.tmp/bug-reverify/worklist-full.md:95-96,128-157,201-202,247-262`）。
- **根修 approach**：事件以 date-only Taipei arithmetic + trading-day observation window產生，同一 state machine同時驅動 countdown/review label/asOf；news producer/consumer共用 normalized link dedupe與 item type；watchlist共用 canonical `{code,entryPrice,currentPrice,asOf}` schema，edit做unique-key upsert（`api/event-calendar.js:1597-1655`、`src/hooks/useEventLifecycleSync.js:148-150`、`api/cron/collect-news.js:444-476`、`src/lib/morningNoteBuilder.js:130-141`）。
- **Touched files**：`api/cron/collect-news.js:444-476`、`src/lib/morningNoteBuilder.js:130-141`、`src/hooks/useRouteEventsPage.js:23-35`、`src/seedDataEvents.js:174-274`、`src/components/events/EventsPanel.jsx:29,100`、`src/hooks/useEventLifecycleSync.js:148-150`、`src/hooks/usePortfolioDerivedData.js:619-656`、`src/lib/eventsPanelHelpers.js:89-95`、`src/components/events/EventCard.jsx:213-231`、`src/components/events/EventCountdownBadge.jsx:46`、`src/components/news/NewsPanel.jsx:14`、`src/components/news/CanonicalNewsSurface.jsx:444-559`、`src/components/news/NewsTimelineControls.jsx:38`、`api/news-feed.js:113`、`api/event-calendar.js:1597-1655`、`src/lib/eventPredictionEngine.js:53-60`、`src/hooks/useWatchlistActions.js:31-41`。
- **具體 failure**：7/1中午拿midnight deadline和帶時間today比較，dividend event當天消失（`api/event-calendar.js:1655`）；Fri事件+週末兩天在Mon被算追蹤3日，拿不到3個交易日價格卻開始驗證（`src/hooks/useEventLifecycleSync.js:148-150`）；同篇新聞不同tracking query link在跨股merge重複（`api/cron/collect-news.js:444-476`）；watchlist改成已存在code產生兩列（`src/hooks/useWatchlistActions.js:31-41`）。
- **Verification**：2026-07-01 12:00 event仍存在；月末1/31→2月不跳月；Fri tracking 到 next Wed才滿3交易日；`correct=null`只能顯示待驗證，不得同時已驗證；同 normalized URL只1 card且合併stock codes；news count排除system reminder；`days=-1`=400；watchlist rename collision得到explicit merge/reject而非duplicate；no quote顯示manual/stale + asOf，不叫現價。沿用 `tests/api/event-calendar.test.js:1`、`tests/hooks/useEventLifecycleSync.test.jsx:1`、`tests/components/news/CanonicalNewsSurface.test.jsx:1`、`tests/hooks/useWatchlistActions.test.jsx:1`。**要 events/news/watchlist 真畫面與鍵盤 dogfood**。
- **PR / 成本 / 依賴**：3 PR（event calendar/state；news dedupe/a11y；watchlist schema）；**L3**；依賴B5。

### Batch 13 · Chips producer → snapshot → cache → portfolio consumer

- **Findings（18）**：`C-#206`；`D-#31 D-#172`；`F-#29 F-#32 F-#171 F-#207`；`G-#33 G-#196 G-#204 G-#215 G-#235`；`Z-#34 Z-#205 Z-#222 Z-#245 Z-#246 Z-#247`（`.tmp/bug-reverify/worklist-full.md:84-85,88-89,100-101,124-125,167-168,174-175,216-229,243-244,349-350,358-362,389-392`）。
- **根修 approach**：API回單一 provenance state `{status:'live'|'fallback'|'degraded'|'unavailable'|'demo',portfolioId,resolvedTradingDay,version,coverage}`；query key含 canonical portfolio/date/version，degraded採短TTL+focus refetch；baseline讀取回coverage/errors，retention不得短於baseline；live consumer只用live-derived sectorFlow/hero，production unavailable不吃具體 mock magnitude（`api/_lib/chips-snapshot-store.js:131`、`src/hooks/api/useChipsOverview.js:34-39`、`src/components/chips/ChipsPanel.jsx:127-155,293-301`）。
- **Touched files**：`src/components/chips/ChipsPanel.jsx:99-218,293-301`、`src/hooks/api/useChipsOverview.js:34-39`、`api/cron/collect-chips.js:39`、`api/_lib/chips-snapshot-store.js:131`、`src/components/AppPanels.jsx:224`、`api/_lib/chips/aggregate.js:185`、`src/components/chips/ChipHoldingRow.jsx:155`、`src/index.css:6687-6700,6820-6826,6970-6974`。
- **具體 failure**：切到non-primary portfolio仍 query `me`，會拿錯focus或被server scope拒絕（`src/components/AppPanels.jsx:224`、`src/components/chips/ChipsPanel.jsx:99-107`）；degraded 200被1h cache後即使cron修好仍看舊資料（`src/hooks/api/useChipsOverview.js:34-39`）；無sectorFlow仍畫硬編 magnitude/「持倉族群在流入側」（`src/components/chips/ChipsPanel.jsx:293-301`）；baseline要20日但prune只留10日（`api/cron/collect-chips.js:39`）。
- **Verification**：portfolio A/B query keys與response ids不同；non-primary未完成B1前顯示unavailable，不回退`me`；degraded staleTime≤1min且focus/reconnect重抓後version更新；0/0不渲染；`sectorFlow=[]` production DOM不含任何具體億數/4/4；20-day baseline若2日 transient error回18/20 + degraded，不默默當完整；375px每列仍有「推估」。沿用 `tests/api/chips-overview.test.js:840-1018`、`tests/components/chips/ChipsPanel.test.jsx:1`、`tests/e2e/chipsDegradedStorage.spec.mjs:1`。**要 desktop + 375px真畫面**。
- **PR / 成本 / 依賴**：2 PR（snapshot/cache/provenance；consumer/design/CSS）；**L3**；依賴B5；non-primary focus restoration等B1，安全的「不要回退me」可先做。
- **Design blocker**：現行 Chips lock明文允許無live sectorFlow時固定mock headline/`4/4`，但要求 `示意資料` marker（`CHIPS-PAGE-DESIGN-LOCK.md:60-72`）。因此 `G-#196/#204/#235` 不能只改 JSX：要先決定「production unavailable禁止mock」並同步更新 lock + fidelity test，或保留mock但補正確 marker。未拍板前不得讓 code 與 design test互相打架。

### Batch 14 · Live runtime authority / shell state / a11y，dead branch 用刪除或 close，不逐點 patch

- **Findings（24）**：`C-#67`；`D-#214 D-#231`；`F-#220 F-#233 F-#239`；`G-#236 G-#238`；`Z-#65 Z-#66 Z-#187 Z-#217 Z-#221 Z-#223 Z-#226 Z-#227 Z-#228 Z-#229 Z-#230 Z-#232 Z-#234 Z-#242 Z-#243 Z-#244`（`.tmp/bug-reverify/worklist-full.md:68-69,120-123,170-171,176-177,188-198,337-344,351-357,365-388`）。
- **根修 approach**：先做 runtime authority decision：`main.jsx→App.jsx` 是 live，route/query/input builders 若確定不再遷移就整族刪除；若要繼續遷移就給 owner/milestone/tests，禁止修一個 dead prop假裝解 bug。live shell則修 ErrorBoundary key、portfolio transient state reset、tracked-sync debounce identity、Header/CmdK/upstream live regions與tap/font minimum（`src/main.jsx:1`、`src/App.routes.jsx:5-31`、`src/components/AppPanels.jsx:303`、`src/hooks/useAppShellUiState.js:390`）。
- **Touched files**：`src/lib/portfolioMetrics.js:125-163`、`src/components/AppPanels.jsx:303`、`src/hooks/useContributionPoints.js:145`、`src/components/Header.jsx:154,223,458,613-621,924-1010`、`src/hooks/api/useAnalysis.js:63,111`、`src/components/common/UpstreamHealthBanner.jsx:1`、`src/hooks/useRouteDashboardPage.js:84-91`、`src/components/overview/index.js:1-7`、`src/lib/dataUtils.js:82`、`src/hooks/useAppShellUiState.js:390`、`src/hooks/useCmdK.js:38`、`src/App.routes.jsx:5-31`、`src/hooks/useAppRuntimeComposer.inputs.js:3,136`、`src/hooks/api/useResearch.js:46-108`、`src/hooks/useTrackedStocksSync.js:110`、`src/components/common/CmdKPalette.jsx:243-306`、`src/index.css:647,1138`。
- **具體 failure**：某panel throw後ErrorBoundary state留在外層，切tab仍看同一錯誤（`src/components/AppPanels.jsx:303`）；portfolio A的scan/news filter切到B仍保留，會誤以為B沒有資料（`src/hooks/useAppShellUiState.js:390`）；price merge在debounce期間rerender會abort tracked sync並重延遲（`src/hooks/useTrackedStocksSync.js:110`）；修dead `useDeleteAnalysis` invalidation不會影響任何live query，因7個hooks零consumer（`src/hooks/api/useAnalysis.js:111`、`src/hooks/api/useResearch.js:46-108`）。
- **Verification**：panel A crash→切panel B能正常render；portfolio switch後scan/news filters回default；相同stock signature的price-only rerender不abort sync；nav active有可驗的`aria-current/selected`，dynamic banner/save status由screen reader宣告一次；tap target≥44px、danger label≥12px。Route/dead code採 `git grep` call-site=0 + build/test pass，不為dead helper寫新行為測試。沿用 `tests/components/AppPanels.contexts.test.jsx:1`、`tests/components/Header.test.jsx:1`、`tests/components/accessibilitySmoke.test.jsx:1`、`tests/components/CmdKPalette.test.jsx:1`。**要鍵盤、VoiceOver、320/375px真裝置**。
- **PR / 成本 / 依賴**：3 PR（runtime authority decision+dead family deletion；live shell/state；a11y/CSS）；**L3**；最後做，避免各domain PR與大刪除衝突。

## 執行順序（severity × user impact × dependency × cost）

| 順序 | Batch | 理由 |
|---:|---|---|
| Gate 0 | **B1 identity/IDOR** | 拓樸上最前，B11 API與B13 non-primary scope都等它；但 decision trigger未到，不准用naive `requirePortfolio` 斷示範乙（`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:33-44`）。 |
| 1 | **B7 financial semantics** | `P1-#16/#18` 是當下直接對外假報酬/約3倍EPS，且7a能小PR先落地，成為benchmark/podcast共用producer（`src/lib/finmindPeriodUtils.js:123`、`scripts/lib/podcast-return-reconciliation.mjs:47`）。 |
| 2 | **B2 trust boundary** | 無persona依賴、成本低，能一次封住test bypass、path traversal、global telemetry/diagnostic洩漏（`api/_lib/auth-middleware.js:50-91`、`api/telemetry.js:304-325`）。 |
| 3 | **B4 persistence/storage** | `P1-#5` 會覆寫較新持股，另有empty overwrite與local/cloud divergence；資料遺失優先於UI（`src/lib/holdings.js:285`、`api/brain.js:380-426`）。 |
| 4 | **B3 cron/deploy** | public fail-open cron與overlap可放大成本/覆蓋資料；需要VM窗口，排在可純unit修的前3批後（`api/cron/collect-chips.js:170,329`）。 |
| 5 | **B5 freshness primitives** | 高槓桿 prerequisite，一次阻止所有頁再各自today-exact/錯日/不重試（`api/_lib/snapshot-walkback.js:9-94`）。 |
| 6 | **B6 missing-price sweep** | canonical predicates已存在，做完可擋整類`null→0/−100%/假圖`回歸，並解鎖Daily aggregate（`src/lib/holdingDisplayMetrics.js:54-61`）。 |
| 7 | **B8 adapters** | 要先吃B5 date與B7 financial schema，否則會在adapter再做一套時間/單位口徑（`src/lib/dataAdapters/twseShareholdingAdapter.js:31,232-257`）。 |
| 8 | **B9 trade ingest/apply** | 使用者資產狀態高風險但獨立；先把draft/schema/atomicity鎖好，B11才有可靠audit projection（`src/lib/tradeApply.js:233-300`）。 |
| 9 | **B10 Daily/research** | 依賴B5/B6；完成後READY、prompt、SSE一起誠實，不再逐卡patch（`src/components/reports/DailyReadyState.jsx:558-689`）。 |
| 10 | **B12 Events/news/watchlist** | 依賴B5，三個surface共用事件日/identity schema，P2假fresh與當日消失一起關（`api/event-calendar.js:1597-1655`）。 |
| 11 | **B13 Chips** | producer/cache/UI高耦合；freshness可先修，non-primary full restoration等待B1，且先解design lock衝突（`CHIPS-PAGE-DESIGN-LOCK.md:60-72`）。 |
| 12 | **B11 Trade log/audit** | UI可在B9後先做，owner-scoped API/cursor必等B1；避免先把global audit schema固化（`api/trade-audit.js:16-31`）。 |
| 13 | **B14 runtime/shell cleanup** | 最後刪dead route/query/CSS，避免與前面live domain PR互相衝突；live a11y/state修獨立PR（`src/App.routes.jsx:5-31`）。 |

### 可並行 lane（不是同一 worktree亂改）

- Lane A：B7 → B8（financial/data adapters）。
- Lane B：B2 → B3（server trust/control plane）。
- Lane C：B4（storage transaction）。
- Lane D：B5 → B6 → B10/B12/B13（freshness + truth surfaces）。
- Lane E：B9 → B11 UI（trade chain；B11 API等B1）。
- B14最後；B1是decision-gated獨立lane。衝突熱點：`ChipsPanel.jsx`只給B13、`DailyReadyState.jsx`只給B10、`AppPanels/Header/index.css`留B14，避免跨worktree同檔（`src/components/chips/ChipsPanel.jsx:99-301`、`src/components/reports/DailyReadyState.jsx:558-689`、`src/components/AppPanels.jsx:224-303`）。

## 挑戰 brief / 不該照字面修的 OPEN

1. **`C-#7` 是漏抓誤報，close/no-code。** stale/missing deep-scan fail-open是已拍板的 anti-self-lock行為（`docs/decisions/2026-05-14-webhook-blocks-deploy-gate.md:8-16`）；把它改fail-closed會讓fresh VM、壞report、修gate PR全部不能deploy（`scripts/vm-deploy-webhook.mjs:236-265`）。
2. **`C-#67` 不應把 generic `calculateMaxDrawdown` 改成排除0。** 0可以是真實清算/歸零，排除會隱藏真100% drawdown；而它在HEAD沒有production caller，只有unit test，真正MDD/z-score已在producer以`isFullyPricedSnapshot`擋缺價（`src/lib/portfolioMetrics.js:125-163`、`api/_lib/portfolio-snapshots.js:404-420`、`api/portfolio-benchmark-zscore.js:83-85`）。Disposition是close-as-no-live-impact或隨dead code刪除，不是再改數學。
3. **Dead branch findings不是逐條bug-fix**：`Z-#65/#223` route shell明示非production entry（`src/App.routes.jsx:5-31`），`Z-#228/#229/#230/#232` query hooks無consumer（`src/hooks/api/useResearch.js:46-108`），`D-#231/Z-#187`也是dead。要嘛決定遷移並接live，要嘛整族刪；修prop、catch、invalidation只會製造「測試綠但使用者零變化」。
4. **`Z-#66`「exported/tested但未mounted」本身不是bug**，除非產品spec要求它出現在live page；目前只應在B14 call-site audit後刪/保留，不為了關finding硬塞回UI（`src/components/overview/index.js:1-7`）。`G-#74`、`Z-#245/#246/#247`同理是cleanup，不是user-impact修復（`src/components/news/NewsPanel.jsx:14`、`src/index.css:6687-6974`）。
5. **`F-#101` 的「partial apply」不能自動化**，否則重送會重複套用先前成功列；保持transaction atomic，改成per-row structured errors + 明確使用者選擇（`src/lib/tradeApply.js:251-277`）。
6. **`G-#196/#204/#235` 有 design authority 衝突**：lock允許fallback固定4/4但要求「示意資料」marker（`CHIPS-PAGE-DESIGN-LOCK.md:60-72`）。如果共識要production完全禁mock，先改decision/lock/test，再改render；不能只把目前code改成另一種違約。
7. **`G-#64` 不值得新造週/月P&L pipeline只為填兩個placeholder**。在沒有定義資料源/口徑前先移除兩格或標未提供，不能拿日P&L/累積P&L硬塞（`src/components/overview/OverviewPanel.jsx:113,133-134`）。

## Brief 漏掉的依賴與風險

- **updatedAt不是conflict authority**：`P1-#5` 若用client clock做LWW，時鐘漂移/離線重播仍會覆蓋新cloud；必須用server generation/CAS + mutation id（`src/lib/holdings.js:285`、`api/_lib/tracked-stocks-store.js:1`）。
- **Identity migration不是只加resolver**：現有global keyspace與dynamic `p-*`需 migration/dual-read window；未知blob直接忽略前，必須有可重建/owner-confirm流程，否則安全修會變資料遺失（`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:23-31`）。
- **Walk-back不能catch-all**：404/blocked business state可以繼續往回；GCS 403/timeout若也當「那天沒資料」吞掉，會把基礎設施事故偽裝成正常fallback（`api/_lib/snapshot-walkback.js:71-89`、`api/_lib/chips-snapshot-store.js:131`）。需要typed error matrix。
- **Adjusted/raw basis不得混序列**：只修起算價而終點仍raw，或benchmark adjusted、portfolio raw，仍會造假；schema必攜basis/provenance並拒絕混算（`api/_lib/benchmark-snapshots.js:20`、`scripts/podcast-momentum-backtest.mjs:167`）。
- **Authorization要在I/O前**：先read再403仍會有existence/timing side channel，tests要斷store read=0與response，不只斷guard被呼叫（`api/portfolio-benchmark-zscore.js:73-80`、`api/portfolio-mdd.js:24-25`）。
- **Cron lock必須跨process/host authority**：in-memory boolean擋不住PM2第二process或另一VM同key writer；沿用store CAS lock與TTL/fencing token（`tests/api/_lib/cron-lock.race.test.js:1`、`api/cron/collect-chips.js:329`）。
- **UI修復有fidelity gate**：B6/B10/B12/B13/B14改render前要讀對應LOCK並跑design-fidelity；否則truth修完可能又把版型/語意漂掉（`CLAUDE.md` §情境觸發·改 UI component 前 + `docs/decisions/2026-06-11-design-fidelity-gate.md`、`tests/design-fidelity/chips.test.jsx:1`、`daily.test.jsx:1`、`holdings.test.jsx:1`、`news.test.jsx:1`）。
- **Implementation baseline只能是`b6ae37da8`/origin-main worktree**：目前feature branch缺`api/_lib/snapshotPricingQuality.js`，拿它實作會重開已修缺價家族；canonical helper在HEAD的契約是strict absent metadata=false（`api/_lib/snapshotPricingQuality.js:25-30`）。

## NOT in scope（本 Round 1）

- 不改production code、不commit、不push；本輪只追加roadmap（`.tmp/bug-reverify/consensus-roadmap.md:1-5`）。
- 不重議/不撤回DF-C tracked-stocks counter，也不在multi-persona trigger前偷偷關load-bearing fallback（`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:33-48`）。
- 不為dead route/query/helper補行為；先等B14 authority decision（`src/App.routes.jsx:5-31`）。
- 不把C-#7改fail-closed，不把C-#67的合法0改missing（`docs/decisions/2026-05-14-webhook-blocks-deploy-gate.md:8-16`、`src/lib/portfolioMetrics.js:125-163`）。

### 回報前自問

- **第一個 PR 是哪個？** Batch 7a：`P1-#18 + P1-#16` 的 canonical financial input normalization（`src/lib/finmindPeriodUtils.js:123`、`scripts/lib/podcast-return-reconciliation.mjs:47`）。
- **為什麼不是IDOR？** B1在依賴圖最前，但既有decision禁止在沒有multi-persona identity時ship會斷示範乙的止血（`docs/decisions/2026-07-18-tracked-stocks-idor-multipersona.md:33-44`）。
- **會不會擋後面？** 不會。7a反而供B7其餘、B8與benchmark/podcast consumers共用；B1 blocked時，只有B11 API scope與B13 non-primary restoration等待，其餘batch可照序前進（`api/_lib/benchmark-snapshots.js:20`、`src/lib/dataAdapters/finmindValuationAdapter.js:326`）。

## Round 1 · Qwen · 2026-07-18T23:59

> 角色：敵意 QA + 誠實性審查員 · Read-only · 不改 code
> 驗證手段：grep 全 repo + 逐 file:line 讀碼 + 交叉比對 helper call graph

---

### 族 C · 缺價/假數字/合計口徑（21 項）

#### A. 共用根修

C 族的 21 條表面分散，實際共用 **三個 root cause**：

**Root C-1：null→0 coercion helper 分裂（影響 #25 #37 #40 #60 #62 #63 #67 #145 #195 #201）**

Canonical `toFiniteNumber`（`src/lib/numberSelection.js:48`）正確 reject Symbol/Array/Date/Object 後 delegate 給 `toNullableNumber`，回傳 `number | null`。但 repo 裡有 **26 個 file-local `toFiniteNumber` 副本**（holdingMath.js:32、valuationEngine.js:4、anxietyMetrics.js:15、usePortfolioDerivedData.js:61 等），其中 `holdingMath.js:32` 實作 `toNullableNumber(value) ?? 0`——直接把 null 塌成 0。這些 local copy 沒有 canonical 的 type rejection，所以 `Number([85]) === 85` 這種 coercion 也不會被擋。

加上 `toNumber`（`api/finmind.js:119`，`return Number.isFinite(number) ? number : 0`）和 `normalizeNumeric`（`LogPanel.jsx:88`，同樣 missing→0），以及 `finiteNumber`（`pdfNarrativeTemplate.js:15`、`chips-overview.js:352`，也是 missing→0），**整條缺價→合計的資料流至少有 5 個不同的 null→0 coercion 點**。

**根修：** 建 `isPricedHolding(holding)` predicate（或沿用已計畫但未實作的 `isMissingPriceLike`），在 **consumer 聚合前** 先把 unpriced rows 標記/分離。所有 aggregate 函式（`summarizeDailyChanges`、`calculateConcentration`、portfolio totalVal/totalCost、`buildIndustryAllocation`）統一用此 predicate 決定是否納入，而不是在 leaf coercion 層各自決定 null 變 0 還是 null。

**Root C-2：tone/sign default-to-positive 反轉（影響 #23 #52 #110 #119）**

`HoldingDetailPane.jsx:1881`（實際行號偏移，在 metrics 區塊）的 `drawerTone = metrics.pnl != null && metrics.pnl < 0 ? 'negative' : 'positive'` 是一個 pattern 的代表：**當 pnl 是 null（缺價），tone 預設 positive（橘色/獲利色）**。同樣 pattern 在 `TradeWizardStep3Preview.jsx:143`（實現損益永遠 `is-negative`）和 `DashboardPanel.jsx:1192`（累積 P&L 的 % sub-line 沒跟 dollar label 一起切）。

**根修：** 建 `resolvePnlTone(pnl, { neutralDefault: 'unknown' })` helper，null/undefined → `'unknown'`（灰/neutral），正 → `'positive'`，負 → `'negative'`。所有 tone 決定點統一 call 這個 helper。

**Root C-3：mock/fabricated data 沒有 marker（影響 #203 #206 #119）**

`HoldingSparkline.jsx:62` 用 `Math.sin` 生成假路徑、`ChipsPanel.jsx:293` 把 `CHIP_FLOW` mock 交給 spine、`LogPanel.jsx:262` 合成假 BUY 列。這些雖然有些標了 dashed/estimated，但具體數值本身是捏造的。

**根修：** 這條沒有統一 helper 可建。每個 consumer 必須在 `data === null || data.length < threshold` 時 render 明確的 "資料不足" empty state，而不是 fallback 到 mock。最低限度：sparkline 在 history < 5 點時 render 空白＋文字「價格歷史不足」。

#### B. 回歸陷阱

**Trap C-R1：把 `calculateConcentration` 改成納入 missing-price holdings 會扭曲 HHI**

- Input：5 檔持股，其中 2 檔缺價（value=null）。目前 `concentrationMetrics.js:72-86` 把這 2 檔 filter 掉，用剩餘 3 檔算 HHI。
- Naive fix：把缺價列 value 設為 0 後納入計算。
- 壞掉：`totalValue` 不變（0 不增加分子），但 5 列都納入後每列 weight 被稀釋。如果原本 3 檔 top-1 weight=60%、HHI=3200（high risk），納入 2 檔 0-value 後 top-1 weight=40%、HHI 降到 ~2000，**risk 從 'high' 降成 'medium'——假性降風險**。
- 正確做法：保留 exclude 設計，但新增 `excludedCount` 欄位到回傳物件，UI 在 `excludedCount > 0` 時顯示「{N} 檔缺價未納入集中度計算」warning。

**Trap C-R2：把 portfolio `totalPnl` 改成 null 當任一持股缺價，會讓 DashboardPanel 排序 NaN**

- Input：3 個 portfolio，其中 1 個持有 1 檔未上市股（缺價）。
- Naive fix：`usePortfolioDerivedData.js:1465` 的 `overviewTotalPnl` reduce 中，任一 portfolio 的 `totalPnl` 為 null 就讓整體回傳 null。
- 壞掉：`DashboardPanel.jsx` 的 portfolio sort（依賴 `totalPnl` 的 numeric compare）收到 null 後，`null - number = NaN`，sort comparator 回傳 NaN → **sort order 變成 undefined**，UI 每次 render 可能不同順序。`KpiCards.jsx:27-47` 的年化報酬計算收到 null 也會 propagate。
- 正確做法：保留 numeric sum，但在 `isUnpricedAggregate` flag 為 true 的 portfolio 旁顯示 `⚠ 含缺價` marker，不改 totalPnl 的 type。

**Trap C-R3：`summarizeDailyChanges` todayPnl 改 `toNullableNumber` 後，daily report 的「今日盈虧」數字會突降**

- Input：追蹤 30 檔，其中 5 檔缺價（todayPnl=null）。目前 `dailyReportHelpers.js:149` 用 `Number(null) || 0` 讓這 5 檔貢獻 0。
- Naive fix：改成 `toNullableNumber(change?.todayPnl)` 後 null 不加入 sum。
- 壞掉：數學上 sum 不變（null 不加 = 加 0），**但 `totalStocks` count 仍是 30 而 `positiveCount + negativeCount + flatCount` 只有 25**。目前 `dailyReportComposer.js` 的文案模板用 `totalStocks` 當分母算「N 漲 / M 跌 / K 持平」百分比，分母 30 但分子總和 25 會讓使用者看到「漲 40% / 跌 30% / 持平 13%」——加起來 83% 不是 100%。
- 正確做法：把 `totalStocks` 改成只計 priced rows（或新增 `pricedStocks` 欄位），百分比文案用 `pricedStocks` 當分母。

#### C. 不該修的 OPEN

- **#67 `calculateMaxDrawdown` value===0：** Library function 理論上接受 0 為 valid point，但 production API path 已經在上游（`portfolio-snapshots.js:426`）用 `Number(snapshot.totalValue)` 且 snapshot 不會寫入 0-value row。**Dead code path**——理論風險，實際不觸發。P3 低優先。
- **#203 `HoldingSparkline` sin-wobble：** 已標 estimated/dashed。使用者看到的是虛線＋「推估」文字。這是 **intentional placeholder**，不是 deception。如果改成空白，holders table 在缺歷史數據的新股上看起來像壞了。保留但加 label 即可，不值得重寫。
- **#114 CSV negative qty：** 和 #107 完全重複（同一個 qty<=0 gate），應合併處理。

#### D. User-impact 排序（C 族）

從「35-45 歲上班族被假數字誤導做錯決策」的角度：

1. **#37 + #40 今日盈虧 aggregate zeroing**（P2）：使用者每天看的「今日賠多少」數字，5 檔缺價被算成 $0 賠而不是標示「資料不全」。最危險——**使用者以為今天只賠 $2,000，實際可能有 5 檔未計入的隱藏虧損**。
2. **#25 報紙檢視合計市值/損益口徑不一致**（P3）：合計市值把缺價算 $0（低估總資產），合計損益只加有數據的（可能是正的）→ **使用者以為淨值比實際低但績效還不錯**，矛盾的訊號。
3. **#62 + #63 portfolio switcher/overview 假損失**（P2）：持有未上市股的 portfolio 顯示紅色負報酬，但其實是價格查不到。**使用者可能因此賣掉其他正常持股來「止血」**。
4. **#60 集中度靜默 drop**（P2）：缺價持股不計入 HHI，讓集中度看起來比實際低。**使用者以為分散良好，其實過度集中**。
5. **#23 缺價染獲利色**（P3）：視覺誤導，但不影響數字本身。
6. **#59 大戶 delta 異質定義**（P2）：進階使用者才看，但減出假 buy/sell signal 可能驅動錯誤的跟單。

#### E. Breadth：掃描器漏了什麼

**Sib C-E1：`toNumber` 在 `finmind-cross-source.js:36` 也有 missing→0**

`api/_lib/chips/finmind-cross-source.js:36` 定義了相同 signature 的 `toNumber`，在 line 95 (`net = toNumber(row.buy) - toNumber(row.sell)`) 和 lines 116-122 (margin/short buy/sell) 使用。如果 buy 和 sell 都 missing，`0 - 0 = 0`，institutional net flow 看起來是 perfectly balanced 而不是 data missing。清單沒列。

**Sib C-E2：`holdingMath.js:32` 的 `toFiniteNumber` 用 `?? 0` 污染了 12+ consumer**

`holdingMath.js` 被 `usePortfolioDerivedData.js`、`holdingsGlanceMetrics.js`、`HoldingDetailPane.jsx`、`stockClassifier.js` 等 import。它的 local `toFiniteNumber` 把 null→0，所以所有 downstream 的 `getHoldingMarketValue`、`getHoldingCostBasis` 都看不到 null。清單只列了 consumer 端的症狀（#62、#63），沒追到 holdingMath 這個 root。

**Sib C-E3：`toNumberOrZero` 在 `portfolio-snapshots.js:53`**

`api/_lib/portfolio-snapshots.js:53` 的 `toNumberOrZero` 用在 totalValue/totalCost/holdingsCount（lines 67-69）。MDD 計算的 `Number(snapshot.totalValue)` 在 line 426 甚至 bypass 了這個 helper，直接 raw coerce。如果 snapshot 寫入了 null totalValue，MDD 路徑會把 NaN 當 equity point。

**Sib C-E4：`isUsableNumeric` 在 `numericUtils.js:58` exported 但 0 production callers**

定義了但沒人用——說明團隊知道需要 predicate 但沒有 wire 進去。修 C 族時應該 wire 這個而不是再建新的。

---

### 族 D · 財報/估值/目標價/復權（20 項）

#### A. 共用根修

D 族看似分散，實際有 **兩個主軸**：

**Root D-1：adapter 層 null handling 不一致（影響 #144 #145 #153 #158 #160 #165 #195）**

`finmindRevenueAdapter.js:13` 定義了 **divergent** `toNullableNumber`（接受 `'--'`、strip `%`/`％`，和 canonical `numericUtils.js:29` 語意不同）。`twseShareholdingAdapter.js:29` 的 `parseNumberValue` 把 `'--'` 和 empty 全回傳 0（不像 sibling `parseNullableRatio` 回 null）。`finmind.js:119` 的 `toNumber` 也是 missing→0。

**根修：** 所有 adapter 統一 import canonical `toNullableNumber` from `numericUtils.js`。對於 share count / level fields，建 `toNullableCount(value)` wrapper，明確回傳 `number | null` 且 reject `'--'`/`'-'`/empty。在 adapter output shape 上加 `isComplete: boolean` flag，讓 consumer 知道哪些欄位是 filled vs defaulted。

**Root D-2：財報週期口徑不揭露（影響 #56 #153 #61）**

年化報酬用最早買入日當持有期間（`portfolioMetrics.js:89-117`），ROE 顯示為「ROE=X%」不標「單季」（`finmindFundamentalsMapper.js:310`），sparkline per-day round vs headline sum-then-round 不一致（`anxietyMetrics.js:599-621`）。

**根修：** 在每個 metric output object 加 `periodLabel` 欄位（`'single-quarter'`、`'annualized-from-oldest-lot'`、`'5d-sum'`）。UI consumer 必須 render 此 label。這不是逐條 patch，而是在 metric producer interface 層加一個 required field。

#### B. 回歸陷阱

**Trap D-R1：`finmindRevenueAdapter` 改成 partial row 保留後，seasonality 旺月排名會暴動**

- Input：某公司首次公開發佈月營收，沒有 YoY（revenueYoY=null），但 revenue 本身有值（如 5 億）。目前 `finmindRevenueAdapter.js:57` 整列丟棄。
- Naive fix：改成只丟棄 revenue 本身為 null 的列，YoY/MoM null 仍保留。
- 壞掉：`seasonalityMetrics.js:99-104` 的 `monthAvgs` 會把這個 5 億納入月平均。如果這公司只有 1 個月的數據（IPO 首月），該月的 average 就是 5 億——但其他月份全是 0（無數據）。**旺月排名會完全被 IPO 首月主導**，因為 5 億 >> 正常月份。
- 正確做法：partial row 保留但標記 `isFirstPeriod: true`，seasonality 排名 exclude 這些列。

**Trap D-R2：年化報酬改成 time-weighted 後，KPI 卡片在持有 < 1 年的 portfolio 上顯示 N/A**

- Input：使用者 3 個月前建立的 portfolio，全部持股都是近期買入。
- Naive fix：把 `calculateAnnualizedReturnFromHoldings` 改成 time-weighted return（TWR），按每筆 lot 的持有期間加權。
- 壞掉：`portfolioMetrics.js:83` 的 `holdingDays < 30` 回傳 `status: 'insufficient_period'`。如果改成 TWR，每筆 lot 都要 >= 30 天才有效，但 3 個月 portfolio 裡可能有 2 週前加碼的 lot。**整個 portfolio 會因為最新一筆 lot 太新而無法計算年化報酬**，KPI 卡片顯示 N/A 而不是使用者預期看到的數字。
- 正確做法：保留 blended annualized，但加 `methodLabel: 'blended-over-N-days'`，並在 tooltip 解釋口徑。不改算法本身。

#### C. 不該修的 OPEN

- **#138 systemd StartLimitIntervalSec：** 這是 deploy 基礎設施，不是資料誠實問題。放 `[Service]` vs `[Unit]` 只差 restart-cap 是否生效，warm-finmind 的 restart behavior 已有 lock 保護。P3 + 低 impact = 不該在此輪修。
- **#231 `useContributionPoints` dead code JSON.parse：** 清單自己標了「該 hook 雖未接 live runtime」。Dead code 的 crash 不會被觸發。不值得動。
- **#45 `appendKnowledgeFeedback` unguarded JSON.parse：** `kb-feedback-log` 是 app 自己寫的 localStorage key。只有在 developer 手動清資料或 migration 時才會 corrupt。加 try/catch 是防禦性編程，但 P3 + 極低觸發率 = 可以放。
- **#94 morning-note `buildWatchlistAlerts` dead：** `entryPrice` vs `price` field mismatch 讓整個 section 永久 dead。但如果沒有人用 morning note 的觀察股提示功能，修了也沒人看到。**先確認這個 feature 是否仍在使用**，如果已棄用就直接刪 code。

#### D. User-impact 排序（D 族）

1. **#153 季 ROE 冒充年 ROE**（P2）：ROE 15% 單季 ≈ 年化 60%，但 UI 只寫「ROE=15%」。使用者以為是年化，**嚴重低估公司盈利能力**（或反之，如果季 ROE 低，以為年化也很低而錯失機會）。
2. **#144 月營收被整列丟棄**（P2）：有營收但缺 YoY/MoM 時顯示「未公布」，**使用者以為公司還沒公佈營收，實際已經公佈了**。
3. **#31 ChipsPanel portfolioId 硬編碼 'me'**（P2）：非主 portfolio 的籌碼焦點卡永遠看不到。多 portfolio 使用者的功能缺口。
4. **#56 年化報酬用最早 lot 期間**（P2）：持有 10 年的老 portfolio 被 1 檔 10 年前買入的股票主導年化的分母，**近期加碼的新股報酬率被過度稀釋**。
5. **#214 ErrorBoundary 跨 tab 不 remount**（P2）：一個 panel crash 後切到其他 tab 仍看到錯誤畫面，**使用者以為整個 app 壞了**。

#### E. Breadth

**Sib D-E1：`computeRoe` 在 `finmindFundamentalsMapper.js:106` 沒有 equity===0 guard**

`(netIncome / equity) * 100` 在 equity=0 時產生 Infinity。`roundOneDecimal(Infinity)` 回傳 `Infinity`。Consumer 顯示「ROE=Infinity%」或 NaN。清單 #153 只提了口徑標示問題，沒提這個 divide-by-zero。

**Sib D-E2：`parseIsoDateUtc` 在 `snapshot-walkback.js:9` 接受 out-of-range dates**

`Date.UTC(2026, 1, 30)` → 自動 roll 到 3 月 2 日。如果 walkback 收到 `2026-02-30`，會 silently 走到錯誤的一天。清單 #175 有提，但和 #160（finmindTargetsMapper UTC date）是同一類問題，應該一起修。

**Sib D-E3：所有 adapter 的 `now = new Date()` 預設**

`finmindValuationAdapter.js:131`、`finmindTargetsMapper.js:67`、`overviewCompare.js:117` 都用 `new Date()` 當預設。台北 00:00-07:59 這些都會給前一天的日期。清單列了 #160，但同樣問題存在於 overviewCompare（#57 的根因之一）和 morningNoteBuilder。

---

### 族 E · podcast/報表輸出（4 項）

#### A. 共用根修

E 族 4 條全部共用一個 root cause：**podcast scoring 和 backtest 全用 raw close price，沒有 dividend-adjusted return 的概念**。

`podcast-scoring.mjs:309` 的 `scoreRisk` 用 `(price - ref20) / ref20` 算 1M run-up。`podcast-momentum-backtest.mjs:167` 用 `(priceNow - priceAsOf) / priceAsOf` 算 forward return。`podcast-walk-forward-smoke.mjs:135` 同樣公式。三處都缺除權息還原。

**根修：** 建 `scripts/lib/podcast-price-helpers.mjs`，提供 `fetchAdjustedClose(code, date)` 和 `computeTotalReturn(code, startDate, endDate)`。scoreRisk、momentum-backtest、walk-forward-smoke 三個 script 統一改用 adjusted price。這個 helper 應該走 `docs/self-media/podcast/tools/fetch-us-market.py` 的同一數據管線（或如果台股，走 FinMind `TaiwanStockPrice` + `TaiwanStockDividend` 合併）。

**次要 root：cron history counting 不 dedup（#140）**

`podcast-cron-history.mjs:55-70` 的 `countConsecutiveL3OrWorse` 按 `as_of` sort 後逐筆 count，同一天 retry 會被當多筆。

**根修：** 在 sort 後加 dedup step：`const deduped = sorted.filter((e, i, arr) => i === 0 || (e.as_of || '').slice(0, 10) !== (arr[i-1].as_of || '').slice(0, 10))`。

#### B. 回歸陷阱

**Trap E-R1：scoreRisk 改成 dividend-adjusted 後，歷史 walk-forward score 全部漂移**

- Input：backtest 過去 6 個月的 score 歷史，用 raw close 算出的 run-up penalty 分布。
- Naive fix：scoreRisk 改用 total return。
- 壞掉：7-8 月除息旺季的股票，raw run-up 可能是 -10%（除息跌），adjusted 可能是 +2%。penalty 從 -10（輕微）變成 +2（無 penalty）。**整個 walk-forward 的 score 分布會變，之前 calibrate 的 threshold（>50% → -40、>30% → -25）不再適用**。如果直接改，backtest 的 spread 數字會跳動，可能打破 momentum re-rating 的 signal。
- 正確做法：先跑一輪 adjusted backtest，重新 calibrate penalty thresholds，確認 spread 方向不變後再切。

**Trap E-R2：smoke test 改成動態 stock universe 後，CI 會在無市日失敗**

- Input：週末或國定假日跑 smoke test。
- Naive fix：把 `STOCKS` 改成從 tracked universe 動態讀取。
- 壞掉：如果 tracked universe API 在非交易日回傳空或 error（因為 `close-price.js` walk-back 在 #167 的 GCS transient error 問題），smoke test 收到 0 檔股票，`slice(0,3)` 拿空陣列，`topAvg = 0/0 = NaN`，**CI assert `spread > 0` fail → false alarm block deploy**。
- 正確做法：smoke test 保留 hardcoded list 當 fallback，但加 assertion 確認 list 和 tracked universe 的 overlap >= 50%。如果 drift 超過 threshold，warn 但不 fail。

#### C. 不該修的 OPEN

- **#139 smoke test hardcoded list：** Smoke test 的目的是 **快速 sanity check**，不是 rigorous backtest。Hardcoded list 反而讓它 deterministic + fast。只要 list 和 tracked universe overlap 夠高，drift 是可接受的。**改成動態 list 增加複雜度但沒增加 signal quality**。
- **#140 consecutive L3 dedup：** 同一天 retry 算多筆 L3 確實是 bug，但觸發條件極窄：同一天 cron 要失敗 3 次以上且都是 L3 才會 premature escalate。實務上 cron 一天跑一次。P3 + 低觸發率。

#### D. User-impact 排序（E 族）

1. **#134 scoreRisk raw price**（P2）： podcast 節目推薦的股票，如果 7 月除息後 raw run-up 顯示 -15%（實際是 +5% total return），會被 penalty 為「跌幅過大」而降級。**聽眾錯過好股票**。
2. **#141 backtest raw forward return**（P3）：validation 用的 backtest 低估 dividend-payer 的 forward return，**可能讓 momentum re-rating 的 threshold 校準偏低**。
3. **#140 L3 dedup**（P3）：極低機率觸發。
4. **#139 smoke hardcoded**（P3）：不影響使用者。

#### E. Breadth

**Sib E-E1：podcast scoring 的 PBR penalty 也用 raw book value**

`podcast-scoring.mjs:335-339` 用 PBR > 8 → -20、> 5 → -10。但 PBR 來自 FinMind 的 `netIncome`/`equity` 計算（`finmindFundamentalsMapper.js:106`），如果 equity 是單季而非 cumulative，PBR 會被高估 ~4x（和 #153 的 ROE 問題同源）。清單沒列。

**Sib E-E2：walk-forward-smoke 的 `fetchLatestClose` 和 `fetchStockSnapshot` 沒有 error handling**

`podcast-momentum-backtest.mjs:162-166` 直接 await fetch，如果 API 掛了整支 script crash。沒有 try/catch 或 timeout。清單 #38 有提 daily analysis 的 fetch timeout，但 podcast scripts 同樣問題。

---

### 族 F · freshness/asOf 誠實（23 項）

#### A. 共用根修

F 族有三個結構性 root：

**Root F-1：AsOfLabel 覆蓋不完整 + 沒有 trading-day resolver（影響 #78 #84 #92 #212 #220 #224）**

`AsOfLabel`（`src/components/common/AsOfLabel.jsx:67`）只在 8 個 surface 使用。Events page（#78）、DailyReadyState stamp（#212）、watchlist rows（#92）都沒有。更根本的問題是 `resolveLastTradingDay` 不存在——文檔（`CLAUDE.md` §盤後新鮮度、多個 decision docs）提到它但從未實作。實際的 walker 是 `readLatestAvailableSnapshot`（`api/_lib/snapshot-walkback.js:57`），只用在 5 個 API route。

**根修：** (1) 實作 `resolveLastTradingDay(requestedDate)` wrapper over `readLatestAvailableSnapshot`，export 給 client 和 server 都用。(2) 所有 post-close surface 強制 render `<AsOfLabel>` 或 equivalent text。建 `requireAsOfLabel` ESLint rule 檢查新 surface。

**Root F-2：react-query staleTime 過長且無條件（影響 #32 #207 #222）**

`useChipsOverview.js:37-39`：`staleTime: 60*60*1000`（1h）+ `refetchOnWindowFocus: false`。沒有 isDegraded 條件判斷。

**根修：** staleTime 改成函式：`staleTime: (data) => data?.isDegraded ? 60_000 : 3_600_000`。degraded response 只 cache 1 分鐘。同時在 queryKey 加 date（ChipsPanel 目前不傳 date → #222）。

**Root F-3：cron 沒有 lock 保護（影響 #133 #171）**

11 個 cron 裡只有 `warm-finmind` 用 `withLock`（`api/cron/warm-finmind-dataset.js:326`）。其他 10 個完全沒有 concurrent-run protection。`collect-chips.js` 特別危險：prune retain 10 天（line 39）但 baseline 讀 20 天（`chips-snapshot-store.js:131`），overlapping run 可能在 prune 中途讀到半清空的 window。

**根修：** 把 `withLock` 包成 cron middleware，每個 cron handler 入口強制過 lock。lock name = cron name。`collect-chips.js` 的 prune retention 改成 `Math.max(retainDays, baselineDays + buffer)`。

#### B. 回歸陷阱

**Trap F-R1：AsOfLabel 加到 Events page 後，hardcoded RELAY_PLAN 的 asOf 會暴露它是 4 個月前的資料**

- Input：`seedDataEvents.js:174-274` 的 RELAY_PLAN 是 2026-03 的 seed data。`useRouteEventsPage.js:25` 無條件 `showRelayPlan: true`。
- Naive fix：Events page 加 `<AsOfLabel resolvedTradingDay={relayPlanDate}>`。
- 壞掉：AsOfLabel 會顯示「截至 3/15 · 停在前一交易日」，**直接暴露這個「接力計畫」是 4 個月前的舊資料**。使用者看到會質疑整個 events page 的可信度。但這是正確的 honesty fix——問題是 product 層面要不要繼續顯示 RELAY_PLAN。
- 正確做法：先決定 RELAY_PLAN 是否仍有意義。如果已過時，改 `showRelayPlan: false` 或用 dynamic 判斷（如 `isWithinQuarter(relayPlanDate)`）。如果仍要顯示，加 AsOfLabel 但 body 文案加「（歷史計畫，供參考）」。

**Trap F-R2：chips staleTime 縮短到 1 min 後，盤中頻繁切 tab 會打爆 API**

- Input：使用者在盤中反覆切到籌碼 tab 看大戶動向，每次切 tab 超過 1 分鐘。
- Naive fix：staleTime 從 1h 改成 degraded=1min / normal=5min。
- 壞掉：原本 1h cache 意味著盤中只看 1-2 次 API call。改成 5min 後，如果使用者每 6 分鐘切一次 tab（共 4 小時盤中 = 48 次切 tab），會打 ~8 次 API call 而不是 1 次。**FinMind API quota 可能在月費方案有限的情況下被吃光**。
- 正確做法：staleTime 保持 15min for normal（籌碼是 daily cadence，5min 也太頻繁），degraded 改 2min。加 `refetchOnWindowFocus: true` 讓使用者切回 window 時自動 refresh（取代完全靠 staleTime）。

#### C. 不該修的 OPEN

- **#239 aria-live on save status：** Accessibility 重要但這是 P2 標的 **screen reader user**。目前使用者群（台股散戶）裡 screen reader user 比例極低。不是不該修，但不該排在此輪第一優先。
- **#233 `useRunDailyAnalysis` setQueryData + invalidateQueries：** setQueryData 後立即 invalidate 確實會觸發 refetch，但這是 **optimistic update pattern 的已知 tradeoff**——optimistic write 讓 UI 立刻反映，invalidate 確保 server truth 覆蓋。改成不做 optimistic write 會讓 UI 在 analysis POST 期間（可能 30 秒）沒有結果顯示。保留現有行為。
- **#220 mobile header '深度研究'：** Stale copy 確實不好，但使用者看到的是 tab label，點進去是籌碼頁。**不會誤導決策**，只是 momentarily confusing。P3 cosmetic fix。
- **#95 morning-note walk-back stops on error：** Walk-back 在遇到 error 時 re-throw 是 **fail-fast 設計**。改成 continue 會讓 morning note 用一週前的 AI 分析，品質更差。正確做法是 log warning 但 continue walk-back，不是直接修成「停就停」。

#### D. User-impact 排序（F 族）

1. **#77 + #78 Events page 永遠 fresh + 無 asOf**（P2）：使用者看到的事件卡片沒有時間戳，hardcoded RELAY_PLAN 冒充 current。**使用者可能基於 4 個月前的計畫做交易決策**。
2. **#29 即時資料 badge 假 freshness**（P2）：收盤後的 cached data 顯示「即時資料」綠標。**使用者以為看到的是盤中數據，實際是昨日收盤**。
3. **#84 auto-review 用 calendar days 而非 trading days**（P2）：週末事件 3 calendar days = 1 trading day 就 auto-review。**用不成熟的樣本判斷事件驗證與否**。
4. **#116 LogPanel 永遠「✓ 即時」**（P2）：audit fetch 失敗仍顯示即時同步。**使用者以為交易紀錄已同步，實際可能漏了最近成交**。
5. **#38 收盤分析無 timeout**（P2）：TWSE 掛起時整個分析卡住數分鐘。**使用者以為 app 當了**。
6. **#167 close-price walk-back 500**（P2）：GCS transient error 變 500，下游全部 fail。**一天的價格數據可能因為雲端暫態錯誤而完全消失**。

#### E. Breadth

**Sib F-E1：`useChipsOverview.js` 的 queryKey 不含 resolvedTradingDay**

`ChipsPanel.jsx` 呼叫 `useChipsOverview` 時不傳 date（#222），但問題更深：即使 queryKey 加了 date，react-query 的 cache 在不同 date 間是獨立的。如果 cron 在 T+1 凌晨修正了 T 日的 degraded snapshot，**已 cache 的 T 日 degraded response 不會被 invalidate**——需要 explicit `invalidateQueries` call 或 cache version bump。清單 #222 只提了 PARTIAL 狀態。

**Sib F-E2：`snapshot-walkback.js` 的 maxBack=16 在連續假期可能不夠**

春節連假可達 5-6 天 + 前後週末 = 最多 9 天 non-trading。如果 walkback 的 endDate 落在連假後第一天，16 calendar days 勉強夠。但如果遇到特殊情況（如疫情停市），16 天可能不夠。目前沒有 fallback 或 warning。

**Sib F-E3：`usePostCloseSelfHealSync.js:18` 和 `usePostCloseSilentSync.js:28` 是同一 pattern**

兩個 hook 都在 await 前設 ritual key、catch 不清 key。清單列了 #224（SilentSync）和 #225（SelfHealSync），但它們應該用同一個 fix：建 `useRitualGuard(key, asyncFn)` hook，把 set-key-before-await + clear-on-error 邏輯統一。

---

### 族 G · UI/前端呈現（17 項）

#### A. 共用根修

G 族有兩個集中點：

**Root G-1：ChipsPanel mock data fallback 鏈（影響 #31 #33 #196 #204 #215 #235）**

`ChipsPanel.jsx:99` portfolioId 預設 `'me'`，加上 `AppPanels.jsx:224` 不傳 portfolioId → §3 focus cards 對非主 portfolio 永久失效。`ChipsPanel.jsx:127-155` 在缺 live heldHero 時 fallback 到 `CHIP_WEEKLY_VERDICT` mock（`chipsMockData.js:90-97`），但 mock 文案（`'主流還沒換邊'`、`'持倉族群在流入側'`）是 portfolio-specific 的 assertive claim，不是 neutral placeholder。

**根修：** (1) `AppPanels.jsx:224` 傳 `portfolioId` 到 ChipsPanel（一行 fix）。(2) Mock fallback 改成 **structural skeleton**（灰色 loading bar + 「籌碼整合中」），不 render 任何 mock stat number 或 portfolio-specific 文案。`CHIP_WEEKLY_VERDICT` 只用在 demo mode（`isDemo=true`）。

**Root G-2：LogPanel trade 渲染鏈（影響 #118 #119 #120 #122 #124 #125 #126）**

`LogPanel.jsx:88` 的 `normalizeNumeric` missing→0、line 197 的 trade normalization、line 262 的 synthetic audit row、line 515 的 auditRequestKey 只靠 portfolioId——全部集中在 LogPanel 一個 800+ 行的 mega-component。

**根修：** 把 LogPanel 的 trade rendering logic 抽出成 `TradeLogRenderer` module：(1) `normalizeTradeRow(row)` 保留 missing 為 null 而不是 0，renderer 在 null 時顯示 `—` 而非 `0`。(2) `syntheticAuditRow` 加 `isSynthetic: true` flag，renderer 用不同樣式（斜體/dimmed）。(3) auditRequestKey 加 `lastTradeCount` 依賴。

#### B. 回歸陷阱

**Trap G-R1：ChipsPanel mock fallback 改成 skeleton 後，首次載入的 perceived performance 會變差**

- Input：使用者首次打開籌碼頁，API 還在 fetch（~2-3 秒）。
- 目前：顯示 mock 的「4/4 持倉族群在流入側」+ 具體數字，感覺 data 已經 ready。
- Naive fix：改成灰色 skeleton loading。
- 壞掉：使用者看到 2-3 秒的 skeleton，**perceived performance 變差**。如果 mock 的文案恰好和真實結果一致（大部分時候 held sectors 確實在流入側），使用者會覺得「以前比較快」。
- 正確做法：保留 mock 作為 optimistic render，但加 **`data-mock="true"` attribute + dimmed opacity (0.6)** + footer micro-copy「示意」。API 回來後用 `data-mock="false"` + full opacity transition。不刪除 mock，但讓它 visually distinguishable。

**Trap G-R2：LogPanel normalizeNumeric 改成保留 null 後，CSV export 會壞**

- Input：使用者在 LogPanel 點「匯出 CSV」。
- 目前：`LogPanel.jsx:166-167` 用 `normalizeNumeric` 把 qty/price 轉成 number 寫入 CSV。missing → 0。
- Naive fix：normalizeNumeric 改成 missing → null。
- 壞掉：CSV export path 的 `formatQty`/`formatPrice`/`formatMoney`（lines 98-109）用 `normalizeNumeric` 的結果。如果回傳 null，`null.toLocaleString()` → `'null'` string in CSV。**匯出的 CSV 會有 "null" 字串**，Excel 開啟後变成 #VALUE! 錯誤。
- 正確做法：normalizeNumeric 不變（display coercion 層），改在 **render 層** 判斷 `originalValue == null` 時顯示 `—`。CSV export 維持 normalizeNumeric 的 0-coercion（CSV 裡 0 比 null 好用）。

#### C. 不該修的 OPEN

- **#126 `formatPrice` dead code 三元：** 兩個分支輸出相同——pure dead code，zero user impact。P3 cleanup。
- **#74 `NewsFeedSection` deprecated re-export：** Dead export，zero consumer。Cleanup task。
- **#64 本週/本月損益 hardcoded '-'：** Placeholder 從未 populate。但如果沒有人計劃實作 week/month P&L，應該 **直接移除這兩個 card** 而不是修 placeholder。移除 > 修。
- **#245 #246 #247 dead CSS：** 三個 unused CSS rules（`.chips-flow-grid`、`.chip-grid`、`.chips-radar-grid`）。Cleanup batch。

#### D. User-impact 排序（G 族）

1. **#80 event correct=null 標「已驗證」**（P2）：event 結果 unknown 卻標已驗證，**使用者以為預測命中，實際結果未定**。可能強化 confirmation bias。
2. **#215 ChipsPanel 永遠 portfolio 'me'**（P2）：多 portfolio 使用者看不到非主 portfolio 的籌碼焦點。**功能缺口**。
3. **#55 KPI 年化報酬 ALL portfolios vs MDD single portfolio**（P2）：scope 混用讓 KPI 數字不一致。**使用者看到矛盾的回報/風險數字**。
4. **#118 缺 qty/price 渲染為 0×$0**（P2）：看起來像真實交易但其實是數據缺失。
5. **#205 mobile 抑制「推估」標記**（P2）：手機使用者看不到 estimated marker，**以為推估值是精確值**。

#### E. Breadth

**Sib G-E1：`normalizeHeldHero` 的 `finiteCount` helper 不在清單裡**

`ChipsPanel.jsx:30-35` 用 `finiteCount(hero?.inflow)` 和 `finiteCount(hero?.total)`。`finiteCount` 的定義（可能在 chips 相關 helpers）如果也是 missing→0 的 coercion，那 `total=0` 的 edge case（#33）就從 `finiteCount` 開始。清單只列了 symptoms（#33 的 0/0 render），沒列 root helper。

**Sib G-E2：所有 `data-active` only 的 segmented controls 缺 ARIA**

清單列了 #69（NewsTimelineControls）和 #236（Header tabs），但同樣 pattern 可能出現在其他 segmented control / toggle 组件。值得 grep `data-active` 全 repo 做一次 batch fix。

---

### 族 Z · 資料/adapter（73 項）

#### A. 共用根修

Z 族 73 條是最大族，但有明確 sub-clusters：

**Root Z-1：CSV/trade parsing 鏈（影響 #100 #103 #104 #106 #107 #111 #112 #113 #114 #105 #110 #109）**

`tradeCsvParser.js` 有 6 個獨立 bug（column-map first-wins、CSV state machine quote handling、normalizeNumber 不認全形、negative qty drop、convertLots 誤判、looksLikeTradeTable 太 aggressive）。`tradeParser.js` 的 normalizeNumber 也不認全形。`tradeApply.js` 的 trade ordering 不 chronological 且 audit POST failure 被 swallow。

**根修：** 建 `parseTradeInput(rawText)` 統一入口：(1) 先 detect encoding（全形→半形 normalization）。(2) 用 CSV parser 嘗試，failed 則 fallback 到 line parser（不 hard-throw）。(3) Negative qty 識別為 sell action。(4) Column-map 改成 best-match scoring（不是 first-wins），加 confidence threshold。這一個 refactor 吃掉 12 條 finding。

**Root Z-2：TWSE/OpenAPI adapter 的 sequential fetch + 無 dedup + range discard（影響 #147 #161 #162 #163 #164 #165）**

`twseShareholdingAdapter.js:232` 逐日 sequential fetch（up to 92 days），任一 transient error 丟棄整段。`twseInstitutionalAdapter.js:329` 缺 dedup-by-date。`twseOfficialUtils.js:324` 的 enumerateCalendarDaysIso cap 92 days 保留最舊而非最新。

**根修：** (1) 改 sequential → batched（Promise.allSettled with concurrency=5）。(2) 加 per-day retry（1 retry with 500ms backoff）。(3) 只 discard 該 day，不 discard accumulated。(4) enumerateCalendarDaysIso 改成保留最新 N 天而非最舊 N 天。(5) 加 dedup-by-date Set 在 push 前。

**Root Z-3：storage/store 層的 silent error swallowing（影響 #168 #169 #172 #173 #174 #175）**

`chips-snapshot-store.js:131` per-day catch→null。`local-json-store.js:439` orphaned .tmp files 進入 list()。`brain-store.js:184` UTC 時區解析偏差。`snapshot-walkback.js:9` out-of-range date rollover。

**根修：** (1) Per-day error 改成 `catch (err) { log.warn('snapshot-read-fail', { date, err }); snap = null }`——至少 log。(2) .tmp cleanup：`listLocalFiles` filter out `*.tmp`。(3) `parseIsoDateUtc` 加 range validation（month 1-12、day 1-31、day <= daysInMonth）。

#### B. 回歸陷阱

**Trap Z-R1：tradeApply 改成 chronological sort 後，同一天買賣同一檔的順序會由系統決定而非使用者意圖**

- Input：同一天先賣出 1000 股（原有庫存 2000），再買入 500 股。OCR 原始順序恰好是 sell first。
- Naive fix：`tradeApply.js:79` 加 `.sort((a, b) => a.date.localeCompare(b.date))`。
- 壞掉：如果原始 OCR 順序是 buy first（買 500 → 賣 1000），chronological sort 後同一天兩筆的相對順序 **由 sort stability 決定**。如果 sort 是 stable（V8 是的），原始 buy-first 順序保留，sell 1000 在買後的 2500 股上執行——正確。但如果 OCR 順序是 sell-first，sort 後 sell 仍在 buy 前——也正確（先賣 1000 剩 1000，再買 500 = 1500）。**問題是同一秒的同日交易**，sort 不改變順序，但如果使用者手動排列的順序和 chronological 不同（例如使用者拖拽調整順序），sort 會覆蓋使用者意圖。
- 正確做法：只在 **跨日** 時 sort，同日內保留原始順序。`sort((a, b) => a.date !== b.date ? a.date.localeCompare(b.date) : 0)`。

**Trap Z-R2：TWSE shareholding 改 batched fetch 後，rate limit 會觸發 429**

- Input：查一檔股票 92 天的持股資料。目前 sequential fetch 自然 throttle（one-by-one）。
- Naive fix：改成 `Promise.allSettled` with concurrency=10。
- 壞掉：TWSE OpenAPI 的 rate limit（未在文檔裡但實測約 5 req/s）。10 concurrent requests → **429 Too Many Requests** → 全部 fail → fallback 到 FinMind。FinMind 的 shareholding 數據更新較慢，**使用者看到的持股資料可能落後 1-2 天**。
- 正確做法：concurrency=3 + per-request 200ms delay + 429 retry with exponential backoff。或者保留 sequential 但加 per-day retry（不 discard 整段）。

#### C. 不該修的 OPEN

- **#187 `reconcileData`/`compressDataForPrompt` dead code divide-by-zero：** 清單自己標了 dead code。Dead code 的 Infinity% 不會被使用者看到。刪 code 即可，不必修 logic。
- **#174 `formatTaipeiTimestamp` dead midnight guard：** Dead code（h23 不會產出 '24'）。Cleanup。
- **#65 dead route-shell prop mismatch：** `useRouteDashboardPage.js` 是 dead code（`App.routes.jsx` 不 mount）。Prop name mismatch 無 impact。
- **#66 AnxietyMetricsPanel/HoldingsByStrategyBreakdown/HoldingsRing exported but never mounted：** Dead exports。Cleanup。
- **#223 `App.routes.jsx` dead code：** 整個 file + `src/pages/*Page.jsx` 是 dead scaffold。應該 batch delete，但不是 honesty fix。
- **#226 #227 `useAppRuntimeComposer.inputs.js` dead builders：** 四個 exported 但 0 call-sites。Dead code cleanup。
- **#228 #229 #230 #232 react-query hooks unconsumed：** 7 個 query hooks 沒有 live consumer。Dead infrastructure。Cleanup batch。
- **#245 #246 #247 dead CSS：** 已述。
- **#243 #244 sub-WCAG tap targets / 8px fonts：** 這些是 accessibility 問題，不是 data honesty。應在 accessibility sprint 修，不在此輪。

#### D. User-impact 排序（Z 族 · top 10 only）

1. **#154 MOPS revenue 1000x unit mismatch**（P2）：list-row fallback 漏掉 ×1000，revenue 差 1000 倍。**使用者如果看到 fallback 數據，會以為公司營收暴跌 99.9%**。
2. **#149 benchmark 0050 未除權息**（P2）：0050 除息日 benchmark return 假跌，z-score 被扭曲。**整個 portfolio 的 relative performance 判斷錯誤**。
3. **#192 halted stock changePct 仍 coerce to 0**（P2）：停牌股顯示 +0.00% 綠色。**使用者以為持股持平，實際無法交易**。
4. **#81 event-calendar setMonth overflow**（P2）：月底跑 cron 會跳過一個月。**使用者看不到該月的營收截止日提醒**。
5. **#147 shareholding range 一天 error 全段丟棄**（P2）：92 天查詢中 1 天 transient error → 0 results。**使用者以為這檔股票完全沒有持股資料**。
6. **#100 trades 不排序**（P2）：先賣後買被判斷成 sell-overshoot → block。**使用者無法正常套用交易**。
7. **#104 CSV unescaped quote**（P2）：一個 `"` 讓後續所有 row misalign。**整個 CSV import 報廢**。
8. **#82 seasonality 用 raw revenue**（P2）：和 panel caption「normalized」矛盾。**使用者看到的旺月可能是營收自然成長而非季節性**。
9. **#162 enumerateCalendarDaysIso 保留最舊 92 天**（P3）：長區間查詢丟最新端。**使用者看到的近期持股資料可能是舊的**。
10. **#205 mobile 抑制「推估」**（P2）：已述。

#### E. Breadth

**Sib Z-E1：`api/twse-institutional.js:128` 的 `parseNumber` 和 `finmind.js:119` 的 `toNumber` 是同一 pattern**

`Number(String(value).replace(/,/g, '')) || 0`，missing→0。#200 列了但只標 P3。這個 pattern 在整個 `api/` 目錄可能有 10+ 處，都是 grandfathered eslint-disable。值得做一次 `grep '|| 0' api/` 掃蕩。

**Sib Z-E2：`chips-snapshot-store.js:66` 的 `storagePolicyFallback` 缺失影響 5 個 store**

清單 #168 列了 chips-snapshot-store，但同 pattern 影響 brain-store、portfolio-holdings-store、portfolio-events-store、analysis-history-store。每個都 default `primary='vercel'`（disconnected），在 `STORAGE_PRIMARY_*` env 未設時 silently fall through。

**Sib Z-E3：`local-json-store.js` 的 `.tmp` leak（#169）和 atomic write 缺失相關**

Orphaned .tmp files 表示 write 操作中途 crash。如果 store 用 rename-based atomic write（write to .tmp → rename to final），orphaned .tmp 代表 incomplete write。修 #169 只 filter .tmp 是 band-aid；root fix 是加 startup cleanup（delete orphaned .tmp on boot）+ write retry。

**Sib Z-E4：`api/analyze.js:44` prompt-injection guard 掃全文（#179）**

#179 列了但只標 P2。更深的問題：guard 的 regex/pattern 清單如果包含金融術語（如「保證獲利」、「內線」），dossier 裡的新聞引述或分析師報告可能觸發 false positive。這不僅是「benign text 中止分析」的問題，而是 **guard 的 precision 在金融 domain 可能很低**。

---

### 我反駁 Claude 初步分族的地方

**反駁 1：Claude 把 #59（anxietyMetrics large-holder delta 異質定義）放在 C 族（缺價），但它其實是 D 族（財報/數據定義口徑）問題**

#59 的核心問題不是 null/missing coercion，而是 `readLargeHolderPct`（`anxietyMetrics.js:430-440`）從 3 個 heterogeneous source（aggregate-level pct、level-15 row pct、un-leveled row pct）讀取 **定義不同的百分比**——有的是大戶持股比例、有的是特定 level 的持股占比。這些不是缺值問題，而是 **semantic mismatch**：把蘋果和橘子相減。應該歸在 D 族「數據定義口徑不揭露」，和 #153（季 ROE 不標季）同源。影響修法的方向：C 族的修法會 focus 在 null predicate，但 #59 需要的是 **source normalization layer**——把不同定義的 pct 轉成同一口径。

**反駁 2：Claude 把 #80（event correct=null 標「已驗證」）放在 G 族（UI），但它是 F 族（誠實性/freshness）問題**

`eventsPanelHelpers.js:93-95` 在 `correct === null`（unknown outcome）時回傳 `{ label: '已驗證' }`。這不只是 UI rendering 問題——它 **fabricates a verification status**。Event 的結果未知但被標記為已驗證，是 honesty violation，和 #77（RELAY_PLAN 冒充 current）、#78（Events 永遠 fresh）同屬 F 族「false claim」pattern。歸類影響修法優先級：在 G 族它被排在 #55 KPI scope 後面，但在 F 族它應該排 top 3——因為使用者可能根據「已驗證」的 label 加強對某類事件的信心，**直接影響未來的事件判斷決策**。

---

## Claude ground-truth 校驗（Round 1→2 之間 · 對 origin/main worktree b6ae37da8 實驗）

> Qwen `--local` 讀到落後 563 commits 的 feature branch，其「helper 不存在」是 stale-read 假象。Codex 已在 R1 line 17/219 自行更正並錨定 origin/main。以下是我對 Qwen 關鍵 breadth 宣稱的實測：

1. **Qwen `holdingMath.js:32` `?? 0` 塌 null → CONFIRMED（真 root）**：origin/main `src/lib/holdingMath.js:32-33` 確為 `return toNullableNumber(value) ?? 0`，被 `getHoldingCostBasis`(:42)/`getHoldingMarketValue`(:51) 用。Codex Batch 6「用既有 isMissingPriceLike/getHoldingDisplayMetric」**沒點名這個 leaf 塌陷點**——sweep 必須含它，否則 consumer 換 predicate 但 holdingMath 仍先把 null 變 0。
2. **31 個 file-local `toFiniteNumber` 副本 → CONFIRMED（比 Qwen 說的 26 更多）**：`HoldingSparkline/HoldingDrillPane/StockBreakdownSection/Daily*State/usePortfolioDerivedData` 等各自定義。Batch 6/7 sweep 要一次收斂到 canonical，非逐檔。
3. **`isUsableNumeric`(numericUtils.js:58) exported 但幾乎 0 caller → CONFIRMED**：wire 它、別再造新 predicate（Qwen E 正確）。
4. **#18 EPS 分歧 → 我方裁定**：`ytd-cumulative-derived` 分支（finmindPeriodUtils.js:123）**已有 decumulate**（`rawValue - priorStandalone`）。真 bug 是 line 130 `if (priorStandalone == null) return rawValue`——Q1/Q2 standalone row 缺時 fall-through 回 9M 累計值，**不是「沒有 decumulate」**。Codex R1「修 line 123 加 decumulate」framing 需更正為「補 null-prior 情境：缺前季 standalone 時或改抓、或明示 unverified 不當單季用」。這影響 Batch 7a 第一個 PR 的實作範圍。

## Round 2 · Codex · 2026-07-19 00:18 CST

> 裁決基準只用 `origin/main=b6ae37da8f734755844ab3043dee246e96f8fb46`；Qwen `--local` 舊 branch 的 helper-不存在結論不採用。以下是對 Round 1 的差分和解，不重寫 185 finding ledger；未被覆寫的 R1 batch scope、ID namespace、dependency 與 don't-fix disposition 繼續有效。

### 1. Qwen 13 個回歸陷阱逐條裁決

| Trap | 裁決 | `origin/main` 證據與進 batch 的防護 |
|---|---|---|
| **C-R1 · missing-price row 納入 HHI** | **反駁** | Qwen 的算術不成立：`calculateConcentration` 的 denominator 是有限正值列的 `totalValue`，weight 是 `row.value / totalValue`；即使錯把兩列 value 設 0，既有三列的 60% 不會變 40%，0 列只得到 0 weight（`src/lib/concentrationMetrics.js:72-107`）。但 finding #60 的「靜默排除」是真的：B6 仍新增 `excludedMissingPriceCount/coverage`，驗證 HHI 與 top weights 僅對 priced subset 計算且 UI 明示 N 檔未納入；不採用 Qwen 的「0 列會稀釋 HHI」理由。 |
| **C-R2 · totalPnl nullable 使 Dashboard sort NaN** | **反駁** | main runtime 的 per-portfolio shape 在 `usePortfolioDerivedData` 產生 `totalPnl/costedPnl/missingPriceCount`（`src/hooks/usePortfolioDerivedData.js:1442-1468`），overview 是 reduce（`:1493-1516`）；Qwen 所稱的 `DashboardPanel totalPnl sort` 在該 live path 不存在，而且 JS 的 `null - number` 是 numeric coercion，不是 NaN。B6 不把一個欄位在 number/null 間超載；改用 tri-state aggregate + `missingCount`，所有 comparator 必把 `value:null` 放尾且以 stable id tie-break，verification 加 3 portfolios（complete/partial/missing）固定順序。 |
| **C-R3 · todayPnl nullable 使百分比只加到 83%** | **反駁** | 現行 `summarizeDailyChanges` 已分開 `totalStocks`、direction counts、`missingTodayPnlCount`（`src/lib/dailyReportHelpers.js:148-174`）；live `AggregateDailySummary` 只顯示「追蹤 N／上漲 N／下跌 N／持平 N」，沒有 Qwen 所說的百分比計算，並在損益後明示缺 N 檔（`src/components/reports/AggregateDailySummary.jsx:64-72,127-142`）。B6 verification 仍鎖 `pricedCount + missingCount = totalCount`，未來若新增百分比只能用 `pricedCount` 作分母。 |
| **D-R1 · partial revenue row 使旺月暴動** | **反駁** | adapter 現在因任一 revenue/YoY/MoM 缺值整列丟棄（`src/lib/dataAdapters/finmindRevenueAdapter.js:43-64`），應改為只以 revenue 決定列是否可用；seasonality 的 missing month 根本不會被補 0，`monthAvgs` 只建立有 bucket 的月份（`src/lib/seasonalityMetrics.js:74-108`）。`revenueYoY=null` 也不等於 IPO 首月，故 Qwen 的 `isFirstPeriod` 推論不能當 filter。B7c 改加 coverage gate（最少年數/每月 observation count、best/worst 不得重疊；不足回 `insufficient_coverage`），保留有效 revenue，不用缺 YoY 臆測 IPO。 |
| **D-R2 · TWR 令 <1yr portfolio N/A** | **反駁** | 現行 30-day gate 是對整個 earliest-lot blended period（`src/lib/portfolioMetrics.js:70-83,89-122`），不是「每筆 lot 都須滿 30 天」；真正 TWR 也需要 period valuations/cash-flow boundaries，不是按 lot 年齡逐筆 gate。KPI 對不足 30 天本來就誠實顯示持有期不足（`src/components/overview/KpiCards.jsx:50-83`）。B7b 照 R1 改為 cash flow 完整才 XIRR（或有完整 valuation series 才 TWR）；資料不足顯示 N/A 是正確，不保留已知錯的 oldest-lot blended 數字只為填卡。 |
| **E-R1 · adjusted score 令歷史 threshold 漂移** | **採納** | `scoreRisk` 的 15/30/50% penalty threshold 是基於 raw history（`scripts/lib/podcast-scoring.mjs:309-346`）；切 total-return basis 必然改分布。寫入 B7b approach/verification：先 parallel-run raw vs adjusted 全回放、重校 threshold、保存 scoring schema/version 與 baseline，只有 direction/spread gate 通過才切 producer；不得拿新 basis 套舊 threshold。 |
| **E-R2 · dynamic universe 令無市日 CI 假失敗** | **反駁** | origin/main smoke 仍是 deterministic hardcoded `STOCKS`（`scripts/podcast-walk-forward-smoke.mjs:54`），且 top/bottom 缺資料只輸出 insufficient，不存在 Qwen 所說的 `assert spread > 0`（`:121-190`）。B7b 保留 deterministic fixture；若加 tracked-universe drift check，空/過小 universe 只能 warning + fallback，且在 `Math.min/平均` 前先斷 `sampleCount>=6`，不把無市日當模型退步。 |
| **F-R1 · AsOfLabel 暴露 RELAY_PLAN 過期** | **採納** | 這正是 honesty fix，不是要遮掩的 regression。RELAY_PLAN 仍含「現在／6–7月」及舊價位動作（`src/seedDataEvents.js:174-186`），live runtime 對 owner 或持有相關股票就顯示（`src/hooks/usePortfolioDerivedData.js:1692-1695`），卡片卻只 render title/summary、無 asOf（`src/components/events/RelayPlanCard.jsx:12-62`）。寫入 B12：seed 必有 explicit `asOf/status`；過 freshness window 預設不 mount，若保留則標「歷史計畫」+完整日期，不能只掛一個 AsOfLabel 繼續用 current 語氣。 |
| **F-R2 · staleTime 縮短打爆 quota** | **採納** | hook 現在 query key 含 portfolio/codes/date，但固定 1h、focus 不重抓（`src/hooks/api/useChipsOverview.js:31-59`）；endpoint 雖 cache-first，snapshot 缺 code 時會 live fetch（`api/chips-overview.js:7-11`），所以無條件縮 TTL 確有 quota 風險。寫入 B13：TTL 依 daily cadence + provenance/status，degraded 才短 TTL；focus refetch 需 stale gate、singleflight、每 session minimum interval與 server-side request budget，429 回 Retry-After/backoff；verification 斷 normal/degraded 4 小時切 tab的最大 call count，不硬抄 15m/2m 常數。 |
| **G-R1 · mock→skeleton 傷 perceived perf** | **反駁** | production 現在在沒 live sector flow 時送具體 mock headline/stat（`src/components/chips/ChipsPanel.jsx:128-155`），再以「示意資料」marker render mock flow（`:287-310`）；opacity/data attribute 不能把 portfolio-specific 假 claim 變成真資料。B13 仍採「demo 才可 mock」：有 provenance 的 last-known snapshot 可 immediate render 並標 asOf/stale；完全無真資料用固定高度 skeleton/neutral empty state避免 layout shift，測 first-contentful shell/CLS，但不拿假 4/4 換 perceived speed。 |
| **G-R2 · normalizeNumeric nullable 使 CSV 出現 null** | **反駁** | Qwen 指的 `LogPanel.jsx:166-167` 實際是 `buildTradeSignature` 把 qty/price stringify，不是 CSV export（`src/components/log/LogPanel.jsx:162-171`）；LogPanel 沒有 CSV export path。真正問題是 `normalizeNumeric` 把 missing 變 0且 formatter直接使用（`:89-113`）。B11 model normalization 保留 null，display formatter回 `—`；若未來/其他 exporter採用同 row，CSV missing cell 必輸出空欄並 RFC4180 escape，絕不能為 Excel「好用」捏造 0。 |
| **Z-R1 · chronological sort 覆蓋同日意圖** | **採納** | `detectTradeApplyWarnings` 現在完全照 input order mutation qty（`src/lib/tradeApply.js:70-104`）。寫入 B9（R1 已說 date + source order）：TradeDraft 必保留 `sourceIndex/sourceRowId`；跨日按 date 升冪，同日明確按 sourceIndex/使用者確認後的 order，不依賴引擎 sort stability。verification 覆蓋同日 sell→buy、buy→sell、跨日亂序及 drag reorder。 |
| **Z-R2 · batched shareholding 觸發 429** | **採納** | range 現在逐日 sequential，任一 hard error 最後丟整段（`src/lib/dataAdapters/twseShareholdingAdapter.js:218-251`），calendar fanout 上限 92（`src/lib/dataAdapters/twseOfficialUtils.js:317-328`）。B8 改 bounded queue而非裸 `Promise.allSettled`；concurrency/rate由 source policy控制，尊重 429 Retry-After + exponential backoff+jitter，保留已成功日期。verification 用 fake clock 斷 max in-flight、request spacing、429 retry與 91/92 partial rows；未實測前不把「約 5 req/s」寫死成官方契約。 |

### 2. 兩個重分類裁決

1. **#59：同意 Qwen，語義上由 C 移到 D，執行仍歸 B7。** `readLargeHolderPct` 會在 aggregate pct、level-15 pct、un-leveled pct 三種 definition 間依 priority選值，之後跨日期直接相減（`src/lib/anxietyMetrics.js:433-471`）；這是 definition/provenance mismatch，不是 null coercion。為保 185 ledger 的 immutable ID，PR/checklist 仍寫 `C-#59`，但 family owner 標為 `D/financial semantics`。B7 verification 要求同 definition 才產 delta，否則 `{status:'incomparable'}`。
2. **#80：同意 Qwen，語義上由 G 移到 F，執行仍歸 B12。** `correct===null` 在 closed/past 直接回「已驗證」（`src/lib/eventsPanelHelpers.js:92-102`），EventCard 又原樣 render label（`src/components/events/EventCard.jsx:200-231`），確實是在 fabricate domain verification status。ledger ID 保留 `G-#80`，family owner 改 `F/honesty`；F user-impact top 3 改為：① #77/#78 stale RELAY_PLAN，② **#80 unknown→verified**，③ #29 false-live badge。B12 因此在 B5 primitive完成後提早執行，不再排在一般 UI cleanup。

### 3. Claude-confirmed breadth 吸收

#### B6/B7 · numeric leaf 與 31 個 local copies

- **`holdingMath.js` 是 B6 必修 leaf，不再只寫「consumer 用 predicate」。** `toFiniteNumber(value) { return toNullableNumber(value) ?? 0 }`（`src/lib/holdingMath.js:32-33`）被 cost-basis/market-value（`:41-51`）使用；B6 approach 改為：missing-price classification 必在乘法前完成，nullable price/value不能先塌 0；`getHoldingDisplayMetric/isMissingPriceLike` 守 consumer，`isUsableNumeric` 守 producer/adapter boundary（`src/lib/numericUtils.js:58-60`）。合法的「缺值採 0」只能在具名 domain fallback 出現，不得再叫模糊的 `toFiniteNumber`。
- **Touched-files expansion（31 個 file-local declaration，B6/B7 numeric sweep 全數列入 audit/replace-or-explicit-fallback；canonical `src/lib/numberSelection.js:48` 不在此 31）：** `agent-bridge-standalone/workers/morning-note-worker.mjs:52`、`api/_lib/retry-with-backoff.js:7`、`src/components/holdings/HoldingDrillPane.jsx:161`、`src/components/holdings/HoldingSparkline.jsx:14`、`src/components/reports/DailyPartialState.jsx:103`、`src/components/reports/DailyReadyState.jsx:58`、`src/components/reports/DailyReportPanel.jsx:244`、`src/components/reports/DailyWaitingState.jsx:38`、`src/components/reports/StockBreakdownSection.jsx:79`、`src/hooks/useDailyAnalysisWorkflow.js:358`、`src/hooks/usePortfolioDerivedData.js:67`、`src/lib/anxietyMetrics.js:16`、`src/lib/dailyPrintPayload.js:315`、`src/lib/dashboardHeadline.js:9`、`src/lib/dashboardHeadlineEngine.js:15`、`src/lib/dataAdapters/finmindTargetsMapper.js:39`、`src/lib/dataAdapters/finmindValuationAdapter.js:17`、`src/lib/finmindPeriodUtils.js:1`、`src/lib/holdingMath.js:32`、`src/lib/holdingsActionRail.js:3`、`src/lib/holdingsFilters.js:1036`、`src/lib/institutionalStreak.js:9`、`src/lib/knowledgeAvailability.js:15`、`src/lib/overviewCompare.js:4`、`src/lib/peerRanking.js:23`、`src/lib/priceDeviation.js:3`、`src/lib/seasonalityMetrics.js:1`、`src/lib/stockClassifier.js:259`、`src/lib/todayPriorityRanking.js:121`、`src/lib/valuationEngine.js:4`、`src/lib/x1ZScore.js:9`。
- **Ownership：** B6 收 holding/report/dashboard/UI aggregate copies；B7 收 anxiety/FinMind/valuation/seasonality/score copies；兩個 config/worker helper若 0 fallback 是必要契約，改名成 explicit fallback helper並以 null/boolean/array/`'0'` fixture證明，而不是盲目 nullable 化。Verification 另加 `git grep` gate：domain files不得新增 file-local `toFiniteNumber`，canonical import + `isUsableNumeric` caller count必大於 0。

#### Z-E2 · 五個 store 的 default authority

- **歸 B4 persistence/storage authority。** `createHybridStore` 未傳 fallback 時沿用 `DEFAULT_PRIMARY_STORE`（`api/_lib/hybrid-store.js:417-427`），而 default 是已 disconnected 的 `vercel`（`api/_lib/singleton-store.js:24-39`）。缺口涵蓋同檔三個 store：brain、portfolio-events、portfolio-holdings（`api/_lib/brain-store.js:58-92`），另有 analysis-history（`api/_lib/analysis-history-store.js:85-95`）與 chips-snapshot（`api/_lib/chips-snapshot-store.js:66-77`）。
- B4 touched/approach 增列這五個 store，逐一傳 `storagePolicyFallback:'gcs'`（對齊已遷移的 portfolio-snapshots `api/_lib/portfolio-snapshots-store.js:71-82`）；unset env 必 resolve GCS、零 Vercel call，explicit `local/vercel` 仍只依已拍板 emergency rollback policy處理並 loud warning。只 console.warn 但繼續 default Vercel不算修好。

#### C-E3 · portfolio snapshot MDD guard

- **#778 fully-priced guard未完整覆蓋 invalid totalValue。** `isFullyPricedSnapshot` 只驗 pricing/asOf/degraded/missingPriceCount（`api/_lib/snapshotPricingQuality.js:25-30`），不驗 `totalValue`；而 snapshot normalization 會把 `null` 透過 `Number(null)` 塌成 0，不是 Qwen 所說的 NaN（`api/_lib/portfolio-snapshots.js:54-70`）。MDD loop雖跳 non-finite，0 仍可進 zero-peak/100% drawdown path（`:451-468`）。
- 歸 **B6 producer/quality contract**：snapshot write/schema與 `isFullyPricedSnapshot` 必同時要求 usable numeric total；`holdingsCount>0` 時 `totalValue` 必 >0，empty portfolio 的真 0 另以 explicit empty status處理。Verification：`pricing complete + missingPriceCount=0 + totalValue=null/'--'/NaN` 一律 rejected/unpriced；不得正規化成 0 equity point。

### 4. #18 最終裁定：concede，改 framing 與 B7a scope

- **Concede Claude。** `ytd-cumulative-derived` 已在 `src/lib/finmindPeriodUtils.js:123-145` 做 `rawValue - priorStandalone`；R1「在 line 123 加 decumulate」描述撤回。真正危險是 `priorStandalone==null` 直接回 raw cumulative（`:130`）。
- 再補一個同根 sibling：`sumPriorStandaloneMetrics` 對缺季是 `continue`，只要任一前季有值就回 partial sum（`src/lib/finmindPeriodUtils.js:78-87`）；Q3 若只有 Q1，仍會用 `9-2=7` 冒充 Q3。B7a 必要求 Q2/Q3/Q4 的 prior quarter chain **完整**，不是 `hasValue` 即可。
- **實作契約：** Q1 可 standalone；Q2+ 若能由完整前季 standalone/cumulative chain推導才輸出單季值；缺任一必要 prior先擴查同年度 rows，仍缺則該 metric回 null並加 `missing-prior-standalone`/`unverified-cumulative` provenance，禁止 raw 9M 值進 EPS_TTM/PER/target/prompt。Tests：`[2,5,9,12]→[2,3,4,3]`；Q3=9且 Q2缺→null/unverified；只有 Q1存在時 Q3不得變7；EPS-appears-standalone例外需保持既有 fixture。
- 因此 B7a 已不是「line 123 單行 decumulate + #16」的小 PR；要碰 normalizer contract、downstream nullable與回歸 fixture。這直接改變 D4 的首 PR 裁定。

### 5. D4 排序對決：concede，第一個 PR 改 B6a missing-price aggregate

**定案：第一個可合併 PR 是 B6a，不是 B7a。**

- 對 35–45 歲上班族，首頁/每日收盤的「今日盈虧」是當天最可能直接觸發加減碼的數字；`generate-daily-analysis` 仍以 `Number(change.todayPnl)||0` sum，但另算 missing count（`api/cron/generate-daily-analysis.js:2467-2481`），尚未形成不可誤用的 tri-state producer。EPS/PER 與 podcast 假報酬同樣嚴重，但曝光較週期性，且多半在研究/節目判斷時才使用。
- B6a 可保持小而完整：共用 daily aggregate producer回 `{status,value,pricedCount,missingCount,totalCount}`，cron/UI/insider-compressed consumer一起接上，補 all-missing/partial/legit-zero tests；先不把 31-copy sweep、全部 holdings surface與 CSS 混進首 PR。B6b 再做 `holdingMath` + 31-copy/predicate sweep。
- B7a 經 #18 裁定後須處理 incomplete prior chain、nullable provenance與 #16 adjusted-return basis，已不是更小更快的修。故以「更常驅動當日錯誤交易」+「B6a scope更小、能先落地」兩個判準，**B6a-first 勝出**。

### 6. 和解後最終 14 batch（一句話 summary）

| Batch | 最終一句話 summary |
|---|---|
| **B1 · Canonical portfolio identity/IDOR** | 以 claim owner + stable portfolio identity 原子授權並遷移 dynamic namespace；仍是 decision-gated Gate 0，不用 naive requirePortfolio 斷 multi-persona。 |
| **B2 · Server trust boundary** | 共用 fail-closed auth/operator/path/telemetry primitive，一次封住 test bypass、traversal與跨 tenant diagnostics。 |
| **B3 · Cron/deploy control plane** | Cron secret、cross-process fenced lock、partial outcome及可恢復 deploy state machine一起收口，C-#7 維持 no-code close。 |
| **B4 · Persistence/storage authority** | 用 server generation/CAS 保 state transaction，修 empty/backup/cloud atomicity，並把 brain/holdings/events/history/chips 五 store 的 unset fallback從 Vercel改 GCS。 |
| **B5 · Strict date/walk-back/asOf** | 共用 strict ISO round-trip、typed walk-back、resolved trading day與 retry-on-success ritual contract，供後續 truth surfaces使用。 |
| **B6 · Missing-price tri-state** | **首 PR B6a** 先修今日盈虧 tri-state producer/consumers，B6b 再收 holdingMath、31-copy numeric sweep、HHI coverage、snapshot totalValue quality與所有 holdings/export honesty。 |
| **B7 · Financial semantics/adjusted return** | #59 definition normalization、#18完整 prior-chain decumulate、adjusted/total-return basis、XIRR/seasonality/unit/label與 scoring recalibration共用 provenance contract。 |
| **B8 · External adapters** | Typed nullable/provenance result + newest-N range + dedupe + rate-aware bounded queue保留 partial success，429不打爆官方源。 |
| **B9 · TradeDraft/apply** | CSV/OCR/manual統一成帶 source order的 TradeDraft，跨日 chronological、同日守使用者順序，apply atomic且 audit outcome明示。 |
| **B10 · Daily/research honesty** | Accuracy/freshness/visibility domain state貫穿 producer→prompt→READY/SSE，nullable與 timeout/error都不再變綠或變假字串。 |
| **B11 · Trade-audit/LogPanel** | Tagged audit schema + cursor/summary + truthful nullable projection，缺 qty/price顯示破折號、未來 CSV缺值留空不捏造 0。 |
| **B12 · Events/news/watchlist** | 提升為 F honesty lane：先修 #80 unknown verification與 stale RELAY_PLAN，再統一 trading-day event state、news identity與 watchlist asOf。 |
| **B13 · Chips pipeline** | 單一 provenance state貫穿 snapshot/cache/query/portfolio UI，以 status-aware refetch budget防 stale與 quota，production unavailable禁用具體 mock。 |
| **B14 · Runtime authority/shell/a11y** | 最後拍板 live/dead authority；dead branch整族刪或 close，live shell state/ErrorBoundary/a11y獨立修，不為 dead code補假行為。 |

### 7. 最終執行順序

1. **Gate 0（並行 decision lane）：B1**；未滿 multi-persona trigger不開實作 PR，但 B11 API與 B13 non-primary restoration持續標 blocked-on-B1。
2. **PR 1：B6a**（#37/#40 daily missing-price aggregate producer + UI/cron/insider consumer + tri-state tests）。
3. **PR 2：B7a**（#18完整 prior chain + #16 adjusted-return provider；依本 Round 新 scope）。
4. **B2** trust boundary。
5. **B4** persistence/storage（含 Z-E2 五 store GCS fallback）。
6. **B3** cron/deploy control plane（配 VM窗口）。
7. **B5** strict date/walk-back/asOf primitives。
8. **B6b** holdingMath + 31 local numeric definitions + HHI/snapshot/all-surface sweep。
9. **B12a** honesty-first slice（RELAY_PLAN #77/#78 + reclassified #80），因此 #80 成為 F top 3且在一般 events UI工作前落地。
10. **B7b → B7c** benchmark/podcast/XIRR recalibration，再做 labels/seasonality/overview；完成 financial schema後才放行 B8。
11. **B8** adapters。
12. **B9** TradeDraft/apply。
13. **B10** Daily/research（需 B5+B6）。
14. **B12b/c** event trading-day lifecycle、news/watchlist（需 B5）。
15. **B13** Chips（需 B5；non-primary full restoration另等 B1）。
16. **B11** LogPanel UI可在 B9 後做；API cursor/scope最後仍等 B1。
17. **B14** runtime/dead cleanup + live shell/a11y，永遠最後避免和 domain PR衝突。

### Sign-off

**我同意 Round 2 和解後的計畫含 #18 裁定/排序/重分類，保留意見：無。**

## Round 2 · Qwen · 2026-07-19 01:05 CST

> 基準 origin/main=b6ae37da8（已驗 `git rev-parse HEAD`=b6ae37da8f734755844ab3043dee246e96f8fb46）。R1 `--local` 落後 branch 的「helper 不存在」結論全部作廢；以下只對 Codex R2 **反駁**我的 8 條逐條裁定，再列 3 個和解計畫的落地 gap。

### A. Codex 反駁逐條裁定

**C-R1 · HHI 稀釋 → concede**

`concentrationMetrics.js:78` 的 `if (!Number.isFinite(value) || value <= 0) return null` 確認在 HHI 計算前就把 0/非有限值列濾掉。`resolveHoldingValue`(:13-23) 對 `holding.value == null` 走 `getHoldingMarketValue(holding)` 而非直接塌 0；即使上游先算出 value=0，filter 仍排除。我的「0 列 weight 稀釋 HHI」算術不成立。Codex 仍採納 finding #60 的「靜默排除需明示 excludedMissingPriceCount/coverage」，這是正確的——HHI 數學沒問題，但使用者不知道 N 檔未納入。

**C-R2 · totalPnl sort NaN → concede**

`grep 'sort.*totalPnl|totalPnl.*sort'` 全 src/ 零結果。`usePortfolioDerivedData.js:1493` 的 `overviewTotalPnl` reduce 用 `sum + portfolio.totalPnl`，`null + number = number`（JS coercion），不會 NaN。DashboardPanel 不存在 totalPnl 排序路徑。Codex 對 live path 的描述完全正確。

**C-R3 · todayPnl 83% → concede**

`AggregateDailySummary.jsx:64-72` 只 render raw counts（「追蹤 N 檔」「上漲 N」「下跌 N」「持平 N」），沒有百分比計算。`summarizeDailyChanges`(:148-174) 已分開 `totalStocks`/direction counts/`missingTodayPnlCount`，且 `:127-142` 明示「N 檔今日無報價，未計入」。我 R1 假設有百分比計算是錯的。

**D-R1 · partial revenue 旺月暴動 → concede**

`finmindRevenueAdapter.js:56` 確認 `if (revenue == null || revenueYoY == null || revenueMoM == null) return null`——任一缺值整列丟棄，不是只缺 YoY 仍保留 revenue。Codex 的 B7c coverage gate（最少年數/observation count）方向正確。我 R1 的 `isFirstPeriod` 推論也不成立：`revenueYoY=null` 不等於 IPO 首月。

**D-R2 · TWR <1yr N/A → concede（帶 note）**

`portfolioMetrics.js:71` 的 `holdingDays < minHoldingDays` gate 是對 blended portfolio（最早買入日）不是逐筆 lot。`calculateAnnualizedReturnFromHoldings`(:91-130) filter 出 `getHoldingTotalCost > 0 && !isMissingPriceLike` 後取最早日期。Codex 描述正確。

**Note for B7b：** `earliestPurchaseDate`(:119-124) 用全部 eligible holdings 的最早日期，但 `cost`/`value`(:112-113) 含新買持股。Portfolio 有一筆 3 年老小部位 + 昨天買的大部位時，annualized 分母用 3 年但分子含昨天買的——方向正確但 magnitude 有偏。XIRR 修正已在 B7b scope，不阻塞。

**E-R2 · dynamic universe CI 假失敗 → concede**

`podcast-walk-forward-smoke.mjs:54` 確認 `STOCKS` 是 10 檔 hardcoded fixture，不是 dynamic tracked universe。`:171-177` insufficient 時只 output 不 exit(1)。`:183-186` top>bottom 打 ✅、否則 ⚠️，沒有 `assert spread > 0`。CI 不會因無市日假失敗。

**G-R1 · mock→skeleton → concede（帶 note）**

`ChipsPanel.jsx:136-155` 確認 production 在無 live sector flow 時 render mock flow（`CHIP_FLOW`），並帶 `CHIPS_FLOW_MOCK_LABEL` marker（`:293-300`）。`:139-143` 在 `isStorageDegraded` 時正確用 `'—'`。B13「demo 才可 mock」方向正確。

**Note：** 我的 original concern 核心是 portfolio-specific mock magnitude（如「4/4 族群流入」）在 production 出現，不是 generic skeleton。B13 的 `production unavailable禁止具體 mock` 直接處理這條。

**G-R2 · normalizeNumeric CSV → concede**

`LogPanel.jsx:162-171` 確認是 `buildTradeSignature` 把 qty/price stringify 供 UI render，不是 CSV export path。LogPanel 沒有 CSV export。我 R1 把 render path 誤判成 export path。B11「model 保留 null、display 回 —、未來 CSV 缺值留空」正確。

**F-R1/F-R2/Z-R1/Z-R2（採納項）· confirm**

四條全部 verify 過 origin/main code：RELAY_PLAN(:174-186) 含「現在/6–7月」語氣、RelayPlanCard(:12-62) 無 asOf render、useChipsOverview(:36) 固定 1h staleTime、tradeApply(:78-103) 照 input order、twseShareholdingAdapter(:218-251) 逐日 sequential。

### B. 和解計畫 3 個落地 gap

#### Gap 1 · B7a null-return 在 B7b/c merge 前會 propagation 到未 sweep 的 downstream consumer

**情境：** B7a 修 `finmindPeriodUtils.js:130`，`priorStandalone == null` 時回 `null + provenance` 而非 raw cumulative。但直接下游 consumer：
- `finmindFundamentalsMapper.js:106,310`（ROE/EPS display label）
- `stockSignalsBatch.js:241`（signal scoring input）

在 B7a touched-files 裡**沒有**，要等 B7b/B7c。

**壞掉：** B7a merge 後、B7b merge 前，normalized EPS 對 broken prior-chain 回 null。如果 `finmindFundamentalsMapper.js` 的 consumer 仍用 `Number(null) || 0`（或類似 coercion），PER 計算收 0 → display `PER = Infinity` 或 crash。`stockSignalsBatch.js:241` 若拿 null EPS 進 scoring，dimension score 可能變 NaN → total score NaN → ranking 亂掉。

**修法：** B7a PR scope 必須**增列**兩個下游 consumer 的 immediate null-safe guard（`if (normalized[metric] == null) { provenance = 'missing-prior'; /* skip scoring / display — */ }`），不是完整重構（那是 B7b/c 的事）。Evidence：`generate-daily-analysis.js:2593` 的 `Number(item.changePct || 0).toFixed(2)` 配 eslint-disable `grandfathered/2026-06-21 (ROOT-A pending migration)` 證明 team 已知 null→0 coercion 但未 systematic 處理。B7a 不能只修 producer 端。

#### Gap 2 · B6a 的 AI prompt consumer（generate-daily-analysis.js:2577-2600）不在 explicit touched-files

**情境：** B6a 修 `generate-daily-analysis.js:2475` 的 `Number(change.todayPnl) || 0` 成 tri-state aggregate。`totalTodayPnl` 之後被傳入：
- `buildDailyAnalysisRequest`(:2580) → AI prompt body（LLM 收到的「今日盈虧」字串）
- `buildDailyReport`(:2689) → stored report JSON（前端 DailyReadyState render）

B6a roadmap 寫「cron/UI/insider consumer」，但 `buildDailyAnalysisRequest`（:2577-2600 組 LLM context）沒被 explicit 列出。

**壞掉：** 如果 B6a 把 `totalTodayPnl` 改成 `{status:'partial', value:2000, pricedCount:25, missingCount:5}` 但 `buildDailyAnalysisRequest` 仍用 template literal `組合今日盈虧 ${totalTodayPnl}`，AI 收到「組合今日盈虧 [object Object]」→ LLM 產出不可預測的 hallucinated P&L 描述。`buildDailyReport`(:2689) 把同一 shape 寫進 report JSON，前端 `DailyReadyState.jsx` 的 `formatSignedRoundedLocale` 收到 object 也會壞。

**修法：** B6a touched-files 增列 `buildDailyAnalysisRequest`（:2577-2600 區間）和 `buildDailyReport`（:2689 區間）。Verification 加：AI prompt body 含 missing holdings 時必含「N 檔未計入」字串、不得含 `[object Object]` 或 `NaN`；stored report JSON 的 `totalTodayPnl` 欄位必為 `number | null`，不得為 object。

#### Gap 3 · B6b verification 是 mechanism check 不是 user-visible outcome check

**情境：** Codex R2 給 B6b 加的 verification 是 `git grep` gate：domain files 不得新增 file-local `toFiniteNumber`，canonical import + `isUsableNumeric` caller count 必大於 0。這是 mechanism check——確保 code pattern 正確，但**不驗證使用者看到的數字對不對**。

**壞掉：** 31 個 file 各有不同的 null→0 行為。例如 `anxietyMetrics.js:16` 的 local `toFiniteNumber` 用在 `largeHolderPct` point change 計算（`:433-471`），若 local version 把 null→0 但 canonical `toNullableNumber` 回 null，replace 後大戶比例從 0 變 null，UI 可能從「0%」變「—」。這是**正確的誠實行為**，但使用者看到數字突變可能以為系統壞了。如果沒有 per-file fixture，PR review 時無法判斷每個 replace 的 user-visible effect。

**修法：** B6b 每個 touched file 至少一個 minimal fixture：input 含 null/missing-price scenario，assert output 的 user-visible value（display label、aggregate number、or null/—）。例如 `anxietyMetrics.js` fixture：input 含 null largeHolderPct → output 必有 `status:'incomparable'`、display 不得出現 `0%`。31 個 file 各一個 fixture，加起來不超過 200 行測試。

### C. 簽字

**我簽字同意 Round 2 和解計畫（含 batch 分組 / 排序 / #18 裁定 / #59#80 重分類），保留意見：B7a scope 必須增列 finmindFundamentalsMapper.js:106,310 與 stockSignalsBatch.js:241 的 immediate null-safe guard（Gap 1）；B6a touched-files 必須增列 buildDailyAnalysisRequest :2577-2600 和 buildDailyReport :2689 區間（Gap 2）；B6b verification 必須含 per-file user-visible fixture 不能只靠 git grep（Gap 3）。三條都是 scope/verification 增補，不改 batch 分組或排序。**

## Round 3 · Codex · 2026-07-19 00:35 CST

> 基準 `origin/main=b6ae37da8f734755844ab3043dee246e96f8fb46`。

1. **Gap 1 — 反駁，不併入 B7a：** `finmindFundamentalsMapper.js:221,234-251,309-310` 已以 nullable EPS 與 netIncome/equity guards 輸出 `null`，沒有 `Number(null)||0`；`stockSignalsBatch.js:239-255` 是營收文字、`:297-307` 以 `toNullableNumber` guard 估值，整檔沒有 EPS/ROE scoring consumer，因此 `:241` 所稱的 PER=Infinity / score NaN 路徑在此基準不存在。
2. **Gap 2 — 接受併入 B6a scope/verification：** 除 `api/cron/generate-daily-analysis.js:2580,2689` call sites，touched-files 必須納入真正 consumer contract `src/lib/dailyAnalysisRuntime.js:2578-2675,3001-3057`，將 tri-state aggregate 解包為 prompt 的 scalar value + missing note、report JSON 的 `number | null`；verification 必斷 partial prompt 同時含格式化數值與「N 檔未計入」，且不含空白損益、`[object Object]`、`NaN`，stored `totalTodayPnl` 不得為 object。
3. **Gap 3 — 接受併入 B6b verification：** 保留既有 `git grep` mechanism gate，並為 31 個 touched file 各補至少一個 null/missing-price minimal fixture，直接 assert 寫出的 display/aggregate/`null`/`—` user-visible value，測試增量總計 `<200` 行。

**我最終簽字同意含 Qwen 3 gap 逐項裁定的完整計畫，保留意見：Gap 1 所指 consumer path 在指定基準不存在，故不納入 B7a；Gap 2、Gap 3 按上列定版。**

---

## Round 3 · Claude · 2026-07-19（合成 + Gap 1 對決裁定 + 最終簽字）

> 基準 origin/main=b6ae37da8。三方 Round 1-2 已收斂，Codex R3 接受 Qwen Gap 2/3、反駁 Gap 1。以下是我對 Gap 1 分歧的 on-record 裁定（per Protocol §3 對決 + verify-before-apply）與最終簽字。

### Gap 1 對決裁定：Codex 對，不加入 B7a

實測 origin/main worktree：
- **`finmindFundamentalsMapper.js`**：`quarterlyEps: eps`，其中 `eps = latestFinancials ? toNullableNumber(latestFinancials.EPS) : null`——EPS 輸出**已是 nullable null**，不是 `Number(null)||0`。B7a 讓 normalizer 回 null 時，此 mapper propagate null 而非 0。
- **`stockSignalsBatch.js:216,263,295`** 註解明寫「Route through canonical helper / toNullableNumber so [null stays null, not 0]」，且整檔無 EPS/ROE scoring consumer。
- 結論：Qwen Gap 1 所稱「PER=Infinity / score NaN」路徑在此基準**不存在**。**Gap 1 不併入 B7a**（Codex R3 正確）。
- **但保留一條 sibling**：`computeRoe(netIncome, equity)`(finmindFundamentalsMapper.js:106) 無 `equity===0` guard → `netIncome/0=Infinity`。這是**另一條**（Qwen R1 Sib D-E1），屬 B7 D-family financial-semantics 既有 scope，不是 Gap 1 的 B7a null-propagation 加項。

### 最終定版（三方全簽）
- **Gap 1**：不加入 B7a（裁定 Codex 對）。computeRoe equity===0 留 B7 D-scope。
- **Gap 2**：併入 B6a，touched-files = call sites `generate-daily-analysis.js:2580,2689` + 真 consumer contract `src/lib/dailyAnalysisRuntime.js:2578-2675,3001-3057`（Codex R3 精化）；verify partial prompt 同含格式化數值 + 「N 檔未計入」，不含 `[object Object]`/`NaN`，stored totalTodayPnl 為 number|null。
- **Gap 3**：併入 B6b，git grep gate + 31 file 各一 user-visible fixture（<200 行）。
- Batch 分組、排序、#18 裁定、#59/#80 重分類：三方一致，無異議。

### Sign-off
**我最終簽字同意含 Gap 1 裁定（不入 B7a）、Gap 2（入 B6a）、Gap 3（入 B6b）的完整計畫，保留意見：無。**

三方 sign-off 齊全 → 計畫 LOCK（Protocol §4 consensus gate 通過）。

## Round 2 · Codex · B12a

> 實驗基準：`fix/b12a-events-honesty` HEAD `d9fdfab7` 對 `origin/main`（PR #819）；與 task packet 的 `6fe70f4a` 不同，以實際 worktree/PR head 為準。前提：只有在系統能證明該事件仍在有 SLA 的自動驗證 queue 裡時，`待驗證` 才是真的。

### #80 hostile review

1. **[blocker, 10/10] `待驗證` 對 `closed/past + correct:null` 不是通用真話。** `src/lib/eventsPanelHelpers.js:92-105` 只看 `status/correct`，但 `src/hooks/useEventLifecycleSync.js:157-170` 只會驗證 `tracking`；`:172-181` 會把 90 天仍缺 pred 或 baseline 的事件關成 `closed` 且留下 `correct:null`。Input = `status:'closed', autoClosed:true, correct:null` → 用戶看到「待驗證」，但它之後永遠不再進驗證器。我若是 35–45 歲上班族，會解讀成「系統已排程，過幾天會出結果」；舊事件數月仍如此，只會讓我以為 job 壞了。現有 model 下建議 label = **`未驗證`**（不承諾未來）；`已結束` 只說 lifecycle、沒說 verdict；`無法驗證` 只能在新增 `verificationStatus:'unverifiable' + reason` 後使用。

2. **[blocker, 10/10] direct consumer 沒漏，semantic consumer 漏了三組。** `getReviewMeta()` 的 import 只有 `src/components/events/EventCard.jsx:15,33`，但別處自己重算 review status：
   - `src/lib/eventCountdown.js:33` 只看日期就設 `autoReviewReady`；`src/components/events/EventCountdownBadge.jsx:42-68` 無視 `status/correct` 追上「待驗證」，`src/components/events/EventCard.jsx:198-231` 又 render 一次。Input = 六天前、`closed + correct:true` → 同一張 card 同時出現「驗證命中」與一至兩個「待驗證」；`closed + null` 則最多連續出現三次「待驗證」。
   - `src/lib/promptTemplateCatalog.js:270-301,384-389` 雖然 detail row 已將 null 寫「尚未驗證」，header 仍用 `pastEvents.length` 寫「已驗證（N 筆）」。Input = 1 筆 closed+null → 同一份週報 prompt header 說已驗證，row 說尚未驗證。
   - `src/lib/weeklyPdfBuilder.js:72-81,123-148,271-275,344-347` 以 `isClosedEvent` 當 verified；而 `src/lib/eventUtils.js:11-13` 的 closed predicate 完全不看 `correct`。Input = closed+null → PDF 「已驗證事件」表格與 insider summary 都把它當已驗證。PR #819 若宣稱修掉整個 false claim，目前是過度宣稱；它只修 EventCard 的其中一顆 chip。

3. **teeth test 只咬 helper literal，沒咬 user-visible state machine。** `tests/lib/eventsPanelReviewMeta.test.js:7-43` 的 strict boolean/null matrix 對 pure helper 夠基礎，但「never emits `已驗證`」只能防舊字串，不能證明新字串真實。必補：(a) `closed+autoClosed+correct:null` 終態不得暗示排程；(b) `closed+correct:undefined` 直接斷言中性 label；(c) EventCard 的 verified old event 不得出現任何「待驗證」、unverified old event 不得重複 chip；(d) weekly prompt/PDF 中 closed+null 必歸「未驗證」。

### #77/#78 RELAY_PLAN root cause 與正確修法

4. **[P1 honesty, 10/10] root cause 不是缺 asOf badge，是把有時效的操作計畫建模成 timeless seed singleton。** `src/seedDataEvents.js:174-271` 同時寫「現在（3月）」、`3/18`、`5–6 月`、`6–7月`、具體買賣價、停損、「出場管理」；直接違反 `CLAUDE.md` §gotcha seedData（原 claude.md seedData 節）「seed 只能放固定事實，不准 deadline/status」。`src/components/events/RelayPlanCard.jsx:5,12,49-61,88-124` 直接 import singleton，所以 component 連收一筆新 plan/asOf 都做不到。

5. **[P1 honesty, 10/10] 現行 visibility/freshness 沒有任何 plan freshness 語意。** canonical runtime 的 `src/hooks/usePortfolioDerivedData.js:1692-1695` 只因 owner 或持有三檔之一就顯示；route shell 的 `src/hooks/useRouteEventsPage.js:16-35` 更是對所有 portfolio 無條件 `showRelayPlan:true`。Input = 任意新用戶開 `/events` → 看到「用緯創賣出資金、完成約 17 張」（`src/seedDataEvents.js:263-269`），像自己當前部位。`src/components/events/EventsPanel.jsx:29,99-106` 的「資料狀態」只是 dossier-level `staleStatus`，route 沒傳就 default `fresh`；它不能為 plan 背書，卻視覺上把 3 月 plan 洗成 fresh。

6. **根修選 data-driven，freshness-gate 是必要但不足，不建議只補快照 label。** 正確 contract 是 `RelayPlanCard({ plan })`，`plan` 必有 `asOf`, `validUntil`, `status: active|expired|superseded`, `source`；current Events panel 只 mount `active && today<=validUntil`。動作內容從使用者儲存計畫/策略資料來，不再從 seed import。當下若還沒有 persisted producer，誠實的 interim 是**預設不 mount 這份 legacy plan，保留 component 等新 source**；不是讓 expired action copy 掛一顆 asOf 後繼續當 hero。若 user 認為有回顧價值，可另放 history/collapsed 且明寫「歷史計畫快照 · 截至 YYYY-MM-DD · 已失效」；這個**是 user 需拍板的 product 選擇**。「過期 plan 不得僅當 current 顯示」不需要拍板，是 honesty invariant。

### #84 calendar-days 與其他 events 假象

7. **[P1 correctness, 10/10] lifecycle 與 badge 都用 calendar days。** `src/hooks/useEventLifecycleSync.js:111-118,151-168` 以 millisecond/24h 決定 90 天 close 與 3 天 review；`src/lib/eventCountdown.js:14-33` 雖然註解寫「MARKET days」，實際 call `calendarDaysBetween`。Input = 事件週五進 tracking，週一打開 app → Fri→Mon 被算 3 天，只有 1 個交易日價格就 auto-review；若逢 2026-06-19 端午休市加週末，假觀察窗更長。可重用 `src/lib/market.js:73-80,139-160` 的 holiday-aware primitive，但應抽出無「server day 必須是 trading day」限制的 `countTradingDaysBetween(startExclusive,endInclusive)`，lifecycle 與 countdown 共用同一個 selector。

8. **[P1 honesty, 9/10] event page 的 fresh badge 不代表 events/plan fresh。** `src/hooks/usePortfolioPanelsContextComposer.js:274-292,627-635` 把 holdings dossier 最差 freshness 當 events `staleStatus`；route path 又因 `src/hooks/useRouteEventsPage.js:23-35` 沒傳而落到 `src/components/events/EventsPanel.jsx:29` 的 `fresh`。Input = 事件 feed/plan 沒 asOf，但 holdings dossier fresh 或 route shell 預設 → 用戶看到綠色 fresh，無法得知事件來源更新日。要把 event feed freshness、relay-plan validity、holding dossier freshness 分開，不可用一顆合計 label 背書三種資料。

### PR 切法 / 順序

**共 3 PR，不要把 RELAY_PLAN 塞回 #819：**

1. **PR 1 = #819 / #80**：維持獨立，但 label 改 `未驗證`，補 autoClosed 終態 + EventCard 不矛盾/不重複的 teeth test；PR body 不得宣稱全 surface 已修。
2. **PR 2 = #77/#78 RELAY_PLAN honesty**：獨立，拔掉 runtime 對 static seed singleton 的依賴，改 typed/validated plan prop + validity gate；legacy 計畫立即不當 current mount。**需 user 拍板**過期快照是完全移除，還是留在明確的 history 區；我建議 default 移除當前顯示、history 只在 user 真有回顧需求時保留。
3. **PR 3 = #84 review state machine**：trading-day observation window，並讓 EventCountdown/EventCard/weekly prompt/PDF 共用一個 `pending|tracking|verified_hit|verified_miss|unverified|unverifiable` selector；測 Fri→Mon、midweek holiday、verified old event、closed-null 全 surface。

Verification note：PR #819 GitHub CI 當下 `verify-local` 仍 pending。此 worktree 沒有 `node_modules`，直接 `npm run test:run` 失敗為 `vitest: command not found`；嘗試復用 sibling worktree runner 又因 Vite 無法從此 worktree resolve `@testing-library/*` 而無法執行，不把測試宣稱為已通過。

## Round 3 · Qwen · B12a

> Qwen 開始時基準為 `d9fdfab7`；它 review 期間 branch 另有流程 commit/push `e814e6e0`（「待驗證」→「未驗證」 + weekly prompt/PDF breadth）。以 Qwen 返回後重讀 live HEAD `e814e6e0` 為準；已剔除它因 mid-review snapshot 導致的兩條 stale claim。

### 逐條 engage Codex

1. **`待驗證` 質疑：同意 Codex，而且 `e814e6e0` 已改對。** `src/lib/eventsPanelHelpers.js:92-103` 現在對 closed/past + non-boolean outcome 回 `未驗證`。這比 `待驗證` 誠實：`src/hooks/useEventLifecycleSync.js:157-181` 只驗證 tracking，90-day autoClose 後的 `closed+correct:null` 不會再回 queue。35–45 歲上班族看 `待驗證` 會理解為「已排程」；`未驗證` 只陳述沒有 verdict。`已結束` 只適合 lifecycle group，`無法驗證` 仍須 `verificationStatus/reason`，不能由 null 臆測。

2. **EventCard 矛盾仍活著，這是 #819 merge blocker。** `src/lib/eventCountdown.js:33` 只看 date 就設 `autoReviewReady`；`src/components/events/EventCountdownBadge.jsx:42-68` 追加「待驗證」，`src/components/events/EventCard.jsx:198-231` 又獨立 render 一顆。Input = 六天前、`status:'closed', correct:true` → 卡片同時「驗證命中」 + 「待驗證」；input = closed+null → 「未驗證」 + 一至兩個「待驗證」。Qwen 建議 #819 先做 minimal suppression：`autoReviewReady` 只能在 unresolved tracking state 顯示，完整 trading-day selector 留 #84 PR。

3. **breadth 漏洞重驗後：weekly prompt/PDF 已被 `e814e6e0` 修，不再列 active finding。** `src/lib/promptTemplateCatalog.js:270-273,384-386` 現在分開「已結束 N」與「其中 M 筆已驗證」，correct:false 是已 adjudicate 的「驗證失準」，算已驗證是正確的；`src/lib/weeklyPdfBuilder.js:72-88,131-154,266-282,354-357` 已改為命中/失準/未驗證三分流、closedCount 與「已結束事件」。`src/lib/weeklyReportExport.js:77-96` 也兼容新舊 header。

4. **teeth 仍差真 UI/lifecycle case。** `tests/lib/eventsPanelReviewMeta.test.js:9-55` 已有 status×correct matrix、non-boolean garbage 與 color assertion，pure helper 層夠了。但 `tests/components/eventsPanel.test.jsx:156-181` 只鎖一筆無 closed status 的過期 event，還明確期待兩個「待驗證」文字。必補 input → output：(a) closed+true 不得有「待驗證」；(b) closed+null 只能有一個「未驗證」；(c) tracking 未滿 3 trading days 只「追蹤中」；(d) 滿 3 trading days 才有單一「待驗證」。

### RELAY_PLAN 到底多 stale

5. **同意 Codex root cause = timeless seed singleton，不是少一顆 badge。** `src/seedDataEvents.js:174-271` 寫「現在（3月）」、`3/18`、`5–6月`、`6–7月`、買賣價/停損/status，違反 `CLAUDE.md` §gotcha seedData；`src/components/events/RelayPlanCard.jsx:5,12,49-61,88-124` 直接 import constant，根本沒有 plan/asOf contract。

6. **真價證明這不是只「文案舊」，是 action range 已失效。** 2026-07-20 官方收盤：3006 晶豪科 188.50，seed `src/seedDataEvents.js:183,193-197` 仍說「175–185 分批出／出場管理」；6770 力積電 63.00，seed `:184,209-217,251-255` 的「6–7月再加碼」窗口已到尾聲卻無 asOf/outcome；6274 台燿 1125.00，seed `:225-229` 仍說 450–470 進場、430 停損，價位落後現價約 60%。這些是時點快照，不是 current plan。來源：[TWSE 3006](https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20260721&stockNo=3006&response=json)、[TWSE 6770](https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=20260721&stockNo=6770&response=json)、[TPEx 6274](https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=6274&date=2026%2F07%2F20&response=json)。

7. **假個人化 + 假新鮮仍確認。** `src/hooks/useRouteEventsPage.js:16-35` 對任意 portfolio 回 `showRelayPlan:true`，比 `src/hooks/usePortfolioDerivedData.js:1692-1695` 的 owner/持碼 gate 更鬆。Input = 新用戶開 `/events` → 看到 `src/seedDataEvents.js:263-269` 「用緯創賣出資金、約 17 張」，像自己的計畫。`src/components/events/EventsPanel.jsx:29,99-106` 的 `staleStatus='fresh'` 在 route 沒有來源；canonical path 的 `src/hooks/usePortfolioPanelsContextComposer.js:274-292,627-635` 又拿 holdings dossier freshness 代替 event feed/plan validity。一顆 fresh label 不能同時為三種資料背書。

8. **根修裁定：data-driven + validity gate，legacy current 立即不 mount。** `RelayPlanCard({plan})` 必收 `asOf/validUntil/status/source`，只顯示 active + unexpired record。單純 freshness gate 可先止血，但 static action plan 仍違 seed 鐵律；單純加「X 月快照」卻繼續放 hero 也會誘導操作。**需 user 拍板的只是**過期快照全移除 vs 放明確 history/collapsed；不能當 current 是 invariant。

### #84 / PR 裁定

9. **calendar-days 確認。** `src/hooks/useEventLifecycleSync.js:111-118,151-168` 用 raw ms/86400000；`src/lib/eventCountdown.js:14-33` 註解寫 MARKET days 卻 call `calendarDaysBetween`。Input = 週五進 tracking、週一開 app → 3 calendar days 後只有 1 個 trading-day outcome 就 auto-review。應抽 `countTradingDaysBetween(startExclusive,endInclusive)`，共用 `src/lib/market.js:73-80` 的 TWSE holiday predicate，不直接套 `computeTradingDayLag(:139-160)` 的 server-day 限制。

**裁定仍是 3 PR：**

1. **#819 / #80**：現有 `e814e6e0` 保留，但 merge 前補 EventCard/Countdown closed-state suppression + component teeth；weekly prompt/PDF breadth 已完成。
2. **#77/#78 RELAY_PLAN**：獨立 PR，因 root cause 是 stale seed/source contract，且 history 保留與否需 user 拍板。
3. **#84 review state machine**：trading-day arithmetic + 單一 review-state selector，測 Fri→Mon、midweek holiday、verified old event、closed-null。

**RELAY_PLAN 不塞回 #819。** 一個是 undetermined-outcome label/consumer，一個是 timeless action-plan source，不同 root，且後者有 product decision gate。

### Codex live-HEAD addendum（Qwen 返回後）

- **[blocker, 10/10] `e814e6e0` 的 weekly prompt verified count 仍對 legacy/absent field 說謊。** `src/lib/promptTemplateCatalog.js:270-273` 用 `event.correct !== null`，所以 `undefined`/absent 被當已驗證；同檔 `:295-301` 又用 loose null check 把同一筆寫成「尚未驗證」。已直接執行 input `{status:'closed', date:'2026/07/01', title:'legacy event'}`（沒有 `correct`）→ output header `已結束（1 筆，其中 1 筆已驗證）`，row `⏳未結 / 尚未驗證`。修法必須與 helper contract 同源：`correct === true || correct === false`，並補 absent/non-boolean prompt test。
- **PR metadata 也 stale（非 code finding）：** PR #819 現在 head 是 `e814e6e0`，但 title/body 仍寫「現在讀待驗證」、`consumer=EventCard.jsx:33`。merge 前要改成 `未驗證` 並列出已擴的 weekly prompt/PDF/export consumers，否則 PR 本身就在保留 stale ground truth。

因此 #819 當下仍有兩個 merge blocker：**EventCard/Countdown closed-state 矛盾** + **weekly prompt undefined 錯算 verified**。B12a 仍維持 3 PR 切法，不擴 RELAY_PLAN 進 #819。
