// @ts-check

// HPI reader (PR-HPI-4): builds the §4 payload from the canonical head, the current series and the
// benchmark lane + verdict (decision §1.3, §2.3 v30/v31 G5, §4, §5, v32; `.tmp/hpi-4/discussion.md`
// H1–H9). Pure logic: every read comes in through an injected function so the handler owns the I/O.

import { isTradingDay } from '../../src/lib/market.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { calculateX1ZScore } from '../../src/lib/x1ZScore.js'
import { evaluateBenchmarkAdmission } from './benchmark-lane-verifier.js'
import {
  DEFAULT_BENCHMARK_CODE,
  DEFAULT_BENCHMARK_LABEL,
  PRICE_RETURN_LANE_SOURCE,
  normalizePriceReturnLane,
} from './benchmark-snapshots.js'

export const HPI_DISCLOSURES = Object.freeze([
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
])
export const DRAWDOWN_MIN_OBSERVATIONS = 7
export const VS_BENCHMARK_LINKS = 20
export const BENCHMARK_DISCOVERY_DAYS = 16
// same bound as the runner's calendar walk (api/_lib/hpi-runner/runner.js CALENDAR_BOUND_DAYS)
const CALENDAR_BOUND_DAYS = 45
const INDEX_SCALE = 12n

/** A reader-side inconsistency in stored data: mapped to `storage_unavailable`, never 500. */
export class ReaderDataError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ReaderDataError'
    this.code = 'hpi_reader_inconsistent'
  }
}

function addDays(date, days) {
  const cursor = new Date(`${date}T00:00:00Z`)
  cursor.setUTCDate(cursor.getUTCDate() + days)
  return cursor.toISOString().slice(0, 10)
}

function nextTradingDay(date, calendar) {
  for (let i = 1; i <= CALENDAR_BOUND_DAYS; i += 1) {
    const candidate = addDays(date, i)
    if (calendar(candidate)) return candidate
  }
  throw new ReaderDataError(`no trading day within ${CALENDAR_BOUND_DAYS} days after ${date}`)
}

/** Trading days in [start, end], inclusive — the same walk as the runner's `tradingDaysBetween`. */
export function tradingDaysBetween(start, end, calendar = isTradingDay) {
  const out = []
  if (!(start <= end)) return out
  let day = calendar(start) ? start : nextTradingDay(start, calendar)
  while (day <= end) {
    out.push(day)
    day = nextTradingDay(day, calendar)
  }
  return out
}

/** `"1.234567890123"` → 1234567890123n (scale 12); the record grammar already fixed the shape. */
function levelToScaled(level) {
  const [whole, fraction = ''] = String(level).split('.')
  if (fraction.length !== Number(INDEX_SCALE))
    throw new ReaderDataError(`indexLevel ${level} is not 12-decimal`)
  return BigInt(whole) * 10n ** INDEX_SCALE + BigInt(fraction)
}

function decimalToNumber(text) {
  const value = toNullableNumber(text)
  if (value === null) throw new ReaderDataError(`decimal ${text} is not finite`)
  return value
}

