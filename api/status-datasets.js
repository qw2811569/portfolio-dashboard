// @ts-check
/**
 * Dataset status endpoint · Wave 6.3a.
 *
 * Surfaces a per-dataset snapshot of the day-cache + cron warmer state so
 * UI consumers (Wave 6.3b: timeline / freshness chips / homepage copy) can
 * answer "is the data current, when does the next batch arrive, and what
 * was the last warmer outcome?".
 *
 * Per dataset, returns:
 *   - cadence + uiLabel (from Wave 6.0 registry)
 *   - applicableToday (Wave 6.0 isDatasetApplicableNow with TPE calendar)
 *   - publishWindowTPE (when fresh data is expected)
 *   - coverage: day-cache stats — { has, total, hasFresh } over canonicalCacheRange
 *   - lastWarmerSuccessAt (cronLastSuccess marker · best-effort)
 *   - nextRunAtTPE (synthesized from publishWindowTPE + applicability)
 *
 * Read-only, no upstream calls. Intended for poll every 30-60s from the
 * dashboard. Wraps `withApiAuth` so cookie-less browser hits also work via
 * the localhost-bypass on the VM.
 */
import { withApiAuth } from './_lib/auth-middleware.js'
import {
  FINMIND_DATASET_KEYS,
  getFinMindDatasetConfig,
  getDatasetCadence,
  getDatasetPublishWindow,
  getDatasetUiLabel,
  getCanonicalCacheRange,
  getDatasetStatusTtlMs,
  isDatasetApplicableNow,
} from '../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { enumerateDays } from './_lib/finmind-day-cache.js'
import { readLastSuccessMarker } from '../src/lib/cronLastSuccess.js'

const DAY_CACHE_ELIGIBLE_DATASETS = new Set([
  'price',
  'institutional',
  'margin',
  'valuation',
  'shareholding',
])
const DAILY_ANALYSIS_CRON_JOB = 'generate-daily-analysis'

function isoDate(date) {
  return date.toISOString().slice(0, 10)
}

function daysAgoIso(daysBack, now) {
  const d = new Date(now)
  d.setUTCDate(d.getUTCDate() - daysBack)
  return isoDate(d)
}

function resolveRangeForDataset(dataset, now) {
  // Skip unknown datasets — the helper returns a default { days: 30 } for
  // missing configs, but we don't want to fabricate ranges for things that
  // aren't in the registry.
  if (!getFinMindDatasetConfig(dataset)) return null
  const range = getCanonicalCacheRange(dataset)
  if (!range) return null
  if (range.snapshot) return null
  if (Number.isFinite(range.days) && range.days > 0) {
    return {
      startDate: daysAgoIso(Number(range.days), now),
      endDate: isoDate(now),
      daysBack: Number(range.days),
    }
  }
  if (Number.isFinite(range.months) && range.months > 0) {
    return {
      startDate: daysAgoIso(Number(range.months) * 31, now),
      endDate: isoDate(now),
      daysBack: Number(range.months) * 31,
    }
  }
  return null
}

// Hoisted formatters — reused on every computeNextRunAtTPE call. Inside
// the day-by-day search loop these would otherwise allocate up to 366×2
// formatter instances per call (Qwen R5 finding).
const TPE_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

const TPE_WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  weekday: 'short',
})

const WEEKDAY_TO_NUMBER = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

const MAX_NEXT_RUN_SEARCH_DAYS = 366

/**
 * Compute the next TPE moment the cron will fire, honoring applicability
 * rules (monthDays / months / tradingDayOnly). Walks forward day-by-day
 * until a candidate satisfies all rules or the search budget is exhausted.
 *
 * @param {{ hour?: number, minute?: number }} publishWindow
 * @param {Date} now
 * @param {{ monthDays?: number[], months?: number[], tradingDayOnly?: boolean }} [applicability]
 * @returns {string | null}
 */
