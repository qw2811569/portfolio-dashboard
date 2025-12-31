// @ts-check
import { percentile } from './valuationEngine.js'
import { toNullableNumber } from './numericUtils.js'

/**
 * PR-A contract. Adapters must prove coverage and source qualification; fetchedAt
 * never substitutes for announcedAt. All prices retain full precision here.
 * @typedef {'PE' | 'PB' | 'PS'} Ruler
 * @typedef {'ok' | 'incomplete' | 'conflict' | 'not-applicable' | 'not-modeled'} Status
 * @typedef {{status: Status, reason: string | null}} Section
 * @typedef {object} Provenance
 * @property {string | null} source
 * @property {string | null} asOf
 * @property {string | null} period
 * @property {string | null} announcedAt
 * @property {boolean} verified
 * @property {boolean} [derived]
 * @property {number} [roundingDigits]
 * @typedef {Provenance & {value: number | string | null}} Datum
 * @typedef {Datum & {latestAnnouncedPeriod: string}} FinancialDatum
 * latestAnnouncedPeriod is the adapter's assertion of the latest period publicly
 * announced by resolvedAsOf. PR-B must retain its announcement/source receipt;
 * recency bounds and equality here cannot prove that no newer report exists.
 * @typedef {FinancialDatum & {months: string[]}} MonthlyDatum
 * @typedef {Datum & {quarter: string}} Quarter
 * @typedef {object} Identity
 * @property {string} market
 * @property {string} code
 * @property {'stock' | 'etf' | 'fund' | 'warrant' | 'unknown'} kind
 * @property {Datum} industryCode Official industry code, never inferred from name.
 * @property {Datum} listingDate Official ISO listing date.
 * @typedef {object} History
 * @property {Array<Datum & {date: string, anomaly?: boolean}>} rows
 * @property {Provenance} provenance
 * @property {boolean} coverageComplete No unknown missing responses in the window.
 * @typedef {object} Fundamentals
 * @property {FinancialDatum & {quarters: Quarter[], basis: 'actual-ttm'}} [eps]
 * @property {FinancialDatum} [bookValue]
 * @property {{price: Datum, pbr: FinancialDatum, priceBasis: string, pbrPriceBasis: string}} [bookValueDerivation]
 * @property {MonthlyDatum & {unitsMatched: boolean, currency: string, priceBasis: string, sharesBasis: string}} [revenuePerShare]
 * @typedef {object} ForwardModel
 * @property {string} modelId
 * @property {string} version
 * @property {Datum & {quarters: string[], basis: 'forecast-4q'}} eps
 * @property {Datum} pe
 * @property {boolean} qualified
 * @property {boolean} stressQualified
 * @typedef {object} ValuationRulersInput
 * @property {string} requestedAsOf
 * @property {string} resolvedAsOf Outer snapshot authority; no clock lookup.
 * @property {Identity} identity
 * @property {Datum} officialPe
 * @property {MonthlyDatum} [revenueGrowth] TTM / prior TTM - 1, not monthly YoY. months identifies the current TTM; PR-B also proves prior TTM coverage.
 * @property {Fundamentals} fundamentals
 * @property {Partial<Record<Ruler, History>>} histories
 * @property {Datum} [currentPrice]
 * @property {{registry: Provenance & {version: string, hash: string}, complete: boolean, rows: Array<{market: string, code: string, ruler: Ruler, multiple: Datum}>}} [peers]
 * @property {ForwardModel} [forward]
 * @typedef {Section & {ruler: Ruler | null}} Selection
 * @typedef {Section & {value: number | null, provenance: Provenance | null, roundingRange: [number, number] | null}} FundamentalResult
 * @typedef {Section & {sampleSize: number, startDate: string | null, endDate: string | null, dates: string[], excluded: {invalid: number, future: number, anomaly: number, duplicate: number}, multiples: [number, number, number] | null, values: [number, number, number] | null, fundamental: FundamentalResult, provenance: Provenance | null}} Stations
 * @typedef {Section & {value: number | null, multiple: number | null, validCount: number | null, members: string[], provenance: Provenance | null, inputs: Datum[]}} PeerResult
 * members are canonical security codes, never market-prefixed composite keys.
 * @typedef {Section & {value: number | null, model: ForwardModel | null}} ForwardResult
 * @typedef {Section & {value: number | null}} StressResult
 * @typedef {Section & {label: string | null}} Position
 * @typedef {object} ValuationRulersResult
 * @property {1} schemaVersion
 * @property {'standard-v1'} basis
 * @property {'last-240-valid'} windowPolicy
 * @property {string} requestedAsOf
 * @property {string} resolvedAsOf
 * @property {string | null} latestValidMultipleDate
 * @property {Selection} selection
 * @property {Stations} stations
 * @property {PeerResult} peer
 * @property {ForwardResult} forward
 * @property {StressResult} stress
 * @property {Position} position
 * @property {ValuationRulersInput} inputs
 */