function roundTo(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** (a/b − 1) × 100 from two scaled levels, rounded to 8 decimals like the record's return grammar. */
function pctChange(numerator, denominator) {
  return roundTo((Number(numerator) / Number(denominator) - 1) * 100, 8)
}

/**
 * §1.3 maximum drawdown over the whole current series. `records` are the series' candidate payloads
 * in date order. Exact: ratios are compared by BigInt cross-multiplication; ties keep the earliest
 * peak and the earliest trough.
 */
export function computeDrawdown(records) {
  // a series is one seed plus linked days (buildPayloadFromHead enforces it), so 7 observations = 6 links
  const observationCount = records.length
  const unavailable = {
    status: 'unavailable',
    reason: 'insufficient_history',
    drawdownPct: null,
    currentDrawdownPct: null,
    peakLevel: null,
    troughLevel: null,
    peakDate: null,
    troughDate: null,
  }
  if (observationCount < DRAWDOWN_MIN_OBSERVATIONS) {
    return unavailable
  }

  const levels = records.map((record) => levelToScaled(record.indexLevel))
  let peakIndex = 0
  let best = { peak: 0, trough: 0 } // ratio 1 at (first, first)
  for (let v = 0; v < levels.length; v += 1) {
    if (levels[v] > levels[peakIndex]) peakIndex = v // strict: equal keeps the earliest peak
    // candidate ratio levels[v] / levels[peakIndex] vs best ratio levels[best.trough] / levels[best.peak]
    if (levels[v] * levels[best.peak] < levels[best.trough] * levels[peakIndex]) {
      best = { peak: peakIndex, trough: v } // strict: equal keeps the earliest pair
    }
  }
  const last = levels.length - 1
  return {
    status: 'ready',
    reason: null,
    drawdownPct: pctChange(levels[best.trough], levels[best.peak]),
    currentDrawdownPct: pctChange(levels[last], levels[peakIndex]),
    peakLevel: decimalToNumber(records[best.peak].indexLevel),
    troughLevel: decimalToNumber(records[best.trough].indexLevel),
    peakDate: records[best.peak].observationDate,
    troughDate: records[best.trough].observationDate,
  }
}

/** The latest run of consecutive links (each previousDate = the prior link's date), oldest first. */
export function latestConsecutiveLinks(records) {
  const links = records
    .filter((record) => record.linked)
    .map((record) => ({
      previousDate: record.previousDate,
      date: record.observationDate,
      returnPct: decimalToNumber(record.dailyReturnPct),
    }))
  const run = []
  for (let i = links.length - 1; i >= 0; i -= 1) {
    if (run.length > 0 && run[0].previousDate !== links[i].date) break
    run.unshift(links[i])
  }
  return run
}

/**
 * v32(2) key discovery for one HPI link (P_h, T): storage dates T+1 … T+16 in order. A read error
 * before the key is decided fails the segment (never skip to a later key). The first valid lane with
 * the exact pair wins; an earlier valid lane for the same T but another P is only a period
 * diagnostic candidate and does not stop the search.
 * @returns {Promise<{ kind:'exact'|'diagnostic', storageDate:string, benchmark:{payload:any,versionToken:string}, lane:any } | { kind:'missing' }>}
 */
export async function discoverBenchmarkKey({ link, readBenchmark }) {
  let diagnostic = null
  for (let offset = 1; offset <= BENCHMARK_DISCOVERY_DAYS; offset += 1) {
    const storageDate = addDays(link.date, offset)
    let read
    try {
      read = await readBenchmark(storageDate)
    } catch {
      return { kind: 'missing' }
    }
    if (!read) continue // confirmed miss
    const rawLane = read.payload?.priceReturn ?? null
    if (rawLane === null) continue
    const lane = normalizePriceReturnLane(rawLane)
    if (!lane || lane.date !== link.date) continue
    if (lane.previousDate === link.previousDate) {
      return { kind: 'exact', storageDate, benchmark: read, lane }
    }
    if (!diagnostic) diagnostic = { kind: 'diagnostic', storageDate, benchmark: read, lane }
  }
  return diagnostic ?? { kind: 'missing' }
}

/**
 * One segment's outcome (v32(2)): G5 first — not admitted or unreadable → benchmark_missing; an
 * admitted diagnostic key → period_mismatch; an admitted exact key → joined.
 */
export async function evaluateSegment({ link, readBenchmark, readVerdict, now }) {
  const found = await discoverBenchmarkKey({ link, readBenchmark })
  if (found.kind === 'missing') return { link, outcome: 'benchmark_missing' }
  let verdict
  try {
    verdict = await readVerdict(found.storageDate)
  } catch {
    return { link, outcome: 'benchmark_missing' }
  }
  const admission = evaluateBenchmarkAdmission({
    storageDate: found.storageDate,
    benchmark: found.benchmark,
    verdict,
    now: now(),
  })
  if (!admission.admitted) return { link, outcome: 'benchmark_missing' }
  if (found.kind === 'diagnostic') return { link, outcome: 'period_mismatch' }
  return {
    link,
    outcome: 'joined',
    storageDate: found.storageDate,
    benchmark: found.benchmark,
    verdict,
    lane: found.lane,
  }
}

const BENCHMARK_DESCRIPTOR = Object.freeze({
  code: DEFAULT_BENCHMARK_CODE,
  label: DEFAULT_BENCHMARK_LABEL,
  basis: 'price-return',
  source: PRICE_RETURN_LANE_SOURCE,
})

function vsBenchmarkUnavailable(reason) {
  return {
    status: 'unavailable',
    reason,
    benchmark: { ...BENCHMARK_DESCRIPTOR },
    zScore: null,
    interpretation: null,
    latestDate: null,
    previousDate: null,
    portfolioReturnPct: null,
    benchmarkReturnPct: null,
    diffPct: null,
    volatilityPct: null,
    sampleSize: null,
  }
}

/**
 * §1.3 vs benchmark with the v32 reason order and v36 `alignedDayCount` (PD-79). Walks backward
 * from the newest link so `alignedDayCount` and `vsBenchmark` share one scan; stops immediately on
 * the first `benchmark_missing`. `responseNow` is the single response instant used to re-check
 * every verdict's 48 h age just before the response is assembled.
 */
export async function evaluateVsBenchmark({
  records,
  readBenchmark,
  readVerdict,
  now,
  responseNow,
  logger,
}) {
  const run = latestConsecutiveLinks(records)
  const hasEnoughLinks = run.length >= VS_BENCHMARK_LINKS
  const links = hasEnoughLinks ? run.slice(-VS_BENCHMARK_LINKS) : run

  // newest first: count the unbroken streak of joined links for alignedDayCount (capped at 21 days);
  // benchmark_missing dominates every other outcome, so the first one stops the scan
  // (20 × 16 confirmed misses would otherwise push a healthy request past the handler deadline)
  const joinedNewestFirst = []
  let streakBroken = false
  let hasMissing = false
  let hasPeriodMismatch = false
  for (let i = links.length - 1; i >= 0; i -= 1) {
    const segment = await evaluateSegment({ link: links[i], readBenchmark, readVerdict, now })
    if (segment.outcome === 'joined') {
      if (!streakBroken) joinedNewestFirst.push(segment)
      continue
    }
    streakBroken = true
    if (segment.outcome === 'benchmark_missing') {
      hasMissing = true
      break
    }
    if (segment.outcome === 'period_mismatch') {
      hasPeriodMismatch = true
      if (!hasEnoughLinks) break
    }
  }

  // one response instant for all joined verdict ages (v32: re-check before the head re-read)
  let alignedLinks = 0
  if (joinedNewestFirst.length > 0) {
    const at = responseNow()
    for (const segment of joinedNewestFirst) {
      const again = evaluateBenchmarkAdmission({
        storageDate: segment.storageDate,
        benchmark: segment.benchmark,
        verdict: segment.verdict,
        now: at,
      })
      if (!again.admitted) {
        hasMissing = true
        break
      }
      alignedLinks += 1
    }
  }
  const alignedDayCount = alignedLinks === 0 ? 0 : alignedLinks + 1

  if (!hasEnoughLinks) {
    return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('insufficient_history') }
  }
  if (hasMissing) {
    return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('benchmark_missing') }
  }
  if (hasPeriodMismatch) {
    return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('period_mismatch') }
  }
  if (alignedDayCount < VS_BENCHMARK_LINKS + 1) {
    return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('benchmark_missing') }
  }

  const segments = joinedNewestFirst.slice().reverse()
  const portfolioDailyReturns = segments.map(({ link }) => ({ ...link }))
  const benchmarkDailyReturns = segments.map(({ lane }) => ({
    date: lane.date,
    previousDate: lane.previousDate,
    returnPct: lane.returnPct,
  }))
  for (let i = 0; i < VS_BENCHMARK_LINKS; i += 1) {
    const p = portfolioDailyReturns[i]
    const b = benchmarkDailyReturns[i]
    if (p.date !== b.date || p.previousDate !== b.previousDate) {
      logger?.error?.('[holdings-price-index] joined segment endpoints differ', { p, b })
      return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('benchmark_missing') }
    }
  }
  const z = calculateX1ZScore({
    portfolioDailyReturns,
    benchmarkDailyReturns,
    trailingWindow: VS_BENCHMARK_LINKS,
  })
  if (z.sampleSize !== VS_BENCHMARK_LINKS || z.reason !== null) {
    logger?.error?.('[holdings-price-index] z-score did not use all 20 joined links', {
      sampleSize: z.sampleSize,
      reason: z.reason,
    })
    return { alignedDayCount, vsBenchmark: vsBenchmarkUnavailable('benchmark_missing') }
  }
  const latest = segments[segments.length - 1]
  return {
    alignedDayCount,
    vsBenchmark: {
      status: 'ready',
      reason: null,
      benchmark: { ...BENCHMARK_DESCRIPTOR },
      zScore: z.zScore,
      interpretation: z.interpretation,
      latestDate: latest.link.date,
      previousDate: latest.link.previousDate,
      portfolioReturnPct: z.latestPortfolioReturnPct,
      benchmarkReturnPct: z.latestBenchmarkReturnPct,
      diffPct: z.latestDiffPct,
      volatilityPct: z.volatilityPct,
      sampleSize: z.sampleSize,
    },
  }
}