function computeNextRunAtTPE(publishWindow, now, applicability = {}) {
  if (!publishWindow || typeof publishWindow !== 'object') return null
  const hour = Number(publishWindow.hour)
  const minute = Number(publishWindow.minute)
  if (!Number.isFinite(hour)) return null

  function partsFor(date) {
    const parts = TPE_DATE_FORMATTER.formatToParts(date)
    const lookup = (type) => parts.find((p) => p.type === type)?.value
    return {
      year: Number(lookup('year')),
      month: Number(lookup('month')),
      day: Number(lookup('day')),
    }
  }

  function dayOfWeekTpe(date) {
    const wd = TPE_WEEKDAY_FORMATTER.format(date)
    return WEEKDAY_TO_NUMBER[wd] ?? 0
  }

  function satisfies(parts, dow) {
    if (Array.isArray(applicability?.monthDays) && applicability.monthDays.length > 0) {
      if (!applicability.monthDays.includes(parts.day)) return false
    }
    if (Array.isArray(applicability?.months) && applicability.months.length > 0) {
      if (!applicability.months.includes(parts.month)) return false
    }
    if (applicability?.tradingDayOnly) {
      if (dow < 1 || dow > 5) return false
    }
    return true
  }

  const minutePadded = String(Number.isFinite(minute) ? minute : 0).padStart(2, '0')
  const hourPadded = String(hour).padStart(2, '0')

  for (let offset = 0; offset <= MAX_NEXT_RUN_SEARCH_DAYS; offset += 1) {
    const candidate = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000)
    const parts = partsFor(candidate)
    const dow = dayOfWeekTpe(candidate)
    if (!satisfies(parts, dow)) continue
    const iso = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}T${hourPadded}:${minutePadded}:00+08:00`
    const candidateDate = new Date(iso)
    if (Number.isNaN(candidateDate.getTime())) continue
    if (offset === 0 && candidateDate.getTime() <= now.getTime()) continue
    return candidateDate.toISOString()
  }
  return null
}

async function readDatasetCoverage(dataset, now) {
  if (!DAY_CACHE_ELIGIBLE_DATASETS.has(dataset)) {
    return null
  }
  const range = resolveRangeForDataset(dataset, now)
  if (!range) return null
  // Per-stock coverage isn't computed here — that requires enumerating
  // tracked stocks from the blob, which belongs in the per-stock UI hook
  // (Wave 6.3b). At the dataset level we report only how many days the
  // warmer is expected to populate. `canonicalCacheRange` already exposes
  // the date span; we don't duplicate it inside coverage.
  const days = enumerateDays(range.startDate, range.endDate)
  return {
    expectedDays: days.length,
  }
}

async function buildDatasetStatus(dataset, now) {
  const config = getFinMindDatasetConfig(dataset)
  if (!config) return null

  const applicableToday = isDatasetApplicableNow(dataset, { now })
  const cadence = getDatasetCadence(dataset)
  const uiLabel = {
    'zh-TW': getDatasetUiLabel(dataset, 'zh-TW'),
    en: getDatasetUiLabel(dataset, 'en'),
  }
  const publishWindowTPE = getDatasetPublishWindow(dataset)
  // Honor applicability rules so revenue's `monthDays: [10-15]` doesn't
  // mistakenly report "tomorrow" on day 16.
  const nextRunAt = computeNextRunAtTPE(publishWindowTPE, now, config.applicability || {})
  const statusTtlMs = getDatasetStatusTtlMs(dataset)
  const coverage = await readDatasetCoverage(dataset, now)

  let lastWarmerSuccessAt = null
  let markerReadError = false
  // Data-source charter PR #4 (2026-05-24): expose binary `degraded`
  // boolean so the UI can distinguish "cron tried and failed since last
  // success" from "cron never ran" / "cron is fresh". Derived from the
  // marker's `lastAttemptStatus` + ordering, NOT from silentDropLog
  // (per Codex R1 §B.4 — silent-drop is failure-attempt observability,
  // not state).
  let degraded = false
  let lastAttemptStatus = null
  let lastAttemptAt = null
  try {
    const marker = await readLastSuccessMarker(`warm-finmind-${dataset}`, {
      access: 'private',
      logger: { warn: () => {}, error: () => {} },
    })
    // Codex 2026-05-18 audit: markCronSuccess() in src/lib/cronLastSuccess.js:213
    // writes the canonical field as `lastSuccessAt`. The reader was checking
    // `successAt` / `updatedAt` first, which means every successful warmer
    // would leave the UI showing ○ (never-warmed) forever. Prefer the canonical
    // field; keep the legacy aliases as fallback for older marker payloads.
    if (marker?.lastSuccessAt) {
      lastWarmerSuccessAt = String(marker.lastSuccessAt)
    } else if (marker?.successAt) {
      lastWarmerSuccessAt = String(marker.successAt)
    } else if (marker?.updatedAt) {
      lastWarmerSuccessAt = String(marker.updatedAt)
    }
    // PR #4: compute degraded from the SAME marker (no extra read).
    lastAttemptStatus = marker?.lastAttemptStatus || null
    lastAttemptAt = marker?.lastAttemptAt ? String(marker.lastAttemptAt) : null
    if (lastAttemptStatus === 'failed' && lastAttemptAt) {
      // Degraded only if the failure is MORE RECENT than the last success.
      // A stale failure marker followed by a fresh success means recovered.
      if (!lastWarmerSuccessAt || lastAttemptAt > lastWarmerSuccessAt) {
        degraded = true
      }
    }
  } catch {
    // Best-effort · let the endpoint stay green during a storage outage,
    // but surface `markerReadError: true` so the UI can show "freshness
    // unknown" vs "warmer never ran".
    markerReadError = true
  }

  return {
    dataset,
    cadence,
    uiLabel,
    publishWindowTPE,
    nextRunAt,
    applicableToday,
    statusTtlMs,
    canonicalCacheRange: getCanonicalCacheRange(dataset),
    coverage,
    lastWarmerSuccessAt,
    markerReadError,
    dayCacheEligible: DAY_CACHE_ELIGIBLE_DATASETS.has(dataset),
    // PR #4: binary degraded surface (true when fresh failure since last success)
    degraded,
  }
}

async function buildCronMarkerStatus(job) {
  let marker = null
  let markerReadError = false

  try {
    marker = await readLastSuccessMarker(job, {
      access: 'private',
      logger: { warn: () => {}, error: () => {} },
    })
  } catch {
    markerReadError = true
  }

  const lastSuccessAt = marker?.lastSuccessAt ? String(marker.lastSuccessAt) : null
  const lastAttemptAt = marker?.lastAttemptAt ? String(marker.lastAttemptAt) : null
  const lastAttemptStatus = marker?.lastAttemptStatus || null
  const degraded =
    lastAttemptStatus === 'failed' &&
    Boolean(lastAttemptAt) &&
    (!lastSuccessAt || lastAttemptAt > lastSuccessAt)

  return {
    job,
    lastSuccessAt,
    lastAttemptAt,
    lastAttemptStatus,
    expectedCadence: marker?.expectedCadence || null,
    skipped: marker?.skipped || null,
    markerReadError,
    degraded,
  }
}

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  const now = new Date()
  const requested = String(req.query?.dataset || '').trim()
  const datasetsToInspect = requested
    ? FINMIND_DATASET_KEYS.filter((key) => key === requested)
    : FINMIND_DATASET_KEYS

  if (requested && datasetsToInspect.length === 0) {
    return res.status(400).json({ error: `Unknown dataset: ${requested}` })
  }

  const datasets = []
  for (const key of datasetsToInspect) {
    const status = await buildDatasetStatus(key, now)
    if (status) datasets.push(status)
  }
  const dailyAnalysisCron = await buildCronMarkerStatus(DAILY_ANALYSIS_CRON_JOB)

  return res.status(200).json({
    ok: true,
    now: now.toISOString(),
    timezone: 'Asia/Taipei',
    datasets,
    cronJobs: {
      dailyAnalysis: dailyAnalysisCron,
    },
  })
}

export default withApiAuth(handler)

export const _internal = {
  resolveRangeForDataset,
  computeNextRunAtTPE,
  buildDatasetStatus,
  buildCronMarkerStatus,
  DAY_CACHE_ELIGIBLE_DATASETS,
}
