import { PORTFOLIOS_KEY } from '../constants.js'
import { formatTaipeiMonthDayClock } from './datetime.js'

export const TRACKED_STOCKS_SYNC_EVENT = 'pf-tracked-stocks-sync'
export const TRACKED_STOCKS_SYNC_DEBOUNCE_MS = 5000
export const TRACKED_STOCKS_SYNC_STALE_MS = 24 * 60 * 60 * 1000
export const TRACKED_STOCKS_SYNC_GATE_STALE_MS = 7 * 24 * 60 * 60 * 1000

function toStorage() {
  if (typeof localStorage === 'undefined') return null
  return localStorage
}

function toMillis(value) {
  const time = Date.parse(String(value || ''))
  return Number.isFinite(time) ? time : 0
}

function normalizeText(value) {
  return String(value || '').trim()
}

function emitTrackedStocksSyncEvent(portfolioId, state) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(
    new CustomEvent(TRACKED_STOCKS_SYNC_EVENT, {
      detail: {
        portfolioId,
        state,
      },
    })
  )
}

export function getTrackedStocksSyncStorageKey(portfolioId) {
  const normalizedPortfolioId = normalizeText(portfolioId)
  return normalizedPortfolioId ? `pf-${normalizedPortfolioId}-tracked-sync-v1` : ''
}

export function collectTrackedStocksFromHoldings(holdings = []) {
  const deduped = []
  const seen = new Set()

  for (const item of Array.isArray(holdings) ? holdings : []) {
    const code = normalizeText(item?.code)
    const name = normalizeText(item?.name)
    const type = normalizeText(item?.type) || '股票'

    if (!code || !name || seen.has(code)) continue
    seen.add(code)
    deduped.push({ code, name, type })
  }

  return deduped
}

export function normalizeTrackedStocksSyncState(value, portfolioId = '') {
  const normalizedPortfolioId = normalizeText(
    value?.portfolioId || portfolioId || value?.pid || value?.portfolio
  )
  if (!normalizedPortfolioId) return null

  return {
    portfolioId: normalizedPortfolioId,
    status: normalizeText(value?.status) || '',
    lastAttemptAt: normalizeText(value?.lastAttemptAt) || null,
    lastSyncedAt: normalizeText(value?.lastSyncedAt) || null,
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    totalTracked: Math.max(0, Number(value?.totalTracked) || 0),
    source: normalizeText(value?.source) || '',
    lastError: normalizeText(value?.lastError) || '',
    errorStatus:
      value?.errorStatus === 'offline' || value?.errorStatus === '5xx'
        ? value.errorStatus
        : Number(value?.errorStatus) || null,
  }
}

// Client opt-out only, never server ownership evidence. Missing metadata retains the
// legacy route until existing p-* / 示範乙 identities can be migrated together (#1477).
export function shouldSkipTrackedStocksSync(portfolioId, storage = toStorage()) {
  const id = String(portfolioId || '').trim()
  if (!id || !storage) return false
  try {
    const registry = JSON.parse(storage.getItem(PORTFOLIOS_KEY) || 'null')
    if (!Array.isArray(registry)) return false
    // A stale tab can overwrite the registry and drop a newly created portfolio.
    // Never turn that lost opt-out record into permission to start uploading.
    const entry = registry.find((item) => item?.id === id)
    return !entry || entry.trackedStocksLocalOnly === true
  } catch {
    return false
  }
}

export function readTrackedStocksSyncState(portfolioId, storage = toStorage()) {
  const key = getTrackedStocksSyncStorageKey(portfolioId)
  if (!key || !storage || shouldSkipTrackedStocksSync(portfolioId, storage)) return null

  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    return normalizeTrackedStocksSyncState(JSON.parse(raw), portfolioId)
  } catch {
    return null
  }
}

export function writeTrackedStocksSyncState(
  portfolioId,
  value,
  { storage = toStorage(), emit = true } = {}
) {
  if (shouldSkipTrackedStocksSync(portfolioId, storage)) return null
  const key = getTrackedStocksSyncStorageKey(portfolioId)
  const normalized = normalizeTrackedStocksSyncState(value, portfolioId)
  if (!key || !normalized || !storage) return normalized

  try {
    storage.setItem(key, JSON.stringify(normalized))
  } catch {
    // best-effort local sync state persistence
  }

  if (emit) emitTrackedStocksSyncEvent(normalized.portfolioId, normalized)
  return normalized
}

export function formatTrackedStocksSyncTime(value) {
  const millis = toMillis(value)
  if (!millis) return ''
  // SWEEP-45: canonical Taipei stamp so a midnight sync ("已同步 06/15 00:07") never renders the
  // CI/VM h24 "24:07". formatTaipeiMonthDayClock is viewer-TZ-forced (keeps the timezone test green).
  return formatTaipeiMonthDayClock(new Date(millis), { padDate: true })
}

export function resolveTrackedStocksSyncBadge(
  state,
  { now = Date.now(), staleMs = TRACKED_STOCKS_SYNC_STALE_MS } = {}
) {
  const normalized = normalizeTrackedStocksSyncState(state)
  if (!normalized) return null

  if (normalized.status === 'failed') {
    const lastAttemptLabel = formatTrackedStocksSyncTime(
      normalized.lastAttemptAt || normalized.lastSyncedAt
    )
    return {
      status: 'failed',
      label: lastAttemptLabel ? `同步失敗 ${lastAttemptLabel}` : '同步失敗',
      title: normalized.lastError || '追蹤清單同步失敗',
    }
  }

  if (!normalized.lastSyncedAt) {
    const lastAttemptLabel = formatTrackedStocksSyncTime(normalized.lastAttemptAt)
    if (lastAttemptLabel) {
      return {
        status: 'stale',
        label: `同步中 ${lastAttemptLabel}`,
        title: '追蹤清單同步中',
      }
    }

    return {
      status: 'missing',
      label: '尚未同步',
      title: '追蹤清單尚未同步',
    }
  }

  const ageMs = Math.max(0, Number(now) - toMillis(normalized.lastSyncedAt))
  const lastSyncedLabel = formatTrackedStocksSyncTime(normalized.lastSyncedAt)

  if (ageMs > staleMs) {
    return {
      status: 'stale',
      label: `上次同步 ${lastSyncedLabel}`,
      title: '追蹤清單同步已偏舊',
    }
  }

  return {
    status: 'fresh',
    label: `已同步 ${lastSyncedLabel}`,
    title: '追蹤清單已完成同步',
  }
}
