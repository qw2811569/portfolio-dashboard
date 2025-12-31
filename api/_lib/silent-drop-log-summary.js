import { formatDailySnapshotDate, isIsoDate } from './daily-snapshot.js'
import {
  entryMatchesSilentDropMute,
  listActiveSilentDropMutes,
  silentDropMuteStore,
} from './silent-drop-mute-store.js'
import { SILENT_DROP_LOG_PREFIX, silentDropStore } from './silentDropLog.js'
import { resolveDegradedFreshness } from '../../src/lib/freshness.js'

export const DEFAULT_SILENT_DROP_SUMMARY_SCAN_LIMIT = 500
export const DEFAULT_SILENT_DROP_TOP_EVENT_LIMIT = 10

const SOURCE_LABELS = Object.freeze({
  twse: 'TWSE',
  tpex: 'TPEx',
  mops: 'MOPS',
  news: 'News',
  'google-news': 'Google News',
  finmind: 'FinMind',
  snapshot: 'Snapshot',
  unknown: 'Unknown',
})

const REASON_LABELS = Object.freeze({
  throttle: 'Throttle',
  '5xx': '5xx',
  '4xx': '4xx',
  timeout: 'Timeout',
  dns: 'DNS',
  network: 'Network',
  other: 'Other',
  'shape-mismatch': 'Shape mismatch',
  'fetch-failed': 'Fetch failed',
  'cache-fallback': 'Cache fallback',
  'quota-exceeded': 'Quota exceeded',
  'mops-html-throttle': 'MOPS throttle',
  'mops-5xx': 'MOPS 5xx',
  'mops-4xx': 'MOPS 4xx',
  'mops-timeout': 'MOPS timeout',
  'mops-network': 'MOPS network',
  'mops-other': 'MOPS other',
  'news-throttle': 'News throttle',
  'news-5xx': 'News 5xx',
  'news-4xx': 'News 4xx',
  'news-timeout': 'News timeout',
  'news-network': 'News network',
  'news-other': 'News other',
  unknown: 'Unknown',
})

