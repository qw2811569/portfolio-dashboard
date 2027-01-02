// @ts-check
import { roundReturnPctForDisplay } from './holdingMath.js'
import { buildWeeklyReportTemplate } from './promptTemplateCatalog.js'
import {
  buildWeeklyPdfData,
  buildWeeklyPdfDefinition,
  WEEKLY_RANKING_TITLES,
} from './weeklyPdfBuilder.js'
import { formatAsOfMonthDay } from '../components/common/AsOfLabel.jsx'
import { AS_OF_FALLBACK_SUFFIX } from '../components/common/AsOfLabel.jsx'
import {
  formatUnitCostForText,
  getHoldingDisplayMetric,
  hasMissingHoldingCost,
  isInvalidQtyLike,
} from './holdingDisplayMetrics.js'
import { collectPortfolioStockIdentities } from './aggregateOnlyView.js'
import { filterAggregateOnlyEvents } from './eventUtils.js'
import { roundDecimal, toNullableNumber } from './numericUtils.js'
import { isViewModeEnabled } from './viewModeContract.js'

const AGGREGATE_ONLY_NOTICE_TEXT = '這個組合只看合計，不列個股明細。'
const AGGREGATE_ONLY_WATCHLIST_NOTICE_TEXT = '這個組合只看合計，不列觀察股明細。'

function canShowHoldingsRows(model) {
  const mode =
    model?.viewMode || (model?.complianceMode === 'insider' ? 'insider-compressed' : 'retail')
  return isViewModeEnabled('showHoldingsRows', mode)
}

const money = (value) => toNullableNumber(value)?.toLocaleString('zh-TW') ?? '資料缺失'
const missing = '無法計算'
const formatPct2 = (value) => {
  if (value == null) return missing
  const rounded = roundReturnPctForDisplay(value, 2)
  return rounded == null ? '—' : `${rounded.toFixed(2)}%`
}

function provenance(model) {
  if (model.closePrice.state !== 'certified' || model.holdingValuationNeed === 'none') return null
  const { snapshot } = model.closePrice
  const { priced, eligible } = model.valuation.coverage
  return `收盤快照｜截至 ${formatAsOfMonthDay(snapshot.asOf)}｜${snapshot.basis || '來源未標示'}｜${priced}/${eligible} 檔有收盤價${snapshot.fallback ? AS_OF_FALLBACK_SUFFIX : ''}`
}

function formatInvalidQtyLabels(aggregate) {
  return (Array.isArray(aggregate?.invalidQtyHoldings) ? aggregate.invalidQtyHoldings : [])
    .map((row) => {
      const code = String(row?.code || '').trim()
      const name = String(row?.name || code).trim() || code
      return code ? `${name}(${code})` : name
    })
    .filter(Boolean)
    .join('、')
}

// Snapshot coverage counts quotes, including quotes for sold positions.
function hasValuedPosition(valuation) {
  return valuation.coverage.priced > 0 && valuation.aggregate.knownMarketValue != null
}

function valuationSummary(model) {
  const showHoldingsRows = canShowHoldingsRows(model)
  const { eligible, priced } = model.valuation.coverage
  if (model.holdingValuationNeed === 'none') return '本次無需持股收盤估值。'
  if (model.valuationUnavailable) return '估值快照尚未就緒，本次匯出不含當期估值數字。'
  const aggregate = model.valuation.aggregate
  const invalidQtySuffix =
    aggregate.invalidQtyCount > 0
      ? showHoldingsRows
        ? `（不含 ${aggregate.invalidQtyCount} 檔股數讀不到：${formatInvalidQtyLabels(aggregate)}）`
        : `（不含 ${aggregate.invalidQtyCount} 檔股數讀不到）`
      : ''
  if (!hasValuedPosition(model.valuation)) {
    return `${priced}/${eligible} 檔有收盤價，未計持股市值。${invalidQtySuffix}`
  }
  const scope = priced < eligible ? `（僅含 ${priced} 檔）` : ''
  const pnl =
    aggregate.pnl == null
      ? // pnl 是 null 恰好是「有價的列全都缺成本」（aggregateHoldingMetrics），檔數同樣取自這個 aggregate
        `未實現損益／報酬率無法計算（${aggregate.missingCostCount} 檔缺成本）`
      : `未實現損益：${money(roundDecimal(aggregate.pnl, 0))}${aggregate.missingCostCount > 0 ? `（不含 ${aggregate.missingCostCount} 檔缺成本）` : ''}｜未實現報酬率：${returnText(aggregate)}`
  return `持股市值：${money(roundDecimal(aggregate.knownMarketValue, 0))}${scope}｜${pnl}${invalidQtySuffix}`
}

