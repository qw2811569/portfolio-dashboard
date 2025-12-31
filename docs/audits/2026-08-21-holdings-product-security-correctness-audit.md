# 持倉看板產品層安全與正確性漏洞盤點

- 稽核日：2026-08-21(Fri)
- 範圍：`src/`、`api/`、`agent-bridge-standalone/`
- 工作樹：以當下未 commit working tree 為準
- 性質：唯讀稽核；沒有修改產品程式、沒有 commit／push／deploy
- 外部資料：本輪沒有查股價、指數、匯率或任何外部時間序列；所有日期／數字 probe 均為 repo fixture 或 synthetic data，沒有手算 epoch

## 總判

產品層沒有發現 P0，也沒有找到「完全無 gate 且可匿名任意讀寫私有持倉」的 API；但仍確認 **11 條現況可達問題（P1×3、P2×6、P3×2）**。最嚴重的是 MDD 把平價賣出／出入金算成投資虧損、週報素材用生成日冒充資料日，以及 repo 定義的 production VM 把正式研究流程固定降成 local-fast；另外還有跨層單位錯誤、private research store credential tier、上游 fan-out、唯一 queue 的 crash consistency，以及兩條「producer 已產生警訊但 routine health/UI 沒讀」的觀測斷線。

`npm run backlog:status` 的 `185 CLOSED / 0 OPEN` 只證明 frozen 185 worklist 的 status；它同時明列完整 sweep 有 249 條、另有 64 筆 outside worklist。本輪也實際找到 decision 已知但不在 tracker 的 `api/report` as-of debt，證明不能把 0 OPEN 當成產品無洞。

## Findings

### [P1] MDD 把賣出／入出金造成的總市值變化算成投資虧損

- 位置: `api/cron/snapshot-portfolios.js:455-460`、`api/_lib/portfolio-snapshots.js:471-500`、`api/_lib/portfolio-snapshots.js:537-545`
- 現象: snapshot 同時保存絕對 `totalValue` 與 `totalCost`，但 MDD 迴圈只看 `totalValue`。完全定價、價格不變、只是平價賣掉一半部位時，市值與成本都從 100,000 降到 50,000，程式仍回 `mdd:0.5`；首頁會顯示「最大回撤 -50.0%」，把沒有發生的投資虧損印給使用者。加碼／入金也會抬高 peak，污染後續回撤。
- 證據:

  ```js
  // api/cron/snapshot-portfolios.js:455-460
  return {
    portfolioId,
    date,
    totalValue: Math.round(getPortfolioValue(normalizedHoldings)),
    totalCost: Math.round(getPortfolioCost(normalizedHoldings)),
    holdingsCount: normalizedHoldings.length,
  }
  ```

  ```js
  // api/_lib/portfolio-snapshots.js:478-500
  for (const snapshot of pricedSnapshots) {
    const value = Number(snapshot.totalValue)
    if (!Number.isFinite(value) || value < 0) continue
    if (!runningPeak || value >= runningPeak.totalValue) runningPeak = snapshot
    // ...
    const drawdown = (runningPeak.totalValue - value) / runningPeak.totalValue
  }
  ```

  唯讀 synthetic probe（7 天皆 fully priced；不是市場資料）輸出：

  ```json
  {
    "mdd": 0.5,
    "snapshots": 7,
    "pricedSnapshots": 7,
    "peak": 100000,
    "trough": 50000,
    "peakDate": "2026-08-05",
    "troughDate": "2026-08-06"
  }
  ```

  上列 fixture 日期完整寫為 `2026-08-05(Wed)` 與 `2026-08-06(Thu)`。既有 249 finding 的 MDD 題是「缺價使 totalValue 歸零」，不是這條 cash-flow basis 錯誤。

- 修法: 最小 fail-closed 是相鄰 snapshot 的 `totalCost` 改變時切 segment／重設 peak；跨交易邊界沒有足夠同基準歷史時回 `mdd:null` + `reason:'cash_flow_unadjusted'`。長期正解是 snapshot 另存 `netExternalFlow` 或 unit NAV，以 time-weighted equity curve 計算。
- 會不會斷現有功能: **會改變有交易期間的 MDD 數字或可用性，但不會斷持倉讀寫。** 部分舊歷史可能暫顯示「無法計算」；這是停止顯示假 -50%，不是資料功能回歸。

### [P1] `api/report` 只印生成日，沒有任何 data as-of

- 位置: `api/report.js:225-229`、`docs/decisions/2026-06-14-post-close-data-freshness-contract.md:12-19`、`docs/decisions/2026-07-30-primary-account-singleton-boundary.md:43-47`
- 現象: handler 以執行當下的 `new Date()` 印「生成日期」，接著輸出持倉市值、損益、事件與近 7 日分析；全頁沒有 `resolvedTradingDay`、`isFallback` 或「截至 X/XX」。週末、盤前或 cron 尚未完成時，上一完整交易日的部位會被包成生成當日素材，直接違反 R3／R5／R6，且 decision 已明載這會污染 podcast 素材。
- 證據:

  ```js
  // api/report.js:225-229
  const today = new Date().toLocaleDateString('zh-TW')
  let html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>持倉看板週報素材</title></head><body>'
  html += `<h1>持倉看板週報素材</h1><p>生成日期：${today}</p>`
  html += renderDegradedBanner(storageObservations)
  ```

  Freshness authority 原文要求每頁／每區塊 `asOf` 必填，fallback 必須誠實標示（`2026-06-14-post-close-data-freshness-contract.md:16-19`）。另一份 authority 更直接記錄：`api/report.js:225` 全頁沒有資料截至日，而且「尚未實作」（`2026-07-30-primary-account-singleton-boundary.md:43-47`）。完整 249 清單中的 `api/report.js` 只有缺價 -100% 與 ownership，沒有這條 as-of debt。

- 修法: 生成素材前走 canonical complete-trading-day resolver／walk-back，驗證每檔有價與基準完整；第一屏分開顯示「生成時間」及「資料截至日」，fallback 加 marker。若無法證明完整資料日，拒絕產生並列出缺口。
- 會不會斷現有功能: **可能阻擋目前在資料基準不明時仍會成功的素材產出。** 這是契約指定的 fail-closed；完整資料日只增加 as-of 文案，不改內容。