export async function computeVsBenchmark(args) {
  return (await evaluateVsBenchmark(args)).vsBenchmark
}

const EMPTY_COVERAGE = Object.freeze({
  observationDate: null,
  heldCount: null,
  eligibleCount: null,
  pricedCount: null,
  excludedCount: null,
  excludedWarrantCount: null,
  excluded: [],
})

const DRAWDOWN_UNAVAILABLE = Object.freeze({
  status: 'unavailable',
  reason: null,
  drawdownPct: null,
  currentDrawdownPct: null,
  peakLevel: null,
  troughLevel: null,
  peakDate: null,
  troughDate: null,
})

/** §4 payload for any top-level unavailable state: every layer null, keys kept. */
export function buildUnavailablePayload({ portfolioId, reason, asOf = null }) {
  return {
    schemaVersion: 1,
    portfolioId,
    status: 'unavailable',
    reason,
    asOf,
    basis: 'price-return',
    index: null,
    drawdown: { ...DRAWDOWN_UNAVAILABLE },
    vsBenchmark: vsBenchmarkUnavailable(null),
    coverage: { ...EMPTY_COVERAGE, excluded: [] },
    disclosures: [...HPI_DISCLOSURES],
  }
}

function assertSeriesRecord(read, { head, date }) {
  const record = read?.payload
  if (!record) throw new ReaderDataError(`series observation ${date} is missing`)
  if (record.kind !== 'candidate')
    throw new ReaderDataError(`series observation ${date} is not a candidate`)
  const p = record.payload
  if (p.seriesId !== head.seriesId || p.observationDate !== date) {
    throw new ReaderDataError(`series observation ${date} belongs to another series or date`)
  }
  return p
}

