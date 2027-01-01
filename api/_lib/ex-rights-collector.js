// @ts-check
import {
  buildTwseDetailUrl,
  fetchJsonText,
  fetchTwseSummary,
  parseTwseDetail,
} from './quantity-action-certificates.js'
import { fetchTpexBulletin, parseTpexDate } from './adapters/tpex-corporate-actions.js'
import { readExRightsSnapshot, writeExRightsSnapshot } from './ex-rights-store.js'
import {
  loadHoldingsForPortfolio,
  resolveHoldingsLastChangedDate,
  shiftCalendarDay,
} from './fixed-market-note-data.js'
import { MORNING_NOTE_PORTFOLIOS } from './morning-note.js'
import { parseRwdDate } from '../../scripts/lib/official-corporate-actions.mjs'
import { OWNER_PORTFOLIO_ID } from '../../src/constants.js'
import { parseFormattedNumber } from '../../src/lib/numericUtils.js'

const OWNER_META = MORNING_NOTE_PORTFOLIOS[OWNER_PORTFOLIO_ID]

const FETCH_TIMEOUT_MS = 20000
const LONG_SUMMARY_TIMEOUT_MS = 90000
const DEFAULT_DETAIL_DELAY_MS = 3000
const DEFAULT_DETAIL_BUDGET_MS = 120000
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const STOCK_CODE_RE = /^[0-9][0-9A-Z]{3,6}$/u
const UNIT_DECIMAL_RE = /^\+?[0-9][0-9,]*(\.[0-9]+)?$/u
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function cell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? String(row[index] ?? '').trim() : ''
}

const isoOrNull = (raw) => (ISO_DATE_RE.test(String(raw || '')) ? String(raw) : null)
const unknownRow = (market, code, date) => ({
  market,
  code,
  date,
  kind: 'unknown',
  cashPerShare: null,
  stockPerThousand: null,
})

