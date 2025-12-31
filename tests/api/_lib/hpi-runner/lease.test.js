import { describe, expect, it, vi } from 'vitest'
import { createSingleFlightChain } from '../../../../api/_lib/hpi-runner/io.js'
import {
  createLease,
  HEARTBEAT_MS,
  leaseIsTakeable,
  MIN_REMAINING_FOR_WRITE_MS,
  TAKEOVER_MARGIN_MS,
} from '../../../../api/_lib/hpi-runner/lease.js'
import { LEASE_MS } from '../../../../api/_lib/holdings-price-index-store.js'

const SHA = 'ab'.repeat(32)
const T0 = Date.parse('2026-09-13T00:00:00.000Z')
const plan = (over = {}) => ({
  planHash: SHA,
  portfolioId: 'golden',
  pipelineStartDate: '2026-06-01',
  calcVersion: 'hpi-v1',
  policyHash: 'cd'.repeat(32),
  revisionOf: null,
  supersedes: null,
  status: 'active',
  abandonReason: null,
  leaseOwner: 'other-run',
  leaseExpiresAt: new Date(T0 + LEASE_MS).toISOString(),
  createdAt: new Date(T0).toISOString(),
  updatedAt: new Date(T0).toISOString(),
  ...over,
})

/** a fake casPlan: a version-token store keyed by planHash; conflicts when the token is stale */
function fakeStore(initialToken = '1') {
  let token = initialToken
  const calls = []
  return {
    calls,
    get token() {
      return token
    },
    bump() {
      token = String(Number(token) + 1)
    },
    casPlan: vi.fn(async (_mode, _pid, previous, next, expected, { signal } = {}) => {
      calls.push({ previous, next, expected })
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (String(expected) !== token)
        throw Object.assign(new Error('stale token'), { code: 'VERSION_CONFLICT' })
      token = String(Number(token) + 1)
      return { key: 'k', versionToken: token }
    }),
  }
}

