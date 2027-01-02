import { roundReturnPctForDisplay } from './holdingMath.js'
import { applyAccuracyGatePrompt } from './accuracyGate.js'
import { collectPortfolioStockIdentities } from './aggregateOnlyView.js'
import {
  filterAggregateOnlyEvents,
  isClosedEvent as canonicalIsClosedEvent,
  summarizeClosedEventHitRate,
} from './eventUtils.js'
import { isViewModeEnabled } from './viewModeContract.js'
// TODO(W5): migrate to `selectDailyReportForSurface('prompt-template', ctx)`
// from `./dailyReportSurfaceSelection.js`. The intent is defined and ready;
// prompt builders are deferred until template-specific schema settles.
// See docs/decisions/2026-06-03-daily-surface-selector.md §7 + Section 1.
import { selectLatestDailyReport } from './dailyReportContract.js'
import { readReportTodayPnl } from './dailyPnlAggregate.js'
import { FIXED_NO_AI_COPY, isFixedFormatDailyReport } from './fixedClosingReport.js'
import { summarizeFixedMarketNote } from './fixedMarketNote.js'
import { roundDecimal, roundForSignedDisplay, toNullableNumber } from './numericUtils.js'
import {
  aggregateHoldingMetrics,
  formatUnitCostForText,
  hasMissingHoldingCost,
  isMissingPriceLike,
  isZeroCostHolding,
  MISSING_COST_PROMPT_NOTE,
  MISSING_PRICE_PROMPT_NOTE,
  ZERO_COST_PROMPT_NOTE,
} from './holdingDisplayMetrics.js'
import { formatWatchlistReferenceSegment } from './watchlistReference.js'
import { normalizeWatchlistItem } from './watchlistUtils.js'

function formatPredictionLabel(value) {
  return value === 'up' ? '看漲' : value === 'down' ? '看跌' : '中性'
}

function formatActualLabel(value) {
  return value === 'up' ? '上漲' : value === 'down' ? '下跌' : '中性'
}

function formatSignedPrefix(value, digits = null) {
  // Audit Phase 1.5 (Qwen R7-F4) — bare `Number(value) >= 0` returned
  // '+' for null/undefined (Number(null) === 0 >= 0 is true), which
  // emitted a fake `+` prefix for missing data. Use the helper so
  // missing values produce an empty prefix instead.
  const n = digits == null ? toNullableNumber(value) : roundForSignedDisplay(value, digits)
  return n != null && n >= 0 ? '+' : ''
}

function formatHoldingLine({
  holding,
  resolveHoldingPrice,
  getHoldingUnrealizedPnl,
  getHoldingReturnPct,
}) {
  const price = resolveHoldingPrice(holding)
  // ROOT (missing-price boundary): no resolvable price → the getters would re-fabricate
  // -cost / -100%; emit an honest line and never call them for an unpriced holding.
  if (isMissingPriceLike({ ...holding, price })) {
    const missingCost = hasMissingHoldingCost(holding)
    return `${holding.name}(${holding.code}) | 現價無收盤價 | 成本${missingCost ? '資料缺失' : formatUnitCostForText(holding.cost)} | ${MISSING_PRICE_PROMPT_NOTE}${missingCost ? ` | ${MISSING_COST_PROMPT_NOTE}` : ''} | ${holding.type}`
  }
  if (hasMissingHoldingCost({ ...holding, price })) {
    return `${holding.name}(${holding.code}) | 現價${price} | 成本資料缺失 | 未實現損益資料缺失 | ${MISSING_COST_PROMPT_NOTE} | ${holding.type}`
  }
  const pnl = roundDecimal(getHoldingUnrealizedPnl(holding), 0)
  // SWEEP-44: explicit zero cost basis — return % is undefined; getHoldingReturnPct returns null and
  // Math.round(null*100) would silently coerce it back to 0 → a fabricated `(+0%)`. Guard it.
  if (isZeroCostHolding({ ...holding, price })) {
    return `${holding.name}(${holding.code}) | 現價${price} | 成本${formatUnitCostForText(holding.cost)} | 未實現損益${formatSignedPrefix(pnl)}${pnl} | ${ZERO_COST_PROMPT_NOTE} | ${holding.type}`
  }
  const pct = roundReturnPctForDisplay(getHoldingReturnPct(holding), 2)
  return `${holding.name}(${holding.code}) | 現價${price} | 成本${formatUnitCostForText(holding.cost)} | 未實現損益${formatSignedPrefix(pnl)}${pnl}(${pct == null ? '—' : `${formatSignedPrefix(pct)}${pct}%`}) | ${holding.type}`
}

