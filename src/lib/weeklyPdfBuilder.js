import { roundReturnPctForDisplay } from './holdingMath.js'
import { getDailyPrinciple } from './dailyPrinciples.js'
import { resolveWeeklyPdfNarrativeAccuracyGate } from './accuracyGateUi.js'
import { INSIDER_COMPLIANCE_COPY } from './insiderCopy.js'
import { roundDecimal, roundForSignedDisplay, toNullableNumber } from './numericUtils.js'
import {
  getHoldingDisplayMetric,
  hasMissingHoldingCost,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { normalizeHoldings } from './holdings.js'
import { formatTaipeiClockHHMM, formatTaipeiDate } from './datetime.js'
import { collectPortfolioStockIdentities } from './aggregateOnlyView.js'
import { filterAggregateOnlyEvents } from './eventUtils.js'
import { isViewModeEnabled } from './viewModeContract.js'
import { parseWeeklyInstant } from './weeklyReportExport.js'

const WEEKLY_INSIDER_COPY =
  '本區僅列風險、狀態與公開資訊整理；不輸出 AI 買賣建議，不提供加碼、減碼或出場指令。'

export const PDF_CJK_FONT_FAMILY = 'SourceHanSansTC'
// PDF embedding has NO per-glyph fallback (unlike the browser, which falls back to
// PingFang/JhengHei for the UI), so the PDF must embed a full Big5 Traditional
// Chinese subset (~14,275 glyphs) or dynamic stock names / event prose drop glyphs.
// These -Full- files are PDF-only and lazy-loaded at export time; the UI keeps the
// small SourceHanSansTC-{Regular,Bold}.woff2 subset to avoid a 2.4MB initial load.
export const PDF_CJK_FONT_FILES = Object.freeze({
  normal: 'SourceHanSansTC-Full-Regular.woff2',
  bold: 'SourceHanSansTC-Full-Bold.woff2',
})
export const PDF_CJK_FONT_REGISTRY = Object.freeze({
  [PDF_CJK_FONT_FAMILY]: {
    normal: PDF_CJK_FONT_FILES.normal,
    bold: PDF_CJK_FONT_FILES.bold,
    italics: PDF_CJK_FONT_FILES.normal,
    bolditalics: PDF_CJK_FONT_FILES.bold,
  },
})

// Audit Phase 3A R3 (Codex R2 P1) — pre-R3 `Number(true)` returned `1`
// and `Number(null)` returned `0`, so `totalVal: true` / `totalPnl: true`
// / `retPct: true` corrupted backups produced `本週市值 1，損益 1，
// 報酬 +1.00%` lines in the PDF. Boolean `pnl` / `price` / `qty` on
// holdings similarly minted fake `pnl: 1` entries in the top-PnL
// tables. Strict coercion via `toNullableNumber` collapses booleans /
// null / 'N/A' / 'Infinity' to 0 so the report reflects honest
// "missing data" instead of fabricated numbers.
function money(value) {
  const number = toNullableNumber(value) ?? 0
  return number.toLocaleString('zh-TW')
}

function pct(value) {
  const number = roundForSignedDisplay(value, 2) ?? 0
  return `${number >= 0 ? '+' : ''}${number.toFixed(2)}%`
}

/** PDF「產生時間」：台北日期與時分（`YYYY/MM/DD HH:MM`），不印 UTC 的 ISO 字串（#1185）。 */
export function formatWeeklyGeneratedAt(value) {
  // 輸入契約與原因見 parseWeeklyInstant：不合格的值都會印出看起來合理的假時間，所以直接丟錯
  const instant = parseWeeklyInstant(value)
  if (!instant) {
    throw new TypeError(
      `[weekly-pdf] 產生時間需要有效的 Date 或帶時區的 ISO 時間，收到 ${JSON.stringify(value) ?? String(value)}`
    )
  }
  return `${formatTaipeiDate(instant).replace(/-/gu, '/')} ${formatTaipeiClockHHMM(instant)}`
}

/**
 * 兩張排名表的標題。金額是目前持股持有至今的未實現損益，不是本週表現（#1187）；adapter 的 seam
 * （`replaceWeeklyPdfValuationNodes`）用同一組字找節點，兩邊不能各寫一份。
 */
export const WEEKLY_RANKING_TITLES = Object.freeze({
  gains: '未實現獲利前 5',
  losses: '未實現虧損前 5',
})

function topByPnl(holdings = [], direction = 'desc') {
  // #1186: 獲利表只收未實現損益 > 0、虧損表只收 < 0，過濾在排序取前 5 之前——原本兩張表都從同一串
  // 依金額排序後取 5，全虧的組合會把虧損股也列進「獲利」表。
  // 損益一律從價格／成本／股數重算：先清掉列上存好的 value／pnl／pct（可能是舊值或反號），跟 live 的
  // closeSnapshotValuation 同一個做法；不清 value 的話，缺價列會被 resolveHoldingPrice 用 value/qty 補出價格。
  // 缺價、缺成本的列重算後 pnl 是 null；乘法溢位會得到 Infinity——兩者都由 Number.isFinite 擋掉。
  const rows = normalizeHoldings(
    (Array.isArray(holdings) ? holdings : []).map((holding) => ({
      ...holding,
      value: null,
      pnl: null,
      pct: null,
    }))
  )
  return rows
    .map((row) => ({
      code: String(row.code || ''),
      name: String(row.name || row.code || ''),
      pnl: getHoldingDisplayMetric(row).pnl,
    }))
    .filter((row) => Number.isFinite(row.pnl) && (direction === 'desc' ? row.pnl > 0 : row.pnl < 0))
    .sort((a, b) => (direction === 'desc' ? b.pnl - a.pnl : a.pnl - b.pnl))
    .slice(0, 5)
}

/** @param {any[]} events @param {boolean} closed @param {(event?: any) => boolean} [isClosedEvent] */
function eventRows(events = [], closed = false, isClosedEvent = () => false) {
  return (Array.isArray(events) ? events : [])
    .filter((event) => Boolean(isClosedEvent(event)) === closed)
    .slice(0, 6)
    .map((event) => ({
      date: String(event?.date || ''),
      title: String(event?.title || event?.name || ''),
      // B12a #80: a closed event's status must reflect whether its prediction was
      // actually adjudicated. correct=null means undetermined — do NOT claim 已驗證.
      status: closed
        ? event?.correct === true
          ? '驗證命中'
          : event?.correct === false
            ? '驗證失準'
            : '未驗證'
        : '待處理',
    }))
}

function normalizeComplianceMode(...values) {
  return values
    .map((value) =>
      String(value || '')
        .trim()
        .toLowerCase()
    )
    .find(Boolean)
}

/** @param {{ complianceMode?: string, portfolio?: any }} [opts] */
function shouldUseInsiderSection({ complianceMode, portfolio } = {}) {
  const mode = normalizeComplianceMode(
    complianceMode,
    portfolio?.compliance_mode,
    portfolio?.complianceMode,
    portfolio?.viewMode
  )
  return mode === 'insider-compressed' || mode === 'insider'
}

async function fetchFontAsBase64(path, fetchImpl = fetch) {
  const response = await fetchImpl(`/fonts/${path}`)
  if (!response.ok) throw new Error(`PDF font load failed: ${path}`)
  const buffer = await response.arrayBuffer()
  let binary = ''
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

// Audit Phase 3A (Codex Phase 3 finding 6) — derive insider section
// rows from concrete inputs instead of emitting hardcoded language.
// `status` row only fires when there are active (not-closed) tracking
// events; `risk` row only fires when concrete risk signals exist in
// the holdings (alerts, integrity issues, or stale freshness); the
// public-info row stays neutral and only appears when at least one
// of the prior rows has evidence.
function buildInsiderEvidenceRows({ newsEvents = [], holdings = [], isClosedEvent }) {
  const evts = Array.isArray(newsEvents) ? newsEvents : []
  const closedFn = typeof isClosedEvent === 'function' ? isClosedEvent : () => false
  const activeCount = evts.filter((event) => event && !closedFn(event)).length
  // B12a #80: a closed event is "已結束", not necessarily "已驗證" — its prediction
  // may never have been adjudicated (correct=null). Count/label them as closed.
  const closedCount = evts.filter((event) => event && closedFn(event)).length
  const holdingsList = Array.isArray(holdings) ? holdings : []
  // Audit Phase 3A R2 (Qwen edge case) — `String(true)` returns
  // `'true'` (truthy), so `alert: true` on a holding would have been
  // treated as a real alert. Require the field to be a string.
  const alertedHoldings = holdingsList.filter((h) => {
    if (typeof h?.alert !== 'string') return false
    return h.alert.trim().length > 0
  })
  const integrityIssues = holdingsList.filter((h) => {
    const issue = String(h?.integrityIssue || '').trim()
    return issue.length > 0
  })

  const rows = []
  if (activeCount > 0) {
    rows.push(
      `狀態：目前有 ${activeCount} 件待追蹤事件${closedCount > 0 ? `，另有 ${closedCount} 件已結束` : ''}。`
    )
  } else if (closedCount > 0) {
    rows.push(`狀態：已結束 ${closedCount} 件事件；目前沒有待追蹤事件。`)
  }

  if (alertedHoldings.length > 0) {
    rows.push(`風險：${alertedHoldings.length} 檔部位有 alert 旗標需關注流動性 / 揭露時點。`)
  } else if (integrityIssues.length > 0) {
    rows.push(`風險：${integrityIssues.length} 筆持倉資料完整性不足，請補資料後再判讀。`)
  }

  if (rows.length > 0) {
    rows.push('公開資訊：以公司公告、財報與主管機關公開資料為準。')
  }
  return rows
}

export async function registerPdfMakeCjkFonts(pdfMake, { fetchImpl = fetch } = {}) {
  if (!pdfMake) return

  const fontEntries = await Promise.all(
    Object.values(PDF_CJK_FONT_FILES).map(async (file) => [
      file,
      await fetchFontAsBase64(file, fetchImpl),
    ])
  )
  const fontVfs = Object.fromEntries(fontEntries)

  if (typeof pdfMake.addVirtualFileSystem === 'function') {
    pdfMake.addVirtualFileSystem(fontVfs)
  }
  pdfMake.vfs = { ...(pdfMake.vfs || {}), ...fontVfs }
  pdfMake.fonts = { ...(pdfMake.fonts || {}), ...PDF_CJK_FONT_REGISTRY }
}

/**
 * @param {{
 *   portfolioName?: string,
 *   portfolio?: any,
 *   complianceMode?: string,
 *   holdings?: any[],
 *   watchlist?: any[],
 *   watchlistRows?: any[],
 *   tradeLog?: any[],
 *   newsEvents?: any[],
 *   totalVal?: number | null,
 *   totalPnl?: number | null,
 *   retPct?: number | null,
 *   missingPriceCount?: number | null,
 *   missingCostCount?: number | null,
 *   isClosedEvent?: (...args: any[]) => boolean,
 *   now?: Date,
 * }} [options]
 */
export function buildWeeklyPdfData({
  portfolioName = '持倉看板',
  portfolio = null,
  complianceMode = 'retail',
  holdings = [],
  watchlist = [],
  watchlistRows = [],
  tradeLog = [],
  newsEvents = [],
  totalVal = 0,
  totalPnl = 0,
  retPct = 0,
  // SWEEP-19 (#29): null (not 0) is the sentinel for "derive from holdings". The sole production caller
  // (useWeeklyReportClipboard) never passed this, so with a 0 default the unpriced disclosure + the
  // all-missing path were permanently dead in the real PDF. Derive it from the holdings this builder
  // already receives; an explicit numeric count still overrides.
  missingPriceCount = null,
  missingCostCount = null,
  isClosedEvent = () => false,
  now = new Date(),
} = {}) {
  const principle = getDailyPrinciple(now)
  const hasInsiderSection = shouldUseInsiderSection({ complianceMode, portfolio })
  const viewMode = hasInsiderSection ? 'insider-compressed' : 'retail'
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const visibleEvents = showHoldingsRows
    ? newsEvents
    : filterAggregateOnlyEvents(
        newsEvents,
        collectPortfolioStockIdentities({
          holdings,
          watchlist:
            Array.isArray(watchlistRows) && watchlistRows.length > 0 ? watchlistRows : watchlist,
          tradeLog,
        })
      )
  // SWEEP-19 (#29): count via isMissingPriceLike — the same safe export-builder predicate the markdown
  // weekly report + display metrics use (integrityIssue==='missing-price' OR qty>0 with no positive
  // price), so the PDF disclosure count matches what the aggregate excluded.
  const resolvedMissingPriceCount =
    missingPriceCount == null
      ? (Array.isArray(holdings) ? holdings : []).filter(isMissingPriceLike).length
      : (toNullableNumber(missingPriceCount) ?? 0)
  const resolvedMissingCostCount =
    missingCostCount == null
      ? (Array.isArray(holdings) ? holdings : []).filter(hasMissingHoldingCost).length
      : (toNullableNumber(missingCostCount) ?? 0)
  // ROOT (missing-price boundary): totals already exclude unpriced holdings (aggregate); disclose
  // the count so the reader knows the figures cover only the priced positions, not a fake whole.
  const missingDisclosure = [
    resolvedMissingPriceCount > 0 ? `${resolvedMissingPriceCount} 檔缺收盤價未計入` : '',
    resolvedMissingCostCount > 0 ? `${resolvedMissingCostCount} 檔缺成本未計入損益／報酬` : '',
  ].filter(Boolean)
  const missingDisclosureText = missingDisclosure.length
    ? `（另有 ${missingDisclosure.join('；')}）`
    : ''
  // ROOT (missing-price boundary): when there's no priced value left, "市值 0…報酬 +0.00%" is a
  // lie (the figures are unknown, not zero). Say so instead.
  const allMissing = resolvedMissingPriceCount > 0 && !(Number(totalVal) > 0)
  const pnlUnknown = !allMissing && toNullableNumber(totalPnl) == null
  // SWEEP-44: retPct is null when there is no costed cost basis (all-zero-cost / empty). `pct(null)`
  // falls back to +0.00% — a fabricated breakeven. Show an honest note; the 損益 dollar figure stays.
  const returnUnknown = !allMissing && roundReturnPctForDisplay(retPct, 2) == null
  const portfolioLine = allMissing
    ? `本次匯出採用的估值資料中，${resolvedMissingPriceCount} 檔持股皆無可用價格，持股市值／未實現損益／未實現報酬率無法計算${resolvedMissingCostCount > 0 ? `；其中 ${resolvedMissingCostCount} 檔也缺成本` : ''}。`
    : pnlUnknown
      ? `持股市值 ${money(roundDecimal(totalVal, 0))}，未實現損益／未實現報酬率無法計算。${missingDisclosureText}`
      : returnUnknown
        ? `持股市值 ${money(roundDecimal(totalVal, 0))}，未實現損益 ${money(roundDecimal(totalPnl, 0))}，未實現報酬率無法計算。${missingDisclosureText}`
        : `持股市值 ${money(roundDecimal(totalVal, 0))}，未實現損益 ${money(roundDecimal(totalPnl, 0))}，未實現報酬率 ${pct(roundReturnPctForDisplay(retPct, 2))}。${missingDisclosureText}`
  const weeklyNarrative = [
    portfolioLine,
    eventRows(visibleEvents, false, isClosedEvent)
      .map((event) => event.title)
      .filter(Boolean)
      .join('；'),
  ]
    .filter(Boolean)
    .join('\n')
  const narrativeAccuracyGate = resolveWeeklyPdfNarrativeAccuracyGate({
    narrative: weeklyNarrative,
    viewMode,
    context: { portfolioLabel: portfolioName },
  })

  return {
    title: `${portfolioName} Weekly`,
    generatedAt: now.toISOString(),
    pnl: {
      totalVal,
      totalPnl,
      retPct,
      // ROOT (missing-price boundary): carried into the PDF KPI columns so they render
      // 無法計算 / — instead of fabricated 0 / +0.00% when there's no priced value.
      allMissing,
      // SWEEP-44: carried so buildWeeklyPdfDefinition's return column renders '—' (not pct(null) →
      // +0.00%) when the return is undefined (all-zero-cost) but the portfolio IS priced.
      returnUnknown,
      pnlUnknown,
      missingPriceCount: resolvedMissingPriceCount,
      missingCostCount: resolvedMissingCostCount,
    },
    topContributors: showHoldingsRows ? topByPnl(holdings, 'desc') : [],
    topDrags: showHoldingsRows ? topByPnl(holdings, 'asc') : [],
    verifiedEvents: eventRows(visibleEvents, true, isClosedEvent),
    pendingEvents: eventRows(visibleEvents, false, isClosedEvent),
    principle: {
      quote: principle.quote,
      author: principle.author,
    },
    narrative: narrativeAccuracyGate ? '' : weeklyNarrative,
    narrativeAccuracyGate,
    insiderSection: hasInsiderSection
      ? {
          title: `Insider section · ${portfolioName}`,
          complianceCopy: INSIDER_COMPLIANCE_COPY.C,
          copy: WEEKLY_INSIDER_COPY,
          // Audit Phase 3A (Codex Phase 3 finding 6) — pre-fix the
          // insider PDF always emitted hardcoded `列入本週追蹤清單`,
          // `留意流動性、資訊揭露時點與單一事件依賴`, and a public-info
          // boilerplate row even when the portfolio had no current
          // tracking events or risk signals. That fabricated compliance
          // language is especially dangerous in an insider-flavored
          // export. Now we derive each row from concrete inputs
          // (`newsEvents` + `holdings`) and only emit the public-info
          // boilerplate when there is anything to back it up.
          rows: buildInsiderEvidenceRows({ newsEvents: visibleEvents, holdings, isClosedEvent }),
        }
      : null,
  }
}

export function buildWeeklyPdfDefinition(data) {
  // 第三欄依表格種類決定：排名表是金額，事件表是事件狀態。事件列（eventRows）沒有 pnl 欄位，
  // 原本共用 `money(row.pnl)`，`money(undefined)` 變成 0，live PDF 的事件表每一列都印「0」。
  const table = (title, rows, lastColumn) => [
    { text: title, style: 'section' },
    rows.length
      ? {
          table: {
            widths: ['*', '*', '*'],
            body: rows.map((row) => [
              row.code || row.date || '-',
              row.name || row.title || '-',
              lastColumn(row),
            ]),
          },
          layout: 'lightHorizontalLines',
        }
      : { text: '無', style: 'muted' },
  ]
  const pnlColumn = (row) => money(roundDecimal(row.pnl, 0))
  // 直接傳 definition 的事件列可能沒有 status：寫明缺值，不推測它驗證過沒有
  const statusColumn = (row) =>
    typeof row.status === 'string' && row.status.trim() ? row.status : '狀態未知'

  return {
    content: [
      { text: data.title, style: 'title' },
      { text: `產生時間：${formatWeeklyGeneratedAt(data.generatedAt)}`, style: 'muted' },
      {
        columns: [
          {
            text: data.pnl.allMissing
              ? '持股市值 無法計算'
              : `持股市值 ${money(roundDecimal(data.pnl.totalVal, 0))}`,
          },
          {
            text:
              data.pnl.allMissing || data.pnl.pnlUnknown
                ? '未實現損益 無法計算'
                : `未實現損益 ${money(roundDecimal(data.pnl.totalPnl, 0))}`,
          },
          {
            text:
              data.pnl.allMissing || data.pnl.returnUnknown
                ? '未實現報酬率 —'
                : `未實現報酬率 ${pct(roundReturnPctForDisplay(data.pnl.retPct, 2))}`,
          },
        ],
        margin: [0, 12, 0, 8],
      },
      ...table(WEEKLY_RANKING_TITLES.gains, data.topContributors, pnlColumn),
      ...table(WEEKLY_RANKING_TITLES.losses, data.topDrags, pnlColumn),
      ...table('已結束事件', data.verifiedEvents, statusColumn),
      ...table('待處理事件', data.pendingEvents, statusColumn),
      { text: 'Weekly narrative', style: 'section' },
      data.narrativeAccuracyGate
        ? // B-008 (full-sweep 2026-05-25): soften 機關公文式 weekly-PDF
          // fallback to 投資網紅式 register matching the rest of the gate
          // surfaces.
          { text: '這段敘事先保守看，這輪不輸出操作方向。', style: 'muted' }
        : { text: data.narrative || '無', style: 'muted' },
      { text: '心法週語錄', style: 'section' },
      { text: `${data.principle.quote} — ${data.principle.author}` },
      ...(data.insiderSection
        ? [
            { text: data.insiderSection.title, style: 'section' },
            { text: data.insiderSection.complianceCopy, style: 'muted' },
            { text: data.insiderSection.copy, style: 'muted' },
            { ul: data.insiderSection.rows },
          ]
        : []),
    ],
    defaultStyle: {
      font: PDF_CJK_FONT_FAMILY,
      fontSize: 10,
    },
    styles: {
      title: { fontSize: 18, bold: true },
      section: { fontSize: 13, bold: true, margin: [0, 12, 0, 6] },
      muted: { color: '#666666', fontSize: 9 },
    },
  }
}

export async function downloadWeeklyPdf(filename, definition) {
  const pdfMakeModule = await import('pdfmake/build/pdfmake.js')
  const vfsModule = await import('pdfmake/build/vfs_fonts.js')
  const pdfMake = pdfMakeModule.default || pdfMakeModule
  const builtInVfs = (vfsModule.default || vfsModule).vfs || vfsModule.default || vfsModule
  if (typeof pdfMake.addVirtualFileSystem === 'function') {
    pdfMake.addVirtualFileSystem(builtInVfs)
  }
  pdfMake.vfs = { ...(pdfMake.vfs || {}), ...builtInVfs }
  await registerPdfMakeCjkFonts(pdfMake)
  // #1188：PDF 沒有逐字的字型 fallback，缺字會印成方框或 NUL。先驗形狀、再依字形覆蓋切 run（缺字就整份不匯出），
  // pdfmake 只拿到 prepare 產物的複本——它會在傳進去的定義上加 `_inlines`、`positions` 等欄位（R17、R18 §5）。
  // prepare 模組帶覆蓋表，所以在這裡才動態載入，不進初始載入（R30 #1）
  const { prepareWeeklyPdfForDownload } = await import('./weeklyPdfPrepare.js')
  const prepared = prepareWeeklyPdfForDownload(definition)
  pdfMake.createPdf(structuredClone(prepared)).download(filename)
}