/** Strict numeric parsing: official strings are allowed, coercible objects aren't.
 * @param {unknown} value
 * @returns {number | null}
 */
function numeric(value) {
  if (typeof value === 'string') {
    const text = value.trim()
    if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null
    return toNullableNumber(text.replaceAll(',', ''))
  }
  return toNullableNumber(value)
}
/** Unreadable strings differ from official missing/nonpositive multiples.
 * @param {unknown} value
 */
function malformed(value) {
  return typeof value === 'string' && !['', '-'].includes(value.trim()) && numeric(value) == null
}
/** Validated calendar components stay finite or propagate NaN, never missing-as-zero.
 * @param {string} text @returns {number}
 */
function calendarNumber(text) {
  return numeric(text) ?? NaN
}
/** @param {unknown} value */
function positive(value) {
  const n = numeric(value)
  return n != null && n > 0 ? n : null
}
/** Calendar validation without consulting the clock. @param {unknown} value */
function dateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(calendarNumber)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] ? value : null
}
/** @param {string | null | undefined} value */
function announcementDate(value) {
  if (typeof value !== 'string') return null
  // Dates or ISO timestamps with a timezone; no fetchedAt fallback.
  if (dateKey(value)) return value
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value))
    return null
  const prefix = value.match(/^(\d{4}-\d{2}-\d{2})/)
  if (!dateKey(prefix?.[1])) return null
  // Parse the supplied instant only; never use a clock or slice a UTC day.
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant)
  return ['year', 'month', 'day'].map((key) => parts.find((p) => p.type === key)?.value).join('-')
}
/** Unknown publication time stays unknown for dated non-report data. Actual
 * financial observations require a proven announcement cutoff separately.
 * @param {Provenance | undefined} datum @param {string} asOf
 * @param {boolean} [requireAnnouncement=false]
 */
function known(datum, asOf, requireAnnouncement = false) {
  if (
    !datum?.verified ||
    !datum.source ||
    !dateKey(datum.asOf) ||
    /** @type {string} */ (datum.asOf) > asOf
  )
    return false
  if (datum.announcedAt == null) return !requireAnnouncement
  const announced = announcementDate(datum.announcedAt)
  return announced != null && announced <= asOf
}
/** @param {string[]} quarters */
function consecutiveQuarters(quarters) {
  if (quarters.length !== 4 || !quarters.every((q) => /^\d{4}Q[1-4]$/.test(q))) return false
  const indices = quarters.map(
    (q) => calendarNumber(q.slice(0, 4)) * 4 + calendarNumber(q.slice(-1))
  )
  return indices.every((v, i) => i === 0 || v === indices[i - 1] + 1)
}
/** @param {string | null} quarter @param {string} asOf */
function closedQuarter(quarter, asOf) {
  const match = quarter?.match(/^(\d{4})Q([1-4])$/)
  return Boolean(
    match &&
    `${match[1]}-${['03-31', '06-30', '09-30', '12-31'][calendarNumber(match[2]) - 1]}` <= asOf
  )
}
/** Broad recency floor, not proof of the latest report. @param {FinancialDatum | undefined} datum @param {string} asOf */
function recentQuarter(datum, asOf) {
  if (!datum) return false
  const match = datum.period?.match(/^(\d{4})Q([1-4])$/)
  const current =
    calendarNumber(asOf.slice(0, 4)) * 4 + Math.ceil(calendarNumber(asOf.slice(5, 7)) / 3)
  return Boolean(
    match &&
    datum.latestAnnouncedPeriod === datum.period &&
    closedQuarter(datum.period, asOf) &&
    calendarNumber(match[1]) * 4 + calendarNumber(match[2]) >= current - 2
  )
}
/** Twelve consecutive completed months, ending no more than two months back.
 * @param {MonthlyDatum | undefined} datum @param {string} asOf
 */
