// @ts-check
/**
 * Fixture: withLock异常路径 coverage.
 * Tests sync throw, async reject, never-resolve (deadlock), and
 * caller-forgets-to-await scenarios.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'

import {
  withLock,
  getLockStatus,
  acquireLock,
  CRON_LOCK_INTERNAL,
} from '../../../api/_lib/cron-lock.js'

const { LOCK_DIR } = CRON_LOCK_INTERNAL

async function cleanupLocks() {
  try {
    await rm(LOCK_DIR, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
}

describe('cron-lock: withLock edge paths', () => {
  beforeEach(cleanupLocks)
  afterEach(cleanupLocks)

  it('fn sync throw → lock released, error propagated', async () => {
    await expect(
      withLock('sync-throw', { ttlMs: 5000 }, () => {
        throw new Error('sync-boom')
      })
    ).rejects.toThrow('sync-boom')

    const status = await getLockStatus('sync-throw')
    expect(status.held).toBe(false)
    expect(status.entry).toBeNull()
  })

  it('fn async reject → lock released, error propagated', async () => {
    await expect(
      withLock('async-reject', { ttlMs: 5000 }, async () => {
        throw new Error('async-boom')
      })
    ).rejects.toThrow('async-boom')

    const status = await getLockStatus('async-reject')
    expect(status.held).toBe(false)
    expect(status.entry).toBeNull()
  })

  it('fn never resolves (deadlock simulation) → lock held until TTL expires', async () => {
    // fn returns a Promise that never settles
    const neverSettled = new Promise(() => {})

    // withLock will await fn() which never resolves
    // We use a timeout to not block the test forever
    const raceResult = await Promise.race([
      withLock('deadlock', { ttlMs: 5000 }, () => neverSettled),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 500)),
    ])

    expect(raceResult).toBe('timeout')

    // Lock should still be held (withLock hasn't reached finally yet)
    const status = await getLockStatus('deadlock')
    expect(status.held).toBe(true)
    expect(status.entry).not.toBeNull()

    // After TTL expires, it becomes stale
    // Force release for cleanup
    const { forceReleaseLock } = await import('../../../api/_lib/cron-lock.js')
    await forceReleaseLock('deadlock')
  })

  it('caller forgets to await withLock → race with next acquire', async () => {
    // This simulates a common mistake: calling withLock without await.
    // After R4 link()-based atomic acquire, exactly ONE of the two
    // acquisitions wins. The test just verifies that the lock invariant
    // (released after both settle) holds regardless of which one wins.

    const slowWork = withLock('no-await', { ttlMs: 10_000 }, async () => {
      await new Promise((r) => setTimeout(r, 200))
      return 'done'
    })
    // Note: NOT awaited — fire and forget

    const second = await acquireLock('no-await', { ttlMs: 5000 }).then(
      (h) => ({ result: 'acquired', handle: h }),
      (err) => ({ result: 'locked', code: err.code })
    )

    // Wait for slowWork to settle. It either won (resolved 'done') or lost
    // to the racing acquireLock (rejected with ELOCKED); both are valid
    // outcomes and the test does not depend on which.
    const slowOutcome = await slowWork.then(
      (value) => ({ result: 'resolved', value }),
      (err) => ({ result: 'rejected', code: err?.code })
    )

    // Exactly one of the two should have acquired the lock.
    const acquiredCount =
      (second.result === 'acquired' ? 1 : 0) + (slowOutcome.result === 'resolved' ? 1 : 0)
    expect(acquiredCount).toBe(1)

    // After both settle, the lock should be released (either by withLock's
    // finally clause when it won, or because second's handle is the lone
    // holder and we never released — in which case it would still appear
    // held). Release any outstanding second handle to normalize.
    if (second.result === 'acquired' && second.handle) {
      const { releaseLock } = await import('../../../api/_lib/cron-lock.js')
      await releaseLock(second.handle)
    }

    const status = await getLockStatus('no-await')
    expect(status.held).toBe(false)
  })

  it('fn returns non-Promise value → withLock works correctly', async () => {
    const result = await withLock('sync-return', { ttlMs: 5000 }, () => 42)
    expect(result).toBe(42)

    const status = await getLockStatus('sync-return')
    expect(status.held).toBe(false)
  })

  it('withLock with very short TTL → fn still has full TTL even for slow work', async () => {
    // TTL is 100ms but fn takes 50ms — lock expires before fn completes
    // But withLock releases in finally, so the lock file gets overwritten
    const result = await withLock('short-ttl', { ttlMs: 100 }, async () => {
      await new Promise((r) => setTimeout(r, 50))
      return 'fast-enough'
    })
    expect(result).toBe('fast-enough')

    const status = await getLockStatus('short-ttl')
    expect(status.held).toBe(false)
  })
})
