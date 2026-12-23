// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  MARKET_SYNC_BUDGET_KEY,
  MARKET_SYNC_MAX_ATTEMPTS,
  marketSyncBudgetDecision,
  readMarketSyncBudget,
  reserveMarketSyncAttempt,
} from '../../src/lib/marketSyncBudget.js'

function makeMemoryStorage(initial = null) {
  const map = new Map()
  if (initial != null) map.set(MARKET_SYNC_BUDGET_KEY, initial)
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  }
}

describe('lib/marketSyncBudget · session-scoped budget (D2)', () => {
  it('resets attempts and backoff immediately when both record and call have different sessions', () => {
    const start = new Date('2026-12-29T13:25:00+08:00')
    const storage = makeMemoryStorage()
    for (let i = 0; i < MARKET_SYNC_MAX_ATTEMPTS; i += 1) {
      const t = new Date(start.getTime() + i * 60_000)
      const reserved = reserveMarketSyncAttempt(t, storage, { session: '2026-12-28' })
      expect(reserved.ok).toBe(true)
      expect(reserved.record.session).toBe('2026-12-28')
    }

    const postCloseNow = new Date('2026-12-29T13:35:00+08:00')
    const sameSessionDecision = marketSyncBudgetDecision(
      readMarketSyncBudget(storage),
      postCloseNow,
      { session: '2026-12-28' }
    )
    expect(sameSessionDecision.allowed).toBe(false)
    expect(sameSessionDecision.reason).toBe('backoff')

    const newSessionDecision = marketSyncBudgetDecision(
      readMarketSyncBudget(storage),
      postCloseNow,
      { session: '2026-12-29' }
    )
    expect(newSessionDecision).toEqual({ allowed: true, reason: 'retry-ready', delayMs: 0 })

    const reservedNew = reserveMarketSyncAttempt(postCloseNow, storage, { session: '2026-12-29' })
    expect(reservedNew.ok).toBe(true)
    expect(reservedNew.record.attempts).toBe(1)
    expect(reservedNew.record.session).toBe('2026-12-29')
  })

  it('keeps the 15-minute window for legacy records without session (4 -> 5, never resets)', () => {
    const legacy = JSON.stringify({
      windowStartedAt: '2026-12-29T13:25:00+08:00',
      lastAttemptAt: '2026-12-29T13:34:00+08:00',
      attempts: 4,
    })
    const storage = makeMemoryStorage(legacy)
    const now = new Date('2026-12-29T13:35:00+08:00')

    const decision = marketSyncBudgetDecision(readMarketSyncBudget(storage), now, {
      session: '2026-12-29',
    })
    expect(decision.allowed).toBe(false)
    expect(decision.reason).toBe('backoff')

    const reserved = reserveMarketSyncAttempt(now, storage, { session: '2026-12-29' })
    expect(reserved.ok).toBe(true)
    expect(reserved.record.attempts).toBe(5)
    expect(reserved.record.session).toBe('2026-12-29')
  })

  it('handles malformed JSON or non-string session values safely without crashing', () => {
    const numericSession = JSON.stringify({
      windowStartedAt: '2026-12-29T13:25:00+08:00',
      lastAttemptAt: '2026-12-29T13:34:00+08:00',
      attempts: 4,
      session: 20261228,
    })
    const storage = makeMemoryStorage(numericSession)
    const now = new Date('2026-12-29T13:35:00+08:00')
    expect(
      marketSyncBudgetDecision(readMarketSyncBudget(storage), now, { session: '2026-12-29' })
        .allowed
    ).toBe(false)

    const corruptStorage = makeMemoryStorage('{not-json')
    expect(
      marketSyncBudgetDecision(readMarketSyncBudget(corruptStorage), now, {
        session: '2026-12-29',
      })
    ).toEqual({ allowed: true, reason: 'repair-budget', delayMs: 0 })
  })
})