function recentMonths(datum, asOf) {
  const months = datum?.months
  if (
    !months ||
    months.length !== 12 ||
    datum.period !== months.at(-1) ||
    datum.latestAnnouncedPeriod !== datum.period
  )
    return false
  const current = calendarNumber(asOf.slice(0, 4)) * 12 + calendarNumber(asOf.slice(5, 7))
  return months.every((month, i) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return false
    const index = calendarNumber(month.slice(0, 4)) * 12 + calendarNumber(month.slice(5))
    const prev =
      i > 0
        ? calendarNumber(months[i - 1].slice(0, 4)) * 12 + calendarNumber(months[i - 1].slice(5))
        : index - 1
    return index === prev + 1 && index < current && (i !== 11 || index >= current - 2)
  })
}
/** One identity boundary for evaluated security and every peer. Taiwan security
 * codes retain identity across board transfers; market is only an attribute.
 * Market aliases
 * mirror instrumentTypes.js: TWSE/TSE/listed/上市; TPEx/OTC/TWO/上櫃.
 * Strings only, trim ECMAScript whitespace (including U+3000), ASCII code case.
 * Preserve leading zeros; reject interior whitespace, punctuation, fullwidth
 * code characters and numeric codes. No NFKC, numeric coercion or market guess.
 * @param {unknown} market @param {unknown} code
 * @returns {{key: string, market: 'TWSE' | 'TPEx'} | null}
 */
