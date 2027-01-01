// @ts-check
/**
 * podcast-official-close.mjs
 *
 * Official latest-close source for the 報酬對帳表, per the host's 計算口徑
 * (2026-06-05): the headline 6/X close must come from TWSE official 盤後 (listed)
 * or TPEx OpenAPI (OTC), with FinMind used only for the historical 開盤 (start)
 * and as a cross-check. This module provides `buildOfficialCloseFetcher` which
 * the cron injects as `fetchOfficialClose`; computeReturnRow then uses the
 * official close as the headline and records `official_minus_finmind` (the
 * cross-check, should be 0).
 *
 * Reuses the existing governed TWSE adapter (api/_lib/twse-market-data.js,
 * STOCK_DAY_ALL — all listed stocks' official daily OHLC) and adds a minimal
 * TPEx OpenAPI fetch (same pattern as api/twse-announcement.js).
 *
 * Best-effort: any official-fetch failure leaves the close to FinMind (the
 * pre-existing behaviour) — the run never breaks on an official-source outage.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: explicit null guards before Number().
 */
import { fetchAllStockDailyPrices } from '../../api/_lib/twse-market-data.js'
import { rocYmdToIso } from '../../src/lib/rocDate.js'

export const TPEX_DAILY_CLOSE_URL =
  'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes'

/** @param {unknown} v */
function numOrNull(v) {
  if (v == null || !['string', 'number'].includes(typeof v) || (typeof v === 'string' && !v.trim())) return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * ROC date (e.g. `1150605`) → ISO `2026-06-05`. Returns '' if not a 7-digit ROC
 * string. (TWSE/TPEx OpenAPI both use ROC `Date`.)
 * @param {unknown} roc
 */
export function rocToIso(roc) {
  const s = String(roc ?? '').trim()
  const m = /^(\d{3})(\d{2})(\d{2})$/.exec(s)
  if (!m) return ''
  return rocYmdToIso(Number(m[1]), m[2], m[3]) ?? ''
}

/**
 * Fetch TPEx OTC mainboard daily close for the latest trading day, keyed by
 * code → close, restricted to rows whose date matches `podcastDate`.
 * @param {string} podcastDate YYYY-MM-DD
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<Map<string, number>>}
 */
export async function fetchTpexDailyClose(podcastDate, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch
  const timeoutMs = opts.timeoutMs || 15000
  const ctrl = new AbortController()
  const to = setTimeout(() => ctrl.abort(), timeoutMs)
  /** @type {Map<string, number>} */
  const map = new Map()
  try {
    const res = await fetchImpl(TPEX_DAILY_CLOSE_URL, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`TPEx HTTP ${res.status}`)
    const rows = await res.json()
    if (!Array.isArray(rows)) throw new Error('TPEx invalid-table-shape')
    for (const r of rows) {
      const code = String(r?.SecuritiesCompanyCode ?? r?.Code ?? '').trim()
      if (!code || !rocToIso(r?.Date) || !Object.hasOwn(r, 'Close')) throw new Error('TPEx invalid-row')
      if (podcastDate && rocToIso(r?.Date) !== podcastDate) continue
      const close = numOrNull(r?.Close)
      if (close == null && ![null, undefined, '', '—', '--', '---'].includes(r?.Close)) {
        throw new Error('TPEx invalid-close')
      }
      if (close != null && !map.has(code)) map.set(code, close)
    }
    return map
  } finally {
    clearTimeout(to)
  }
}

/**
 * Source failures retain their original cause internally; the bounded single-line
 * reason is carried through reconciliation into its Markdown/CSV outputs.
 * @param {unknown} error
 * @param {number} [maxChars]
 */
export function officialCloseFailureReason(error, maxChars = 500) {
  const e = /** @type {{code?:unknown,reason?:unknown,message?:unknown}} */ (error)
  const reason = [e?.code || e?.reason, error instanceof Error ? error.message : typeof error === 'string' ? error : 'fetch-failed']
    .filter(Boolean).join(': ')
  return reason.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxChars) || 'fetch-failed'
}