### [P1] production VM 被 `research.js` 誤判為 development，研究流程確定縮水

- 位置: `api/research.js:491-505`、`api/research.js:794-869`、`api/research.js:973-1053`、`deploy/pm2-ecosystem.config.cjs:30-44`、`tests/api/research.test.js:156-194`
- 現象: repo 定義的 VM 只明列 `NODE_ENV=production`，但 research 私有 `getAppEnv()` 只讀 `APP_ENV`／`VERCEL_ENV`。同一 runtime tuple 下 canonical helper 判 production，research 卻判 development：單股研究由 3 輪縮成 1 輪並回 `roundMode:'local-fast'`，portfolio 首輪也從逐股 full scan 改成一次 batch fast scan。
- 證據:

  ```js
  // api/research.js:491-505
  function getAppEnv() {
    return (
      [process.env.APP_ENV, process.env.VERCEL_ENV, 'development']
        .map((value) => String(value || '').trim())
        .find(Boolean) || 'development'
    )
  }
  function getSingleResearchRoundCount() {
    return getAppEnv() === 'production' ? 3 : 1
  }
  function getPortfolioResearchRoundMode() {
    return getAppEnv() === 'production' ? 'full' : 'local-fast'
  }
  ```

  ```text
  env -u VERCEL -u VERCEL_ENV -u APP_ENV NODE_ENV=production <probe>
  canonicalProduction: true
  researchEnv: development
  researchSingleRounds: 1
  researchPortfolioMode: local-fast
  ```

  `deploy/pm2-ecosystem.config.cjs:30-44` 的 `jcv-api` env 明列 `NODE_ENV:'production'`，沒有 `APP_ENV/VERCEL_ENV`；現有 production test 則只設 `APP_ENV='production'`，因此沒有覆蓋真 VM tuple。

- 修法: 移除私有 env selector，直接使用 `isProductionServerRuntime()`；加 `NODE_ENV=production` 且其餘 signal unset 的 integration tooth，斷言 single 3 calls、portfolio `roundMode==='full'`。
- 會不會斷現有功能: **不會改 auth 或 response schema，但會提高 AI 成本、延遲與 timeout 壓力。** 單股 1→3 calls，portfolio batch→逐股；部署前必須量 provider budget。這是恢復程式與測試明定的 production 行為。

### [P2] MDD tooltip 把絕對市值乘 100 顯示成百分比

- 位置: `api/_lib/portfolio-snapshots.js:539-545`、`api/portfolio-mdd.js:88-99`、`src/components/overview/KpiCards.jsx:10-14`、`src/components/overview/KpiCards.jsx:167-190`、`tests/components/kpiCards.test.jsx:34-43`、`tests/components/kpiCards.test.jsx:129-150`
- 現象: API 的 `peak`／`trough` 是 snapshot 絕對 `totalValue`，前端 tooltip 卻呼叫會乘 100 的 `formatPercent()`。峰值市值 100,000 會顯示 `10000000.0%`；只有 `mdd` ratio 才應格式化成百分比。
- 證據:

  ```js
  // api/_lib/portfolio-snapshots.js:539-545
  mdd: Number(maxDrawdown.toFixed(6)),
  peak: maxPeak.totalValue,
  trough: maxTrough.totalValue,
  ```

  ```js
  // src/components/overview/KpiCards.jsx:10-14,167-172
  const pct = roundForSignedDisplay(value * 100, 1) ?? 0
  // ...
  const peakLabel = typeof data?.peak === 'number' ? formatPercent(data.peak, { sign: false }) : '—'
  const troughLabel =
    typeof data?.trough === 'number' ? formatPercent(data.trough, { sign: false }) : '—'
  ```

  API test 用 `peak:120`／`trough:90` 證明 absolute contract（`tests/api/portfolio-snapshots.test.js:1268-1278`）；component fixture 卻造 `peak:0.18`／`trough:0.056` 並鎖成 `18.0%`／`5.6%`。綠測試正在保護錯 contract。

- 修法: `data.mdd` 保持 percent formatter；`peak`／`trough` 改走金額 formatter，tooltip 明寫「峰值市值／谷底市值」。fixture 改用 real API shape，並斷言沒有 `%`。
- 會不會斷現有功能: **不會。** 只修 tooltip 單位與測試 fixture。

### [P2] `api/report` 會把 canonical nullable P&L 印成 `損益+null`

- 位置: `api/cron/generate-daily-analysis.js:2504-2514`、`tests/api/cron/generate-daily-analysis.test.js:1606-1653`、`api/report.js:338-344`
- 現象: 現行 daily-analysis 在所有持股都缺今日報價時，會正確保存 `totalTodayPnl:null`；週報 renderer 卻直接做 `>= 0` 與字串插值，因此 canonical record 會輸出「損益+null」。legacy 缺欄也會輸出「損益undefined」。這是週報／podcast 素材的實際字串，不是推測。
- 證據:

  ```js
  // api/cron/generate-daily-analysis.js:2511-2514
  // all-missing persists null, never a fabricated complete-looking 0.
  const { totalTodayPnl, missingTodayPnlCount, pricedTodayPnlCount } =
    summarizeTodayPnlCoverage(changes)
  ```

  ```js
  // api/report.js:338-344
  history.forEach((report) => {
    html += `<h3>【${esc(report.date)} ${esc(report.time)}】損益${report.totalTodayPnl >= 0 ? '+' : ''}${report.totalTodayPnl}</h3>`
  })
  ```

  `tests/api/cron/generate-daily-analysis.test.js:1647-1653` 明確斷言 all-missing report 會保存 `totalTodayPnl:null`。獨立 local-store handler probe 得到 `status=200, hasNullPnl=true`；等價 interpolation probe 得到 `null → 損益+null`、`undefined → 損益undefined`。`NaN` 經 JSON persistence 會轉成 null，不把 literal `NaN` 當 canonical witness。

