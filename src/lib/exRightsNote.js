// @ts-check
import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { normalizeTradingDayKey } from './datetime.js'
import { isEtfCode, getInstrumentTypeKey, isWarrantCode } from './instrumentTypes.js'
import { resolveLastTradingDayKey } from './market.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import { isViewModeEnabled } from './viewModeContract.js'
import { filterActiveTradeLog } from './portfolioListsMerge.js'

const MISSING_COPY = '除權息資料還沒收到，累積損益可能少算股息。'
const NULL_START_COPY = '不知道從哪天算起，除權息沒有標。'
const AGGREGATE_FIXED_COPY = '累積損益沒有算進股息和配股。'

/**
 * Only owner portfolio `me` in a non-aggregate-only view may request `/api/ex-rights`.
 * @param {string | null | undefined} portfolioId
 * @param {string | null | undefined} viewMode
 */
export function canFetchExRights(portfolioId, viewMode = 'retail') {
  return (
    String(portfolioId || '').trim() === OWNER_PORTFOLIO_ID &&
    isViewModeEnabled('showHoldingsRows', viewMode)
  )
}

/** @param {unknown} value */
export function formatExRightsNumber(value) {
  const n = toNullableNumber(value)
  if (n == null) return ''
  return n.toFixed(4).replace(/\.?0+$/u, '')
}

const formatMd = (iso) => {
  const key = normalizeTradingDayKey(iso)
  if (!key) return ''
  const [, m, d] = key.split('-')
  return `${parseInt(m, 10)}/${parseInt(d, 10)}`
}

const shiftUtcDay = (iso, delta) => {
  const key = normalizeTradingDayKey(iso)
  if (!key) return ''
  const [y, m, d] = key.split('-')
  return new Date(Date.UTC(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10) + delta))
    .toISOString()
    .slice(0, 10)
}

const isWarrantHolding = (holding) =>
  !isEtfCode(holding?.code) &&
  (getInstrumentTypeKey(holding) === 'warrant' || isWarrantCode(holding?.code))

const heldBeforeExDate = (code, currentQty, exDate, tradesByCode) => {
  const trades = tradesByCode.get(code)
  if (!trades) return currentQty > 0
  let bought = 0
  let sold = 0
  for (const t of trades) {
    if (t.date < exDate) continue
    if (t.action === '買進') bought += t.qty
    else if (t.action === '賣出') sold += t.qty
  }
  return currentQty - bought + sold > 0
}

const formatRowBadge = (events) => {
  const hasStock = events.some((e) => e.kind === 'stock' || e.kind === 'both')
  const hasCash = events.some((e) => e.kind === 'cash' || e.kind === 'both')
  const hasUnknown = events.some(
    (e) => e.kind === 'unknown' || (e.kind === 'cash' && toNullableNumber(e.cashPerShare) == null)
  )
  if (hasUnknown || (hasCash && hasStock)) return '除權息'
  if (hasStock) return '配股'
  if (hasCash) {
    const sum = events.reduce((acc, e) => acc + (toNullableNumber(e.cashPerShare) ?? 0), 0)
    const label =
      events.length > 1
        ? `除息共 ${formatExRightsNumber(sum)} 元`
        : `除息 ${formatExRightsNumber(sum)} 元`
    return label
  }
  return ''
}

const formatDetailLine = (event) => {
  const md = formatMd(event.date)
  const cash = toNullableNumber(event.cashPerShare)
  const stock = toNullableNumber(event.stockPerThousand)
  if (event.kind === 'cash') {
    return cash != null
      ? `${md} 除息 ${formatExRightsNumber(cash)} 元，成本沒有扣這筆。`
      : `${md} 除息，金額不知道，成本沒有扣這筆。`
  }
  if (event.kind === 'stock' && stock != null) {
    return `${md} 配股，每千股配 ${formatExRightsNumber(stock)} 股，股數要自己加。`
  }
  if (event.kind === 'both' && cash != null && stock != null) {
    return `${md} 除權息，現金 ${formatExRightsNumber(cash)} 元、每千股配 ${formatExRightsNumber(stock)} 股，成本沒有扣，股數要自己加。`
  }
  return `${md} 除權息，內容不知道。`
}

const resolveFreshnessLines = (sources, displayKey, startDate) => {
  const lines = new Set()
  const requiredFrom = shiftUtcDay(startDate, 1)
  const markets = [sources?.twse, sources?.tpex]
  if (
    requiredFrom &&
    markets.some((src) => {
      const from = normalizeTradingDayKey(src?.from)
      return !from || from > requiredFrom
    })
  ) {
    lines.add(MISSING_COPY)
  }
  if (displayKey) {
    const prevDay = resolveLastTradingDayKey(shiftUtcDay(displayKey, -1))
    if (prevDay) {
      const throughs = markets.map((src) => src?.through)
      const stale = throughs
        .map((v) => normalizeTradingDayKey(v))
        .filter((v) => v && v < prevDay)
        .sort()
      if (stale.length > 0) lines.add(`除權息資料只到 ${formatMd(stale[0])}，之後有沒有不知道。`)
      else if (throughs.some((v) => !normalizeTradingDayKey(v))) lines.add(MISSING_COPY)
    }
  }
  return Array.from(lines)
}

/**
 * Pure single-source view model for every ex-rights label and sentence in Holdings and Dashboard.
 * @param {{ holdings?: any[], tradeLog?: any[] | null, exRightsState?: any, displayDate?: string | null, isAggregateOnly?: boolean }} input
 */
