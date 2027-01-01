// @ts-check

/**
 * W1 cron focus phase: compute `focusSeriesByPortfolio` AFTER the core holdings
 * snapshot is written. Runs under the three-way-signed D1 contract (R31):
 *
 *   - PRIMARY portfolio first (guaranteed unless it itself exhausts the budget),
 *     remaining portfolios best-effort in order.
 *   - HARD budget guard: once `deadlineMs` passes, remaining portfolios get
 *     `null` + `provenance.reason:'budget_exhausted'` — the focus phase can
 *     never starve the job.
 *   - Per-run series cache de-dupes price/chips fetches for codes shared across
 *     portfolios (Codex R38 follow-up #1).
 *   - Output validated by `assertFocusSeriesPayload`; an invalid payload becomes
 *     `null` + reason, never a half-formed section (R26 Missed-1).
 *
 * W1 chips source = institutional_daily cumulative (張): daily cadence over the
 * same trailing window the core phase already fetched (the deduped T86 cache
 * makes it nearly free), labeled honestly 法人累計買賣超（日）. A TDCC weekly pct
 * series needs its own reviewed aggregation semantics (rows are per-level) and
 * lands separately — never spliced (R26 B5).
 */

import { fetchInstitutionalFromOfficialSourceResult } from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { assessFocusCards } from './focus-builder.js'
import { fetchChipPriceSeries, assertFocusSeriesPayload } from './focus-series.js'
import { institutionalRowNetShares } from '../../../src/lib/institutionalUnits.js'
import { isCertifiedFocusEmptyScan } from '../../../src/lib/chipsFocusCoverage.js'

/** Stable identity for "which codes produced this focus set" (scope compat checks). */
export function hashCodes(codes) {
  return (Array.isArray(codes) ? [...codes] : [])
    .map((c) => String(c).trim())
    .filter(Boolean)
    .sort()
    .join('|')
}

/**
 * Daily institutional net (股→張) cumulated into an ascending {date,value} series.
 *
 * Completeness (#1109 residual 1, unified via `institutionalRowNetShares`):
 * delegates per-row net shares to the canonical helper — official `total` is
 * used when present, otherwise foreign, investment and dealer must all be known
 * (null / '' / '--' are unknown, never 0). An incomplete day's net is
 * unknowable, so cumulating THROUGH it would make every later point wrong; the
 * series therefore restarts after the newest incomplete day (every point is
 * then an exact cumulative from that origin). The dropped dates come back as
 * `incompleteDates` so the caller can refuse to treat the holding as a clean
 * full-window scan.
 *
 * @param {Array<Record<string, any>>} rows
 * @returns {{ series: Array<{date: string, value: number}>, incompleteDates: string[] }}
 */
export function buildInstitutionalCumulativeSeries(rows) {
  /** @type {Map<string, number | null>} */
  const daily = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const date = row && (row.date || row.Date)
    if (!date) continue
    const key = String(date)
    const netShares = institutionalRowNetShares(row)
    const net = netShares == null ? null : netShares / 1000 // 股 → 張
    const prev = daily.has(key) ? daily.get(key) : 0
    daily.set(key, prev == null || net == null ? null : prev + net)
  }
  const dates = [...daily.keys()].sort()
  const incompleteDates = dates.filter((date) => daily.get(date) == null)
  const lastIncomplete = incompleteDates.length ? incompleteDates[incompleteDates.length - 1] : null
  const series = []
  let cum = 0
  for (const date of dates) {
    if (lastIncomplete != null && date <= lastIncomplete) continue
    cum += /** @type {number} */ (daily.get(date))
    series.push({ date, value: cum })
  }
  return { series, incompleteDates }
}

/**
 * Compute focusSeriesByPortfolio for a set of portfolios.
 *
 * @param {{
 *   portfolios: Array<{ portfolioId: string, stocks: Array<{ code: string, name?: string }> }>,
 *   primaryPortfolioId?: string,
 *   snapshotDate: string,
 *   startDate: string,
 *   generatedAt: string,
 *   deadlineMs?: number,
 *   deps?: {
 *     fetchPriceSeries?: typeof fetchChipPriceSeries,
 *     fetchInstRows?: (code: string, opts: any) => Promise<any>,
 *     now?: () => number,
 *     logger?: { info?: Function, warn?: Function },
 *   },
 * }} input
 * @returns {Promise<Record<string, object|null>>}
 */