export function canonicalSecurityId(market, code) {
  if (typeof market !== 'string' || typeof code !== 'string') return null
  const marketText = market.trim()
  if (!/^[A-Za-z]+$/.test(marketText) && !['上市', '上櫃'].includes(marketText)) return null
  const name = market.trim().toUpperCase()
  const canonicalMarket = ['TWSE', 'TSE', 'LISTED', '上市'].includes(name)
    ? 'TWSE'
    : ['TPEX', 'OTC', 'TWO', '上櫃'].includes(name)
      ? 'TPEx'
      : null
  const text = code.trim()
  // Validate ASCII before uppercasing: Unicode case folding can create ASCII.
  if (canonicalMarket == null || !/^[0-9A-Za-z]+$/.test(text)) return null
  const canonicalCode = text.toUpperCase()
  return { key: canonicalCode, market: canonicalMarket }
}
/** @param {ValuationRulersInput} input @returns {Selection} */
function selectRuler(input) {
  const { identity, officialPe, resolvedAsOf, fundamentals } = input
  if (identity.kind === 'unknown')
    return { status: 'incomplete', reason: 'applicability-unknown', ruler: null }
  if (identity.kind !== 'stock')
    return { status: 'not-applicable', reason: 'instrument-not-applicable', ruler: null }
  const industry = numeric(identity.industryCode.value)
  if (
    !known(identity.industryCode, resolvedAsOf) ||
    industry == null ||
    !Number.isInteger(industry) ||
    industry <= 0
  ) {
    return { status: 'incomplete', reason: 'classification-unknown', ruler: null }
  }
  // The financial branch does not depend on earnings or revenue growth.
  if (industry === 17) return { status: 'ok', reason: null, ruler: 'PB' }
  const eps = resolveFundamental('PE', fundamentals, resolvedAsOf)
  const epsValue = numeric(fundamentals.eps?.value)
  const pe = numeric(officialPe.value)
  if (eps.status === 'conflict')
    return { status: 'conflict', reason: 'source-conflict', ruler: null }
  if (
    !known(officialPe, resolvedAsOf) ||
    officialPe.asOf !== resolvedAsOf ||
    (officialPe.value !== '-' && (pe == null || pe < 0))
  ) {
    return { status: 'incomplete', reason: 'official-pe-unavailable', ruler: null }
  }
  if (
    eps.reason === 'fundamental-nonpositive' &&
    epsValue != null &&
    epsValue <= 0 &&
    pe != null &&
    pe > 0
  ) {
    return { status: 'conflict', reason: 'source-conflict', ruler: null }
  }
  if (
    (eps.reason === 'fundamental-nonpositive' && epsValue != null && epsValue <= 0) ||
    officialPe.value === '-' ||
    pe === 0 ||
    (pe != null && pe > 60)
  ) {
    const growth = numeric(input.revenueGrowth?.value)
    if (
      !known(input.revenueGrowth, resolvedAsOf, true) ||
      !recentMonths(input.revenueGrowth, resolvedAsOf) ||
      growth == null
    ) {
      return { status: 'incomplete', reason: 'revenue-growth-unavailable', ruler: null }
    }
    return { status: 'ok', reason: null, ruler: growth > 0.2 ? 'PS' : 'PB' }
  }
  if (eps.status !== 'ok') {
    return {
      status: eps.status,
      reason: eps.reason === 'source-conflict' ? 'source-conflict' : 'eps-unavailable',
      ruler: null,
    }
  }
  return { status: 'ok', reason: null, ruler: 'PE' }
}

/** @param {Ruler | null} ruler @param {Fundamentals} fundamentals @param {string} asOf @returns {FundamentalResult} */
function resolveFundamental(ruler, fundamentals, asOf) {
  /** @type {FundamentalResult} */
  const empty = {
    status: 'incomplete',
    reason: 'fundamental-unavailable',
    value: null,
    provenance: null,
    roundingRange: null,
  }
  if (!ruler) return empty
  const datum =
    ruler === 'PE'
      ? fundamentals.eps
      : ruler === 'PB'
        ? fundamentals.bookValue
        : fundamentals.revenuePerShare
  if (ruler === 'PE') {
    const eps = fundamentals.eps
    if (
      !eps ||
      eps.basis !== 'actual-ttm' ||
      !consecutiveQuarters(eps.quarters.map((q) => q.quarter)) ||
      eps.period !== eps.quarters.at(-1)?.quarter ||
      !recentQuarter(eps, asOf) ||
      !eps.quarters.every(
        (q) =>
          known(q, asOf, true) &&
          q.period === q.quarter &&
          closedQuarter(q.quarter, asOf) &&
          numeric(q.value) != null
      )
    )
      return empty
    const sum = eps.quarters.reduce(
      (total, q) => total + /** @type {number} */ (numeric(q.value)),
      0
    )
    if (numeric(eps.value) == null) return empty
    if (
      !Number.isFinite(sum) ||
      Math.abs(sum - /** @type {number} */ (numeric(eps.value))) > 1e-9
    ) {
      return { ...empty, status: 'conflict', reason: 'source-conflict' }
    }
  }
  if (ruler === 'PS') {
    const revenue = fundamentals.revenuePerShare
    if (
      !revenue ||
      !revenue.unitsMatched ||
      !revenue.currency ||
      !revenue.priceBasis ||
      revenue.priceBasis !== revenue.sharesBasis ||
      !recentMonths(revenue, asOf)
    )
      return empty
  }
  if (
    ruler === 'PB' &&
    (!datum ||
      datum.value == null ||
      (typeof datum.value === 'string' && ['', '-'].includes(datum.value.trim())))
  ) {
    const derivation = fundamentals.bookValueDerivation
    if (!derivation) return empty
    const { price, pbr } = derivation
    const p = positive(price.value),
      multiple = positive(pbr.value)
    if (
      !known(price, asOf) ||
      !known(pbr, asOf) ||
      price.asOf !== asOf ||
      pbr.asOf !== asOf ||
      !derivation.priceBasis ||
      derivation.priceBasis !== derivation.pbrPriceBasis ||
      p == null ||
      multiple == null ||
      pbr.roundingDigits !== 2 ||
      !pbr.period ||
      !recentQuarter(pbr, asOf)
    )
      return empty
    const value = p / multiple
    const roundingRange = /** @type {[number, number]} */ ([
      p / (multiple + 0.005),
      p / (multiple - 0.005),
    ])
    if (!Number.isFinite(value) || !roundingRange.every((v) => Number.isFinite(v) && v > 0))
      return empty
    return {
      status: 'ok',
      reason: null,
      value,
      provenance: { ...pbr, derived: true, roundingDigits: 2 },
      roundingRange,
    }
  }
  if (
    !known(datum, asOf, ruler !== 'PE') ||
    !datum?.period ||
    (ruler === 'PB' && !recentQuarter(fundamentals.bookValue, asOf))
  )
    return empty
  const number = numeric(datum.value)
  if (number == null) return empty
  const value = positive(number)
  if (value == null) return { ...empty, reason: 'fundamental-nonpositive', provenance: datum }
  return { status: 'ok', reason: null, value, provenance: datum, roundingRange: null }
}

