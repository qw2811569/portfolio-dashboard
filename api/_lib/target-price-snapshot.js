// @ts-check
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import {
  buildAnalystTargetReportFields,
  normalizeAnalystTargetItems,
} from './analyst-target-report.js'
import { dedupeTargetObservations } from '../../src/lib/targetReportMerge.js'

// Extracted from api/cron/collect-target-prices.js so BOTH the cron AND the VM analyst-reports worker can build
// the identical target-prices snapshot shape from an analyst-reports payload. The worker materializing this on
// job completion is what GUARANTEES a slow (> poll-deadline) refresh's target-prices eventually converges even
// when the cron's own poll times out into a 503 (see api/analyst-reports.js triggerVmRefresh / the 503 path).

export function buildSnapshotTargetReports(items) {
  const reports = []

  for (const item of Array.isArray(items) ? items : []) {
    const targetType = String(item?.targetType || '').trim()
    // R13: use hardened parser so `target: true / [x] / {valueOf} / Date`
    // all reject (was: minted to finite numbers via Number()).
    const target = toNullableNumber(item?.target)
    if (target == null || target <= 0) continue
    if (targetType && targetType !== 'price-target') continue

    const firm = String(item?.firm || item?.source || '公開來源').trim() || '公開來源'
    reports.push({ firm, target, ...buildAnalystTargetReportFields(item) })
  }

  return dedupeTargetObservations(reports)
}

export function normalizeTargetAggregate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  // R13: hardened across all aggregate scalar fields. Pre-R13 used
  // `Number()` directly which minted `medianTarget: [1300] → 1300`,
  // `meanTarget: true → 1`, `firmsCount: true → 1`, etc. Codex
  // reproduced the entire chain end-to-end.
  const normalized = {
    medianTarget: toNullableNumber(value.medianTarget),
    meanTarget: toNullableNumber(value.meanTarget),
    min: toNullableNumber(value.min),
    max: toNullableNumber(value.max),
    firmsCount: toNullableNumber(value.firmsCount),
    numEst: toNullableNumber(value.numEst),
    rateDate: String(value.rateDate || '').trim() || null,
  }

  if (
    normalized.medianTarget == null &&
    normalized.meanTarget == null &&
    normalized.min == null &&
    normalized.max == null &&
    normalized.firmsCount == null &&
    normalized.numEst == null &&
    normalized.rateDate == null
  ) {
    return null
  }

  return normalized
}

const STATISTIC_KEYS = [
  'medianTarget',
  'meanTarget',
  'min',
  'max',
  'firmsCount',
  'numEst',
  'rateDate',
]

/**
 * 統計只有在這裡、讀檔的那一刻，才從同一份檔的鉅亨原始紀錄拿到憑據；檔案裡存的憑據一律不算。
 * @param {any} snapshot
 */
export function withStatisticEvidence(snapshot) {
  const stored = snapshot?.targets?.aggregate
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return snapshot
  const code = String(snapshot.code || '').trim()
  const raw = { ...stored }
  delete raw.sourceUrl
  delete raw.provenance
  const items = Array.isArray(snapshot.analystReports?.items) ? snapshot.analystReports.items : []
  const matchingItems = items.filter((i) => i?.source === 'cnyes_aggregate')
  const item = matchingItems.length === 1 ? matchingItems[0] : null
  const same =
    Boolean(item) && STATISTIC_KEYS.every((k) => (item.aggregate?.[k] ?? null) === (raw[k] ?? null))
  const meanVal = toNullableNumber(raw.meanTarget)
  const medianVal = toNullableNumber(raw.medianTarget)
  const value =
    meanVal != null && meanVal > 0 ? meanVal : medianVal != null && medianVal > 0 ? medianVal : null
  const url = String(item?.url || '')
  const bound =
    Boolean(code) &&
    same &&
    url.includes(`TWS:${code}:STOCK`) &&
    Boolean(raw.rateDate) &&
    value != null
  const aggregate = bound
    ? {
        ...raw,
        sourceUrl: url,
        provenance: {
          evidenceKind: 'verified-statistic',
          ingestionChannel: 'cnyes',
          sampleScope: '鉅亨網彙整的機構目標價',
          binding: {
            code,
            source: url,
            asOf: raw.rateDate,
            value,
            sampleCount: raw.firmsCount ?? raw.numEst,
          },
        },
      }
    : raw
  return { ...snapshot, targets: { ...snapshot.targets, aggregate } }
}

export function hasUsableTargetPrice(analystPayload) {
  if (!analystPayload || typeof analystPayload !== 'object') return false
  const items = Array.isArray(analystPayload.items)
    ? normalizeAnalystTargetItems(analystPayload).items
    : []
  if (buildSnapshotTargetReports(items).length > 0) return true
  const aggregate = normalizeTargetAggregate(analystPayload.aggregate)
  if (!aggregate) return false
  return [aggregate.medianTarget, aggregate.meanTarget, aggregate.min, aggregate.max].some(
    (price) => price != null && price > 0
  )
}

export function buildTargetPriceSnapshot({ stock, analystPayload, now = new Date() }) {
  const collectedAt = now.toISOString()
  const items = Array.isArray(analystPayload?.items)
    ? normalizeAnalystTargetItems(analystPayload).items
    : []
  const reports = buildSnapshotTargetReports(items)
  const aggregate = normalizeTargetAggregate(analystPayload?.aggregate)
  const targetSource = String(analystPayload?.targetPriceSource || '').trim() || 'rss'
  const coverageState = reports.length > 0 ? 'firm-reports' : aggregate ? 'aggregate-only' : 'none'

  return {
    code: stock.code,
    name: stock.name,
    type: stock.type,
    collectedAt,
    fetchedAt: String(analystPayload?.fetchedAt || collectedAt).trim() || collectedAt,
    totalFound: Number(analystPayload?.totalFound) || items.length,
    newCount: Number(analystPayload?.newCount) || items.length,
    targets: {
      reports,
      aggregate,
      coverageState,
      updatedAt: collectedAt,
      source: targetSource,
    },
    analystReports: {
      items,
      fetchedAt: String(analystPayload?.fetchedAt || collectedAt).trim() || collectedAt,
    },
  }
}
