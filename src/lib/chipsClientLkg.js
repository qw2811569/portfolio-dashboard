// @ts-check
// #1335 PR-C: the browser last-known-good (LKG) projection. One per-code whole-row selection
// feeds both the query return and the persisted entry; response metadata is kept, re-derived
// from the selected rows, or taken from the selected row's own response envelope — never
// borrowed from another response. Contract: docs/decisions/2026-10-11-chips-core-cache-winner-policy.md §5.
import {
  CHIPS_CORE_AGGREGATION_VERSION,
  CHIPS_CORE_DOMAIN_SCHEMA_VERSION,
  CHIPS_PRICE_AGGREGATION_VERSION,
  chipsCoreDomainState,
  classifyChipsCore,
  isChipsCoreDate,
  sameChipsCoreDomain,
  selectChipsCoreWinner,
} from './chipsCoreWinner.js'
import { isServableFocusSeries } from './chipsFocusCoverage.js'
import { resolveChipsFiniteBigAsOf } from './chipsBigAsOf.js'
import { chipsRowDayCompleteness } from './chipsDayCompleteness.js'
import {
  createChipsProvenance,
  isChipsResponseDegraded,
  isSectorFlowCertifiedForRequest,
  isVerifiedSectorFlow,
  projectSectorFlowLastGood,
  readChipsProvenance,
} from './chipsProvenance.js'

export const CHIPS_LKG_CACHE_KEY = 'pf-chips-overview-lkg-v1'
// v2/v3 admitted usable but non-DC rows. Discard, never migrate those containers.
export const CHIPS_LKG_SCHEMA_VERSION = 4
const CHIPS_LKG_ENTRY_FORMAT = 3
export const CHIPS_LKG_MAX_ENTRIES = 8

// Holdings read-channel evidence of one response; the selected row keeps its own.
const LINEAGE_META_FIELDS = [
  'snapshotDate',
  'cachedAt',
  'generatedAt',
  'freshness',
  'storage',
  'historyStatus',
]
// Fields the server's held-sector derivation reads (api/chips-overview.js resolveHoldingSectorCode).
const SECTOR_FIELDS = [
  'industryCode',
  'sectorCode',
  'industry_code',
  'sector_code',
  'industry',
  'sector',
  'industryName',
  'sectorName',
]

/** @param {unknown} value @returns {value is Record<string, any>} */
const object = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
/** @param {any} row */
const codeOf = (row) => String(row?.code ?? '').trim()
/** @param {any} row */
const usable = (row) => object(row) && classifyChipsCore(row) !== 'F'

/**
 * @typedef {{ date: unknown, provenance: ReturnType<typeof createChipsProvenance>, meta: Record<string, any> }} ChipsEnvelope
 * @typedef {{ row: any, envelope: ChipsEnvelope }} ChipsLkgRow
 * @typedef {{ payload: Record<string, any>, rows: Map<string, ChipsLkgRow> }} ChipsLkgEntry
 */

/** @param {any} payload @returns {ChipsEnvelope} */
function envelopeOf(payload) {
  const meta = object(payload?.meta) ? payload.meta : {}
  /** @type {Record<string, any>} */
  const picked = {}
  for (const key of LINEAGE_META_FIELDS) if (Object.hasOwn(meta, key)) picked[key] = meta[key]
  if (object(meta.sections) && Object.hasOwn(meta.sections, 'holdings'))
    picked.sections = { holdings: meta.sections.holdings }
  return { date: payload?.date ?? null, provenance: readChipsProvenance(payload), meta: picked }
}

/** @param {any} record @returns {ChipsEnvelope | null} */
function readEnvelopeRecord(record) {
  if (!object(record) || !object(record.provenance) || !object(record.meta)) return null
  return {
    date: record.date ?? null,
    provenance: createChipsProvenance(record.provenance),
    meta: record.meta,
  }
}

/** @param {ChipsEnvelope} envelope */
const envelopeDay = (envelope) => {
  const day = envelope.provenance.resolvedTradingDay
  return isChipsCoreDate(day) ? day : null
}

/** @param {any} section */
function holdingsSectionDegraded(section) {
  if (!object(section)) return false
  const status = String(section.status || '')
  return (
    status === 'read-error' ||
    status === 'invalid-snapshot' ||
    status === 'degraded' ||
    (status === 'window-exhausted' && section.historyStatus !== 'zero-history') ||
    section.storage?.degraded === true
  )
}