/**
 * Parse a decimal value with optional trailing unit (`股`, `元/股`, `元／股`). Returns `null` when unreadable.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseUnitDecimal(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/\s*(?:股|元\/股|元／股)$/u, '')
  return UNIT_DECIMAL_RE.test(text) ? parseFormattedNumber(text) : null
}

function classifyRow({ cashVal, stockVal, rightsVal, rightsPer1k, rawKind = '' }) {
  const expectsCash = rawKind.includes('息')
  const expectsRights = rawKind.includes('權')
  if (expectsCash && expectsRights && (cashVal == null || stockVal == null)) {
    return { kind: 'unknown', cashPerShare: null, stockPerThousand: null }
  }
  if (expectsRights && stockVal == null) {
    return { kind: 'unknown', cashPerShare: null, stockPerThousand: null }
  }
  const hasRights = (rightsVal != null && rightsVal > 0) || (rightsPer1k != null && rightsPer1k > 0)
  if (expectsRights && stockVal === 0 && !hasRights && (rightsVal == null || rightsPer1k == null)) {
    return { kind: 'unknown', cashPerShare: null, stockPerThousand: null }
  }
  const cash = cashVal != null && cashVal > 0 ? cashVal : null
  const stock = stockVal != null && stockVal > 0 ? stockVal : null
  if (cash != null && stock != null)
    return { kind: 'both', cashPerShare: cash, stockPerThousand: stock }
  if (stock != null) return { kind: 'stock', cashPerShare: null, stockPerThousand: stock }
  if (cash != null) return { kind: 'cash', cashPerShare: cash, stockPerThousand: null }
  if (hasRights) {
    return { kind: 'rights-issue', cashPerShare: null, stockPerThousand: null }
  }
  if (rawKind === '息' || rawKind === '除息') {
    return { kind: 'cash', cashPerShare: null, stockPerThousand: null }
  }
  return { kind: 'unknown', cashPerShare: null, stockPerThousand: null }
}

const detailMatchesRow = (detailUrl, code, date) => {
  try {
    const params = new URL(detailUrl).searchParams
    return params.get('STK_NO') === code && params.get('T1') === date.replaceAll('-', '')
  } catch {
    return false
  }
}

function isValidSummaryRow(code, date, startDate, endDate) {
  if (!STOCK_CODE_RE.test(code) || !ISO_DATE_RE.test(String(date || ''))) return false
  const [y, m, d] = date.split('-').map((p) => parseInt(p, 10))
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false
  return (!startDate || date >= startDate) && (!endDate || date <= endDate)
}

/** @param {any} parsed @param {{ heldCodes?: Set<string>, startDate?: string | null, endDate?: string | null, fetchDetail?: Function, detailDelayMs?: number, detailBudgetMs?: number, nowMs?: () => number, sleep?: Function }} [options] */
export async function parseTwseExRightsRows(
  parsed,
  {
    heldCodes = new Set(),
    startDate = null,
    endDate = null,
    fetchDetail = (url, timeoutMs = FETCH_TIMEOUT_MS) => fetchJsonText(url, fetch, timeoutMs),
    detailDelayMs = DEFAULT_DETAIL_DELAY_MS,
    detailBudgetMs = DEFAULT_DETAIL_BUDGET_MS,
    nowMs = () => Date.now(),
    sleep = defaultSleep,
  } = {}
) {
  if (!parsed || parsed.status !== 'ok') {
    return { rows: [], malformedCount: 0, detailFailedCount: 0, timedOut: false }
  }
  const { fields, rows } = parsed
  const out = []
  let malformedCount = 0
  let detailFailedCount = 0
  let timedOut = false
  let fetched = 0
  const startedAtMs = nowMs()
  for (const row of rows) {
    const code = cell(row, fields, '股票代號')
    const date = parseRwdDate(cell(row, fields, '資料日期'))
    if (!isValidSummaryRow(code, date, startDate, endDate)) {
      malformedCount += 1
      continue
    }
    const rawKind = cell(row, fields, '權/息')
    if (rawKind === '息') {
      const cashVal = parseUnitDecimal(cell(row, fields, '權值+息值'))
      out.push({
        market: 'twse',
        code,
        date,
        kind: 'cash',
        cashPerShare: cashVal != null && cashVal > 0 ? cashVal : null,
        stockPerThousand: null,
      })
      continue
    }
    const rawDetailUrl =
      rawKind.includes('權') && heldCodes.has(code)
        ? buildTwseDetailUrl('TWT49U', cell(row, fields, '詳細資料'))
        : null
    const detailUrl =
      rawDetailUrl && detailMatchesRow(rawDetailUrl, code, date) ? rawDetailUrl : null
    if (!detailUrl) {
      out.push(unknownRow('twse', code, date))
      continue
    }
    const elapsed = nowMs() - startedAtMs
    if (elapsed >= detailBudgetMs || (fetched > 0 && elapsed + detailDelayMs >= detailBudgetMs)) {
      timedOut = true
      out.push(unknownRow('twse', code, date))
      continue
    }
    if (fetched > 0 && detailDelayMs > 0) await sleep(detailDelayMs)
    const remainingMs = detailBudgetMs - (nowMs() - startedAtMs)
    if (remainingMs <= 0) {
      timedOut = true
      out.push(unknownRow('twse', code, date))
      continue
    }
    fetched += 1
    let detail = null
    try {
      detail = await fetchDetail(detailUrl, Math.min(FETCH_TIMEOUT_MS, remainingMs))
    } catch {
      detail = null
    }
    if (nowMs() - startedAtMs >= detailBudgetMs) timedOut = true
    const map = detail?.ok ? parseTwseDetail(detail.payload) : null
    if (!map || (map.has('股票代號') && map.get('股票代號') !== code)) {
      detailFailedCount += 1
      out.push(unknownRow('twse', code, date))
      continue
    }
    out.push({
      market: 'twse',
      code,
      date,
      ...classifyRow({
        cashVal: parseUnitDecimal(map.get('(每股配發現金股利)除息')),
        stockVal: parseUnitDecimal(map.get('A. 按普通股股東持股比例每千股無償配股')),
        rightsVal: parseUnitDecimal(map.get('C. (有償) 現金增資')),
        rightsPer1k: parseUnitDecimal(map.get('按股東持股比例每千股認購')),
        rawKind,
      }),
    })
  }
  return { rows: out, malformedCount, detailFailedCount, timedOut }
}

/** @param {any} parsed @param {{ startDate?: string | null, endDate?: string | null }} [options] */
export function parseTpexExRightsRows(parsed, { startDate = null, endDate = null } = {}) {
  if (!parsed || parsed.status !== 'ok') return { rows: [], malformedCount: 0 }
  const { fields, rows } = parsed
  const out = []
  let malformedCount = 0
  for (const row of rows) {
    const code = cell(row, fields, '代號')
    const date = parseTpexDate(cell(row, fields, '除權息日期'))
    if (!isValidSummaryRow(code, date, startDate, endDate)) {
      malformedCount += 1
      continue
    }
    out.push({
      market: 'tpex',
      code,
      date,
      ...classifyRow({
        cashVal: parseUnitDecimal(cell(row, fields, '現金股利')),
        stockVal: parseUnitDecimal(cell(row, fields, '每仟股無償配股')),
        rightsVal: parseUnitDecimal(cell(row, fields, '現金增資股數')),
        rightsPer1k: parseUnitDecimal(cell(row, fields, '按持股比例仟股認購')),
        rawKind: cell(row, fields, '權/息'),
      }),
    })
  }
  return { rows: out, malformedCount }
}

