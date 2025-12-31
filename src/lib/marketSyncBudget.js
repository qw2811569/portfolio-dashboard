// @ts-check

// Shared by every automatic caller, including forced self-heal. Reserve before
// fetching so rejects, cancellation and reload cannot erase an attempt.
export const MARKET_SYNC_BUDGET_KEY = 'pf-market-auto-attempts-v1'
export const MARKET_SYNC_WINDOW_MS = 15 * 60 * 1000
export const MARKET_SYNC_MAX_ATTEMPTS = 4
export const MARKET_SYNC_BACKOFF_MS = 30 * 1000

export function readMarketSyncBudget(storage = globalThis.localStorage) {
  try {
    return JSON.parse(storage.getItem(MARKET_SYNC_BUDGET_KEY) || 'null')
  } catch {
    return { invalid: true }
  }
}

export function marketSyncBudgetDecision(record, now = new Date()) {
  const current = now.getTime()
  if (!Number.isFinite(current)) return { allowed: false, reason: 'invalid-clock' }
  if (!record) return { allowed: true, reason: 'retry-ready', delayMs: 0 }
  const start = Date.parse(record.windowStartedAt)
  const last = Date.parse(record.lastAttemptAt)
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(last) ||
    !Number.isInteger(record.attempts) ||
    record.attempts < 1
  )
    return { allowed: true, reason: 'repair-budget', delayMs: 0 }
  if (current - start >= MARKET_SYNC_WINDOW_MS)
    return { allowed: true, reason: 'retry-ready', delayMs: 0 }
  const next =
    record.attempts >= MARKET_SYNC_MAX_ATTEMPTS
      ? start + MARKET_SYNC_WINDOW_MS
      : last + MARKET_SYNC_BACKOFF_MS * 2 ** (record.attempts - 1)
  const delayMs = Math.max(0, next - current)
  return { allowed: delayMs === 0, reason: delayMs ? 'backoff' : 'retry-ready', delayMs }
}

export function reserveMarketSyncAttempt(now = new Date(), storage = globalThis.localStorage) {
  try {
    const previous = readMarketSyncBudget(storage)
    const start = previous && Date.parse(previous.windowStartedAt)
    const reuse = Number.isFinite(start) && now.getTime() - start < MARKET_SYNC_WINDOW_MS
    const record = {
      windowStartedAt: reuse ? previous.windowStartedAt : now.toISOString(),
      lastAttemptAt: now.toISOString(),
      attempts: reuse && Number.isInteger(previous.attempts) ? previous.attempts + 1 : 1,
    }
    storage.setItem(MARKET_SYNC_BUDGET_KEY, JSON.stringify(record))
    if (storage.getItem(MARKET_SYNC_BUDGET_KEY) !== JSON.stringify(record))
      return { ok: false, record: null }
    return { ok: true, record }
  } catch {
    return { ok: false, record: null }
  }
}