- 修法: render 前只接受 finite number；否則顯示 `損益—（資料缺失）`。可沿用 sibling `src/lib/promptTemplateCatalog.js:62-70` 已有的 nullable guard，並加 current writer→store→report regression test。
- 會不會斷現有功能: **不會。** 真實有限數值（含真 0）不變，只把 missing／legacy bad shape 改成誠實缺失文案。

### [P2] mixed TDCC 週次已被偵測，卻沒有 UI／ops consumer

- 位置: `api/chips-overview.js:971-981`、`api/chips-overview.js:1264-1268`、`src/hooks/api/useChipsOverview.js:192-206`、`src/hooks/api/useChipsOverview.js:274-282`、`src/components/chips/ChipsPanel.jsx:338-356`
- 現象: API 會偵測同一持倉的 TDCC 大戶資料來自多個週次，產生 `bigAsOfCoverage` 並 `console.warn`。正常 hook 沒丟欄；真正斷線是 `ChipsPanel` 與 ops 都不讀 coverage。mixed 時 UI 只把「本期 MM/DD」拿掉，仍顯示一般「大戶資料集保每週五更新」，使用者看得到各檔數字卻不知道資料週次不一致。degraded LKG merge 另會換 holdings／`bigAsOf`，卻保留 current `bigAsOfCoverage`，未來接線後會描述錯一批 holdings。
- 證據:

  ```js
  // api/chips-overview.js:971-981,1267-1268
  const bigFreshness = resolveBigAsOf(holdings)
  if (bigFreshness.coverage.weeks.length > 1) {
    console.warn('[chips-overview] mixed TDCC 大戶 weeks across holdings:', {
      weeks: bigFreshness.coverage.weeks,
      dated: bigFreshness.coverage.dated,
      undated: bigFreshness.coverage.undated,
    })
  }
  // ...
  bigAsOf: bigFreshness.date,
  bigAsOfCoverage: bigFreshness.coverage,
  ```

  ```js
  // src/components/chips/ChipsPanel.jsx:338-356
  const bigAsOfMonthDay =
    typeof live?.meta?.bigAsOf === 'string' ? formatMonthDayIso(live.meta.bigAsOf) : null
  const bigKicker = bigAsOfMonthDay
    ? `持倉籌碼 · 大戶資料集保每週五更新（本期 ${bigAsOfMonthDay}）`
    : '持倉籌碼 · 大戶資料集保每週五更新'
  ```

  `src/hooks/api/useChipsOverview.js:274-282` 正常路徑原樣回 payload，故不是 hook 丟欄。`tests/components/chips/ChipsPanel.test.jsx:995-1046` 反而鎖住「mixed 只移除本期、沒有 anomaly disclosure」。repo 內 `agent-bridge-standalone/ops-snapshot.mjs`／server-health 對 `bigAsOfCoverage` 皆 0 consumer。

- 修法: `ChipsPanel` 在 `weeks.length>1` 顯示「大戶資料週次不一致」badge／footnote；LKG projection 同步 last-good coverage。若要兌現原註解的 ops 目的，再用 snapshot-version 去重，把同一 anomaly 接入有界 dataset/source-health，而不是每次 view 無限 append。
- 會不會斷現有功能: **不會。** 正常單週資料不變；mixed fixture 需增加 expected warning。`bigAsOf:null` 本身是正確的不捏造行為，不應改掉。

### [P2] `snapshot-portfolios` failure marker 有 producer，但 routine health 完全不讀

- 位置: `agent-bridge-standalone/workers/snapshot-worker.mjs:712-726`、`agent-bridge-standalone/workers/snapshot-worker.mjs:752-776`、`agent-bridge-standalone/workers/snapshot-worker.mjs:1434-1476`、`scripts/server-health-report.mjs:51-67`、`api/daily-snapshot-status.js:15-38`
- 現象: production worker 在 canonical portfolio snapshot 寫入失敗時，會正確寫 `snapshot-portfolios` FAILURE marker；producer 原碼卻直接承認 `NOTHING CONSUMES IT YET`。同輪 artifact lane 沒 throw 時，外層 `daily-snapshot` marker 仍成功，因此 routine server-health／status 只看得到綠 marker；portfolio value history 當天缺檔不會進日常健康面。
- 證據:

  ```js
  // agent-bridge-standalone/workers/snapshot-worker.mjs:717-726
  // Scope of that FAILURE marker, stated exactly:
  // NOTHING CONSUMES IT YET.
  //   - `scripts/server-health-report.mjs` CRON_MARKER_JOBS does not enumerate
  //     `snapshot-portfolios` ...
  // Until a consumer is wired, an all-day pricing outage is NOT surfaced to ops ...
  ```

  ```js
  // snapshot-worker.mjs:752-770
  } else if (result.failed > 0) {
    result.markerKey = getLastSuccessBlobKey(SNAPSHOT_PORTFOLIOS_JOB)
    await markCronFailure(SNAPSHOT_PORTFOLIOS_JOB, { /* ... */ })
  }

  // snapshot-worker.mjs:1466-1476
  await markCronSuccess(SNAPSHOT_JOB, { /* daily-snapshot */ })
  ```

  `scripts/server-health-report.mjs:51-67` 的 registry 只有 `daily-snapshot`；`api/daily-snapshot-status.js:17-20` 也只讀同一 scope；Agent Bridge registry 在 `ops-snapshot.mjs:141-152` 同樣沒列 `snapshot-portfolios`。run result／manifest 已會標 degraded，故 finding 精確限定為 routine health consumer 斷線。

- 修法: 把 `snapshot-portfolios` 以獨立 lane 加入 server-health、ops snapshot 與 status 組合。不要把 outer `daily-snapshot` 一律改紅；既有測試明定 artifact lane 與 portfolio pricing lane 要保留各自語意。
- 會不會斷現有功能: **不會斷資料生成。** 只會讓目前被藏住的 portfolio lane failure 開始顯示 degraded／告警；部署前確認 marker reader 有 private GCS 權限。