/**
 * 市值、未實現損益、未實現報酬率涵蓋的持股不一樣（aggregateHoldingMetrics）：市值含缺成本的持股，損益不含；
 * 報酬率的分母只有成本 > 0 的持股，成本為零或負的持股金額算進損益、卻不在報酬率裡。這裡把差別講出來。
 * 三個數字與兩個計數都來自同一個 aggregate，所以原因是可證的；direct builder／template 沒有這個保證，不講原因。
 */
function returnText(aggregate) {
  const zeroCost = aggregate.zeroCostCount > 0 ? `${aggregate.zeroCostCount} 檔成本為零或負` : ''
  if (aggregate.retPct == null) {
    // retPct 是 null 恰好是「沒有任何有價、成本 > 0 的持股」：有價的列只剩缺成本或成本為零或負
    const reasons = [
      aggregate.missingCostCount > 0 ? `${aggregate.missingCostCount} 檔缺成本` : '',
      zeroCost,
    ].filter(Boolean)
    return `${missing}${reasons.length ? `（${reasons.join('、')}）` : ''}`
  }
  return `${formatPct2(aggregate.retPct)}${zeroCost ? `（不含 ${zeroCost}的持股）` : ''}`
}

function valuationNotes(model) {
  if (model.closePrice.state !== 'certified') return ''
  const showHoldingsRows = canShowHoldingsRows(model)
  const notes = []
  if (model.valuation.aggregate.invalidQtyCount > 0) {
    notes.push(
      showHoldingsRows
        ? `以下持股股數無法判讀，未計入市值、損益與報酬率：${formatInvalidQtyLabels(model.valuation.aggregate)}。`
        : `有 ${model.valuation.aggregate.invalidQtyCount} 檔持股股數無法判讀，未計入市值、損益與報酬率。`
    )
  }
  if (model.partial) notes.push('快照部分資料未完成，估值僅涵蓋已取得的股票。')
  if (model.degraded) notes.push('沿用最近可用的本機快照。')
  return notes.join('\n')
}

function holdingLine(row, model) {
  const cost = hasMissingHoldingCost(row) ? '資料缺失' : formatUnitCostForText(row.cost)
  if (isInvalidQtyLike(row) || row.closeCoverage === 'invalid-qty') {
    const rawQty = row.qty == null || String(row.qty).trim() === '' ? '空白' : row.qty
    return `${row.name}(${row.code}) | 股數讀不到（原值：${rawQty}） | 成本${cost} | 市值與損益無法計算 | ${row.type || ''}`
  }
  const prefix = `${row.name}(${row.code}) | 股數${row.qty} | 成本${cost}`
  // A row the shared valuation classified as outside close-price coverage (warrants and other
  // skipped instrument types) says the close does not apply, not that it is missing.
  if (model.holdingValuationNeed === 'none' || row.closeCoverage === 'not-covered') {
    return `${prefix} | 不適用收盤價 | ${row.type || ''}`
  }
  if (model.valuationUnavailable) return `${prefix} | 當期估值未取得 | ${row.type || ''}`
  const metric = getHoldingDisplayMetric(row)
  if (metric.hasMissingPrice) return `${prefix} | 無收盤價 | ${row.type || ''}`
  const value = `現價${row.price} | 市值${money(roundDecimal(metric.value, 0))}`
  const pnl =
    metric.pnl == null
      ? '未實現損益資料缺失'
      : `未實現損益${money(roundDecimal(metric.pnl, 0))} | 未實現報酬率${formatPct2(metric.pct)}`
  return `${prefix} | ${value} | ${pnl} | ${row.type || ''}`
}

function watchlistLine(row) {
  return `${row.name}(${row.code}) | ${row.segment} | 進場${row.entryPrice || '未設定'} | 狀態：${row.status || '觀察中'}`
}

function replaceSection(source, start, end, replacement) {
  const before = source.indexOf(start)
  const after = source.indexOf(end, before + start.length)
  if (before < 0 || after < 0) throw new Error(`Weekly template seam missing: ${start}`)
  return source.slice(0, before + start.length) + replacement + source.slice(after)
}