/**
 * Holdings read-channel evidence of one envelope. 'healthy' needs positive proof — storage not
 * degraded, a fresh read and a holdings section; missing evidence is 'unknown', never healthy
 * (decision §5: an old LKG without section evidence must not borrow the new response's).
 * @param {ChipsEnvelope} envelope
 * @returns {'healthy' | 'stale' | 'degraded' | 'unknown'}
 */
function lineageState(envelope) {
  const { meta, provenance } = envelope
  const section = meta.sections?.holdings
  if (meta.storage?.degraded === true || holdingsSectionDegraded(section)) return 'degraded'
  // Degraded with no holdings section to explain why: the cause may be the holdings read.
  if (provenance.status === 'degraded' && !object(section)) return 'degraded'
  if (meta.freshness?.status === 'stale') return 'stale'
  const proven =
    meta.storage?.degraded === false && meta.freshness?.status === 'fresh' && object(section)
  return proven ? 'healthy' : 'unknown'
}

/** Equal row content and observations; only build lineage (attempt id/completion) differs. */
function sameEvidence(/** @type {any} */ a, /** @type {any} */ b) {
  if (!object(a) || !object(b)) return false
  const key = (/** @type {any} */ row) => {
    const { coreBuild, ...rest } = row
    if (!object(coreBuild)) return JSON.stringify([rest, coreBuild ?? null])
    const build = { ...coreBuild }
    delete build.attemptId
    delete build.builtCompletedAt
    return JSON.stringify([rest, build])
  }
  return key(a) === key(b)
}

// A domain's build contract apart from its day: window dates move with snapshotDay, these do not.
const DAY_INDEPENDENT_DOMAIN_FIELDS = [
  'schemaVersion',
  'code',
  'aggregationVersion',
  'includePriceSanity',
  'priceAggregationVersion',
]

/**
 * The incoming row's own legal domain is explicit evidence of what this request built: an LKG
 * row that is known not to match it is not a hit (decision §5). Same day → the whole domain;
 * an older walkback LKG day → the day-independent build contract. Without trusted incoming
 * evidence (no row, no domain, invalid domain) admission stays with the request identity.
 * The row itself must first pass current-domain admission; outer metadata never certifies it.
 */
function lkgMatchesIncomingDomain(/** @type {any} */ row, /** @type {any} */ incoming, code) {
  const wanted = incoming?.coreBuild?.domain
  if (chipsCoreDomainState(incoming, { date: wanted?.snapshotDay, code }) !== 'valid') return true
  const domain = row?.coreBuild?.domain
  if (domain == null) return false
  if (domain.snapshotDay === wanted.snapshotDay) return sameChipsCoreDomain(domain, wanted)
  return DAY_INDEPENDENT_DOMAIN_FIELDS.every((field) => domain[field] === wanted[field])
}

/** #1109: only the row's own current domain, bounded by the handler response.date, is reusable. */
export function isChipsHoldingApplicable(
  /** @type {any} */ row,
  /** @type {string} */ code,
  requestDay
) {
  const domain = row?.coreBuild?.domain
  if (domain == null) return false
  return (
    chipsCoreDomainState(row, { date: domain.snapshotDay, code }) === 'valid' &&
    isChipsCoreDate(requestDay) &&
    domain.snapshotDay <= requestDay &&
    chipsRowDayCompleteness(row, domain.snapshotDay).state === 'complete' &&
    domain.schemaVersion === CHIPS_CORE_DOMAIN_SCHEMA_VERSION &&
    domain.aggregationVersion === CHIPS_CORE_AGGREGATION_VERSION &&
    domain.priceAggregationVersion === CHIPS_PRICE_AGGREGATION_VERSION
  )
}

/**
 * J3: same owning slot → S2 winner; other usable incoming → incoming; F incoming → applicable LKG.
 * A slot swap keeps the server's response descriptors, so it needs a proven-healthy LKG read; a
 * backfill never yields to F over lineage — it carries its own read evidence into the response.
 * @param {string} code
 * @param {any} incoming
 * @param {ChipsLkgRow | undefined} lkg
 * @param {{ requestDay: string | null }} context
 */