### [P2] `/api/event-calendar` 對 `codes` 沒有 application-level 上限或去重

- 位置: `api/event-calendar.js:884-936`、`api/event-calendar.js:1097-1127`、`api/event-calendar.js:1441-1455`、`api/event-calendar.js:1484-1511`、`src/hooks/useAutoEventCalendar.js:12`、`src/hooks/useAutoEventCalendar.js:267-282`
- 現象: authenticated request 的 `codes` 只 split／trim／filter，不驗格式、不 dedupe、沒有 hard max。fast mode 對每個 item 建一個 FinMind news request；full mode再對每個 item建立 dividend 與 capital-reduction request。於 HTTP transport 上限內，單一 caller 可重複同一 code 放大共享 quota與 sockets；正常 UI 每 5 檔分批不是 server security boundary。
- 證據:

  ```js
  // api/event-calendar.js:1444-1450
  const stockCodes = codes
    ? codes
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : []
  ```

  ```js
  // api/event-calendar.js:1103-1122
  const tasks = stockCodes.map(async (code) => {
    const rows = await queryFinMindDataset('news', { code, startDate, timeoutMs: 3000, signal })
    // ...
  })
  const settled = await Promise.allSettled(tasks)
  ```

  純 stub probe（沒有打 FinMind）輸出：

  ```json
  { "inputCodeItems": 40, "uniqueCodes": 1, "fetchCount": 40, "statusCode": 200, "eventCount": 2 }
  ```

  FinMind governor 有 1600-token shared bucket（`api/_lib/finmind-governor.js:22-24`），但沒有 request-local bounded pool。client 則明列 `DEFAULT_EVENT_CALENDAR_BATCH_SIZE=5` 並逐批 await（`useAutoEventCalendar.js:12,267-282`）。

- 修法: server 先做合法台股 code validation、dedupe、hard max，再用 bounded concurrency pool；可沿用 `chips-overview` 的 max/413 pattern。若要完全貼 client，max=5；若保留 direct batch，可 max=32、concurrency=5。
- 會不會斷現有功能: **既有 UI 不會斷。** 它本來就分 5 檔且去重；一次送超過新上限的 repo 外 client需改成分批。

### [P2] Agent Bridge 唯一 `tasks.json` 直接覆寫；破損啟動會再覆成空 queue

- 位置: `agent-bridge-standalone/server/config.mjs:116-120`、`agent-bridge-standalone/server/task-store.mjs:29-34`、`agent-bridge-standalone/server/task-store.mjs:52-64`、`agent-bridge-standalone/server/task-store.mjs:146-152`
- 現象: `tasks.json` 被明定為 task queue 唯一來源，但 mutation 直接 `writeFileSync()` 覆寫 canonical path，沒有 temp+rename／LKG。若 process／VM 在寫入中止，下一次 `loadTasks()` 先 clear，parse error只 log，隨後又把 empty map persist 成 `{}`；原本尚可人工救援的殘檔會被永久抹掉，dashboard 正常顯示 0 tasks而不是 degraded。
- 證據:

  ```js
  // agent-bridge-standalone/server/task-store.mjs:29-34
  export function persistTasks() {
    const dir = path.dirname(TASK_PERSIST_PATH)
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const payload = Object.fromEntries(tasks.entries())
    fs.writeFileSync(TASK_PERSIST_PATH, JSON.stringify(payload, null, 2))
  }
  ```

  ```js
  // task-store.mjs:52-64
  export function loadTasks() {
    tasks.clear()
    if (fs.existsSync(TASK_PERSIST_PATH)) {
      try {
        /* JSON.parse + load */
      } catch (e) {
        log(`Load tasks error: ${e.message}`)
      }
    }
    const archivePlan = getTaskArchiveScheduler().runOnce()
    if (!archivePlan.archiveCount) persistTasks()
  }
  ```

  `config.mjs:116-120` 原文稱它為「task 佇列唯一來源」；`upsertTask()` 等 live mutation 在 `task-store.mjs:146-152` 全部直寫。相鄰 `local-activity.mjs:81-85` 已有 corrupt backup precedent，task store沒有。

- 修法: 同目錄 temp file → flush/fsync → atomic rename，並保留 last-known-good。parse error時 rename／保存 corrupt file、標 bridge degraded或暫停 mutation；**不得** persist empty。
- 會不會斷現有功能: **正常 flow 不會斷。** 只有 corrupt-startup 會從「假裝空 queue 繼續跑」改成 degraded/fail-closed，可能暫停 task mutation以避免永久資料遺失。

### [P3] `/api/research` 的 private 全域 corpus 沒有 owner／credential-tier 邊界

- 位置: `api/research.js:637-680`、`api/research.js:1204-1243`、`api/research.js:1280`、`api/_lib/research-store.js:6-8`、`api/_lib/research-store.js:53-76`、`src/lib/researchRequestRuntime.js:23-38`
- 現象: GET 不解析 `portfolioId`，直接讀全域 `research-index.json`／`research/`，最後只掛 `withApiAuth`；因此 cron-only token與任何 signed principal都可讀。current producer又會把含 `price/cost/qty/value/pnl/pct` 的 normalized `stock` 放進 `stockSummaries` 後 persist，POST `persist:true` 也可污染同一 corpus。這不是 tracked-stocks DF-B；route、store、keyspace均不同。
- 證據:

  ```js
  // api/research.js:637-680,1280
  if (req.method === 'GET') {
    const indexRead = await readResearchIndexWithMeta()
    // ... fallback listResearchObjects(getResearchPrefix()) ...
    return res.status(200).json({ reports })
  }
  export default withApiAuth(handler)
  ```

  ```js
  // api/_lib/research-store.js:6-8,53-59
  export const RESEARCH_INDEX_KEY = 'research-index.json'
  export const RESEARCH_PREFIX = 'research/'
  export function getResearchPrefix(scope = '') {
    return normalizedScope
      ? `${RESEARCH_PREFIX}${normalizeScope(normalizedScope)}/`
      : RESEARCH_PREFIX
  }
  ```

  `api/research.js:544-583,1236` 保存 `stockSummaries[*].stock`；`researchRequestRuntime.js:23-38` 證明該物件含部位欄位。primary-account authority 已明定 cron-only「authenticated 不等於 entitled」、對 singleton data 應 403（`2026-07-30-primary-account-singleton-boundary.md:21-30`）。舊本機 research artifact 尚未含新版 `stock`，所以不聲稱 production 現已洩漏 qty/cost；現況確定的是過寬 reader/writer contract與下一次 `persist:true` 的 shape。