const maxIso = (prev, next) => {
  const a = isoOrNull(prev)
  const b = isoOrNull(next)
  return !a ? b : !b || a >= b ? a : b
}
const minIso = (prev, next) => {
  const a = isoOrNull(prev)
  const b = isoOrNull(next)
  return !a ? b : !b || a <= b ? a : b
}
const rowKey = (row) => `${row.market}:${row.code}:${row.date}`

const shouldKeepPrevious = (prev, next) =>
  Boolean(
    prev &&
    ((next.kind === 'unknown' && prev.kind !== 'unknown') ||
      (next.kind === 'cash' && next.cashPerShare == null && prev.cashPerShare != null))
  )

function mergeMarket(
  parsed,
  parsedResult,
  prevSource,
  startDate,
  endDate,
  fetchedAt,
  mergedByKey,
  fallbackWhy
) {
  const prevFrom = isoOrNull(prevSource?.from)
  const prevThrough = isoOrNull(prevSource?.through)
  if (parsed.status !== 'ok') {
    return {
      source: {
        from: prevFrom,
        through: prevThrough,
        fetchedAt,
        ok: false,
        why: String(parsed.why || parsed.status || fallbackWhy),
      },
      count: 0,
    }
  }
  const rows = parsedResult.rows
  for (const row of rows) {
    const key = rowKey(row)
    if (!shouldKeepPrevious(mergedByKey.get(key), row)) mergedByKey.set(key, row)
  }
  if (parsedResult.malformedCount > 0 || parsedResult.detailFailedCount > 0 || parsedResult.timedOut) {
    const reasons = [
      parsedResult.malformedCount > 0
        ? `malformed_summary_rows:${parsedResult.malformedCount}`
        : '',
      parsedResult.detailFailedCount > 0
        ? `detail_fetch_failed:${parsedResult.detailFailedCount}`
        : '',
      parsedResult.timedOut ? 'detail_budget_exceeded' : '',
    ].filter(Boolean)
    return {
      source: {
        from: prevFrom,
        through: prevThrough,
        fetchedAt,
        ok: false,
        why: reasons.join(';'),
      },
      count: rows.length,
    }
  }
  const connects =
    prevFrom &&
    prevThrough &&
    endDate >= shiftCalendarDay(prevFrom, -1) &&
    startDate <= shiftCalendarDay(prevThrough, 1)
  const from =
    !prevFrom || !prevThrough ? startDate : connects ? minIso(prevFrom, startDate) : prevFrom
  const through =
    !prevFrom || !prevThrough ? endDate : connects ? maxIso(prevThrough, endDate) : prevThrough
  return {
    source: { from, through, fetchedAt, ok: true, why: null },
    count: rows.length,
  }
}

async function readOwnerHoldings(loadPortfolioHoldings) {
  try {
    const raw = loadPortfolioHoldings
      ? await loadPortfolioHoldings(OWNER_PORTFOLIO_ID)
      : await loadHoldingsForPortfolio(OWNER_META)
    if (Array.isArray(raw)) {
      return { ok: true, holdings: raw, lastChangedDate: null }
    }
    if (raw && typeof raw === 'object' && raw.status === 'ok' && Array.isArray(raw.holdings)) {
      return { ok: true, holdings: raw.holdings, lastChangedDate: isoOrNull(raw.lastChangedDate) }
    }
    return { ok: false, holdings: [], lastChangedDate: null }
  } catch {
    return { ok: false, holdings: [], lastChangedDate: null }
  }
}

/**
 * Initialize `startDateByPortfolio.me` once (retrying while null) and collect `me`'s held stock codes.
 * Shared by `collectExRights` and `scripts/collect-ex-rights.mjs` so fresh-machine runs resolve `--from`.
 */