/** Replace the original KPI and ranking run only when its semantic shape is intact. */
export function replaceWeeklyPdfValuationNodes(definition, replacement) {
  const content = definition?.content
  if (!Array.isArray(content)) throw new Error('Weekly PDF valuation seam missing: content')
  const generated = content.findIndex(
    (node) => typeof node?.text === 'string' && node.text.startsWith('產生時間：')
  )
  const kpi = content.findIndex(
    (node) =>
      Array.isArray(node?.columns) &&
      node.columns.length === 3 &&
      node.columns[0]?.text?.startsWith('持股市值 ') &&
      node.columns[1]?.text?.startsWith('未實現損益 ') &&
      node.columns[2]?.text?.startsWith('未實現報酬率 ')
  )
  const contributors = content.findIndex((node) => node?.text === WEEKLY_RANKING_TITLES.gains)
  const drags = content.findIndex((node) => node?.text === WEEKLY_RANKING_TITLES.losses)
  const rankingBody = (node) =>
    node && (node.table?.body || (node.style === 'muted' && node.text === '無'))
  if (
    generated < 0 ||
    kpi !== generated + 1 ||
    contributors !== kpi + 1 ||
    drags !== contributors + 2 ||
    content[contributors]?.style !== 'section' ||
    content[drags]?.style !== 'section' ||
    !rankingBody(content[contributors + 1]) ||
    !rankingBody(content[drags + 1])
  ) {
    throw new Error('Weekly PDF valuation seam changed: KPI or rankings')
  }
  content.splice(kpi, drags + 2 - kpi, ...replacement)
  return definition
}

