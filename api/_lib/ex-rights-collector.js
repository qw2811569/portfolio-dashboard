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
import { parseFormattedNumber } from '../../src/lib/numericUtils.js'

const FETCH_TIMEOUT_MS = 20000
const DEFAULT_DETAIL_DELAY_MS = 3000
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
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
  const cash = cashVal != null && cashVal > 0 ? cashVal : null
  const stock = stockVal != null && stockVal > 0 ? stockVal : null
  if (cash != null && stock != null)
    return { kind: 'both', cashPerShare: cash, stockPerThousand: stock }
  if (stock != null) return { kind: 'stock', cashPerShare: null, stockPerThousand: stock }
  if (cash != null) return { kind: 'cash', cashPerShare: cash, stockPerThousand: null }
  if ((rightsVal != null && rightsVal > 0) || (rightsPer1k != null && rightsPer1k > 0)) {
    return { kind: 'rights-issue', cashPerShare: null, stockPerThousand: null }
  }
  if (rawKind === '息' || rawKind === '除息') {
    return { kind: 'cash', cashPerShare: null, stockPerThousand: null }
  }
  return { kind: 'unknown', cashPerShare: null, stockPerThousand: null }
}

/** @param {any} parsed @param {{ heldCodes?: Set<string>, fetchDetail?: Function, detailDelayMs?: number, sleep?: Function }} [options] */
export async function parseTwseExRightsRows(
  parsed,
  {
    heldCodes = new Set(),
    fetchDetail = (url) => fetchJsonText(url, fetch, FETCH_TIMEOUT_MS),
    detailDelayMs = DEFAULT_DETAIL_DELAY_MS,
    sleep = defaultSleep,
  } = {}
) {
  if (!parsed || parsed.status !== 'ok') return []
  const { fields, rows } = parsed
  const out = []
  let fetched = 0
  for (const row of rows) {
    const code = cell(row, fields, '股票代號')
    const date = parseRwdDate(cell(row, fields, '資料日期'))
    if (!code || !date) continue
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
    const detailUrl =
      rawKind.includes('權') && heldCodes.has(code)
        ? buildTwseDetailUrl('TWT49U', cell(row, fields, '詳細資料'))
        : null
    if (!detailUrl) {
      out.push(unknownRow('twse', code, date))
      continue
    }
    if (fetched > 0 && detailDelayMs > 0) await sleep(detailDelayMs)
    fetched += 1
    const detail = await fetchDetail(detailUrl)
    const map = detail?.ok ? parseTwseDetail(detail.payload) : null
    if (!map) {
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
      }),
    })
  }
  return out
}

/** @param {any} parsed */
export function parseTpexExRightsRows(parsed) {
  if (!parsed || parsed.status !== 'ok') return []
  const { fields, rows } = parsed
  return rows.flatMap((row) => {
    const code = cell(row, fields, '代號')
    const date = parseTpexDate(cell(row, fields, '除權息日期'))
    if (!code || !date) return []
    return [
      {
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
      },
    ]
  })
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
  rows,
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
  for (const row of rows) {
    const key = rowKey(row)
    if (!shouldKeepPrevious(mergedByKey.get(key), row)) mergedByKey.set(key, row)
  }
  const nextDay = prevThrough ? shiftCalendarDay(prevThrough, 1) : ''
  const from = prevFrom && nextDay && startDate <= nextDay ? minIso(prevFrom, startDate) : startDate
  return {
    source: { from, through: maxIso(prevThrough, endDate), fetchedAt, ok: true, why: null },
    count: rows.length,
  }
}

/**
 * Initialize missing `startDateByPortfolio` entries once and collect held stock codes.
 * Shared by `collectExRights` and `scripts/collect-ex-rights.mjs` so fresh-machine runs resolve `--from`.
 */
export async function resolvePortfolioStartDates({
  prev = null,
  portfolioIds = Object.keys(MORNING_NOTE_PORTFOLIOS),
  heldCodes = null,
  loadPortfolioHoldings = null,
  resolveStartDate = resolveHoldingsLastChangedDate,
} = {}) {
  const startDateByPortfolio = {
    ...(prev?.startDateByPortfolio && typeof prev.startDateByPortfolio === 'object'
      ? prev.startDateByPortfolio
      : {}),
  }
  const mergedHeldCodes = new Set(
    (heldCodes ? Array.from(heldCodes) : []).map((c) => String(c || '').trim()).filter(Boolean)
  )
  for (const id of portfolioIds) {
    const hasStartDate = isoOrNull(startDateByPortfolio[id]) !== null
    if (hasStartDate && heldCodes) continue
    const meta = MORNING_NOTE_PORTFOLIOS[id]
    const loaded = loadPortfolioHoldings
      ? {
          holdings: (await loadPortfolioHoldings(id)) || [],
          lastChangedDate: null,
          defaulted: false,
        }
      : meta
        ? { ...(await loadHoldingsForPortfolio(meta).catch(() => null)), defaulted: true }
        : { holdings: [], lastChangedDate: null, defaulted: false }
    const holdings = Array.isArray(loaded?.holdings) ? loaded.holdings : []
    for (const row of holdings) {
      const code = String(row?.code || '').trim()
      if (code) mergedHeldCodes.add(code)
    }
    if (!hasStartDate) {
      const pre = loaded?.defaulted ? isoOrNull(loaded.lastChangedDate) : null
      startDateByPortfolio[id] =
        pre ??
        isoOrNull(
          (await resolveStartDate(meta?.snapshotKey || id, holdings).catch(() => null))?.date
        )
    }
  }
  return { startDateByPortfolio, heldCodes: mergedHeldCodes }
}

export async function collectExRights({
  startDate,
  endDate,
  heldCodes = null,
  portfolioIds = Object.keys(MORNING_NOTE_PORTFOLIOS),
  dryRun = false,
  detailDelayMs = DEFAULT_DETAIL_DELAY_MS,
  now = new Date(),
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
    portfolioIds,
    heldCodes,
    loadPortfolioHoldings,
    resolveStartDate,
  })
  const fetchedAt = now.toISOString()
  const [twseParsed, tpexParsed] = await Promise.all([
    fetchTwseSummary('TWT49U', { startDate, endDate }, fetchImpl, FETCH_TIMEOUT_MS),
    fetchTpexBulletin('exDailyQ', { startDate, endDate, fetchImpl, timeoutMs: FETCH_TIMEOUT_MS }),
  ])
  const mergedByKey = new Map()
  for (const row of Array.isArray(prev?.results) ? prev.results : []) {
    if (row && row.market && row.code && row.date) mergedByKey.set(rowKey(row), row)
  }
  const twseRows =
    twseParsed.status === 'ok'
      ? await parseTwseExRightsRows(twseParsed, {
          heldCodes: mergedHeldCodes,
          fetchDetail: (url) => fetchJsonText(url, fetchImpl, FETCH_TIMEOUT_MS),
          detailDelayMs,
          sleep,
        })
      : []
  const twse = mergeMarket(
    twseParsed,
    twseRows,
    prev?.sources?.twse,
    startDate,
    endDate,
    fetchedAt,
    mergedByKey,
    'twse_failed'
  )
  const tpex = mergeMarket(
    tpexParsed,
    tpexParsed.status === 'ok' ? parseTpexExRightsRows(tpexParsed) : [],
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
  const wrote = !dryRun && (twse.source.ok || tpex.source.ok || prev != null)
  if (wrote) await writeSnapshot(snapshot)
  return {
    snapshot,
    wrote,
    counts: { twse: twse.count, tpex: tpex.count },
    sources: snapshot.sources,
  }
}