function chooseRow(code, incoming, lkg, { requestDay }) {
  const keep = (/** @type {string} */ reason) => ({
    source: 'incoming',
    row: incoming,
    envelope: null,
    reason,
  })
  if (!lkg || !usable(lkg.row)) return keep('no-lkg')
  if (!isChipsHoldingApplicable(lkg.row, code, requestDay)) return keep('lkg-not-applicable')
  const { row, envelope } = lkg
  let mode = 'fill'
  let reason = 'fill'
  if (usable(incoming)) {
    const day = incoming.coreBuild?.domain?.snapshotDay
    if (
      lineageState(envelope) !== 'healthy' ||
      chipsCoreDomainState(incoming, { date: day, code }) !== 'valid' ||
      chipsCoreDomainState(row, { date: day, code }) !== 'valid' ||
      !sameChipsCoreDomain(incoming.coreBuild.domain, row.coreBuild.domain)
    )
      return keep('incoming')
    const winner = selectChipsCoreWinner(row, incoming, { date: day, code })
    if (winner.row !== row) return keep('incoming')
    mode = 'slot'
    reason = `slot-${winner.reason}`
  } else {
    if (!isChipsHoldingApplicable(row, code, requestDay)) return keep('lkg-not-applicable')
    if (!lkgMatchesIncomingDomain(row, incoming, code)) return keep('lkg-domain-mismatch')
    const day = envelopeDay(envelope)
    if (!day || !isChipsCoreDate(requestDay) || day > /** @type {string} */ (requestDay))
      return keep('lkg-day-unknown')
  }
  if (sameEvidence(row, incoming)) return keep('equivalent')
  return { source: 'lkg', row, envelope, reason, mode }
}

/**
 * Parse the persisted container. Read failures, corrupt JSON and unsupported schemas stay distinct.
 * @param {{ raw?: unknown, readError?: boolean }} input
 */
export function parseChipsLkgContainer({ raw, readError = false }) {
  if (readError) return { status: 'read-error', schemaVersion: null, entries: {} }
  if (raw == null) return { status: 'no-history', schemaVersion: null, entries: {} }
  let parsed
  try {
    parsed = JSON.parse(String(raw))
  } catch {
    return { status: 'corrupt', schemaVersion: null, entries: {} }
  }
  if (
    !object(parsed) ||
    parsed.schemaVersion !== CHIPS_LKG_SCHEMA_VERSION ||
    !object(parsed.entries)
  )
    return { status: 'schema-unsupported', schemaVersion: null, entries: {} }
  return { status: 'ok', schemaVersion: parsed.schemaVersion, entries: parsed.entries }
}

/** @param {any} raw @returns {ChipsLkgEntry | null} */
function readEntry(raw) {
  if (!object(raw) || !object(raw.payload)) return null
  const payload = raw.payload
  const self = envelopeOf(payload)
  /** @type {Record<string, any> | null} */
  let pointers = null
  /** @type {Record<string, ChipsEnvelope>} */
  const envelopes = {}
  if (raw.format === CHIPS_LKG_ENTRY_FORMAT) {
    const lineage = raw.lineage
    if (!object(lineage) || !object(lineage.holdings) || !object(lineage.envelopes)) return null
    pointers = lineage.holdings
    for (const [key, record] of Object.entries(lineage.envelopes)) {
      const envelope = readEnvelopeRecord(record)
      if (envelope) envelopes[key] = envelope
    }
  } else if (raw.format !== undefined) return null
  /** @type {Map<string, ChipsLkgRow>} */
  const rows = new Map()
  for (const row of Array.isArray(payload.holdings) ? payload.holdings : []) {
    const code = codeOf(row)
    if (!code || rows.has(code)) continue
    let envelope = self
    if (pointers) {
      const pointer = pointers[code]
      if (pointer !== 'self') {
        // A row without verifiable lineage is unusable, never paired with another envelope.
        if (typeof pointer !== 'string' || !Object.hasOwn(envelopes, pointer)) continue
        envelope = envelopes[pointer]
      }
    }
    rows.set(code, { row, envelope })
  }
  return { payload, rows }
}

/**
 * J2: the cache identity is the key; server-today additionally needs the same valid request day.
 * @param {ReturnType<typeof parseChipsLkgContainer>} container
 * @param {{ cacheIdentity: string, explicitDay: string | null, incomingDate: unknown }} identity
 * @returns {{ status: string, entry: ChipsLkgEntry | null }}
 */