async function mapBounded(items, limit, fn) {
  const out = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next
      next += 1
      out[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/**
 * One pass: head → latest record → whole series → readings. The handler runs it inside the
 * linearisation loop (re-read the head; same token or redo).
 */
export async function buildPayloadFromHead({
  portfolioId,
  head,
  readObservation,
  readBenchmark,
  readVerdict,
  now,
  responseNow,
  calendar = isTradingDay,
  concurrency = 8,
  logger,
}) {
  if (!head) return buildUnavailablePayload({ portfolioId, reason: 'head_missing' })
  const asOf = head.latestObservationDate
  if (head.stalePending)
    return buildUnavailablePayload({ portfolioId, reason: 'stale_pending', asOf })

  const latestRead = await readObservation(head.planHash, head.latestObservationDate)
  const latest = latestRead?.payload
  if (!latest) throw new ReaderDataError('the head points at a missing record')
  if (latest.recordHash !== head.latestRecordHash)
    throw new ReaderDataError('latest record hash differs from the head')
  if (latest.kind !== head.latestRecordKind)
    throw new ReaderDataError('latest record kind differs from the head')
  if (latest.kind === 'rejected') {
    return buildUnavailablePayload({ portfolioId, reason: latest.payload.reason, asOf })
  }
  if (
    latest.payload.seriesId !== head.seriesId ||
    latest.payload.observationDate !== head.latestObservationDate
  ) {
    throw new ReaderDataError('latest candidate does not match the head series/date')
  }

  const days = tradingDaysBetween(head.seriesStartDate, head.latestObservationDate, calendar)
  if (days.at(-1) !== head.latestObservationDate)
    throw new ReaderDataError('series days do not end at the head')
  const records = await mapBounded(days, concurrency, async (date) =>
    date === head.latestObservationDate
      ? latest.payload
      : assertSeriesRecord(await readObservation(head.planHash, date), { head, date })
  )
  // one seed, then every day linked to the day before it; anything else is a broken series
  records.forEach((record, i) => {
    const expected =
      i === 0 ? { linked: false, previousDate: null } : { linked: true, previousDate: days[i - 1] }
    if (record.linked !== expected.linked || record.previousDate !== expected.previousDate) {
      throw new ReaderDataError(
        `series observation ${days[i]} does not link to ${expected.previousDate}`
      )
    }
  })

  const drawdown = computeDrawdown(records)
  const { alignedDayCount, vsBenchmark } = await evaluateVsBenchmark({
    records,
    readBenchmark,
    readVerdict,
    now,
    responseNow,
    logger,
  })
  const p = latest.payload
  return {
    schemaVersion: 1,
    portfolioId,
    status: 'ready',
    reason: null,
    asOf,
    basis: 'price-return',
    index: {
      seriesId: p.seriesId,
      observationDate: p.observationDate,
      previousDate: p.previousDate,
      level: decimalToNumber(p.indexLevel),
      dailyReturnPct: p.dailyReturnPct === null ? null : decimalToNumber(p.dailyReturnPct),
      observationCount: records.length,
      linkedReturnCount: records.filter((record) => record.linked).length,
      previousSeriesCount: head.previousSeriesCount,
      alignedDayCount,
    },
    drawdown,
    vsBenchmark,
    coverage: {
      observationDate: p.observationDate,
      heldCount: p.coverage.heldCount,
      eligibleCount: p.coverage.eligibleCount,
      pricedCount: p.coverage.pricedCount,
      excludedCount: p.coverage.excludedCount,
      // §1.1 {excludedWarrantCount}: counted here from the record so no consumer counts it (v32)
      excludedWarrantCount: p.coverage.excluded.filter((row) => row.instrumentType === 'warrant')
        .length,
      excluded: p.coverage.excluded.map((row) => ({ ...row })),
    },
    disclosures: [...HPI_DISCLOSURES],
  }
}
