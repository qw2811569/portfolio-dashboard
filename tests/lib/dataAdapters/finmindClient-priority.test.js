// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchFinMindDatasetState,
  _resetFinMindSlotForTest,
  _getFinMindSlotStateForTest,
  _resetActiveInFlightFinMindForTest,
  _getActiveInFlightFinMindDepthForTest,
} from '../../../src/lib/dataAdapters/finmindClient.js'

const originalFetch = global.fetch

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function defer() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Wave 4 client priority slot + active-dedupe (Codex Round 12 v4)', () => {
  beforeEach(() => {
    _resetFinMindSlotForTest()
    _resetActiveInFlightFinMindForTest()
  })

  afterEach(() => {
    _resetFinMindSlotForTest()
    _resetActiveInFlightFinMindForTest()
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('default slot cap is 6 (bumped from legacy 3)', () => {
    const state = _getFinMindSlotStateForTest()
    expect(state.maxInFlight).toBe(6)
    expect(state.inFlight).toBe(0)
  })

  // Codex Wave 4 R2 mutation gap: surviving mutation "decrement
  // finmindInFlight before calling next() during handoff" leaves
  // accounting off-by-one. The handoff pattern's correctness
  // invariant: release with a pending waiter must NOT change
  // inFlight (the slot is atomically transferred). Decrementing
  // before next() would let a subsequent acquire sneak past the
  // cap because inFlight reads as MAX-1 while the handed-off
  // promise is still about to consume the slot.
  it('handoff accounting: release+immediate-acquire under saturation cannot exceed cap', async () => {
    // Saturate the cap with 6 in-flight fetches.
    const gates = Array.from({ length: 8 }, () => defer())
    let nextGateIdx = 0
    global.fetch = vi.fn(async () => {
      const idx = nextGateIdx++
      await gates[idx].promise
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 0, investment: 0, dealer: 0 }],
        source: 'finmind',
      })
    })

    const bg = []
    for (let i = 0; i < 6; i += 1) {
      bg.push(
        fetchFinMindDatasetState(
          'news',
          `cap${i}`,
          { startDate: '2026-05-20', endDate: '2026-05-20' },
          { priority: 'normal' }
        )
      )
    }
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(_getFinMindSlotStateForTest().inFlight).toBe(6)

    // Queue a pending acquire (slot full).
    const pending = fetchFinMindDatasetState(
      'news',
      'pendingCaller',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'normal' }
    )
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(_getFinMindSlotStateForTest().normalDepth).toBe(1)
    expect(_getFinMindSlotStateForTest().inFlight).toBe(6)

    // Release one slot by resolving bg[0]. The handoff hands the
    // slot directly to `pending` — inFlight should stay at 6, NOT
    // dip to 5 then climb back. With the mutation, inFlight would
    // transiently read 5 between decrement and pending's resume,
    // letting a racing acquire sneak past.
    gates[0].resolve()
    await bg[0]
    // Drain microtasks for the pending handoff to settle in.
    for (let i = 0; i < 10; i += 1) await Promise.resolve()

    // Immediately attempt a new acquire while pending's fetch is
    // still in-flight (we never resolved gates[6]). With correct
    // handoff accounting, this new acquire must be queued (inFlight
    // is at the cap). With the mutation, it would sneak past.
    const racer = fetchFinMindDatasetState(
      'news',
      'racer',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'normal' }
    )
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    const stateNow = _getFinMindSlotStateForTest()
    // Total inFlight must never exceed cap (6). With the mutation,
    // this would be 7.
    expect(stateNow.inFlight).toBeLessThanOrEqual(6)
    // Racer should be in the pending queue (or have just been
    // picked up if pending also resolved, but its gate hasn't yet).
    expect(
      stateNow.inFlight + stateNow.normalDepth + stateNow.highPriorityDepth
    ).toBeGreaterThanOrEqual(7)

    // Drain.
    for (const g of gates) g.resolve?.()
    await Promise.all([...bg.slice(1), pending, racer])
  }, 10000)

  it('active priority drains ahead of normal pending under saturation', async () => {
    // Use 8 gates: 6 saturate + 1 pending normal + 1 pending active.
    const gates = Array.from({ length: 8 }, () => defer())
    let nextIdx = 0
    global.fetch = vi.fn(async () => {
      const idx = nextIdx++
      await gates[idx].promise
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 0, investment: 0, dealer: 0 }],
        source: 'finmind',
      })
    })

    // 6 background fetches saturate the cap. priority goes in the
    // 4th arg (options), not the 3rd (request).
    const bg = []
    for (let i = 0; i < 6; i += 1) {
      bg.push(
        fetchFinMindDatasetState(
          'news',
          `bg${i}`,
          { startDate: '2026-05-20', endDate: '2026-05-20' },
          { priority: 'normal' }
        )
      )
    }
    // Yield for the bg fetches to acquire slots.
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(_getFinMindSlotStateForTest().inFlight).toBe(6)

    // Now queue one normal + one active. priority goes in options (4th arg).
    const normal = fetchFinMindDatasetState(
      'news',
      'normalPending',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'normal' }
    )
    const active = fetchFinMindDatasetState(
      'news',
      'activePending',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    // Yield for both to queue.
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    const queueState = _getFinMindSlotStateForTest()
    expect(queueState.highPriorityDepth).toBe(1)
    expect(queueState.normalDepth).toBe(1)

    // Release one slot by resolving the first bg fetch.
    gates[0].resolve()
    await bg[0]
    // Yield for the released slot to be handed off.
    for (let i = 0; i < 10; i += 1) await Promise.resolve()

    // The active caller should now be in-flight (nextIdx incremented
    // by its fetch impl), NOT the normal one.
    // After this handoff, active has started its fetch; normal still
    // waits in queue.
    expect(_getFinMindSlotStateForTest().highPriorityDepth).toBe(0)
    expect(_getFinMindSlotStateForTest().normalDepth).toBe(1)

    // Drain everything for cleanup.
    for (const g of gates) g.resolve?.()
    await Promise.all([...bg, normal, active])
  }, 10000)

  it('active-dedupe: two concurrent calls with same shape → one upstream fetch', async () => {
    const gate = defer()
    let fetchCount = 0
    global.fetch = vi.fn(async () => {
      fetchCount += 1
      await gate.promise
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 1, investment: 2, dealer: 3 }],
        source: 'finmind',
      })
    })

    const a = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    const b = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    // Yield for the dedupe map registration.
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(_getActiveInFlightFinMindDepthForTest()).toBe(1)
    gate.resolve()
    const [stateA, stateB] = await Promise.all([a, b])
    expect(fetchCount).toBe(1)
    // Both callers got the same resolved state.
    expect(stateA.data).toEqual(stateB.data)
    // Map cleaned up after resolution.
    expect(_getActiveInFlightFinMindDepthForTest()).toBe(0)
  })

  // Codex Wave 4 R1 mutation gap: surviving mutation "add priority
  // to dedupe key". The existing two-concurrent-call test used
  // `active + active`, so collapsing or not collapsing produced the
  // same result. This test mixes priorities to lock the contract:
  //   - priority='active' caller arrives first, registers promise
  //   - priority='normal' caller arrives second with same shape
  //   - WITH correct (priority-OUT-of-key) impl: normal attaches to
  //     active's promise → 1 upstream fetch
  //   - WITH mutation (priority IN key): normal does NOT find an
  //     existing entry → fires its own fetch → 2 upstream fetches
  it('active-dedupe key omits priority: active + normal same-shape share one fetch', async () => {
    const gate = defer()
    let fetchCount = 0
    global.fetch = vi.fn(async () => {
      fetchCount += 1
      await gate.promise
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 9, investment: 1, dealer: 2 }],
        source: 'finmind',
      })
    })

    const activeCaller = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    const normalCaller = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'normal' }
    )
    // Yield for dedupe registration.
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(_getActiveInFlightFinMindDepthForTest()).toBe(1)
    gate.resolve()
    const [aState, nState] = await Promise.all([activeCaller, normalCaller])
    expect(fetchCount).toBe(1)
    expect(aState.data).toEqual(nState.data)
  })

  // Codex Wave 4 R1 mutation gap: surviving mutation "remove identity
  // guard at line 745". This test triggers the stale-finally race
  // the guard protects against:
  //   1. p1 launches (will REJECT — so no cache populated)
  //   2. Map cleared mid-flight via `_resetActiveInFlightFinMindForTest`
  //      (proxy for the production race where TTL expire or
  //      module-level reset interleaves with in-flight settle)
  //   3. p2 launched with same shape — fresh map entry
  //   4. p1 rejects; finally runs:
  //      WITH guard: no-op (map[key] is p2, not p1)
  //      WITHOUT guard: p2's entry is erased
  //   5. p3 launched with same shape:
  //      WITH guard: attaches to p2 (fetchCount stays 2)
  //      WITHOUT guard: no existing → fresh fetch (fetchCount → 3)
  it('active-dedupe identity guard: stale finally cannot erase fresher entry', async () => {
    const gates = [defer(), defer()]
    let attemptCount = 0
    global.fetch = vi.fn(async () => {
      const idx = attemptCount
      attemptCount += 1
      await gates[idx].promise
      if (idx === 0) throw new Error('p1 upstream error')
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 1, investment: 2, dealer: 3 }],
        source: 'finmind',
      })
    })

    // Step 1.
    const p1 = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    p1.catch(() => {}) // swallow
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(attemptCount).toBe(1)

    // Step 2: clear map mid-flight.
    _resetActiveInFlightFinMindForTest()

    // Step 3: launch p2 with same shape.
    const p2 = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(attemptCount).toBe(2)

    // Step 4: reject p1.
    gates[0].reject(new Error('p1 upstream error'))
    await p1.catch(() => {})
    for (let i = 0; i < 5; i += 1) await Promise.resolve()

    // Step 5: launch p3. Guard preserves p2; without guard, p3
    // would create a 3rd fetch.
    const p3 = fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    p3.catch(() => {})
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
    expect(attemptCount).toBe(2)

    // Drain.
    gates[1].resolve()
    await Promise.all([p2.catch(() => {}), p3.catch(() => {})])
  })

  it('active-dedupe key: different startDate is NOT collapsed', async () => {
    let fetchCount = 0
    global.fetch = vi.fn(async () => {
      fetchCount += 1
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 1, investment: 2, dealer: 3 }],
        source: 'finmind',
      })
    })

    await Promise.all([
      fetchFinMindDatasetState(
        'news',
        '2330',
        { startDate: '2026-05-20', endDate: '2026-05-20' },
        { priority: 'active' }
      ),
      fetchFinMindDatasetState(
        'news',
        '2330',
        // Different startDate → different dedupe key → independent fetch.
        { startDate: '2026-05-21', endDate: '2026-05-21' },
        { priority: 'active' }
      ),
    ])
    expect(fetchCount).toBe(2)
  })

  it('active-dedupe key: different dataset is NOT collapsed', async () => {
    let fetchCount = 0
    global.fetch = vi.fn(async () => {
      fetchCount += 1
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 1, investment: 2, dealer: 3 }],
        source: 'finmind',
      })
    })

    await Promise.all([
      fetchFinMindDatasetState(
        'news',
        '2330',
        { startDate: '2026-05-20', endDate: '2026-05-20' },
        { priority: 'active' }
      ),
      fetchFinMindDatasetState(
        'revenue',
        '2330',
        { startDate: '2026-05-20', endDate: '2026-05-20' },
        { priority: 'active' }
      ),
    ])
    expect(fetchCount).toBe(2)
  })

  it('active-dedupe cleanup: rejected promise releases map entry for retry', async () => {
    let attempt = 0
    global.fetch = vi.fn(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('upstream 500')
      return mockJsonResponse({
        data: [{ date: '2026-05-20', foreign: 1, investment: 2, dealer: 3 }],
        source: 'finmind',
      })
    })

    await expect(
      fetchFinMindDatasetState(
        'news',
        '2330',
        { startDate: '2026-05-20', endDate: '2026-05-20' },
        { priority: 'active' }
      )
    ).rejects.toThrow('upstream 500')

    // Map cleaned after rejection; retry can re-fetch.
    expect(_getActiveInFlightFinMindDepthForTest()).toBe(0)
    const state = await fetchFinMindDatasetState(
      'news',
      '2330',
      { startDate: '2026-05-20', endDate: '2026-05-20' },
      { priority: 'active' }
    )
    expect(attempt).toBe(2)
    expect(state.data).toBeDefined()
  })
})