function formatRecentAnalysisLine(entry) {
  const todayPnl = readReportTodayPnl(entry)
  const pnlText =
    todayPnl.totalTodayPnl == null
      ? `資料缺失${todayPnl.isUnavailable ? todayPnl.coverageSuffix : ''}`
      : `${formatSignedPrefix(todayPnl.totalTodayPnl)}${todayPnl.totalTodayPnl}${todayPnl.coverageSuffix}`
  if (isFixedFormatDailyReport(entry)) {
    const fixedSummary =
      String(entry?.summary || '').trim() ||
      summarizeFixedMarketNote(entry?.fixedMarketNote).summary ||
      FIXED_NO_AI_COPY
    return `【${entry.date} ${entry.time}】（${FIXED_NO_AI_COPY}）損益${pnlText}\n${fixedSummary}`
  }
  const summary = entry.aiInsight
    ? entry.aiInsight.slice(0, 500) + (entry.aiInsight.length > 500 ? '...' : '')
    : '（無 AI 分析）'
  // SWEEP-2 (#22): a missing/NaN totalTodayPnl used to leak '損益undefined'/'損益null'/'損益NaN'
  // straight into the AI prompt. Guard it so an absent field reads as honest missing data.
  return `【${entry.date} ${entry.time}】損益${pnlText}\n${summary}`
}

function formatWatchlistLine(item) {
  const canonical = normalizeWatchlistItem(item)
  if (!canonical) return ''
  const priceSegment = formatWatchlistReferenceSegment({
    ...canonical,
    priceSource: item?.priceSource,
    isIntraday: item?.isIntraday,
  })
  return `${canonical.name}(${canonical.code}) | ${priceSegment} | 進場${canonical.entryPrice || '未設定'} | 狀態：${canonical.status || '觀察中'}`
}