/**
 * Normalizes unique valid dates BEFORE selecting the window. Conflicting duplicate
 * reports cannot silently pick the convenient value. coverageComplete is the
 * adapter's proof that missing responses aren't represented as official '-'.
 * Anomaly/conflict dates occupy window slots, but aren't usable samples.
 * @param {History | undefined} history @param {string} asOf
 */
export function resolveMultipleWindow(history, asOf) {
  /** @type {Map<string, number | null>} */
  const dates = new Map()
  const excluded = { invalid: 0, future: 0, anomaly: 0, duplicate: 0 }
  const anomalies = new Set()
  const conflicts = new Set()
  for (const row of history?.rows ?? []) {
    const date = dateKey(row.date)
    if (!date) {
      excluded.invalid++
      continue
    }
    if (date > asOf) {
      excluded.future++
      continue
    }
    if (row.anomaly || !known(row, date) || row.asOf !== date || malformed(row.value)) {
      anomalies.add(date)
      if (!dates.has(date)) dates.set(date, null)
      excluded.anomaly++
      continue
    }
    const value = positive(row.value)
    if (dates.has(date)) {
      excluded.duplicate++
      if (dates.get(date) !== value && !anomalies.has(date)) conflicts.add(date)
    } else dates.set(date, value)
    if (value == null) excluded.invalid++
  }
  const window = [...dates]
    .filter(([date, value]) => value != null || anomalies.has(date) || conflicts.has(date))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-240)
  const conflict = window.some(([date]) => conflicts.has(date))
  const anomaly = window.some(([date]) => anomalies.has(date))
  const valid = window.filter(
    ([date, value]) => value != null && !anomalies.has(date) && !conflicts.has(date)
  )
  const values = /** @type {number[]} */ (valid.map(([, value]) => value))
  const sorted = [...values].sort((a, b) => a - b)
  const multiples =
    valid.length === 240
      ? /** @type {[number, number, number]} */ ([
          percentile(sorted, 0.2),
          percentile(sorted, 0.5),
          percentile(sorted, 0.8),
        ])
      : null
  const reason = conflict
    ? 'source-conflict'
    : !history || !history.coverageComplete || !known(history.provenance, asOf)
      ? 'history-unavailable'
      : anomaly
        ? 'source-anomaly'
        : valid.length < 240
          ? 'insufficient-valid-multiples'
          : null
  return {
    status: /** @type {Status} */ (conflict ? 'conflict' : reason ? 'incomplete' : 'ok'),
    reason,
    dates: valid.map(([date]) => date),
    values,
    multiples,
    excluded,
    sampleSize: valid.length,
    startDate: window[0]?.[0] ?? null,
    endDate: window.at(-1)?.[0] ?? null,
  }
}