export function buildExRightsViewModel({
  holdings = [],
  tradeLog = [],
  exRightsState = null,
  displayDate = null,
  isAggregateOnly = false,
} = {}) {
  const empty = {
    rowBadgeByCode: /** @type {Map<string, string>} */ (new Map()),
    detailLinesByCode: /** @type {Map<string, string[]>} */ (new Map()),
    cumulativeLines: /** @type {string[]} */ ([]),
    todayLines: /** @type {string[]} */ ([]),
  }
  if (isAggregateOnly) {
    return { ...empty, cumulativeLines: [AGGREGATE_FIXED_COPY], todayLines: [] }
  }
  if (!exRightsState || exRightsState.status === 'idle' || exRightsState.status === 'loading') {
    return empty
  }
  if (
    exRightsState.status === 'missing' ||
    exRightsState.status === 'error' ||
    !exRightsState.data
  ) {
    return { ...empty, cumulativeLines: [MISSING_COPY], todayLines: [MISSING_COPY] }
  }
  const startDate = normalizeTradingDayKey(exRightsState.data.startDate)
  if (!startDate) {
    return { ...empty, cumulativeLines: [NULL_START_COPY], todayLines: [NULL_START_COPY] }
  }
  const displayKey = normalizeTradingDayKey(displayDate)
  const freshnessLines = resolveFreshnessLines(exRightsState.data.sources, displayKey, startDate)
  const holdingQtyByCode = new Map()
  for (const row of Array.isArray(holdings) ? holdings : []) {
    const code = String(row?.code || '').trim()
    const qty = parseFormattedNumber(row?.qty)
    if (!code || qty == null || qty <= 0 || isWarrantHolding(row)) continue
    holdingQtyByCode.set(code, (holdingQtyByCode.get(code) ?? 0) + qty)
  }
  const tradesByCode = new Map()
  const invalidTradeCodes = new Set()
  for (const entry of filterActiveTradeLog(tradeLog)) {
    const code = String(entry?.code || '').trim()
    const action = String(entry?.action || '').trim()
    if (!code || (action !== '買進' && action !== '賣出')) continue
    const date = normalizeTradingDayKey(String(entry?.date || '').replaceAll('/', '-'))
    const qty = parseFormattedNumber(entry?.qty)
    if (!date || qty == null || qty <= 0) {
      invalidTradeCodes.add(code)
      continue
    }
    if (!tradesByCode.has(code)) tradesByCode.set(code, [])
    tradesByCode.get(code).push({ date, action, qty })
  }
  const eventsByCode = new Map()
  const unreadableTradeCodes = new Set()
  const results = Array.isArray(exRightsState.data.results) ? exRightsState.data.results : []
  for (const ev of results) {
    const code = String(ev?.code || '').trim()
    const date = normalizeTradingDayKey(ev?.date)
    if (!code || !date || date <= startDate || ev.kind === 'rights-issue') continue
    if (displayKey && date > displayKey) continue
    const currentQty = holdingQtyByCode.get(code)
    if (currentQty == null) continue
    if (invalidTradeCodes.has(code)) {
      unreadableTradeCodes.add(code)
      continue
    }
    if (!heldBeforeExDate(code, currentQty, date, tradesByCode)) continue
    if (!eventsByCode.has(code)) eventsByCode.set(code, [])
    eventsByCode.get(code).push({ ...ev, code, date })
  }
  const rowBadgeByCode = new Map()
  const detailLinesByCode = new Map()
  const cashCodes = new Set()
  const stockCodes = new Set()
  const unknownCodes = new Set()
  const todayCodes = new Set()
  for (const [code, rawEvents] of eventsByCode.entries()) {
    const events = [...rawEvents].sort((a, b) => a.date.localeCompare(b.date))
    const badge = formatRowBadge(events)
    if (badge) rowBadgeByCode.set(code, badge)
    detailLinesByCode.set(code, events.map(formatDetailLine))
    for (const ev of events) {
      if (ev.kind === 'cash' || ev.kind === 'both') cashCodes.add(code)
      if (ev.kind === 'stock' || ev.kind === 'both') stockCodes.add(code)
      if (ev.kind === 'unknown') unknownCodes.add(code)
      if (displayKey && ev.date === displayKey) todayCodes.add(code)
    }
  }
  const parts = [
    cashCodes.size > 0 ? `累積損益沒有算進 ${cashCodes.size} 檔的股息` : '',
    stockCodes.size > 0 ? `${stockCodes.size} 檔配過股，股數要自己加` : '',
    unknownCodes.size > 0 ? `${unknownCodes.size} 檔除權息內容不知道` : '',
    unreadableTradeCodes.size > 0
      ? `${unreadableTradeCodes.size} 檔成交日期看不懂，除權息沒有標`
      : '',
  ].filter(Boolean)
  const cumulativeLines = [
    ...(parts.length > 0 ? [`${parts.join('；')}。`] : []),
    ...freshnessLines,
  ]
  const todayLines = [
    ...(todayCodes.size > 0
      ? [`${formatMd(displayKey)} 有 ${todayCodes.size} 檔除權息，這天的漲跌可能含除權息。`]
      : []),
    ...freshnessLines,
  ]
  return { rowBadgeByCode, detailLinesByCode, cumulativeLines, todayLines }
}