- 修法: method-aware 收口：GET 與 `persist:true` POST 先限 primary owner／admin／bridge operator；generic `persist:false` 可保留 shared auth。日後多 persona上線時，index/object key必須做 owner／portfolio scope並在讀前 authorization；把 `research-store` 納入 singleton static gate。
- 會不會斷現有功能: **可能。** 粗暴把整支 route包成 owner-only會斷既有 demoinsider research intent；最小 method-aware 修法可保留 generic研究。若 repo 外有 cron-only GET consumer，會從 200變403，這是預期收權。
- 分級邊界: 目前未證明第二真實 principal；因此列 P3。若第二 principal／示範乙獨立登入達成，跨帳戶讀寫立即升 P2，且不需等待 tracked-stocks DF-B另行觸發才處理這個獨立 store。

### [P3] `morning-note` 在 production VM 把 cron-only credential 當 local-dev 放行

- 位置: `api/morning-note.js:28-30`、`api/morning-note.js:166-205`、`api/morning-note.js:468`、`api/_lib/auth-middleware.js:53-62`、`api/_lib/auth-middleware.js:89-99`
- 現象: repo VM tuple為 `NODE_ENV=production`、Vercel env unset；handler-private `isLocalDevRequest()` 仍回 true。cron-only bearer可先通過 `withApiAuth`，但沒有 signed claim；`requirePortfolio` 丟 `missing_auth_claim` 後，catch因錯誤 local判斷吞掉401並繼續讀 `me`／`demoinsider` note。signed wrong-owner仍403，所以不是匿名 IDOR；它是 machine credential tier越權。
- 證據:

  ```js
  // api/morning-note.js:28-30
  function isLocalDevRequest() {
    return !process.env.VERCEL && process.env.VERCEL_ENV !== 'production'
  }
  ```

  ```js
  // api/morning-note.js:185-200
  try {
    requirePortfolio(req, meta.policyId)
  } catch (error) {
    if (
      error instanceof PortfolioAccessError &&
      ['missing_auth_claim', 'portfolio_not_found'].includes(error.code) &&
      isLocalDevRequest()
    ) {
      buildLocalDevPortfolio(snapshotKey)
    } else if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
  }
  ```

  同一 VM tuple probe：`canonicalProduction:true`、`morningNotePrivateLocal:true`、cron bearer通過 shared auth、`requirePortfolio` 原本回 `{status:401, code:'missing_auth_claim'}`。credential authority 在 `2026-07-30-primary-account-singleton-boundary.md:21-30` 明定 operator=200、cron-only=403。

- 修法: 移除 private predicate。明確 `hasValidOperatorToken(req)` 可讀；其餘走 `requirePortfolio(req, policyId)`；只有 canonical `isLocalRequest(req)` 才允許 local dev missing-claim。可抽共用 `requirePortfolioOrOperator`。
- 會不會斷現有功能: **server-health 不會斷**，它已用 bridge operator token。若有未入 repo的 cron-only reader，會從200變403；這是預期收權。此 finding不涉及 secret rotation，也沒有主張 secret已洩漏。

## API handler gate 全量盤點

盤點命令以 `rg --files api -g '*.js'` 找出 endpoint default export，再逐支追 wrapper、custom gate 與第一個 store／side effect。`api/` 共 130 個 `.js`；排除 `_lib/` 後，實際 endpoint 共 **50 支**。結論是 36 支 canonical wrapper、14 支 custom gate，沒有裸奔私有持倉 route。

### Canonical wrapper：36 支

- `withApiAuth` 29 支：`api/analyst-reports.js:1176`、`api/analyze.js:177`、`api/blob-read.js:58`、`api/close-price.js:205`、`api/cmoney-notes.js:416`、`api/cron/finmind-health.js:150`、`api/cron/warm-finmind-dataset.js:454`、`api/event-calendar.js:1928`、`api/finmind.js:1734`、`api/gemini-research.js:139`、`api/knowledge.js:269`、`api/mops-announcements.js:584`、`api/mops-revenue.js:822`、`api/morning-note.js:468`、`api/news-feed.js:164`、`api/parse.js:279`、`api/portfolio-benchmark-zscore.js:187`、`api/portfolio-mdd.js:109`、`api/research-extract.js:221`、`api/research.js:1280`、`api/silent-drop-log-summary.js:36`、`api/status-datasets.js:325`、`api/target-prices.js:60`、`api/tracked-stocks.js:183`、`api/trade-audit.js:75`、`api/twse-announcement.js:136`、`api/twse-institutional.js:149`、`api/twse.js:84`、`api/valuation.js:39`。其中 `blob-read` 是唯一 `allowAnonymous:true`，但 pathname 必須先過 HMAC query 驗證（`api/blob-read.js:15-30`）。
- `withPrimaryAccountOwnerAuth` 2 支：`api/brain.js:721`、`api/report.js:354`。兩者都是 primary singleton，正確接受 owner/admin/operator並拒絕 cron-only。
- `withOperatorApiAuth` 3 支：`api/daily-snapshot-status.js:41`、`api/debug-bridge-auth.js:15`、`api/silent-drop-mute.js:45`。只接受 bridge operator；signed dashboard／cron-only不等於 operator。
- `requireDashboardAuth` 2 支：`api/pending-decisions.js:4`、`api/pending-decisions/[id]/answer.js:4`。它們是 agent decision state，不碰 portfolio store；本輪只確認有 gate，不重開 workflow auth model。

### Raw/custom gate：14 支