describe('hpi-runner · lease', () => {
  it("W3 acquisition: own lease renews; another owner's live lease is plan_busy; a lease expired by 30 s or more is taken over (29 s is still busy)", async () => {
    const store = fakeStore()
    let nowMs = T0 + 10_000
    const lease = createLease({
      mode: 'shadow',
      pid: 'golden',
      runId: 'me',
      chain: createSingleFlightChain(),
      now: () => nowMs,
      casPlanImpl: store.casPlan,
    })
    await expect(lease.acquire({ plan: plan(), versionToken: '1' })).rejects.toMatchObject({
      outcome: 'plan_busy',
    })
    nowMs = T0 + LEASE_MS + TAKEOVER_MARGIN_MS - 1
    expect(leaseIsTakeable(plan(), nowMs)).toBe(false)
    await expect(lease.acquire({ plan: plan(), versionToken: '1' })).rejects.toMatchObject({
      outcome: 'plan_busy',
    })
    nowMs = T0 + LEASE_MS + TAKEOVER_MARGIN_MS
    expect(leaseIsTakeable(plan(), nowMs)).toBe(true)
    const holder = await lease.acquire({ plan: plan(), versionToken: '1' })
    expect(holder.versionToken).toBe('2')
    expect(holder.plan.leaseOwner).toBe('me')
    expect(Date.parse(holder.plan.leaseExpiresAt) - Date.parse(holder.plan.updatedAt)).toBe(
      LEASE_MS
    )
    expect(lease.token).toBe('2')
    // own lease: renews regardless of expiry
    const own = await createLease({
      mode: 'shadow',
      pid: 'golden',
      runId: 'me',
      chain: createSingleFlightChain(),
      now: () => T0 + 1,
      casPlanImpl: fakeStore('5').casPlan,
    }).acquire({ plan: plan({ leaseOwner: 'me' }), versionToken: '5' })
    expect(own.versionToken).toBe('6')
  })

  it("W4 fencing: after a takeover the old owner's CAS with its stale token is refused and it does not re-read-and-write", async () => {
    const store = fakeStore()
    const oldOwner = createLease({
      mode: 'shadow',
      pid: 'golden',
      runId: 'old',
      chain: createSingleFlightChain(),
      now: () => T0 + 1,
      casPlanImpl: store.casPlan,
    })
    await oldOwner.acquire({ plan: plan({ leaseOwner: 'old' }), versionToken: '1' }) // token 2
    store.bump() // a takeover happened elsewhere: token is now 3
    await expect(oldOwner.renew()).rejects.toMatchObject({ outcome: 'cas_conflict' })
    expect(store.calls.filter((call) => call.expected === '2')).toHaveLength(1) // exactly one attempt with the stale token, no retry with a re-read token
    expect(oldOwner.token).toBe('2') // the holder did not advance
  })

  it('W3 write-before-renewal: the renewal runs in the chain slot with the clock read after its response; remaining < 150 s poisons the chain and the write never runs', async () => {
    const store = fakeStore()
    let nowMs = T0
    const chain = createSingleFlightChain()
    const lease = createLease({
      mode: 'shadow',
      pid: 'golden',
      runId: 'me',
      chain,
      now: () => nowMs,
      casPlanImpl: store.casPlan,
    })
    await lease.acquire({ plan: plan({ leaseOwner: 'me' }), versionToken: '1' })
    // the renewal response arrives, then the clock jumps 100 s before the check: 240 − 100 = 140 < 150
    let renewals = 0
    store.casPlan.mockImplementationOnce(async (mode, pid, previous, next, expected, options) => {
      renewals += 1
      const result = await fakeStore(String(expected)).casPlan(
        mode,
        pid,
        previous,
        next,
        expected,
        options
      )
      nowMs += 100_000
      return result
    })
    const write = vi.fn(async () => 'written')
    await expect(lease.withRenewalThen(write)).rejects.toMatchObject({ outcome: 'cas_conflict' })
    expect(renewals).toBe(1)
    expect(write).not.toHaveBeenCalled()
    expect(chain.poisoned).not.toBe(null)
    await expect(chain.run(async () => 'later')).rejects.toMatchObject({ outcome: 'cas_conflict' })
    // a healthy renewal: remaining is the full lease, the write runs with the new holder in the same slot
    const store2 = fakeStore()
    const chain2 = createSingleFlightChain()
    const lease2 = createLease({
      mode: 'shadow',
      pid: 'golden',
      runId: 'me',
      chain: chain2,
      now: () => T0,
      casPlanImpl: store2.casPlan,
    })
    await lease2.acquire({ plan: plan({ leaseOwner: 'me' }), versionToken: '1' })
    expect(await lease2.withRenewalThen(async (holder) => holder.versionToken)).toBe('3')
    expect(MIN_REMAINING_FOR_WRITE_MS).toBe(150_000)
  })

  it('B20 heartbeat: one renewal per interval, ticks coalesce while a renewal is in flight, a failed tick poisons the chain, stop clears the interval', async () => {
    vi.useFakeTimers()
    try {
      const store = fakeStore()
      let release = null
      store.casPlan.mockImplementation(async (_m, _p, _prev, _next, expected) => {
        if (String(expected) !== store.token)
          throw Object.assign(new Error('stale'), { code: 'VERSION_CONFLICT' })
        await new Promise((resolve) => {
          release = resolve
        })
        store.bump()
        return { key: 'k', versionToken: store.token }
      })
      const chain = createSingleFlightChain()
      const lease = createLease({
        mode: 'shadow',
        pid: 'golden',
        runId: 'me',
        chain,
        now: () => T0,
        casPlanImpl: store.casPlan,
      })
      const acquiring = lease.acquire({ plan: plan({ leaseOwner: 'me' }), versionToken: '1' })
      await vi.advanceTimersByTimeAsync(0)
      release()
      await acquiring
      const errors = []
      lease.startHeartbeat({ onError: (error) => errors.push(error) })
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS) // tick 1 starts (held)
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2) // ticks 2, 3 coalesce: nothing new is queued
      expect(store.casPlan).toHaveBeenCalledTimes(2) // acquisition + one in-flight renewal
      release()
      await vi.advanceTimersByTimeAsync(0) // tick 1 completes
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS) // tick 4 starts (held)
      expect(store.casPlan).toHaveBeenCalledTimes(3)
      release()
      await vi.advanceTimersByTimeAsync(0) // tick 4 completes; nothing in flight
      // a takeover elsewhere while idle: the next tick's expected token is stale → conflict → poison
      store.bump()
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS)
      await vi.advanceTimersByTimeAsync(0)
      expect(errors).toHaveLength(1)
      expect(chain.poisoned).toMatchObject({ outcome: 'cas_conflict' })
      lease.stopHeartbeat()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