/** @param {ValuationRulersInput} input @param {Selection} selection @param {FundamentalResult} fundamental @returns {PeerResult} */
function resolvePeer(input, selection, fundamental) {
  const peers = input.peers
  /** @type {PeerResult} */
  const empty = {
    status: 'incomplete',
    reason: 'missing-registry',
    value: null,
    multiple: null,
    validCount: null,
    members: [],
    provenance: peers?.registry ?? null,
    inputs: [],
  }
  if (selection.status === 'not-applicable')
    return { ...empty, status: 'not-applicable', reason: 'instrument-not-applicable' }
  if (!peers) return empty
  if (
    !known(peers.registry, input.resolvedAsOf) ||
    !peers.registry.version ||
    !peers.registry.hash ||
    !peers.complete
  ) {
    return { ...empty, reason: 'peer-data-unavailable' }
  }
  const self = canonicalSecurityId(input.identity.market, input.identity.code)
  if (self == null) return { ...empty, reason: 'peer-data-unavailable' }
  const selfKey = self.key
  if (!Array.isArray(peers.rows)) return { ...empty, reason: 'peer-data-unavailable' }
  /** @param {Datum} multiple */
  const usable = (multiple) =>
    multiple.asOf === input.resolvedAsOf &&
    known(multiple, input.resolvedAsOf) &&
    positive(multiple.value) != null
  /** @type {Map<string, {key: string, ruler: Ruler, multiple: Datum}>} */
  const unique = new Map()
  const marketByCode = new Map([[selfKey, self.market]])
  let marketConflict = false
  let conflict = false
  let anomaly = false
  for (const row of peers.rows) {
    if (!row || typeof row !== 'object') return { ...empty, reason: 'peer-data-unavailable' }
    const identity = canonicalSecurityId(row.market, row.code)
    if (identity == null) return { ...empty, reason: 'peer-data-unavailable' }
    const key = identity.key
    // Check all identities before self exclusion or date/ruler filtering. A
    // board conflict cannot be resolved by silently dropping one of the rows.
    const market = marketByCode.get(key)
    if (market != null && market !== identity.market) marketConflict = true
    else if (market == null) marketByCode.set(key, identity.market)
    if (key === selfKey) continue
    if (!row.multiple || typeof row.multiple !== 'object')
      return { ...empty, reason: 'peer-data-unavailable' }
    const peer = { key, ruler: row.ruler, multiple: row.multiple }
    if (
      peer.ruler === selection.ruler &&
      peer.multiple.asOf === input.resolvedAsOf &&
      known(peer.multiple, input.resolvedAsOf) &&
      malformed(peer.multiple.value)
    )
      anomaly = true
    const previous = unique.get(key)
    if (
      previous &&
      (previous.ruler !== peer.ruler ||
        numeric(previous.multiple.value) !== numeric(peer.multiple.value) ||
        previous.multiple.asOf !== peer.multiple.asOf ||
        usable(previous.multiple) !== usable(peer.multiple))
    )
      conflict = true
    else if (!previous) unique.set(key, peer)
  }
  if (marketConflict) return { ...empty, reason: 'market-conflict' }
  if (conflict) return { ...empty, status: 'conflict', reason: 'source-conflict' }
  if (!selection.ruler) return { ...empty, reason: 'selection-unavailable' }
  if (anomaly) return { ...empty, reason: 'source-anomaly' }
  const valid = [...unique.values()].filter(
    (p) => p.ruler === selection.ruler && usable(p.multiple)
  )
  const result = {
    ...empty,
    validCount: valid.length,
    members: valid.map((p) => p.key),
    inputs: valid.map((p) => p.multiple),
  }
  if (valid.length < 3) return { ...result, reason: 'insufficient-peers' }
  const multiple =
    valid.reduce((sum, p) => sum + /** @type {number} */ (positive(p.multiple.value)), 0) /
    valid.length
  if (fundamental.status !== 'ok' || fundamental.value == null)
    return {
      ...result,
      multiple: Number.isFinite(multiple) ? multiple : null,
      reason: 'fundamental-unavailable',
    }
  const value = multiple * fundamental.value
  if (!Number.isFinite(multiple) || !Number.isFinite(value) || value <= 0)
    return { ...result, reason: 'nonfinite-result' }
  return { ...result, status: 'ok', reason: null, multiple, value }
}

