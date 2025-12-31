// @ts-check
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  acquireOfficialDailySlot,
  releaseOfficialDailySlot,
  _resetOfficialDailyLimiterForTest,
  _getOfficialDailyLimiterStateForTest,
  _MAX_OFFICIAL_DAILY_IN_FLIGHT_FOR_TEST,
} from '../../api/_lib/twse-official-daily-limiter.js'

describe('twse-official-daily-limiter (Wave 2 Codex Round 12 v4)', () => {
  beforeEach(() => {
    _resetOfficialDailyLimiterForTest()
  })

  afterEach(() => {
    _resetOfficialDailyLimiterForTest()
  })

  it('default cap is 4 (overridable via env)', () => {
    expect(_MAX_OFFICIAL_DAILY_IN_FLIGHT_FOR_TEST).toBe(4)
  })

  it('acquires up to cap without queuing', async () => {
    await acquireOfficialDailySlot()
    await acquireOfficialDailySlot()
    await acquireOfficialDailySlot()
    await acquireOfficialDailySlot()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    expect(_getOfficialDailyLimiterStateForTest().normalDepth).toBe(0)
  })

  it('over-cap acquires enqueue in normal pending queue', async () => {
    for (let i = 0; i < 4; i += 1) await acquireOfficialDailySlot()
    // Don't await these — they queue
    const pending5 = acquireOfficialDailySlot()
    const pending6 = acquireOfficialDailySlot()
    // Yield once for the pending promises to enqueue
    await Promise.resolve()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    expect(_getOfficialDailyLimiterStateForTest().normalDepth).toBe(2)

    releaseOfficialDailySlot()
    await pending5
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    expect(_getOfficialDailyLimiterStateForTest().normalDepth).toBe(1)

    releaseOfficialDailySlot()
    await pending6
    expect(_getOfficialDailyLimiterStateForTest().normalDepth).toBe(0)
  })

  it('handoff: release with pending does NOT decrement inFlight', async () => {
    for (let i = 0; i < 4; i += 1) await acquireOfficialDailySlot()
    const pending = acquireOfficialDailySlot()
    await Promise.resolve()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)

    // The race the handoff pattern fixes: pre-handoff, release would
    // decrement to 3, then pending.resolve() would re-increment to 4.
    // In between, a new acquire could see `inFlight < MAX` (3 < 4) and
    // increment to 4, then pending also increments to 5 — exceeding cap.
    releaseOfficialDailySlot()
    // After release, inFlight should still be 4 (handed off to pending)
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    await pending
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
  })

  it('priority active: drains high-priority queue before normal', async () => {
    for (let i = 0; i < 4; i += 1) await acquireOfficialDailySlot()
    const normal1 = acquireOfficialDailySlot({ priority: 'normal' })
    const normal2 = acquireOfficialDailySlot({ priority: 'normal' })
    const active = acquireOfficialDailySlot({ priority: 'active' })
    await Promise.resolve()
    const state = _getOfficialDailyLimiterStateForTest()
    expect(state.highPriorityDepth).toBe(1)
    expect(state.normalDepth).toBe(2)

    // Release one slot. The active (high-priority) caller MUST resolve
    // before normal1 / normal2.
    const order = []
    normal1.then(() => order.push('normal1'))
    normal2.then(() => order.push('normal2'))
    active.then(() => order.push('active'))

    releaseOfficialDailySlot()
    await active
    expect(order).toEqual(['active'])

    // Drain rest in normal FIFO order
    releaseOfficialDailySlot()
    await normal1
    releaseOfficialDailySlot()
    await normal2
    expect(order).toEqual(['active', 'normal1', 'normal2'])
  })

  it('release with empty queues decrements inFlight', async () => {
    await acquireOfficialDailySlot()
    await acquireOfficialDailySlot()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(2)
    releaseOfficialDailySlot()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(1)
    releaseOfficialDailySlot()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(0)
    // Over-release is safe (clamps at 0).
    releaseOfficialDailySlot()
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(0)
  })

  it('priority cap is shared, not separate', async () => {
    // 4 normal in-flight, then 1 active + 1 normal pending.
    for (let i = 0; i < 4; i += 1) await acquireOfficialDailySlot()
    const active = acquireOfficialDailySlot({ priority: 'active' })
    const normal = acquireOfficialDailySlot({ priority: 'normal' })
    await Promise.resolve()
    // Total inFlight must not exceed 4 even though we have 6 acquires outstanding.
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    releaseOfficialDailySlot()
    await active
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
    releaseOfficialDailySlot()
    await normal
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(4)
  })

  it('interleaving: release + new acquire race cannot exceed cap', async () => {
    for (let i = 0; i < 4; i += 1) await acquireOfficialDailySlot()
    const pending = acquireOfficialDailySlot()
    await Promise.resolve()

    // Simulate concurrent release + new acquire: kick off both before
    // microtasks drain.
    releaseOfficialDailySlot()
    // While `pending` is being resolved, a new caller arrives. With
    // handoff pattern, the new caller MUST queue (because release did
    // not decrement); without handoff, the new caller could sneak past.
    const racer = acquireOfficialDailySlot()
    await Promise.resolve()
    await pending
    // Two outstanding (the original pending now active, plus racer
    // queued). After draining microtasks, inFlight is at most 4.
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBeLessThanOrEqual(4)
    releaseOfficialDailySlot()
    await racer
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBeLessThanOrEqual(4)
  })
})