/**
 * One fetcher owns one date. Successful tables are cached per source; failed or
 * empty tables share only the current in-flight load and retry on the next call.
 * Empty tables cannot prove absence (the current TWSE producer can swallow shape
 * failures into []). Both covered tables missing a usable close resolve null;
 * unresolved coverage rejects, so reconciliation can distinguish unknown.
 * @param {string} podcastDate YYYY-MM-DD
 * @param {{ fetchTwse?: typeof fetchAllStockDailyPrices, fetchTpex?: typeof fetchTpexDailyClose }} [deps]
 * @returns {(code: string) => Promise<{ close: number, source: string } | null>}
 */
export function buildOfficialCloseFetcher(podcastDate, deps = {}) {
  const fetchTwse = deps.fetchTwse || fetchAllStockDailyPrices
  const fetchTpex = deps.fetchTpex || fetchTpexDailyClose
  /** @typedef {{map: Map<string, number>, reason: string|null, cause?: unknown}} Table */
  /** @type {Map<string, number> | null} */
  let twseCache = null
  /** @type {Map<string, number> | null} */
  let tpexCache = null
  /** @type {Promise<{twse: Table, tpex: Table}> | null} */
  let loadPromise = null

  async function loadTwse() {
    if (twseCache) return { map: twseCache, reason: null }
    const rows = await fetchTwse(podcastDate)
    if (!Array.isArray(rows)) throw new Error('invalid-table-shape')
    if (!rows.length) throw new Error('empty-table-or-no-date-coverage')
    const map = new Map()
    for (const r of rows) {
      const code = typeof r?.code === 'string' ? r.code.trim() : ''
      const close = numOrNull(r?.closingPrice)
      if (!code || !Object.hasOwn(r, 'closingPrice') || (podcastDate && r?.date !== podcastDate)) throw new Error('invalid-row-or-date')
      if (r?.closingPrice != null && close == null) throw new Error('invalid-close')
      if (close != null && !map.has(code)) map.set(code, close)
    }
    twseCache = map
    return { map, reason: null }
  }

  async function loadTpex() {
    if (tpexCache) return { map: tpexCache, reason: null }
    const map = await fetchTpex(podcastDate)
    if (!(map instanceof Map)) throw new Error('invalid-table-shape')
    if (!map.size) throw new Error('empty-table-or-no-date-coverage')
    for (const [code, close] of map) {
      if (typeof code !== 'string' || !code.trim() || typeof close !== 'number' || !Number.isFinite(close) || close < 0) {
        throw new Error('invalid-row')
      }
    }
    tpexCache = map
    return { map, reason: null }
  }

  function ensureLoaded() {
    if (loadPromise) return loadPromise
    loadPromise = (async () => {
      const results = await Promise.allSettled([loadTwse(), loadTpex()])
      const table = (/** @type {PromiseSettledResult<Table>} */ result) =>
        result.status === 'fulfilled' ? result.value : {
          map: new Map(), reason: officialCloseFailureReason(result.reason, 200), cause: result.reason,
        }
      return { twse: table(results[0]), tpex: table(results[1]) }
    })()
    // Clear only after this batch settles. Concurrent callers observe the same
    // batch; a sequential caller can retry failures without reloading successes.
    const current = loadPromise
    void current.finally(() => { if (loadPromise === current) loadPromise = null })
    return current
  }

  return async function fetchOfficialClose(code) {
    const { twse, tpex } = await ensureLoaded()
    const key = String(code).trim()
    const t = twse.map.get(key)
    if (t != null) return { close: t, source: 'TWSE 盤後 (STOCK_DAY_ALL)' }
    const o = tpex.map.get(key)
    if (o != null) return { close: o, source: 'TPEx OpenAPI' }
    const failures = [
      ...(twse.reason ? [{ source: 'TWSE', reason: twse.reason, cause: twse.cause }] : []),
      ...(tpex.reason ? [{ source: 'TPEx', reason: tpex.reason, cause: tpex.cause }] : []),
    ]
    if (failures.length) {
      const error = new Error(failures.map((f) => `${f.source}: ${f.reason}`).join('; '))
      error.name = 'OfficialCloseUnavailableError'
      throw Object.assign(error, { code: 'official-close-unknown', failures })
    }
    return null
  }
}