function clampText(value, limit) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return null
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...` : text
}

function normalizeDateParam(value, now = new Date()) {
  const raw = Array.isArray(value) ? value[0] : value
  const text = String(raw || '').trim()
  if (!text || text === 'today') return formatDailySnapshotDate(now)
  if (isIsoDate(text)) return text
  throw new Error('silent drop summary date must be today or YYYY-MM-DD')
}

export function getSilentDropLogSummaryKey(date) {
  const normalized = normalizeDateParam(date)
  return `${SILENT_DROP_LOG_PREFIX}/${normalized.slice(0, 7)}/${normalized}.json`
}

function normalizeSource(value) {
  const source = clampText(value, 80)
  return source || 'unknown'
}

function labelForSource(source) {
  const normalized = String(source || 'unknown').toLowerCase()
  if (SOURCE_LABELS[normalized]) return SOURCE_LABELS[normalized]
  return normalized
    .split(/[-_\s]+/u)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ')
}

function labelForReason(reason) {
  const normalized = String(reason || 'unknown').toLowerCase()
  return REASON_LABELS[normalized] || labelForSource(normalized)
}

function normalizeNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : null
}

function normalizeIso(value) {
  const text = clampText(value, 80)
  if (!text) return null
  const time = Date.parse(text)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function incrementCount(map, key) {
  if (key == null || key === '') return
  map.set(key, (map.get(key) || 0) + 1)
}

function topCountRows(map, keyName, limit, labelFactory = null) {
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit)
    .map(([key, count]) => {
      const row = { [keyName]: key, count }
      if (typeof labelFactory === 'function') row.label = labelFactory(key)
      return row
    })
}

function percentile95(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.max(0, Math.ceil(sorted.length * 0.95) - 1)
  return sorted[index]
}

function createSourceGroup(source) {
  return {
    source,
    label: labelForSource(source),
    count: 0,
    latestAt: null,
    reasons: new Map(),
    statuses: new Map(),
    datasets: new Map(),
    codeCount: 0,
    attemptsMax: null,
    durations: [],
  }
}

function updateLatestAt(current, candidate) {
  if (!candidate) return current
  if (!current) return candidate
  return Date.parse(candidate) > Date.parse(current) ? candidate : current
}

function aggregateSourceEntry(group, entry) {
  group.count += 1
  group.latestAt = updateLatestAt(group.latestAt, normalizeIso(entry?.ts))
  incrementCount(group.reasons, clampText(entry?.reason, 160) || 'unknown')

  const status = normalizeNumber(entry?.status)
  if (status != null) incrementCount(group.statuses, status)

  const dataset = clampText(entry?.dataset, 120)
  if (dataset) incrementCount(group.datasets, dataset)

  const code = clampText(entry?.code, 40)
  if (code) group.codeCount += 1

  const attempts = normalizeNumber(entry?.attempts)
  if (attempts != null) group.attemptsMax = Math.max(group.attemptsMax || 0, attempts)

  const durationMs = normalizeNumber(entry?.durationMs)
  if (durationMs != null) group.durations.push(durationMs)
}

function serializeSourceGroup(group) {
  return {
    source: group.source,
    label: group.label,
    count: group.count,
    latestAt: group.latestAt,
    topReasons: topCountRows(group.reasons, 'reason', 5, labelForReason),
    statuses: topCountRows(group.statuses, 'status', 5),
    datasets: topCountRows(group.datasets, 'dataset', 5),
    codeCount: group.codeCount,
    attemptsMax: group.attemptsMax,
    durationMsP95: percentile95(group.durations),
  }
}

function sanitizeTopEvent(entry, mute = null) {
  const event = {
    ts: normalizeIso(entry?.ts),
    source: normalizeSource(entry?.source),
    reason: clampText(entry?.reason, 160) || 'unknown',
    status: normalizeNumber(entry?.status),
    dataset: clampText(entry?.dataset, 120),
    code: clampText(entry?.code, 40),
    attempts: normalizeNumber(entry?.attempts),
    durationMs: normalizeNumber(entry?.durationMs),
    timeoutMs: normalizeNumber(entry?.timeoutMs),
  }
  if (mute) {
    event.muted = true
    event.muteExpiresAt = mute.expiresAt || null
    event.muteAddedBy = mute.addedBy || null
  } else {
    event.muted = false
    event.muteExpiresAt = null
    event.muteAddedBy = null
  }
  return event
}

function normalizePayloadEntries(payload) {
  if (Array.isArray(payload?.entries)) return payload.entries
  if (Array.isArray(payload)) return payload
  return []
}

function normalizeReadMeta(meta) {
  const record = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  return {
    source: record.source || null,
    degraded: record.degraded === true,
    degradedReason: record.degradedReason || null,
    cacheUpdatedAt: record.cacheUpdatedAt || null,
    remoteGeneration: record.remoteGeneration == null ? null : String(record.remoteGeneration),
    writable: record.writable !== false,
  }
}

function resolveSummaryStorageMeta(payload, meta, now) {
  const readMeta = normalizeReadMeta(meta)

  // Benign clean miss: no log object, the read was not degraded, AND there is no local
  // sidecar evidence that a remote object ever existed (no prior remoteGeneration /
  // cacheUpdatedAt). That is a genuinely-empty keyspace — a fresh day or a just-flipped
  // store with no silent drops recorded yet — a valid empty state, not stale/missing
  // data. resolveDegradedFreshness would classify payload==null as
  // action:'reject'/reason:'payload-missing', which the endpoint maps to 503 and would
  // 503 the whole source-health surface (incl. mute state) on an empty day. Serve empty.
  //
  // Two cases deliberately fall through to the reject path so the endpoint still 503s:
  //   - payload==null WITH degraded=true → a degraded read found no last-known value
  //     → genuine fail-closed.
  //   - clean miss WITH a prior remoteGeneration/cacheUpdatedAt in the sidecar → the
  //     object we knew about has VANISHED → surface stale rather than hide data loss.
  // sidecar is a LOCAL witness, not durable remote truth: a prior remoteGeneration only
  // proves THIS host once observed/promoted a GCS object, not that the object truly
  // existed/vanished cluster-wide. So this discriminator can false-negative a vanished
  // object on a cold/wiped host (no sidecar) — an accepted limitation, documented here.
  const hadPriorRemote = readMeta.remoteGeneration != null || readMeta.cacheUpdatedAt != null
  if (
    payload == null &&
    readMeta.degraded !== true &&
    readMeta.source === 'remote-miss' &&
    !hadPriorRemote
  ) {
    return {
      ...readMeta,
      lastKnown: false,
      freshness: { status: 'missing', action: 'serve', asOf: null, reason: 'no-data-yet' },
    }
  }

  const freshness = resolveDegradedFreshness({
    payload,
    sidecar: {
      updatedAt: readMeta.cacheUpdatedAt,
      remoteGeneration: readMeta.remoteGeneration,
    },
    storeType: 'daily',
    now,
  })

  return {
    ...readMeta,
    lastKnown: readMeta.degraded === true && payload != null,
    freshness,
  }
}

export async function buildSilentDropLogSummary({
  date = 'today',
  now = new Date(),
  scanLimit = DEFAULT_SILENT_DROP_SUMMARY_SCAN_LIMIT,
  topEventLimit = DEFAULT_SILENT_DROP_TOP_EVENT_LIMIT,
  store = silentDropStore,
  muteStore = silentDropMuteStore,
  readOptions = {},
  muteReadOptions = {},
  envReasons = process.env.SILENCED_REASONS,
} = {}) {
  const normalizedDate = normalizeDateParam(date, now)
  const key = getSilentDropLogSummaryKey(normalizedDate)
  const [logState, muteState] = await Promise.all([
    // includeSidecarOnMiss: surface any prior remoteGeneration on a clean miss so we can
    // tell a benign empty day (no sidecar → serve 200-empty) from a vanished object
    // (sidecar present → reject/503). Forced LAST so a caller cannot pass
    // includeSidecarOnMiss:false and silently disable #500's data-loss protection.
    // TODO (race hardening): If transient 503s observed during first-append-of-day bursts,
    // consider re-reading GCS after seeing sidecar on clean miss. Second hit → 200 serve,
    // second miss → 503 vanished. Currently accepted narrow race window (self-heals next refresh).
    store.readWithMeta(key, { ...readOptions, includeSidecarOnMiss: true }),
    listActiveSilentDropMutes({
      store: muteStore,
      now,
      envReasons,
      ...muteReadOptions,
    }),
  ])
  const payload = logState?.payload ?? null
  const storage = resolveSummaryStorageMeta(payload, logState?.meta, now)
  const entries = normalizePayloadEntries(payload)
  const totalEntries = entries.length
  const limit = Math.max(1, Math.round(Number(scanLimit) || DEFAULT_SILENT_DROP_SUMMARY_SCAN_LIMIT))
  const scanned = entries.slice(-limit)
  const groups = new Map()
  const alarmGroups = new Map()
  const activeMutes = Array.isArray(muteState?.activeMutes) ? muteState.activeMutes : []
  const eventMuteMatches = new Map()

  for (const entry of scanned) {
    const source = normalizeSource(entry?.source)
    if (!groups.has(source)) groups.set(source, createSourceGroup(source))
    aggregateSourceEntry(groups.get(source), entry)

    const matchedMute = activeMutes.find((mute) => entryMatchesSilentDropMute(entry, mute)) || null
    if (matchedMute) {
      eventMuteMatches.set(entry, matchedMute)
      continue
    }
    if (!alarmGroups.has(source)) alarmGroups.set(source, createSourceGroup(source))
    aggregateSourceEntry(alarmGroups.get(source), entry)
  }

  function serializeSortedGroups(sourceGroups) {
    return Array.from(sourceGroups.values())
      .map(serializeSourceGroup)
      .sort((a, b) => {
        const countDiff = b.count - a.count
        if (countDiff) return countDiff
        const latestDiff = Date.parse(b.latestAt || 0) - Date.parse(a.latestAt || 0)
        if (latestDiff) return latestDiff
        return a.source.localeCompare(b.source)
      })
  }

  const sources = serializeSortedGroups(groups)
  const alarmSources = serializeSortedGroups(alarmGroups)

  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const truncatedCount = Math.max(0, Math.round(Number(payload?.truncatedCount || 0) || 0))
  const eventLimit = Math.max(
    0,
    Math.round(Number(topEventLimit) || DEFAULT_SILENT_DROP_TOP_EVENT_LIMIT)
  )

  return {
    ok: true,
    degraded: storage.degraded,
    degradedReason: storage.degradedReason,
    date: clampText(payload?.date, 10) || normalizedDate,
    key,
    generatedAt: new Date(now).toISOString(),
    totalEntries,
    truncatedCount,
    scannedEntries: scanned.length,
    alarmEntries: alarmSources.reduce((total, source) => total + source.count, 0),
    mutedEntries: eventMuteMatches.size,
    muteDegraded: muteState?.degraded === true,
    muteStorage: muteState?.storage || null,
    hasMore: totalEntries > scanned.length || truncatedCount > 0,
    sources,
    alarmSources,
    mutes: activeMutes,
    storage,
    topEvents: scanned
      .slice()
      .reverse()
      .slice(0, eventLimit)
      .map((entry) => sanitizeTopEvent(entry, eventMuteMatches.get(entry) || null)),
  }
}

export const _internal = {
  normalizeDateParam,
  labelForSource,
  labelForReason,
  sanitizeTopEvent,
}