/** The four forecast quarters begin in the current or next calendar quarter;
 * an ongoing quarter is allowed. Canonical period is first-quarter-last-quarter.
 * @param {ForwardModel} model @param {string} asOf
 */
function forwardHorizonMatches(model, asOf) {
  const first = model.eps.quarters[0],
    last = model.eps.quarters.at(-1)
  if (!first || !last || model.eps.period !== `${first}-${last}`) return false
  const currentIndex =
    calendarNumber(asOf.slice(0, 4)) * 4 + Math.ceil(calendarNumber(asOf.slice(5, 7)) / 3)
  const firstIndex = calendarNumber(first.slice(0, 4)) * 4 + calendarNumber(first.slice(-1))
  return firstIndex >= currentIndex && firstIndex <= currentIndex + 1
}
/** @param {ForwardModel | undefined} model @param {string} asOf @returns {ForwardResult} */
function resolveForward(model, asOf) {
  if (!model) return { status: 'not-modeled', reason: 'no-model', value: null, model: null }
  const empty = {
    status: /** @type {Status} */ ('incomplete'),
    reason: 'forward-unqualified',
    value: null,
    model,
  }
  if (
    !model.qualified ||
    !model.modelId ||
    !model.version ||
    model.eps.basis !== 'forecast-4q' ||
    !consecutiveQuarters(model.eps.quarters) ||
    !forwardHorizonMatches(model, asOf) ||
    !known(model.eps, asOf) ||
    !known(model.pe, asOf) ||
    !model.eps.period ||
    model.eps.period !== model.pe.period
  )
    return empty
  const eps = positive(model.eps.value),
    pe = positive(model.pe.value)
  if (eps == null || pe == null) return empty
  const value = eps * pe
  return Number.isFinite(value) && value > 0
    ? { ...empty, status: 'ok', reason: null, value }
    : { ...empty, reason: 'nonfinite-result' }
}

/** Single projection for every future consumer. @param {Stations} stations @param {Datum | undefined} price @param {string} asOf @returns {Position} */
export function projectRulerPosition(stations, price, asOf) {
  const p = positive(price?.value)
  if (p == null || !known(price, asOf) || price?.asOf !== asOf)
    return { status: 'incomplete', reason: 'current-price-unavailable', label: null }
  if (
    stations.status !== 'ok' ||
    !stations.values ||
    !stations.values.every((v) => Number.isFinite(v) && v > 0)
  ) {
    return { status: 'incomplete', reason: 'stations-unavailable', label: null }
  }
  const [a, b, h] = stations.values
  if (a > b || b > h) return { status: 'conflict', reason: 'station-order-conflict', label: null }
  const label =
    p < a
      ? '低於上車站'
      : p < b
        ? '上車站～下車安全帶'
        : p <= h
          ? '下車安全帶～高壓站'
          : '高於高壓站'
  return { status: 'ok', reason: null, label }
}