| endpoint                                   | 實際 gate與結論                                                                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `api/__diag/storage.js:241`                | diagnostics token constant-time compare；production未配置token回503（`:186-199,241-249`）。                             |
| `api/chips-overview.js:1280`               | store I/O前先 `requirePortfolioOrLocalDev(...allowMissing:false)`（`:648-655`）。                                       |
| `api/cron/collect-chips.js:683`            | fail-closed `CRON_SECRET`（`:178-182,450-462`）。                                                                       |
| `api/cron/collect-close.js:650`            | fail-closed `CRON_SECRET`（`:574-578,594-604`）。                                                                       |
| `api/cron/collect-daily-events.js:132`     | module cron token + bearer compare（`:14,127-139`）。                                                                   |
| `api/cron/collect-news.js:566`             | fail-closed `CRON_SECRET`（`:576-579`）。                                                                               |
| `api/cron/collect-target-prices.js:327`    | fail-closed `isAuthorized`（`:306-310,335-339`）。                                                                      |
| `api/cron/compute-valuations.js:203`       | 重用 collect-target 的 `isAuthorized`（`:13-18,203-215`）。                                                             |
| `api/cron/confirm-daily-report.js:804`     | fail-closed `CRON_SECRET`（`:792-815`）。                                                                               |
| `api/cron/generate-daily-analysis.js:3026` | fail-closed `CRON_SECRET`（`:3014-3037`）。                                                                             |
| `api/cron/snapshot-portfolios.js:584`      | fail-closed `CRON_SECRET`（`:594-598`）。                                                                               |
| `api/daily-report-pdf.js:219`              | render前先 `requirePortfolioOrLocalDev(...allowMissing:false)`（`:173-195`）。                                          |
| `api/session/bootstrap.js:156`             | proxy secret constant-time match + `JCV_ALLOWED_USERS` mapping，再簽第一張 claim（`:125-151`）；不能先要求cookie auth。 |
| `api/telemetry.js:556`                     | GET限operator；untrusted POST須same-origin、rate-limited、bounded body/entries（`:422-500`）。                          |

### Caller-controlled portfolio／storage key

| handler                                                       | I/O 前 ownership 結果                                                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `api/portfolio-mdd.js:21-61`                                  | query id先轉固定 policy map，再 require owner，才讀 snapshot；正確。                                  |
| `api/portfolio-benchmark-zscore.js:71-106`                    | 同型，ownership 在 raw snapshot read 前；正確。                                                       |
| `api/trade-audit.js:21-54`                                    | GET/POST皆 `allowMissing:false`；POST attribution來自 verified claim；正確。                          |
| `api/chips-overview.js:648-655,1000-1008`                     | body portfolio ownership 在 snapshot/focus read 前；正確。                                            |
| `api/daily-report-pdf.js:173-198`                             | ownership在render前；payload由caller帶入，不以id任意讀server store。                                  |
| `api/morning-note.js:166-205`                                 | signed wrong-owner會403；cron-only被private local predicate吞掉，列P3。                               |
| `api/tracked-stocks.js:66-82,183`                             | 已知unknown-pid fallback為parked/load-bearing DF-B；沒有重開。                                        |
| `api/analyze.js`／`api/research.js`／`api/analyst-reports.js` | 有id時owner check正確；missing id hardening見「不是洞」與誠實邊界。                                   |
| `api/brain.js:653-684,721`                                    | underlying store是primary singleton，固定primary-owner gate是authority指定形狀，不硬造request scope。 |
| cron batch roster                                             | 先過machine credential；scheduler可指定 roster不是dashboard IDOR。                                    |

## Handler-private production／local 判斷矩陣

固定 VM tuple 依 repo authority：`NODE_ENV=production`；`VERCEL`、`VERCEL_ENV`、`APP_ENV` unset。所有回值由程式 probe產生，不是手猜。

| 判斷                                    | 位置                                                | VM 回值／行為                                   | 裁決                                                                                                       |
| --------------------------------------- | --------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| canonical `isProductionServerRuntime()` | `api/_lib/portfolio-policy.js:94-109`               | `true`                                          | 正確；任一production signal即fail-closed。                                                                 |
| canonical `isLocalRequest(req)`         | `api/_lib/auth-middleware.js:105-118`               | `false`                                         | 正確；production不信Host/localhost。                                                                       |
| private `isLocalDevRequest()`           | `api/morning-note.js:28-30`                         | `true`                                          | P3：吞cron-only missing claim。                                                                            |
| private `isLocalDevRequest()`           | `api/tracked-stocks.js:66-68`                       | `true`                                          | 已知parked DF-B，依brief排除。                                                                             |
| private `getAppEnv()`                   | `api/research.js:491-505`                           | `development`；single=1、portfolio=`local-fast` | P1。                                                                                                       |
| private `getAppEnv()/isLocalRuntime()`  | `api/_lib/ai-provider.js:34-59`                     | local runtime；可選VM fallback key              | 沒有confirmed leak／quota anomaly；依brief不重開rotation。                                                 |
| private local env loader                | `api/_lib/local-env.js:20-35`                       | 視為development並可載`.env.local/.env`          | `portfolio-policy.js:100` 明載刻意差異；非auth判斷。                                                       |
| storage diag production check           | `api/__diag/storage.js:186-199`                     | `true`；無token回503                            | 正確fail-closed。                                                                                          |
| bootstrap secure-cookie selector        | `api/session/bootstrap.js:84-111`                   | 裸tuple為`false`                                | installer另明設`JCV_COOKIE_SECURE=1`／HTTPS origin（`deploy/install-https.sh:219-242`）；未live readback。 |
| bridge `AUTH_PROFILE`                   | `agent-bridge-standalone/server/config.mjs:108-109` | env unset仍預設`production`                     | 正確fail-closed。                                                                                          |

另掃到的 `NODE_ENV !== 'test'` 多為warning／test seam；browser `isLocalDev()`只決定transport，不授權server I/O，沒有湊成 finding。

## 反駁 prompt（必答）

### 1. brief 的 authz／資料正確性／觀測三分法漏了什麼

最該補四個一等分類：