export function resolveChipsLkgEntry(container, { cacheIdentity, explicitDay, incomingDate }) {
  if (container.status !== 'ok') return { status: container.status, entry: null }
  if (!Object.hasOwn(container.entries, cacheIdentity)) return { status: 'no-history', entry: null }
  const entry = readEntry(container.entries[cacheIdentity])
  if (!entry) return { status: 'entry-unsupported', entry: null }
  if (!explicitDay) {
    const stored = entry.payload.date
    if (!isChipsCoreDate(stored) || !isChipsCoreDate(incomingDate) || stored !== incomingDate)
      return { status: 'request-day-mismatch', entry: null }
  }
  return { status: 'ok', entry }
}

/**
 * Replace this identity's entry, carrying every other entry as stored.
 * @param {ReturnType<typeof parseChipsLkgContainer>} container
 * @param {string} cacheIdentity
 * @param {{ payload: any, lineage: any }} stored
 * @param {string} cachedAt
 */
export function encodeChipsLkgContainer(container, cacheIdentity, stored, cachedAt) {
  const previous = container.status === 'ok' ? container.entries : {}
  const entries = Object.fromEntries(
    Object.entries({
      ...previous,
      [cacheIdentity]: {
        cachedAt,
        format: CHIPS_LKG_ENTRY_FORMAT,
        payload: stored.payload,
        lineage: stored.lineage,
      },
    })
      .sort(([, left], [, right]) =>
        String(right?.cachedAt || '').localeCompare(String(left?.cachedAt || ''))
      )
      .slice(0, CHIPS_LKG_MAX_ENTRIES)
  )
  return JSON.stringify({ schemaVersion: CHIPS_LKG_SCHEMA_VERSION, entries })
}

/**
 * @param {Record<string, any>} meta
 * @param {ChipsEnvelope} envelope
 * @param {string} key
 */
function copyMetaField(meta, envelope, key) {
  if (Object.hasOwn(envelope.meta, key)) meta[key] = envelope.meta[key]
  else delete meta[key]
}

/**
 * Select once; return the screen projection and the entry to persist from that one selection.
 * @param {Record<string, any>} incoming valid HTTP payload
 * @param {ChipsLkgEntry | null} lkg identity-checked entry
 * @param {{ requestedCodes: string[], explicitDay: string | null }} request
 */