/** @param {ValuationRulersInput} input @returns {ValuationRulersResult} */
export function computeValuationRulers(input) {
  const validDate = Boolean(
    dateKey(input.requestedAsOf) &&
    dateKey(input.resolvedAsOf) &&
    input.resolvedAsOf <= input.requestedAsOf
  )
  const selection = validDate
    ? selectRuler(input)
    : {
        status: /** @type {Status} */ ('incomplete'),
        reason: 'snapshot-date-unavailable',
        ruler: null,
      }
  const fundamental = resolveFundamental(selection.ruler, input.fundamentals, input.resolvedAsOf)
  const history = selection.ruler ? input.histories[selection.ruler] : undefined
  const window = resolveMultipleWindow(history, input.resolvedAsOf)
  let status = window.status,
    reason = window.reason
  const listed = dateKey(input.identity.listingDate.value)
  if (selection.status !== 'ok') {
    status = selection.status
    reason = selection.reason
  } else if (!listed || !known(input.identity.listingDate, input.resolvedAsOf)) {
    status = 'incomplete'
    reason = 'listing-date-unavailable'
  } else if (`${calendarNumber(listed.slice(0, 4)) + 1}${listed.slice(4)}` > input.resolvedAsOf) {
    status = 'incomplete'
    reason = 'listed-under-1y'
  } else if (status === 'ok' && fundamental.status !== 'ok') {
    status = fundamental.status
    reason = fundamental.reason
  }
  const prices =
    status === 'ok' && window.multiples && fundamental.value != null
      ? window.multiples.map((v) => v * /** @type {number} */ (fundamental.value))
      : null
  if (prices && !prices.every((v) => Number.isFinite(v) && v > 0)) {
    status = 'incomplete'
    reason = 'nonfinite-result'
  }
  /** @type {Stations} */
  const stations = {
    status,
    reason,
    sampleSize: window.sampleSize,
    startDate: window.startDate,
    endDate: window.endDate,
    dates: window.dates,
    excluded: window.excluded,
    multiples: window.multiples,
    values: status === 'ok' ? /** @type {[number, number, number] | null} */ (prices) : null,
    fundamental,
    provenance: history?.provenance ?? null,
  }
  const peer = resolvePeer(input, selection, fundamental)
  const forward =
    selection.status === 'not-applicable'
      ? {
          status: /** @type {Status} */ ('not-applicable'),
          reason: 'instrument-not-applicable',
          value: null,
          model: input.forward ?? null,
        }
      : validDate
        ? resolveForward(input.forward, input.resolvedAsOf)
        : {
            status: /** @type {Status} */ ('incomplete'),
            reason: 'snapshot-date-unavailable',
            value: null,
            model: input.forward ?? null,
          }
  const stressValue =
    forward.status === 'ok' && input.forward?.stressQualified
      ? /** @type {number} */ (positive(input.forward.eps.value)) *
        0.8 *
        /** @type {number} */ (positive(input.forward.pe.value))
      : null
  /** @type {StressResult} */
  const stress = {
    status:
      forward.status === 'not-applicable'
        ? 'not-applicable'
        : forward.status === 'not-modeled'
          ? 'not-modeled'
          : stressValue != null && Number.isFinite(stressValue) && stressValue > 0
            ? 'ok'
            : 'incomplete',
    reason:
      forward.status === 'not-applicable'
        ? 'instrument-not-applicable'
        : forward.status === 'not-modeled'
          ? 'no-model'
          : forward.status !== 'ok'
            ? 'forward-unavailable'
            : stressValue == null
              ? 'stress-unqualified'
              : !Number.isFinite(stressValue) || stressValue <= 0
                ? 'nonfinite-result'
                : null,
    value:
      stressValue != null && Number.isFinite(stressValue) && stressValue > 0 ? stressValue : null,
  }
  return {
    schemaVersion: 1,
    basis: 'standard-v1',
    windowPolicy: 'last-240-valid',
    requestedAsOf: input.requestedAsOf,
    resolvedAsOf: input.resolvedAsOf,
    latestValidMultipleDate: window.dates.at(-1) ?? null,
    selection,
    stations,
    peer,
    forward,
    stress,
    position: projectRulerPosition(stations, input.currentPrice, input.resolvedAsOf),
    inputs: input,
  }
}