1. **跨層 schema／單位與投資績效 basis**：MDD absolute vs ratio、cash-flow-adjusted vs total value，單看producer或consumer都不一定顯眼。
2. **durability／crash consistency／lost update**：`tasks.json` torn-write不是authz、數字或telemetry，但會永久抹掉唯一queue。
3. **資源預算與上游放大**：authenticated request仍可能以fan-out耗掉共享quota／socket；需要input cap、bounded concurrency、timeout、backpressure。
4. **publish/export boundary與trust minimization**：畫面可能有asOf，另一路HTML／PDF／clipboard卻沒有；SSRF/XSS/path traversal與公開diagnostic資料最小化也應獨立掃。

### 2. 「backlog 0 open，所以找未知洞」前提對不對

只對一半。`0 OPEN` 是 frozen 185 identity的status，不是current-code discovery證明：

- `docs/audits/2026-07-project-backlog/README.md:13` 明載原sweep只完成Pass 1 `src/lib`，hooks／components／api待跑。
- 同檔`:34-37` 又明列complete 249，至少35條完整清單有、185 worklist沒有；`RECONCILIATION-249-vs-185.md:5-7` 還警告file-level covered未必是同一bug。
- 本輪 `npm run backlog:status` 原文：

  ```text
  COMPLETE sweep = 249 · worklist tracks 185 · +64 outside worklist
  finding-level triage: 86 already-fixed · 163 tracked-in-worklist
  Total 185 · OPEN 0 · PARTIAL 0 · CLOSED 185
  ```

- 249 清單的 root統計中 `agent-bridge-standalone/` 是0筆，因此該runtime的durability／route／observability題結構性進不了既有tally。
- tracker保證id／identity／status不消失，但不會自動發現baseline後新route、新regression、跨元件unit mismatch、production topology drift或decision debt。綠測也可能鎖錯contract；KpiCards fixture就是實例。

最容易永遠進不了 backlog 的類型是：沒有manifest ID的decision debt、新增檔案／runtime、producer-consumer跨檔斷線、只在VM env出現的語意漂移，以及被「同檔已有一條」錯認為已covered的不同bug。

### 3. 有沒有把設計取捨報成漏洞

交叉反駁後主動移除／降級了四個候選：

- 三支 `allowMissing:true` 確實有portfolio workflow漏傳id，但目前唯一真實principal是retail；尚無真實insider principal會因omission得到更寬policy，因此不列現況finding，保留為multi-persona上線前tooth。
- `/api/version` 匿名與`workspaceRoot`有模組註解、integration test及release compatibility test明示為drift diagnostic contract；雖route policy是default-open hardening債，沒有把已驗設計取捨硬報成漏洞。
- TDCC counter沒有aggregate/dashboard，但會以structured `console.info`輸出；不能宣稱「零出口」，只列hardening。
- `/api/pm2-stats` 是explicit public、有cross-VM consumer且payload已縮減，不報漏gate。

另外依brief完全排除secret rotation與tracked-stocks parked DF-B；沒有confirmed leak、異常quota、第二真實principal或獨立登入證據。保留的11條都有current control-flow／renderer／writer witness；known `api/report` as-of明標為既有未實作debt，不冒充本輪新發現。

## 我確認過但不是洞的

- **secret rotation／stale token**：依使用者決議完全跳過；本輪沒有讀真secret，也沒有confirmed leak或異常配額實證。
- **tracked-stocks DF-B／DF-C**：VM tuple下private predicate仍回true，但DF-B是parked/load-bearing；沒有證明第二真實principal、正式multi-user或示範乙獨立登入已達。DF-C test-only counter又已有別人在修，本輪沒有重報或提議關洞。
- **三支 `allowMissing:true` AI route**：空id確實會回`portfolio=null`，也找到event-review／stress-test portfolio workflow漏傳id；但目前唯一真實principal是retail，尚無真實insider principal因omission取得更寬policy。保留為multi-persona上線前的fail-closed tooth，不列現況漏洞。
- **`/api/version`**：匿名200、`workspaceRoot`與runtime fingerprint均為事實，但 `agent-bridge-standalone/lib/version-snapshot.mjs:3-24`、`tests/agent-bridge/version-route.test.mjs:68-101` 與release compatibility test把它明定為drift diagnostic contract。route default-open是可改善architecture，現有authority下不硬報漏洞。
- **`/api/pm2-stats`**：explicit public、有`agent-bridge-standalone/ops-snapshot.mjs:39-54,433-450`真實cross-VM consumer，payload不含env/cwd/argv/secret；是已知operational disclosure取捨。
- **TDCC live-fetch counters**：沒有aggregate／dashboard consumer，但default logger會以structured `console.info`帶`counter`／`value`輸出（`tdccLargeHolderAdapter.js:336-345,555-566`），所以不是「完全零出口」。要做success/error rate仍可補有界metric sink。
- **`blob-read` anonymous**：`api/blob-read.js:15-30,58` 先驗HMAC signed query，再讀驗出的pathname，不是unrestricted blob proxy。
- **bootstrap raw handler**：`api/session/bootstrap.js:118-156`用途就是在nginx proxy auth後簽第一張browser claim；proxy secret與allowed-user mapping都fail closed，不能先要求cookie。
- **`chips-overview`／`daily-report-pdf` raw export**：兩者在任何private I/O/render前都走`requirePortfolioOrLocalDev(...allowMissing:false)`；不是漏包wrapper。
- **MDD／benchmark z-score ownership**：storage key先映射policy id，再require owner；未映射key在read前回unavailable。沒有重報已修IDOR。
- **brain／report singleton gate**：underlying holdings/brain/events/history是primary singleton，`withPrimaryAccountOwnerAuth`是authority指定形狀；硬塞caller-selected portfolio scope反而是錯模型。
- **市場資料 route 沒ownership**：TWSE／FinMind／MOPS／news／target price以code/dataset查公共／共享市場資料；只有authentication而無portfolio ownership不等於IDOR。
- **cron batch可帶`portfolioIds`**：machine scheduler先過cron credential；可指定roster是batch authority，不是dashboard principal跨帳戶。
- **缺價不等於0主線**：抽查 `api/report.js:231-282`、`src/lib/holdingDisplayMetrics.js`、`src/lib/holdingMath.js:66-79`、`src/lib/promptTemplateCatalog.js:43-70`、`src/lib/dossierUtils.js:454-465`、`src/components/reports/DailyReportSections.jsx:129-137`，現行central guard會保留missing／`—`；本輪report P&L是另一條history interpolation。
- **其他 `new Date()`**：全repo `rg -n "new Date\\(" src api` 後，直接把runtime today當顯示資料日的confirmed surface是`api/report.js:225`。`KpiCards`的`new Date(peakDate)`只是解析API日期；`DailyReadyState.jsx:558`用於confirmation control/window且頁面另有`AsOfLabel`，沒有硬湊finding。
- **client runtime telemetry**：`src/main.jsx:8-13`啟動logger，`api/telemetry.js`持久化，Agent Bridge dashboard snapshot會讀近期client errors；不是test-only／console-only。
- **FinMind governor getter**：getter本身多為tests使用，但failure會`recordSilentDrop`，Agent Bridge sourceHealth有consumer；不能把getter沒API誤成整個failure零觀測。
- **既有Host-header SSRF／path traversal／XSS候選**：signed-url destination只用configured origin或loopback；gemini research與bridge static file有resolved path containment；抽到的event link走`sanitizeHref`。這是顯眼sink抽樣，不代表完整taint audit。
- **Agent Bridge `CORS:*`**：沒有`Access-Control-Allow-Credentials`，dashboard cookie為`HttpOnly; SameSite=Lax`，現有mutation仍需auth/tier；缺乏可帶cookie完成跨站mutation的witness，因此不單憑wildcard報CSRF。