function buildWeeklyReportBrainSection(brain, brainRuleSummary) {
  if (!brain) return ''

  const checklistSummary = [
    (brain.checklists?.preEntry || []).length > 0
      ? `進場前：${brain.checklists.preEntry.join('；')}`
      : null,
    (brain.checklists?.preAdd || []).length > 0
      ? `加碼前：${brain.checklists.preAdd.join('；')}`
      : null,
    (brain.checklists?.preExit || []).length > 0
      ? `出場前：${brain.checklists.preExit.join('；')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n')

  return `
## 策略大腦
核心規則：
${(brain.rules || []).map((rule, index) => `${index + 1}. ${brainRuleSummary(rule, { includeMeta: true })}`).join('\n')}

候選規則：
${(brain.candidateRules || []).length > 0 ? (brain.candidateRules || []).map((rule, index) => `${index + 1}. ${brainRuleSummary(rule, { includeMeta: true })}`).join('\n') : '無'}

決策檢查表：
${checklistSummary || '無'}

常犯錯誤：${(brain.commonMistakes || []).join('、') || '無'}
命中率：${brain.stats?.hitRate || '計算中'}
累計分析次數：${brain.stats?.totalAnalyses || 0}

最近教訓：
${(brain.lessons || [])
  .slice(-5)
  .map((lesson) => `- [${lesson.date}] ${lesson.text}`)
  .join('\n')}`
}

export function buildEventReviewBrainSystemPrompt() {
  return applyAccuracyGatePrompt(
    `你是策略知識庫管理器。系統收到一筆事件驗證資料，你要：
1. 評估這次事件驗證資料是否支持原本規則（outcome 仍需保留不確定性）
2. 從這次事件驗證中提取可學習的策略教訓
3. 先驗證與本次事件 / 相關持股 dossier 有關的既有策略規則，判斷哪些被真實 outcome 支持、削弱或證偽
4. 更新策略大腦的規則和教訓

回傳**純JSON**格式（不要markdown code block），結構：
{"validatedRules":[{"id":"規則ID或空字串","text":"這次 outcome 仍支持的舊規則","reason":"為何成立","confidence":0到100,"lastValidatedAt":"日期","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"staleRules":[{"id":"規則ID或空字串","text":"這次事件驗證只能部分支持、證據不足或需降級的規則","reason":"為何只能先標記 stale","confidence":0到100,"staleness":"aging/stale","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"invalidatedRules":[{"id":"規則ID或空字串","text":"這次被真實 outcome 證偽的規則","reason":"為何失效","confidence":0到100,"nextStatus":"candidate/archived","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}]}],"rules":[{"text":"規則","when":"適用情境","action":"建議動作","scope":"適用範圍","confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"lastValidatedAt":"日期","staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"source":"ai/user","status":"active","checklistStage":"preEntry/preAdd/preExit"}],"candidateRules":[{"text":"待驗證規則","when":"情境","action":"動作","confidence":1到10,"evidenceCount":整數,"validationScore":0到100,"staleness":"fresh/aging/stale/missing","evidenceRefs":[{"type":"analysis/research/review/event/fundamental/target/report/dossier/note","refId":"來源ID或空字串","code":"股票代號或空字串","label":"證據標籤","date":"日期或空字串"}],"status":"candidate"}],"checklists":{"preEntry":["進場前檢查項"],"preAdd":["加碼前檢查項"],"preExit":["出場前檢查項"]},"lessons":[{"date":"日期","text":"教訓"}],"commonMistakes":[...],"stats":{"hitRate":"X/Y","totalAnalyses":N},"lastUpdate":"日期","evolution":"一句話摘要","reviewFeedback":"事件驗證回饋：這次 outcome 是否支持原本規則？還有哪些不確定性？"}

另外，每條規則 / 候選規則盡量補上：
- appliesTo / marketRegime / catalystWindow
- contextRequired / invalidationSignals
- historicalAnalogs：1-2 個過往台股相似案例；若這次失準，說明是規則失準還是個股情境差異`,
    {
      sourceLabel: '事件 outcome / verification dossier / saved note / current brain',
    }
  )
}

export function buildStressTestSystemPrompt() {
  return applyAccuracyGatePrompt(
    `你是風險管理專家，你的唯一任務是找出每一檔持股的致命風險。

規則：
- 你不能說任何正面的事情。任何正面評論都代表你的分析不夠深入。
- 對每檔持股，假設它會在未來 30 天下跌 20%，列出最可能的 3 個原因
- 對每個 thesis，列出 3 個會讓它完全失效的情境
- 對每個催化劑，說明為什麼它可能不會發生或已被市場定價
- 計算整體組合在最壞情境下的最大虧損金額

格式：

## 🔴 逐股致命風險
（每檔持股的最大下行風險，假設未來 30 天跌 20% 的情境分析）

## 💀 Thesis 失效情境
（每個投資論文可能被完全推翻的 3 個情境）

## ⚡ 催化劑失效風險
（為什麼你期待的利多可能不會發生）

## 📉 最壞情境計算
（整體組合的最大虧損金額和比例）

## 🚨 最需要立即行動的 3 檔
（哪些持股的風險報酬比最差，應該優先處理）

你的分析必須讓持有者感到不安。如果看完後覺得安心，代表分析不夠深入。`,
    {
      sourceLabel: 'holdingSummary / totalValue / dossier',
    }
  )
}

export function buildStressTestUserPrompt({
  holdingSummary = '',
  totalValue = 0,
  missingPriceCount = 0,
}) {
  // ROOT-A: a missing total is unknown, not 0 — don't tell the AI「總市值約 0 元」.
  // 缺價→假損失 (family B): when only SOME holdings are unpriced, totalValue is the priced-subset
  // sum — say so, don't label it the full 總市值 (the AI would under-weight risk on the missing legs).
  const totalValueNum = roundDecimal(totalValue, 0)
  // explicit finite-guard before use (no `Number(x) || 0`, which would coerce a null count to 0)
  const missing =
    Number.isFinite(missingPriceCount) && missingPriceCount > 0 ? missingPriceCount : 0
  const totalValueText =
    totalValueNum == null
      ? missing > 0
        ? `未知（${missing} 檔缺價，無法計算）`
        : '未知'
      : missing > 0
        ? `已知約 ${totalValueNum.toLocaleString()} 元（另有 ${missing} 檔缺價未納入）`
        : `約 ${totalValueNum.toLocaleString()} 元`
  return applyAccuracyGatePrompt(
    `持倉 dossier：
${holdingSummary || '目前沒有持股 dossier。'}

目前組合總市值${totalValueText}

請進行全面風險壓力測試。`,
    {
      sourceLabel: 'holdingSummary / totalValue / dossier',
    }
  )
}

export function buildEventReviewBrainUserPrompt({
  event,
  notesContext = '',
  reviewDossierContext = '',
  actual,
  savedNote = '',
  wasCorrect = false,
  reviewedEvent = null,
  reviewDate = '',
  savedLessons = '',
  currentBrain = null,
}) {
  return applyAccuracyGatePrompt(
    `事件：${event?.title || ''}
${notesContext}
相關持股 dossier：
${reviewDossierContext || '無可用持股 dossier'}

預測：${formatPredictionLabel(event?.pred)} — ${event?.predReason || ''}
實際走勢：${formatActualLabel(actual)} — ${savedNote}
預測${wasCorrect ? '正確' : '錯誤'}
事件日期：${reviewedEvent?.eventDate || event?.date || '未填'}；結案日期：${reviewedEvent?.exitDate || reviewDate}
請優先用真實 outcome 驗證舊規則，再決定是否新增候選規則；只有與這次事件 / 相關持股 dossier 有關的既有核心規則與 candidate rule 才需要落入 validatedRules / staleRules / invalidatedRules。
驗證時至少檢查：月營收節奏、法說/財報/事件窗口、目標價/公開報告 freshness、族群/題材輪動位置；若缺 fresh 證據或事件資訊不足，優先進 staleRules，不要硬判 validated / invalidated。
若這次失準只是個股流動性、監管、時間差、資金面、題材輪動差異，請在 historicalAnalogs.note 與 reason 說清楚，不要直接把規則判死。
用戶覆盤心得：${savedLessons || '（未填）'}

現有策略大腦：
${JSON.stringify(currentBrain)}

請更新策略大腦，特別注意：用戶的覆盤不一定客觀，如果有歸因偏差請指出。`,
    {
      sourceLabel: '事件 outcome / review dossier / saved note / current brain',
    }
  )
}

/**
 * @param {{
 *   portfolioName?: string,
 *   complianceMode?: string,
 *   today?: string,
 *   holdings?: any[],
 *   watchlist?: any[],
 *   analysisHistory?: any[],
 *   newsEvents?: any[],
 *   strategyBrain?: any,
 *   totalCost?: number | null,
 *   totalVal?: number | null,
 *   totalPnl?: number | null,
 *   retPct?: number | null,
 *   isClosedEvent?: (event?: any) => boolean,
 *   resolveHoldingPrice?: (holding?: any, ...args: any[]) => number,
 *   getHoldingUnrealizedPnl?: (holding?: any, ...args: any[]) => number,
 *   getHoldingReturnPct?: (holding?: any, ...args: any[]) => number,
 *   brainRuleSummary?: (rule?: any) => string,
 * }} [options]
 */
export function buildWeeklyReportTemplate({
  portfolioName = '主組合',
  complianceMode = 'retail',
  viewMode = '',
  today,
  holdings = [],
  watchlist = [],
  tradeLog = [],
  analysisHistory = [],
  newsEvents = [],
  strategyBrain = null,
  totalCost = 0,
  totalVal = 0,
  totalPnl = 0,
  retPct = null,
  isClosedEvent = canonicalIsClosedEvent,
  resolveHoldingPrice = () => 0,
  getHoldingUnrealizedPnl = () => 0,
  getHoldingReturnPct = () => 0,
  brainRuleSummary = (rule) => rule?.text || '',
} = {}) {
  const showHoldingsRows = isViewModeEnabled(
    'showHoldingsRows',
    viewMode || (complianceMode === 'insider' ? 'insider-compressed' : 'retail')
  )
  const visibleNewsEvents = showHoldingsRows
    ? newsEvents
    : filterAggregateOnlyEvents(
        newsEvents,
        collectPortfolioStockIdentities({ holdings, watchlist, tradeLog })
      )
  const pastEvents = visibleNewsEvents.filter(isClosedEvent)
  const pendingEvents = visibleNewsEvents.filter((event) => !isClosedEvent(event))
  const { hits, total } = summarizeClosedEventHitRate(visibleNewsEvents)
  const latestAnalysis = showHoldingsRows
    ? selectLatestDailyReport({
        history: analysisHistory,
        requiredLevel: 'summary',
      })
    : null

  const holdingLines = showHoldingsRows
    ? holdings
        .map((holding) =>
          formatHoldingLine({
            holding,
            resolveHoldingPrice,
            getHoldingUnrealizedPnl,
            getHoldingReturnPct,
          })
        )
        .join('\n')
    : '這個組合只看合計，不列個股明細。'

  const recentAnalyses = showHoldingsRows
    ? analysisHistory.slice(0, 7).map(formatRecentAnalysisLine).join('\n\n---\n\n')
    : '這個組合只看合計，不列收盤分析內容。'

  const eventLines = pastEvents
    .map(
      // SWEEP-9 (#23): a closed-but-unresolved event (correct===null) must NOT render as ✗失誤 — the
      // hit-rate denominator already excludes correct==null, so labeling it a miss makes the detail
      // rows contradict the summary and fabricates a forecast failure. Three-way: ✓準確/✗失誤/⏳未結.
      (event) =>
        `[${event.correct === true ? '✓準確' : event.correct === false ? '✗失誤' : '⏳未結'}] ${event.date} ${event.title}\n  預測：${formatPredictionLabel(event.pred)} | 結果：${event.actualNote || (event.correct == null ? '尚未驗證' : '')}`
    )
    .join('\n')

  const pendingLines = pendingEvents
    .map(
      (event) =>
        `[⏳] ${event.date} ${event.title}\n  預測：${formatPredictionLabel(event.pred)} | 理由：${event.predReason}`
    )
    .join('\n')

  const brainSection = showHoldingsRows
    ? buildWeeklyReportBrainSection(strategyBrain, brainRuleSummary)
    : ''
  // SWEEP-41 (missing-price boundary): when EVERY holding is unpriced, market value / P&L /
  // return are unknown, not zero — mirror weeklyPdfBuilder's allMissing guard (self-count via
  // isMissingPriceLike so no aggregate plumbing is needed) so the header + narrative never
  // fabricate a "+0（+0.00%）" flat week for the export/AI reader.
  const weeklyMissingPriceCount = (Array.isArray(holdings) ? holdings : []).filter(
    isMissingPriceLike
  ).length
  const weeklyMissingCostCount = (Array.isArray(holdings) ? holdings : []).filter(
    hasMissingHoldingCost
  ).length
  const weeklyAllUnpriced = weeklyMissingPriceCount > 0 && !(Number(totalVal) > 0)
  const weeklyPnlUnknown =
    !weeklyAllUnpriced &&
    (toNullableNumber(totalPnl) == null ||
      (weeklyMissingCostCount > 0 && aggregateHoldingMetrics(holdings).knownCostBasis == null))
  const narrativeLines = [
    weeklyAllUnpriced
      ? `本次匯出採用的估值資料中，${weeklyMissingPriceCount} 檔持股皆無可用價格，持股市值／未實現損益／未實現報酬率無法計算${weeklyMissingCostCount > 0 ? `；其中 ${weeklyMissingCostCount} 檔也缺成本` : ''}。以下 narrative 應聚焦可取得的市場資訊與待驗證前提，不應將本週解讀為持平。`
      : weeklyPnlUnknown
        ? `本次匯出採用的估值資料中，有 ${weeklyMissingCostCount} 檔持股缺成本，組合未實現損益／報酬率無法計算；narrative 不得解讀為持平。`
        : // #1187：這裡的損益是目前持股持有至今的未實現損益，不是本週變化，所以不從它推論本週表現
          '請以目前持股的未實現損益核對輸入，勿據此推論本週變化。',
    total > 0
      ? `事件驗證目前累積 ${hits}/${total} 命中，這會直接影響下週催化劑的優先順序。`
      : '目前還沒有足夠的事件驗證樣本，下週不要把未驗證事件寫成既定利多。',
    pendingEvents.length > 0
      ? `下週先追蹤 ${pendingEvents
          .slice(0, 2)
          .map((event) => event.title)
          .filter(Boolean)
          .join('、')}，確認它們是在延續 thesis 還是在拖累節奏。`
      : '目前沒有待結案事件，下週可把篇幅留給持倉強弱與部位紀律。',
    isFixedFormatDailyReport(latestAnalysis)
      ? `最近一次收盤分析為${FIXED_NO_AI_COPY}：${String(
          latestAnalysis.summary ||
            summarizeFixedMarketNote(latestAnalysis.fixedMarketNote).summary ||
            ''
        ).slice(0, 90)}`
      : latestAnalysis?.aiInsight
        ? `最近一次收盤分析的主線是：${latestAnalysis.aiInsight.slice(0, 90)}${
            latestAnalysis.aiInsight.length > 90 ? '...' : ''
          }`
        : showHoldingsRows
          ? '最近沒有可引用的收盤分析摘要，請用持倉 / 事件 / 規則三段式重建週報主線。'
          : '這個組合只看合計，收盤分析內容不列進來。',
  ]
  const insiderSection =
    complianceMode === 'insider'
      ? `
## Insider Compliance Notes
- compliance_mode: insider
- 本章只保留事實摘要、風險揭露與待驗證事件，不提供買進 / 賣出 / 加碼 / 減碼指令。
- 對外分享前需再次確認 recipient、privacy、residency 與 audit 留痕是否符合內部規範。
`
      : ''

  const marketText = roundDecimal(totalVal, 0)?.toLocaleString() ?? '資料缺失'
  const costText = roundDecimal(totalCost, 0)?.toLocaleString() ?? '資料缺失'
  const totalPnlDisplay = roundDecimal(totalPnl, 0)
  // SWEEP-44: retPct is null when the portfolio has no costed cost basis (all-zero-cost / empty).
  // The old `?? 0` printed a fabricated （+0.00%）; render an honest note for the % instead — the
  // 損益 dollar figure is still shown.
  const retPctDisplay = roundReturnPctForDisplay(retPct, 2)
  // 不寫原因：caller 自己傳 retPct，這裡無從證明它是 null 的原因（週報 decision §1.6）
  const retPctSegment =
    retPctDisplay == null
      ? '報酬率無法計算'
      : `${formatSignedPrefix(retPctDisplay)}${retPctDisplay.toFixed(2)}%`

  const portfolioTotalsLine = weeklyAllUnpriced
    ? `全部 ${weeklyMissingPriceCount} 檔持股皆無收盤價，持股市值／未實現損益／未實現報酬率無法計算。`
    : weeklyPnlUnknown
      ? `總成本：資料不完整 | 持股市值：${marketText} | 未實現損益／報酬率無法計算（${weeklyMissingCostCount} 檔缺成本）`
      : `總成本：${costText} | 持股市值：${marketText} | 未實現損益：${formatSignedPrefix(totalPnlDisplay)}${totalPnlDisplay.toLocaleString()}（${retPctSegment}）${weeklyMissingCostCount > 0 ? `（另有 ${weeklyMissingCostCount} 檔缺成本未計入）` : ''}`

  return `# 持倉看板週報素材
組合：${portfolioName}
生成日期：${today}
${portfolioTotalsLine}
持股數：${holdings.length} 檔 | 事件預測命中率：${total > 0 ? `${Math.round((hits / total) * 100)}%（${hits}/${total}）` : '還沒有可以計分的預測'}

## Weekly Narrative
${narrativeLines.map((line, index) => `${index + 1}. ${line}`).join('\n')}

## 持倉明細
${holdingLines}

## 觀察股
${!showHoldingsRows ? '這個組合只看合計，不列觀察股明細。' : watchlist.length > 0 ? watchlist.map(formatWatchlistLine).filter(Boolean).join('\n') || '無' : '無'}

## 事件預測紀錄
已結束（${pastEvents.length} 筆，其中 ${total} 筆已驗證）：
${eventLines || '無'}

待處理（${pendingEvents.length} 筆）：
${pendingLines || '無'}
${brainSection}
${insiderSection}

## 近 7 日收盤分析
${recentAnalyses || '尚無分析紀錄'}

---
以上為持倉看板自動生成的週報素材，請根據這些數據撰寫 Podcast 腳本。`
}