/** Keep the existing template's event, analysis, strategy, and insider copy verbatim. */
export function renderWeeklyReportText(model) {
  const showHoldingsRows = canShowHoldingsRows(model)
  const { rows, coverage } = model.valuation
  const macroEvents = showHoldingsRows
    ? model.newsEvents
    : filterAggregateOnlyEvents(
        model.newsEvents,
        collectPortfolioStockIdentities({
          holdings: rows,
          watchlist: model.watchlistRows || model.watchlist,
          tradeLog: model.tradeLog,
        })
      )
  const base = buildWeeklyReportTemplate({
    ...model,
    holdings: showHoldingsRows ? rows : [],
    watchlist: [],
    newsEvents: macroEvents,
    strategyBrain: showHoldingsRows ? model.strategyBrain : null,
    analysisHistory: showHoldingsRows ? model.analysisHistory : [],
    totalCost: model.valuation.aggregate.knownCostBasis,
    totalVal: model.valuation.aggregate.knownMarketValue,
    totalPnl: model.valuation.aggregate.pnl,
    retPct: model.valuation.aggregate.retPct,
    resolveHoldingPrice: (row) => row.price,
    getHoldingUnrealizedPnl: (row) => getHoldingDisplayMetric(row).pnl,
    getHoldingReturnPct: (row) => getHoldingDisplayMetric(row).pct,
  })
  const valuationBlock = [
    provenance(model),
    valuationSummary(model),
    valuationNotes(model),
    '持股清單資料日未知。本匯出按收盤快照重算，可能與畫面報價口徑不同。',
  ]
    .filter(Boolean)
    .join('\n')
  let result = base.replace(
    /生成日期：[^\n]*\n[\s\S]*?\n持股數：/,
    `生成日期：${model.today || ''}\n${valuationBlock}\n持股數：`
  )
  result = result.replace(
    /(## Weekly Narrative\n)1\. [^\n]*/,
    (_, heading) =>
      `${heading}1. ${valuationSummary(model)}${coverage.priced === 0 && coverage.eligible > 0 ? ' Narrative 應聚焦已知事實與待驗證前提。' : ''}`
  )
  if (!showHoldingsRows) {
    result = result.replace(/持股數：\d+ 檔/, `持股數：${rows.length} 檔`)
  }
  result = replaceSection(
    result,
    '## 持倉明細\n',
    '\n## 觀察股',
    !showHoldingsRows
      ? AGGREGATE_ONLY_NOTICE_TEXT
      : rows.length
        ? rows.map((row) => holdingLine(row, model)).join('\n')
        : '無'
  )
  result = replaceSection(
    result,
    '## 觀察股\n',
    '\n## 事件預測紀錄',
    !showHoldingsRows
      ? AGGREGATE_ONLY_WATCHLIST_NOTICE_TEXT
      : model.watchlistRows.length
        ? model.watchlistRows.map(watchlistLine).join('\n')
        : '無'
  )
  return result
}

/** Return the final pdfmake definition; existing PDF data builder owns non-valuation sections. */
export function buildWeeklyPdfDataFromViewModel(model) {
  const showHoldingsRows = canShowHoldingsRows(model)
  const aggregate = model.valuation.aggregate
  const macroEvents = showHoldingsRows
    ? model.newsEvents
    : filterAggregateOnlyEvents(
        model.newsEvents,
        collectPortfolioStockIdentities({
          holdings: model.valuation.rows,
          watchlist: model.watchlistRows || model.watchlist,
          tradeLog: model.tradeLog,
        })
      )
  const data = buildWeeklyPdfData({
    ...model,
    newsEvents: macroEvents,
    holdings: model.valuation.rows,
    totalVal: aggregate.knownMarketValue,
    totalPnl: aggregate.pnl,
    retPct: aggregate.retPct,
    missingPriceCount: aggregate.missingPriceCount,
    missingCostCount: aggregate.missingCostCount,
  })
  const definition = buildWeeklyPdfDefinition(data)
  const needsEstimate = model.holdingValuationNeed === 'needed'
  const canShow =
    needsEstimate && !model.valuationUnavailable && hasValuedPosition(model.valuation)
  const block = [
    provenance(model),
    valuationSummary(model),
    valuationNotes(model),
    '持股清單資料日未知。本匯出按收盤快照重算，可能與畫面報價口徑不同。',
  ]
    .filter(Boolean)
    .join('\n')
  // The existing definition's KPI and ranking run is replaced as a unit; its event,
  // principle, accuracy-gate and insider nodes stay sourced from the existing builder.
  const provenanceNode = {
    text: block,
    style: 'muted',
    weeklyValuationProvenance: Boolean(provenance(model)),
  }
  const kpi = {
    columns: [
      {
        text: canShow
          ? `持股市值 ${money(roundDecimal(aggregate.knownMarketValue, 0))}`
          : needsEstimate
            ? '持股市值 無法計算'
            : '持股市值 不適用',
      },
      {
        text:
          canShow && aggregate.pnl != null
            ? `未實現損益 ${money(roundDecimal(aggregate.pnl, 0))}`
            : needsEstimate
              ? '未實現損益 無法計算'
              : '未實現損益 不適用',
      },
      {
        text:
          canShow && aggregate.retPct != null
            ? `未實現報酬率 ${formatPct2(aggregate.retPct)}`
            : needsEstimate
              ? '未實現報酬率 —'
              : '未實現報酬率 不適用',
      },
    ],
    weeklyValuationKpi: true,
  }
  replaceWeeklyPdfValuationNodes(definition, [
    provenanceNode,
    kpi,
    { text: '持倉明細', style: 'section' },
    {
      ul: !showHoldingsRows
        ? [AGGREGATE_ONLY_NOTICE_TEXT]
        : model.valuation.rows.length
          ? model.valuation.rows.map((row) => holdingLine(row, model))
          : ['無'],
    },
    { text: '觀察股', style: 'section' },
    {
      ul: !showHoldingsRows
        ? [AGGREGATE_ONLY_WATCHLIST_NOTICE_TEXT]
        : model.watchlistRows.length
          ? model.watchlistRows.map(watchlistLine)
          : ['無'],
    },
    { text: WEEKLY_RANKING_TITLES.gains, style: 'section' },
    {
      text: !showHoldingsRows
        ? AGGREGATE_ONLY_NOTICE_TEXT
        : canShow && data.topContributors.length
          ? data.topContributors
              .map((row) => `${row.name}(${row.code}) ${money(roundDecimal(row.pnl, 0))}`)
              .join('\n')
          : '無',
      style: 'muted',
    },
    { text: WEEKLY_RANKING_TITLES.losses, style: 'section' },
    {
      text: !showHoldingsRows
        ? AGGREGATE_ONLY_NOTICE_TEXT
        : canShow && data.topDrags.length
          ? data.topDrags
              .map((row) => `${row.name}(${row.code}) ${money(roundDecimal(row.pnl, 0))}`)
              .join('\n')
          : '無',
      style: 'muted',
    },
  ])
  const narrativeIndex = definition.content.findIndex((item) => item?.text === 'Weekly narrative')
  if (narrativeIndex >= 0) {
    const old = definition.content[narrativeIndex + 1]
    const eventPart = data.pendingEvents
      .map((event) => event.title)
      .filter(Boolean)
      .join('；')
    definition.content[narrativeIndex + 1] = data.narrativeAccuracyGate
      ? old
      : {
          text: [valuationSummary(model), eventPart].filter(Boolean).join('\n'),
          style: 'muted',
        }
  }
  return definition
}
