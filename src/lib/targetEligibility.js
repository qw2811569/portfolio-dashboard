// @ts-check
import { isSkippedTargetPriceInstrumentType } from './instrumentTypes.js'
import { parseFormattedNumber } from './numericUtils.js'
import { calendarDaysBetween, formatTaipeiDate } from './datetime.js'
import { computeFreshnessGrade, TARGETS_FRESHNESS_THRESHOLDS } from './dateUtils.js'

export const TARGET_PRICE_STALE_DAYS = 90

/** @param {unknown} ageDays */
export function isTargetPriceStale(ageDays) {
  return (
    typeof ageDays === 'number' && Number.isFinite(ageDays) && ageDays > TARGET_PRICE_STALE_DAYS
  )
}

/** @param {unknown} ageDays */
export function formatTargetPriceStaleLabel(ageDays) {
  return isTargetPriceStale(ageDays) ? `已過 ${TARGET_PRICE_STALE_DAYS} 天，只供參考` : ''
}

/** Report calendar days only: no timestamps, month precision or collection-date fallback. */
/** @param {unknown} value */
export function parseTargetReportDay(value) {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})([-/])(\d{2})\2(\d{2})$/.exec(value.trim())
  if (!match) return null
  const [, year, , month, day] = match
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`)
  const key = `${year}-${month}-${day}`
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key ? key : null
}

/** @param {string | Date | null | undefined} today */
function clockDay(today) {
  if (today == null) return parseTargetReportDay(formatTaipeiDate(new Date()))
  if (today instanceof Date)
    return Number.isFinite(today.getTime()) ? parseTargetReportDay(formatTaipeiDate(today)) : null
  return parseTargetReportDay(today)
}

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}
/** @param {unknown} value */
function positive(value) {
  const n = parseFormattedNumber(value)
  return n != null && n > 0 ? n : null
}

/** Reviewed aliases require an explicit review; whitespace alone is canonical here. */
/** @param {unknown} value */
export function targetFirmIdentity(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '') : ''
}

/** @param {unknown} value */
export function isIdentifiableTargetFirm(value) {
  const firm = text(value)
  return (
    Boolean(firm) &&
    !/^(?:外資|匿名外資|某外資|公開來源|公開報告|手動|手動輸入|OCR|RSS|本次深度研究|歷史 ?PE.*|PER.*|aggregate|cnyes|鉅亨網?|工商時報|經濟日報|中央社|市場共識.*)$/i.test(
      firm
    )
  )
}

/** @param {any} [row] */
export function targetReportSource(row = {}) {
  const value = text(row?.sourceUrl || row?.reportUrl || row?.url || row?.provenance?.sourceUrl)
  return /^https?:\/\/[^\s]+$/i.test(value)
    ? value
    : text(row?.sourceDocumentId || row?.provenance?.sourceDocumentId)
}

/** @param {any} [row] @param {{code?: string, today?: string | Date | null}} [options] */
export function qualifyTargetReport(row = {}, { code = '', today = null } = {}) {
  const value = positive(row?.target ?? row?.targetPrice)
  const date = parseTargetReportDay(row?.date)
  const day = clockDay(today)
  const source = targetReportSource(row)
  const firm = targetFirmIdentity(row?.firm)
  const provenance = row?.provenance
  const binding = provenance?.binding
  const normalizedCode = text(String(code || row?.code || ''))
  const kind = text(row?.targetType || row?.kind)
  const dateStatus = !day
    ? 'invalid'
    : !date
      ? row?.date
        ? 'invalid'
        : 'unknown'
      : date > day
        ? 'invalid'
        : 'valid'
  // No individual source-verified records are trusted until the authority registry exists.
  const ownerAttested =
    provenance?.evidenceKind === 'owner-attested' &&
    provenance?.ingestionChannel === 'owner-form' &&
    provenance?.attestedBy === 'owner' &&
    Boolean(provenance?.attestationId) &&
    binding?.code === normalizedCode &&
    targetFirmIdentity(binding?.firm) === firm &&
    positive(binding?.target) === value &&
    parseTargetReportDay(binding?.reportDate) === date &&
    binding?.source === source
  const eligible =
    value != null &&
    dateStatus === 'valid' &&
    isIdentifiableTargetFirm(firm) &&
    Boolean(source) &&
    Boolean(normalizedCode) &&
    ownerAttested &&
    !['aggregate', 'per-band', 'historical-per-band'].includes(kind) &&
    row?.conflict !== true &&
    row?.possiblySuperseded !== true
  return {
    row,
    value,
    date,
    firm,
    source,
    eligible,
    dateStatus:
      row?.conflict === true && dateStatus === 'valid' && isIdentifiableTargetFirm(firm)
        ? 'conflict'
        : eligible
          ? 'verified'
          : dateStatus === 'invalid'
            ? 'invalid'
            : 'unknown',
    evidenceKind: eligible ? 'owner-attested' : 'unknown',
    dateEvidenceKind:
      ownerAttested &&
      dateStatus === 'valid' &&
      value != null &&
      Boolean(source) &&
      Boolean(normalizedCode)
        ? 'owner-attested'
        : 'unknown',
    ageDays: date ? calendarDaysBetween(date, day) : null,
  }
}

/** Statistics have their own as-of, source and sample binding; never a report-date fallback. */
/** @param {any} [aggregate] @param {{code?: string, today?: string | Date | null}} [options] */
export function qualifyTargetAggregate(aggregate = null, { code = '', today = null } = {}) {
  if (!aggregate || typeof aggregate !== 'object') return null
  const provenance = aggregate.provenance
  const date = parseTargetReportDay(aggregate.rateDate)
  const value = positive(aggregate.avgTarget ?? aggregate.meanTarget ?? aggregate.medianTarget)
  const count = positive(aggregate.firmsCount ?? aggregate.numEst ?? aggregate.coverageCount)
  const source = targetReportSource(aggregate)
  const binding = provenance?.binding
  const day = clockDay(today)
  if (
    provenance?.evidenceKind !== 'verified-statistic' ||
    !day ||
    !date ||
    date > day ||
    value == null ||
    count == null ||
    !Number.isInteger(count) ||
    !source ||
    !text(provenance.sampleScope) ||
    !text(code) ||
    binding?.code !== code ||
    binding?.source !== source ||
    binding?.asOf !== date ||
    positive(binding?.value) !== value ||
    binding?.sampleCount !== count
  )
    return null
  return {
    ...aggregate,
    value,
    date,
    count,
    source,
    evidenceKind: 'verified-statistic',
    ageDays: calendarDaysBetween(date, clockDay(today)),
  }
}

/** @param {any} [dossier] @param {{today?: string | Date | null}} [options] */
export function readTargetEligibility(dossier = {}, { today = null } = {}) {
  const code = text(dossier?.code || dossier?.position?.code)
  /** @type {any[]} */
  const targets = Array.isArray(dossier?.targets)
    ? dossier.targets
    : Array.isArray(dossier?.targets?.reports)
      ? dossier.targets.reports
      : []
  const rows = targets.map((row) => qualifyTargetReport(row, { code, today }))
  /** @type {Map<string, any[]>} */
  const groups = new Map()
  for (const row of rows.filter((row) => row.eligible)) {
    const group = groups.get(row.firm) || []
    group.push(row)
    groups.set(row.firm, group)
  }
  /** @type {any[]} */
  const contributions = []
  for (const [firm, group] of groups) {
    /** @type {any[]} */
    const conflicts = Array.isArray(dossier?.targetConflicts) ? dossier.targetConflicts : []
    const isolated = conflicts.some(
      (item) => targetFirmIdentity(item?.firm) === firm && item?.resolved !== true
    )
    const conflict = group.some((left) =>
      group.some((right) => left.date === right.date && left.value !== right.value)
    )
    if (isolated || conflict) {
      for (const row of rows.filter((item) => item.firm === firm)) {
        row.eligible = false
        row.dateStatus = 'conflict'
      }
      continue
    }
    contributions.push([...group].sort((a, b) => b.date.localeCompare(a.date))[0])
  }
  const aggregate = qualifyTargetAggregate(
    dossier?.targetAggregate || dossier?.targets?.aggregate,
    { code, today }
  )
  const hasObservation =
    rows.some((row) => row.value != null) ||
    ['avgTarget', 'meanTarget', 'medianTarget', 'highTarget', 'max'].some((key) =>
      [dossier?.targetAggregate, dossier?.targets?.aggregate, dossier?.targets].some(
        (value) => positive(value?.[key]) != null
      )
    ) ||
    [
      dossier?.targetPrice,
      dossier?.position?.targetPrice,
      dossier?.targets?.targetPrice,
      dossier?.targetMeanPrice,
      dossier?.position?.targetMeanPrice,
    ].some((value) => positive(value) != null)
  const dates = contributions.map((row) => row.date)
  if (!dates.length && aggregate) dates.push(aggregate.date)
  const targetPresence = dates.length
    ? 'eligible-source'
    : hasObservation
      ? 'reference-only'
      : 'none'
  const freshness = dates.length
    ? computeFreshnessGrade(dates, {
        now: clockDay(today) || new Date(NaN),
        thresholds: TARGETS_FRESHNESS_THRESHOLDS,
      })
    : targetPresence === 'reference-only'
      ? 'unverified'
      : isSkippedTargetPriceInstrumentType(dossier)
        ? 'fresh'
        : 'missing'
  return { rows, contributions, aggregate, targetPresence, freshness }
}

/** @param {any} [position] @param {any} [dossier] @param {string | Date | null} [today] */
export function resolveTargetPriceAsOf(position = {}, dossier = {}, today = null) {
  const ownDate = position?.asOf || position?.priceAsOf || position?.priceDate
  const ownPrice = positive(position?.price ?? position?.currentPrice)
  const referencePrice = positive(
    dossier?.position?.price ?? dossier?.currentPrice ?? dossier?.price
  )
  const sameCode = !position?.code || !dossier?.code || position.code === dossier.code
  const referenceCode = dossier?.position?.code || dossier?.code
  const fallbackSameCode =
    sameCode &&
    (!referenceCode || !position?.code || referenceCode === position.code) &&
    (!referenceCode || !dossier?.code || referenceCode === dossier.code)
  const fallbackDate =
    fallbackSameCode && ownPrice != null && ownPrice === referencePrice
      ? dossier?.position?.asOf ||
        dossier?.position?.priceAsOf ||
        dossier?.asOf ||
        dossier?.marketAsOf
      : null
  const day = parseTargetReportDay(ownDate || fallbackDate)
  const clock = clockDay(today)
  return day && sameCode && clock && day <= clock ? day : null
}

/** @param {unknown} day */
export function formatTargetReportDay(day) {
  const key = parseTargetReportDay(day)
  if (!key) return ''
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(`${key}T00:00:00Z`)
  )
  return `${key}(${weekday})`
}

/** @param {any} consensus */
function isStatisticConsensus(consensus) {
  return consensus?.source === 'aggregate' || consensus?.evidenceKind === 'verified-statistic'
}

/** @param {any} consensus */
export function targetConsensusLabel(consensus) {
  if (!isStatisticConsensus(consensus)) return ''
  const stat =
    consensus?.statistic && typeof consensus.statistic === 'object'
      ? consensus.statistic
      : consensus
  const hasMean = positive(stat?.avgTarget) != null || positive(stat?.meanTarget) != null
  return hasMean ? '機構統計平均' : '機構統計中位數'
}

/** @param {any} consensus */
export function targetCompositionLabel(consensus) {
  if (consensus?.ownerAttestedFirmCount > 0) {
    const day = formatTargetReportDay(consensus?.latestTargetDate)
    return day
      ? `含本人登錄 ${consensus.ownerAttestedFirmCount} 家 · 報告日 ${day}`
      : `含本人登錄 ${consensus.ownerAttestedFirmCount} 家`
  }
  if (isStatisticConsensus(consensus)) {
    const stat =
      consensus?.statistic && typeof consensus.statistic === 'object'
        ? consensus.statistic
        : consensus
    const day = formatTargetReportDay(consensus?.latestTargetDate ?? stat?.date ?? stat?.rateDate)
    const count = positive(
      consensus?.coverageCount ??
        consensus?.count ??
        stat?.count ??
        stat?.firmsCount ??
        stat?.numEst
    )
    return [day ? `統計截至 ${day}` : '', count != null ? `${Math.round(count)} 家` : '']
      .filter(Boolean)
      .join('，')
  }
  return ''
}

/** @param {any} [aggregate] @param {string} [fallbackSource] */
export function formatStatisticSourceLabel(aggregate = null, fallbackSource = '') {
  const channel = String(aggregate?.provenance?.ingestionChannel || '')
    .trim()
    .toLowerCase()
  const rawUrl = String(aggregate?.sourceUrl || aggregate?.url || aggregate?.source || '').trim()
  const fallback = String(fallbackSource || '')
    .trim()
    .toLowerCase()
  if (channel === 'cnyes' || /cnyes/i.test(rawUrl) || fallback === 'cnyes') return '鉅亨網'
  return rawUrl || '來源未提供'
}

/** @param {unknown} value @param {string | Date | null} [today] */
export function isFutureTargetReportDay(value, today = null) {
  const date = parseTargetReportDay(value)
  const day = clockDay(today)
  return Boolean(date && day && date > day)
}

/** @param {unknown} value */
export function formatStatisticNumber(value) {
  const n = parseFormattedNumber(value)
  if (n == null) return ''
  return n.toLocaleString('zh-TW', {
    minimumFractionDigits: 0,
    maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
  })
}

/** @param {any} [dossier] @param {{today?: string | Date | null, consensus?: any}} [options] */
export function summarizeTargetReadForPrompt(
  dossier = {},
  { today = null, consensus = null } = {}
) {
  const state = readTargetEligibility(dossier, { today })
  const rows = state.rows.map((item) => {
    const staleLabel = item.eligible ? formatTargetPriceStaleLabel(item.ageDays) : ''
    const statusText = item.eligible
      ? `本人登錄 evidenceKind=owner-attested 報告日 ${formatTargetReportDay(item.date)}${staleLabel ? ` · ${staleLabel}` : ''}`
      : item.dateStatus === 'conflict'
        ? '同日報告數值衝突，待釐清，僅供參考，不可計算距離'
        : '報告日期不明，僅供參考，不可計算距離'
    return `${item.firm || '券商未確認'} ${item.value ?? '數值無效'}（${statusText}；${item.source || '來源未提供'}）`
  })
  const ownerAttestedFirmCount = consensus?.ownerAttestedFirmCount ?? 0
  const summary =
    ownerAttestedFirmCount > 0
      ? targetCompositionLabel(consensus)
      : consensus && isStatisticConsensus(consensus)
        ? [
            `${targetConsensusLabel(consensus)} ${formatStatisticNumber(consensus.avgTarget)} 元`,
            targetCompositionLabel(consensus),
          ]
            .filter(Boolean)
            .join(' · ')
        : consensus
          ? '可核對的統計來源'
          : state.aggregate
            ? [
                `${targetConsensusLabel(state.aggregate)} ${formatStatisticNumber(state.aggregate.value)} 元`,
                targetCompositionLabel(state.aggregate),
                formatTargetPriceStaleLabel(state.aggregate.ageDays),
              ]
                .filter(Boolean)
                .join(' · ')
            : '目前無可核對的券商共識'
  return [
    `targetPresence=${state.targetPresence}`,
    `freshness=${state.freshness}`,
    `ownerAttestedFirmCount=${ownerAttestedFirmCount}`,
    summary,
    ...rows,
  ].join('；')
}