## 驗證紀錄

本輪三個獨立lane先各自落盤，再互讀對方檔案逐條 `CONCEDE`／`REFUTE` 並寫SIGN-OFF；沒有宣稱Claude／Qwen或其他未出席reviewer參與。互審裁決已保留在：

- `.tmp/holdings-product-audit/authz.md:396-496`
- `.tmp/holdings-product-audit/correctness.md:174-249`
- `.tmp/holdings-product-audit/observability.md:429-481`

主agent最後重跑的集中驗證：

```text
npx vitest run <16 targeted files> --reporter=dot
Test Files  16 passed (16)
Tests       408 passed (408)
```

涵蓋 auth middleware、morning-note、research、portfolio ownership、MDD/API、KpiCards、report與nullable P&L producer、chips API/UI、event-calendar、task-store、version route、snapshot worker及TDCC adapter。測試中的預期degraded/error fixture會寫stderr；exit code為0。這組綠燈不推翻findings：例如KpiCards測試正鎖錯unit，research production test漏掉`NODE_ENV-only` VM tuple，snapshot marker test又刻意保留outer lane green。

其他readback：

```text
npm run backlog:status
Total 185 · OPEN 0 · PARTIAL 0 · CLOSED 185
同一輸出另列 complete 249 與 +64 outside worklist

research VM tuple probe
canonicalProduction=true · researchEnv=development · rounds=1 · mode=local-fast

MDD synthetic producer/calculation probe
qty 1000→500 · totalValue/totalCost 100000→50000 · mdd=0.5

event-calendar stub probe
40 duplicate code items → 40 stub fetches

report local-store handler probe
status=200 · hasNullPnl=true · hasAsOf=false
```

## 我的誠實邊界

- 我沒有查任何外部股價、指數、匯率、新聞或時間序列；沒有使用或手算epoch。報告中的日期都是audit日期、repo fixture或synthetic fixture，不代表真實行情。
- 我沒有登入production VM，也沒有live readback production env。research／morning-note的VM結論依current `deploy/pm2-ecosystem.config.cjs`權威tuple；若repo外另設`APP_ENV=production`，research症狀可能被配置偶然遮住，但split predicate仍存在。
- 我沒有讀production GCS／Blob／research corpus；沒有宣稱現有production artifact已含qty/cost。證明的是current producer下一次`persist:true`的確定shape與route過寬contract。
- 我沒有證明第二真實principal、正式multi-user或示範乙獨立登入已上線；research global store因此按current credential-tier影響列P3，跨principal影響只列trigger。
- 我沒有讀、測或輸出任何真secret，也沒有查配額帳單；secret rotation、strength與stale token不在findings。
- event-calendar的40次fan-out使用stub fetch，沒有打FinMind／TDCC／MOPS，也沒有消耗外部quota；結論限定為程式建立的request數。
- 我沒有用kill -9／斷電破壞實際`tasks.json`。torn-write finding依direct overwrite、parse-error後persist-empty的可達控制流；沒有聲稱本機已存在corrupt queue。
- 我沒有啟動完整browser E2E或實際登入帳號截圖。UI現象由producer→API→live component trace、local handler probe與component/API tests證明。
- 50支`api/` handler是static default-export、gate與I/O ordering全量盤點；沒有對每支endpoint的每個method、每種credential與每個runtime做動態integration test。
- `new Date()`掃描以顯示／freshness sink為主，沒有逐行語意審完所有cron timestamp、parser與test seam。
- counter／marker掃描針對exact名稱、`console.*`、metric與health registry追consumer；沒有人工語意審完repo每一個console call，也不能排除repo外Cloud Logging／APM consumer。
- SSRF／XSS／path traversal／CORS／CSRF是顯眼sink與共享boundary抽樣；沒有做完整taint analysis、browser DAST、fuzzing或dependency CVE scan。
- 我沒有逐條重新驗249 finding是否仍存活，也沒有把本輪11條寫回backlog／INDEX。`api/report` as-of是2026-07-30 authority已知但未實作的debt，不計成「本輪新挖到」；其餘finding也尚未建立正式backlog ID。
- 本輪沒有修改`src/`、`api/`、`agent-bridge-standalone/`，沒有commit、push或deploy；只新增這份audit檔與`.tmp/holdings-product-audit/`下的review evidence。