export async function computeFocusSeriesByPortfolio(input) {
  const deps = input.deps || {}
  const logger = deps.logger || console
  const now = deps.now || Date.now
  const fetchPrice = deps.fetchPriceSeries || fetchChipPriceSeries
  const fetchInst =
    deps.fetchInstRows || ((code, opts) => fetchInstitutionalFromOfficialSourceResult(code, opts))
  const deadlineMs = input.deadlineMs ?? Infinity
  const primaryId = input.primaryPortfolioId ?? 'me'

  // Primary first, then the rest in given order (R31: primary guaranteed).
  const ordered = [...(input.portfolios || [])].sort((a, b) => {
    if (a.portfolioId === primaryId) return -1
    if (b.portfolioId === primaryId) return 1
    return 0
  })

  /** Per-run cache: code → {priceSeries, chipsSeries} (dedupe across portfolios). */
  const seriesCache = new Map()
  const range = { startDate: input.startDate, endDate: input.snapshotDate }

  async function loadSeries(stock) {
    const code = String(stock.code)
    if (seriesCache.has(code)) return seriesCache.get(code)
    const [priceResult, instResult] = await Promise.all([
      Promise.resolve(fetchPrice(code, range)).catch(() => ({
        rows: [],
        error: 'fetch_failed',
      })),
      Promise.resolve(fetchInst(code, range)).then(
        (r) => ({ value: r, error: null }),
        () => ({ value: null, error: 'fetch_failed' })
      ),
    ])
    // W0 contract: { rows, error } — error null even for genuinely-empty rows.
    const priceSeries = Array.isArray(priceResult?.rows)
      ? priceResult.rows
      : Array.isArray(priceResult)
        ? priceResult // legacy array shape (injected test doubles)
        : []
    const priceError = priceResult?.error ?? null
    const instRows = Array.isArray(instResult.value?.data)
      ? instResult.value.data
      : Array.isArray(instResult.value)
        ? instResult.value
        : []
    // Codex R44 B1: the institutional adapter RESOLVES on official failure with
    // a fallback SourceResult ({ data: [], provenance: { freshness:'fallback',
    // fallbackReason } }) — a resolved fallback is still「couldn't fetch」, not
    // 「clean empty」. Without this, a T86/TPEx outage + healthy price renders
    // the false claim「沒有價與籌碼明顯背離」.
    const instFallback =
      instResult.value?.provenance?.freshness === 'fallback' ||
      Boolean(instResult.value?.provenance?.fallbackReason)
    const instError = instResult.error || (instFallback ? 'source_fallback' : null)
    const chips = buildInstitutionalCumulativeSeries(instRows)
    // #1109 residual 1: a holding with an unknown-actor day was NOT scanned over
    // the full window — it must not count as usable, so an empty card list can't
    // claim「沒有背離」for it. Its post-gap tail may still produce an honest card.
    const chipsError = chips.incompleteDates.length ? 'chips_incomplete' : null
    const entry = {
      code,
      name: stock.name,
      priceSeries,
      chipsSeries: chips.series,
      chipsSource: /** @type {'institutional_daily'} */ ('institutional_daily'),
      // HONESTY: carry fetch errors so the portfolio payload can distinguish
      // 「scanned, no divergence」from「couldn't fetch the data」(Qwen R39).
      seriesError: priceError || instError || chipsError || null,
      asOf: {
        price: priceSeries.length ? priceSeries[priceSeries.length - 1].date : null,
        chips: null, // filled below from the cumulative series
      },
    }
    if (entry.chipsSeries.length) {
      entry.asOf.chips = entry.chipsSeries[entry.chipsSeries.length - 1].date
    }
    seriesCache.set(code, entry)
    return entry
  }

  /** @type {Record<string, object|null>} */
  const result = {}
  for (const portfolio of ordered) {
    const pid = portfolio.portfolioId
    if (now() > deadlineMs) {
      result[pid] = null
      logger.warn?.(`[focus-cron] ${pid}: budget_exhausted, focus skipped`)
      continue
    }
    try {
      const stocks = (portfolio.stocks || []).filter((s) => s && s.code)
      const withSeries = []
      let budgetExhausted = false
      for (const stock of stocks) {
        if (now() > deadlineMs) {
          budgetExhausted = true // Codex R44 B3: a partial scan is NOT a full verdict
          break
        }
        withSeries.push(await loadSeries(stock))
      }
      const assessed = assessFocusCards(withSeries, { topN: 3 })
      const cards = assessed.cards
      // HONESTY (Qwen R39 + Codex R44 B1): a holding only counts as SCANNED when
      // both sides actually arrived (no fetch error, non-empty price AND chips).
      // If nothing was scannable, or the deadline cut the scan short with no
      // cards to show, this portfolio's focus is UNAVAILABLE — null → the UI
      // shows the labeled fallback, never the (false)「沒有背離標的」empty state.
      const usable = withSeries.filter(
        (s) => !s.seriesError && s.priceSeries.length > 0 && s.chipsSeries.length > 0
      )
      // #1109 FIX2: usable only means data arrived; judged means the divergence model
      // actually scored the full window (not sparse / unalignable / flat).
      const judged = usable.filter((s) => assessed.judged.has(s))
      const seriesErrors = withSeries.filter((s) => s.seriesError).length
      if (cards.length === 0 && usable.length === 0) {
        logger.warn?.(`[focus-cron] ${pid}: nothing scannable — focus unavailable`)
        result[pid] = null
        continue
      }
      // #1109 FIX1 (Codex R1 F1): an empty card list over a MIXED portfolio — some
      // holdings scanned, others fetch-failed / chips_incomplete — is not「沒有背離」for
      // the unscanned ones. Publish null so the API walks back / shows unavailable.
      // Cards that did qualify are still a real answer and are kept.
      if (cards.length === 0 && seriesErrors > 0) {
        logger.warn?.(
          `[focus-cron] ${pid}: ${seriesErrors} holding(s) unscannable, no cards — unavailable`
        )
        result[pid] = null
        continue
      }
      // Codex R44 B3: deadline tripped mid-portfolio and produced no cards —
      // an incomplete scan must not masquerade as a true「no divergence」.
      if (cards.length === 0 && budgetExhausted) {
        logger.warn?.(`[focus-cron] ${pid}: budget exhausted mid-scan with no cards — unavailable`)
        result[pid] = null
        continue
      }
      const payload = {
        version: 1,
        generatedAt: input.generatedAt,
        scope: {
          type: 'portfolio',
          portfolioId: pid,
          codesHash: hashCodes(stocks.map((s) => s.code)),
          codeCount: stocks.length,
          // Codex R44 B2: the FULL pre-denylist universe this scan covers. The
          // endpoint only serves `cards:[]` as a true「no divergence」when every
          // requested code (incl. warrants/ETF the cron filters out) is covered
          // — a stale/narrower scan degrades to null → labeled fallback.
          universeCodes: Array.isArray(portfolio.universeCodes)
            ? portfolio.universeCodes.map((c) => String(c))
            : stocks.map((s) => String(s.code)),
        },
        cards,
        provenance: {
          source: 'live',
          asOf: input.snapshotDate,
          coverage: {
            mode: withSeries.length === stocks.length && !budgetExhausted ? 'full' : 'sampled',
            scanned: withSeries.length,
            usable: usable.length,
            judged: judged.length,
            of: stocks.length,
            seriesErrors,
            reason: cards.length === 0 ? 'no_qualified_candidates' : null,
          },
        },
      }
      // #1109 FIX2 (Codex R2 R2-F1-EMPTY): the guards above only see fetch errors and
      // the deadline. A holding whose series came back empty or too sparse WITHOUT an
      // error is still unjudged — an empty answer is published only when every
      // holding was judged (the same rule every reader applies to persisted copies).
      if (cards.length === 0 && !isCertifiedFocusEmptyScan(payload)) {
        logger.warn?.(
          `[focus-cron] ${pid}: ${judged.length}/${stocks.length} holding(s) judged, no cards — unavailable`
        )
        result[pid] = null
        continue
      }
      assertFocusSeriesPayload(payload)
      result[pid] = payload
    } catch (error) {
      logger.warn?.(`[focus-cron] ${pid}: focus failed —`, error?.message || error)
      result[pid] = null
    }
  }
  return result
}