export function projectChipsOverview(incoming, lkg, { requestedCodes }) {
  // The explicit query day and stored envelope are not the handler admission authority.
  const requestDay = isChipsCoreDate(incoming.date) ? incoming.date : null
  const incomingEnvelope = envelopeOf(incoming)
  const incomingRows = Array.isArray(incoming.holdings) ? incoming.holdings : []
  const requested = new Set(requestedCodes)
  // Scope (decision §5 "僅 requested codes"): the first row of each requested code is its
  // incoming row; later same-code rows and other codes reach neither the return nor storage.
  /** @type {Map<string, number>} */
  const firstIndex = new Map()
  /** @type {{ code: string, reason: string }[]} */
  const dropped = []
  incomingRows.forEach((row, index) => {
    const code = codeOf(row)
    if (!requested.has(code)) dropped.push({ code, reason: 'not-requested' })
    else if (firstIndex.has(code)) dropped.push({ code, reason: 'duplicate' })
    else firstIndex.set(code, index)
  })
  const incomingDc = incoming.meta?.sections?.holdings?.dayCompleteness
  const choices = new Map()
  for (const code of requestedCodes) {
    const index = firstIndex.get(code)
    const candidate = index === undefined ? undefined : incomingRows[index]
    const rejected =
      candidate &&
      (!isChipsHoldingApplicable(candidate, code, requestDay) ||
        (incomingDc && incomingDc.rowDays?.[code] !== candidate.coreBuild?.domain?.snapshotDay)) &&
      (!['fetch_failed', 'no_coverage'].includes(candidate.status) ||
        [candidate.inst, candidate.margin, candidate.big].some(Number.isFinite))
    const row = rejected
      ? {
          ...candidate,
          inst: null,
          margin: null,
          big: null,
          verdict: '資料未齊',
          tone: 'iron',
          status: 'fetch_failed',
          isFallback: true,
        }
      : candidate
    if (rejected) dropped.push({ code, reason: 'not-day-complete' })
    choices.set(code, chooseRow(code, row, lkg?.rows.get(code), { requestDay }))
  }
  const holdings = [...firstIndex.keys()].map((code) => choices.get(code).row)
  for (const code of requestedCodes)
    if (!firstIndex.has(code) && choices.get(code).source === 'lkg')
      holdings.push(choices.get(code).row)
  const completeHoldings = holdings.filter((row) =>
    isChipsHoldingApplicable(row, codeOf(row), requestDay)
  )
  const borrowed = requestedCodes.map((code) => choices.get(code)).filter((c) => c.source === 'lkg')
  const fills = borrowed.filter((choice) => choice.mode === 'fill')

  // Section reuse shares the #1109 focus admission at return and persistence boundaries.
  let payload =
    incoming.focusSeries != null && !isServableFocusSeries(incoming.focusSeries)
      ? { ...incoming, focusSeries: null }
      : incoming
  let useFocus = false
  let useSectorFlow = false
  let sectorRejected = false
  const lastGood = lkg?.payload ?? null
  if (
    isChipsResponseDegraded(incoming) ||
    (incoming.sectorFlow && !isSectorFlowCertifiedForRequest(incoming.sectorFlow, incoming.date))
  ) {
    if (
      !isSectorFlowCertifiedForRequest(payload.sectorFlow, payload.date) &&
      (payload.sectorFlow ||
        (lastGood?.sectorFlow &&
          !isSectorFlowCertifiedForRequest(lastGood.sectorFlow, payload.date)))
    ) {
      sectorRejected = true
      payload = {
        ...payload,
        sectorFlow: null,
        meta: {
          ...payload.meta,
          sections: {
            ...payload.meta?.sections,
            sectorFlow: {
              ...(payload.sectorFlow?.provenance || payload.meta?.sections?.sectorFlow),
              tier: 'tier3',
              resolvedTradingDay: null,
              historyStatus: 'unknown',
            },
          },
        },
      }
    }
    useFocus =
      Boolean(lastGood) &&
      !isServableFocusSeries(payload.focusSeries) &&
      isServableFocusSeries(lastGood?.focusSeries)
    useSectorFlow =
      Boolean(lastGood) &&
      !isSectorFlowCertifiedForRequest(payload.sectorFlow, payload.date) &&
      isSectorFlowCertifiedForRequest(lastGood?.sectorFlow, payload.date)
  }
  const storedFocus = useFocus ? lastGood?.focusSeries : payload.focusSeries
  const storedSectorFlow = useSectorFlow
    ? lastGood?.sectorFlow
    : sectorRejected
      ? null
      : incoming.sectorFlow

  /** @type {Record<string, string>} */
  const lineageHoldings = {}
  /** @type {Record<string, ChipsEnvelope>} */
  const lineageEnvelopes = {}
  const envelopeKeys = new Map()
  for (const row of holdings) {
    const code = codeOf(row)
    if (!code || Object.hasOwn(lineageHoldings, code)) continue
    const choice = choices.get(code)
    if (choice?.source !== 'lkg') {
      lineageHoldings[code] = 'self'
      continue
    }
    const json = JSON.stringify(choice.envelope)
    if (!envelopeKeys.has(json)) {
      const key = `e${envelopeKeys.size}`
      envelopeKeys.set(json, key)
      lineageEnvelopes[key] = choice.envelope
    }
    lineageHoldings[code] = envelopeKeys.get(json)
  }
  const stored = {
    payload: {
      ...incoming,
      holdings: completeHoldings,
      focusSeries: storedFocus,
      sectorFlow: storedSectorFlow,
    },
    lineage: { holdings: lineageHoldings, envelopes: lineageEnvelopes },
  }
  const persistable =
    stored.payload.holdings.length > 0 ||
    isServableFocusSeries(storedFocus) ||
    isVerifiedSectorFlow(storedSectorFlow)

  const usedSections = [
    ...(borrowed.length ? ['holdings'] : []),
    ...(useFocus ? ['focus'] : []),
    ...(useSectorFlow ? ['sectorFlow'] : []),
  ]
  const codes = Object.fromEntries(
    requestedCodes
      .filter((code) => choices.get(code).source === 'lkg')
      .map((code) => [code, choices.get(code).reason])
  )
  const result = { stored, persistable, usedSections, codes, dropped }
  const holdingsChanged = borrowed.length > 0 || dropped.length > 0
  if (usedSections.length === 0 && !holdingsChanged) return { data: payload, ...result }

  const current = readChipsProvenance(payload)
  const lastGoodProvenance = lastGood ? readChipsProvenance(lastGood) : null
  const meta = { ...(payload.meta || {}) }
  let resolvedTradingDay = current.resolvedTradingDay
  let status = current.status
  const rejectedIncoming = dropped.some((row) => row.reason === 'not-day-complete')
  if (fills.length || rejectedIncoming) {
    const fillEnvelopes = fills.map((choice) => choice.envelope)
    const contributors = [
      ...(requestedCodes.some(
        (code) => choices.get(code).source === 'incoming' && usable(choices.get(code).row)
      )
        ? [incomingEnvelope]
        : []),
      ...fillEnvelopes,
    ]
    // Q1=B: section day is the newest served DC owning day, never the oldest
    // response-envelope day (one envelope can itself contain several row days).
    const days = completeHoldings.map((row) => row.coreBuild.domain.snapshotDay)
    const projectedDay = days.length ? [...days].sort().at(-1) : null
    const anchor =
      contributors.find((envelope) => envelopeDay(envelope) === projectedDay) ?? incomingEnvelope
    // Read-channel descriptors: degraded/stale evidence from any contributing read wins; else a
    // backfilled row whose read lacks that evidence makes the field unknown (removed) instead of
    // inheriting another read's certificate (decision §5). null = unknown.
    const pool = [incomingEnvelope, ...fillEnvelopes]
    const descriptorSource = (
      /** @type {(e: ChipsEnvelope) => boolean} */ bad,
      /** @type {(e: ChipsEnvelope) => boolean} */ proven
    ) => pool.find(bad) ?? (fillEnvelopes.every(proven) ? anchor : null)
    const storageSource = descriptorSource(
      (e) => e.meta.storage?.degraded === true,
      (e) => e.meta.storage?.degraded === false
    )
    const freshnessSource = descriptorSource(
      (e) => e.meta.freshness?.status === 'stale',
      (e) => e.meta.freshness?.status === 'fresh'
    )
    const sectionSource = descriptorSource(
      (e) => holdingsSectionDegraded(e.meta.sections?.holdings),
      (e) => object(e.meta.sections?.holdings)
    )
    if (storageSource === null) delete meta.storage
    else if (storageSource !== incomingEnvelope) copyMetaField(meta, storageSource, 'storage')
    if (freshnessSource === null) delete meta.freshness
    else if (freshnessSource !== incomingEnvelope) copyMetaField(meta, freshnessSource, 'freshness')
    if (sectionSource !== incomingEnvelope) {
      if (sectionSource) copyMetaField(meta, sectionSource, 'historyStatus')
      else delete meta.historyStatus
      const sections = { ...(meta.sections || {}) }
      const sourceSections = sectionSource?.meta.sections
      if (object(sourceSections) && Object.hasOwn(sourceSections, 'holdings'))
        sections.holdings = sourceSections.holdings
      else delete sections.holdings
      meta.sections = sections
    }
    if (anchor !== incomingEnvelope) {
      meta.snapshotDate = projectedDay
      meta.cachedAt = Object.hasOwn(anchor.meta, 'cachedAt') ? anchor.meta.cachedAt : null
    }
    resolvedTradingDay = projectedDay
    if (meta.freshness) meta.freshness = { ...meta.freshness, asOf: projectedDay }
    meta.sections = {
      ...(meta.sections || {}),
      holdings: {
        ...(meta.sections?.holdings || {}),
        dayCompleteness: {
          ...meta.sections?.holdings?.dayCompleteness,
          rowDays: Object.fromEntries(
            completeHoldings.map((row) => [codeOf(row), row.coreBuild.domain.snapshotDay])
          ),
        },
      },
    }
    // Recovery controls describe this request, not a retained envelope. Preserve
    // selected read evidence above, then replace (or clear) only these controls.
    const dc = meta.sections.holdings.dayCompleteness
    const awaiting = incoming.meta?.sections?.holdings?.dayCompleteness?.awaiting
    if (Array.isArray(awaiting) && awaiting.length) {
      dc.awaiting = awaiting
      dc.retryAfterSec = incoming.meta.sections.holdings.dayCompleteness.retryAfterSec
    } else {
      delete dc.awaiting
      delete dc.retryAfterSec
    }
    const states = fillEnvelopes.map(lineageState)
    // Mirrors the server's own status for these reads (api/chips-overview.js responseStatus):
    // an older or stale read serves as fallback; a degraded or unprovable one as degraded.
    if (
      status === 'live' &&
      (current.resolvedTradingDay === null ||
        projectedDay === null ||
        projectedDay < current.resolvedTradingDay ||
        states.includes('stale'))
    )
      status = 'fallback'
    if (states.includes('degraded') || states.includes('unknown')) status = 'degraded'
  }
  if (holdingsChanged) {
    const big = resolveChipsFiniteBigAsOf(holdings)
    meta.bigAsOf = big.date
    meta.bigAsOfCoverage = big.coverage
  }
  if (useFocus || useSectorFlow || rejectedIncoming) status = 'degraded'

  let sectorFlow = useSectorFlow
    ? projectSectorFlowLastGood(
        lastGood?.sectorFlow,
        payload.meta?.sections?.sectorFlow,
        payload.date
      )
    : payload.sectorFlow
  if (useSectorFlow) meta.sections = { ...(meta.sections || {}), sectorFlow: sectorFlow.provenance }
  // Held dots come from the holdings the server derived them from (any same-code incoming row);
  // if the shown row's sector fields are not the ones every such row carries (a borrowed row, or
  // a dropped duplicate that disagrees), drop the overlay like the server does when mapping is
  // unknown.
  const sectorKey = (/** @type {any} */ row) =>
    JSON.stringify(SECTOR_FIELDS.map((k) => row?.[k] ?? null))
  const remapped = holdings
    .map(codeOf)
    .filter((code) => {
      const seen = incomingRows.filter((row) => codeOf(row) === code)
      const keys = new Set((seen.length ? seen : [null]).map(sectorKey))
      return keys.size > 1 || !keys.has(sectorKey(choices.get(code).row))
    })
    .sort()
  if (!useSectorFlow && object(sectorFlow) && remapped.length) {
    const market = { ...sectorFlow }
    delete market.heldHero
    sectorFlow = {
      ...market,
      rows: (Array.isArray(sectorFlow.rows) ? sectorFlow.rows : []).map(
        (/** @type {any} */ row) => {
          const marketRow = { ...row }
          delete marketRow.held
          return marketRow
        }
      ),
      provenance: {
        ...sectorFlow.provenance,
        portfolioOverlay: {
          status: 'unavailable',
          unresolvedCodes: remapped,
          mappingSource: null,
          errors: [{ reason: 'client-holdings-changed' }],
        },
      },
    }
    meta.sections = { ...(meta.sections || {}), sectorFlow: sectorFlow.provenance }
  }

  const lkgVersions = [
    ...borrowed.map((choice) => choice.envelope.provenance.version),
    ...(useFocus || useSectorFlow ? [lastGoodProvenance?.version] : []),
  ].filter((version) => Boolean(version) && version !== current.version)
  const version = [current.version, ...new Set(lkgVersions)].filter(Boolean).join('|lkg:')
  const data = {
    ...payload,
    holdings,
    focusSeries: useFocus
      ? {
          ...lastGood?.focusSeries,
          isFallback: true,
          provenance: { ...(lastGood?.focusSeries?.provenance || {}), clientLastGood: true },
        }
      : payload.focusSeries,
    sectorFlow,
    provenance: createChipsProvenance({
      status,
      portfolioId: current.portfolioId || lastGoodProvenance?.portfolioId,
      resolvedTradingDay,
      version: version || null,
      coverage: holdingsChanged
        ? {
            requested: requestedCodes.length,
            resolved: completeHoldings.length,
          }
        : current.coverage,
    }),
    meta,
  }
  return { data, ...result }
}

/**
 * Attach the outer diagnostic. Absent when nothing was borrowed or dropped and storage behaved
 * normally, so the projection stays the server JSON byte-for-byte.
 * @param {ReturnType<typeof projectChipsOverview>} projection
 * @param {{ read: string, persisted: string }} io
 */
export function finalizeChipsProjection(projection, { read, persisted }) {
  const used = projection.usedSections.length > 0
  const quiet =
    ['ok', 'no-history', 'request-day-mismatch'].includes(read) &&
    ['saved', 'skipped-empty'].includes(persisted)
  if (!used && quiet && projection.dropped.length === 0) return projection.data
  return {
    ...projection.data,
    meta: {
      ...(projection.data.meta || {}),
      clientLastGood: {
        used,
        sections: projection.usedSections,
        codes: projection.codes,
        ...(projection.dropped.length ? { dropped: projection.dropped } : {}),
        read,
        persisted,
      },
    },
  }
}
