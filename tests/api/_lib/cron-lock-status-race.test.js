// @ts-check
/**
 * Fixture: getLockStatus atomic snapshot race.
 *
 * getLockStatus does a single readLockEntry + isLockStale check. It is NOT
 * an atomic snapshot — between the read and the caller's decision, another
 * process could reclaim the lock. This test probes the monotonicity and
 * TOCTOU (time-of-check-to-time-of-use) properties.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'

import {
  acquireLock,
  getLockStatus,
  forceReleaseLock,
  CRON_LOCK_INTERNAL,
} from '../../../api/_lib/cron-lock.js'

const { LOCK_DIR } = CRON_LOCK_INTERNAL
const START_TIME = Date.parse('2026-01-01T00:00:00Z')

async function cleanupLocks() {
  try {
    await rm(LOCK_DIR, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
}

describe('cron-lock: getLockStatus TOCTOU / monotonicity', () => {
  beforeEach(async () => {
    await cleanupLocks()
    // Freeze wall-clock time without replacing real I/O or timeout scheduling.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(START_TIME)
  })
  afterEach(async () => {
    vi.useRealTimers()
    await cleanupLocks()
  })

  it('status is a point-in-time snapshot, not a guarantee', async () => {
    // Acquire lock
    const handle = await acquireLock('snapshot', { ttlMs: 5000 })
    const s1 = await getLockStatus('snapshot')
    expect(s1.held).toBe(true)
    expect(s1.entry?.token).toBe(handle.token)

    // Another process could force-release between our check and action
    await forceReleaseLock('snapshot')
    const s2 = await getLockStatus('snapshot')
    expect(s2.held).toBe(false)

    // s1 and s2 are inconsistent — this is expected, NOT a bug
    // getLockStatus is explicitly "for status endpoints" (informational only)
    // Callers MUST NOT use it for synchronization decisions
  })

  it('status ageMs and expiresInMs reflect entry at read time', async () => {
    await acquireLock('timing', { ttlMs: 10_000 })
    const initial = await getLockStatus('timing')
    expect(initial.ageMs).toBe(0)
    expect(initial.expiresInMs).toBe(10_000)

    vi.setSystemTime(START_TIME + 250)
    const later = await getLockStatus('timing')
    expect(later.ageMs).toBe(250)
    expect(later.expiresInMs).toBe(9_750)
  })

  it('status after TTL expires: held=false, stale=true', async () => {
    await acquireLock('expired-status', { ttlMs: 50 })
    vi.setSystemTime(START_TIME + 100)

    const s = await getLockStatus('expired-status')
    expect(s.held).toBe(false)
    expect(s.stale).toBe(true)
    expect(s.entry).not.toBeNull() // Entry still exists on disk
    expect(s.ageMs).toBe(100)
    expect(s.expiresInMs).toBe(-50) // Negative = expired
  })

  it('status entry token changes after reclaim', async () => {
    const h1 = await acquireLock('reclaim-status', { ttlMs: 5000 })
    const s1 = await getLockStatus('reclaim-status')
    expect(s1.entry?.token).toBe(h1.token)

    await forceReleaseLock('reclaim-status')
    const h2 = await acquireLock('reclaim-status', { ttlMs: 5000 })
    const s2 = await getLockStatus('reclaim-status')
    expect(s2.entry?.token).toBe(h2.token)
    expect(s2.entry?.token).not.toBe(h1.token)
  })
})