export async function resolvePortfolioStartDates({
  prev = null,
  heldCodes = null,
  loadPortfolioHoldings = null,
  resolveStartDate = resolveHoldingsLastChangedDate,
} = {}) {
  const prevStartDate = isoOrNull(prev?.startDateByPortfolio?.[OWNER_PORTFOLIO_ID])
  const startDateByPortfolio = { [OWNER_PORTFOLIO_ID]: prevStartDate }
  const mergedHeldCodes = new Set(
    (heldCodes ? Array.from(heldCodes) : []).map((c) => String(c || '').trim()).filter(Boolean)
  )
  if (prevStartDate !== null && heldCodes) {
    return { startDateByPortfolio, heldCodes: mergedHeldCodes }
  }
  const loaded = await readOwnerHoldings(loadPortfolioHoldings)
  for (const row of loaded.holdings) {
    const code = String(row?.code || '').trim()
    if (code) mergedHeldCodes.add(code)
  }
  if (prevStartDate === null && loaded.ok) {
    startDateByPortfolio[OWNER_PORTFOLIO_ID] =
      loaded.lastChangedDate ??
      isoOrNull(
        (await resolveStartDate(OWNER_META.snapshotKey, loaded.holdings).catch(() => null))?.date
      )
  }
  return { startDateByPortfolio, heldCodes: mergedHeldCodes }
}

export async function collectExRights({
  startDate,
  endDate,
  heldCodes = null,
  dryRun = false,
  detailDelayMs = DEFAULT_DETAIL_DELAY_MS,
  detailBudgetMs = DEFAULT_DETAIL_BUDGET_MS,
  now = new Date(),
  nowMs = () => Date.now(),
  fetchImpl = fetch,
  sleep = defaultSleep,
  readSnapshot = () => readExRightsSnapshot(),
  writeSnapshot = (payload) => writeExRightsSnapshot(payload),
  loadPortfolioHoldings = null,
  resolveStartDate = resolveHoldingsLastChangedDate,
} = {}) {
  if (!isoOrNull(startDate) || !isoOrNull(endDate)) {
    throw new Error(
      `[ex-rights-collector] invalid window ${JSON.stringify({ startDate, endDate })}`
    )
  }
  const prev = await readSnapshot()
  const { startDateByPortfolio, heldCodes: mergedHeldCodes } = await resolvePortfolioStartDates({
    prev,
    heldCodes,
    loadPortfolioHoldings,
    resolveStartDate,
  })
  const fetchedAt = now.toISOString()
  const summaryTimeoutMs =
    endDate > shiftCalendarDay(startDate, 31) ? LONG_SUMMARY_TIMEOUT_MS : FETCH_TIMEOUT_MS
  const [twseParsed, tpexParsed] = await Promise.all([
    fetchTwseSummary('TWT49U', { startDate, endDate }, fetchImpl, summaryTimeoutMs),
    fetchTpexBulletin('exDailyQ', { startDate, endDate, fetchImpl, timeoutMs: summaryTimeoutMs }),
  ])
  const mergedByKey = new Map()
  for (const row of Array.isArray(prev?.results) ? prev.results : []) {
    if (row && row.market && row.code && row.date) mergedByKey.set(rowKey(row), row)
  }
  const twseResult =
    twseParsed.status === 'ok'
      ? await parseTwseExRightsRows(twseParsed, {
          heldCodes: mergedHeldCodes,
          startDate,
          endDate,
          fetchDetail: (url, timeoutMs) => fetchJsonText(url, fetchImpl, timeoutMs),
          detailDelayMs,
          detailBudgetMs,
          nowMs,
          sleep,
        })
      : { rows: [], malformedCount: 0, detailFailedCount: 0, timedOut: false }
  const twse = mergeMarket(
    twseParsed,
    twseResult,
    prev?.sources?.twse,
    startDate,
    endDate,
    fetchedAt,
    mergedByKey,
    'twse_failed'
  )
  const tpexResult =
    tpexParsed.status === 'ok'
      ? parseTpexExRightsRows(tpexParsed, { startDate, endDate })
      : { rows: [], malformedCount: 0 }
  const tpex = mergeMarket(
    tpexParsed,
    tpexResult,
    prev?.sources?.tpex,
    startDate,
    endDate,
    fetchedAt,
    mergedByKey,
    'tpex_failed'
  )
  const results = Array.from(mergedByKey.values()).sort(
    (a, b) =>
      String(a.date).localeCompare(String(b.date)) ||
      String(a.market).localeCompare(String(b.market)) ||
      String(a.code).localeCompare(String(b.code))
  )
  const snapshot = {
    results,
    sources: { twse: twse.source, tpex: tpex.source },
    startDateByPortfolio,
  }
  const wrote =
    !dryRun &&
    (twse.source.ok || tpex.source.ok || prev != null || twse.count > 0 || tpex.count > 0)
  if (wrote) await writeSnapshot(snapshot)
  return {
    snapshot,
    wrote,
    counts: { twse: twse.count, tpex: tpex.count },
    sources: snapshot.sources,
  }
}
