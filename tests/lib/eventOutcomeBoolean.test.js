// @ts-check
import { describe, expect, it } from 'vitest'
import {
  buildEventStockOutcomes as buildEventStockOutcomesFromUtils,
  normalizeEventStockOutcome as normalizeEventStockOutcomeFromUtils,
  normalizePriceRecord as normalizePriceRecordFromUtils,
  formatEventStockOutcomeLine as formatEventStockOutcomeLineFromUtils,
} from '../../src/lib/eventUtils.js'
import {
  normalizeEventStockOutcome as normalizeEventStockOutcomeFromEvents,
  normalizePriceRecord as normalizePriceRecordFromEvents,
  formatEventStockOutcomeLine as formatEventStockOutcomeLineFromEvents,
} from '../../src/lib/events.js'

/**
 * Audit Phase 1.5 R2 (Codex R1 P1) — `normalizeEventStockOutcome` and
 * `normalizePriceRecord` previously used bare `Number(value)` which
 * accepted boolean inputs:
 *   - `Number(false) === 0` → finite → passed as real price/changePct 0
 *   - `Number(true) === 1` → finite → passed as real price $1
 *
 * The downstream `formatEventStockOutcomeLine` was fixed in R1.5 R1 to
 * reject null/false at the formatter, but the upstream normalize already
 * converted booleans to real numerics so the formatter never saw the
 * boolean. R2 closes the trap upstream so boolean inputs collapse to
 * `null` BEFORE any finite-check or `> 0` filter sees them.
 *
 * Historically two copies of these helpers existed (`eventUtils.js` +
 * `events.js`). SWEEP-4 keeps `eventUtils.js` as the canonical source and
 * makes `events.js` re-export that implementation.
 */
describe('Audit Phase 1.5 R2 — event outcome boolean trap closure (eventUtils.js)', () => {
  const normalizeEventStockOutcome = normalizeEventStockOutcomeFromUtils
  const normalizePriceRecord = normalizePriceRecordFromUtils
  const formatEventStockOutcomeLine = formatEventStockOutcomeLineFromUtils

  it('rejects boolean changePct upstream (does NOT format as +0.0%)', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: false,
      outcomeLabel: 'supported',
    })
    expect(outcome.changePct).toBeNull()
    // Verify formatter doesn't fabricate (+0.0%)
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).not.toContain('+0.0%')
    expect(line).not.toContain('（')
  })

  it('rejects boolean true priceAtEvent / priceAtExit upstream', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: true,
      priceAtExit: true,
      outcomeLabel: 'supported',
    })
    expect(outcome.priceAtEvent).toBeNull()
    expect(outcome.priceAtExit).toBeNull()
  })

  it('rejects null priceAtEvent / priceAtExit / changePct', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: null,
      priceAtExit: null,
      changePct: null,
      outcomeLabel: 'supported',
    })
    expect(outcome.priceAtEvent).toBeNull()
    expect(outcome.priceAtExit).toBeNull()
    expect(outcome.changePct).toBeNull()
  })

  it('preserves real numeric values (zero changePct is data)', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: 0,
      outcomeLabel: 'supported',
    })
    expect(outcome.priceAtEvent).toBe(100)
    expect(outcome.priceAtExit).toBe(100)
    expect(outcome.changePct).toBe(0)
    // Formatter renders the real zero with +0.0%
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).toContain('+0.0%')
  })

  it('SWEEP-38c: rounds tiny negative changePct before choosing the display sign', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: -0.04,
      outcomeLabel: 'supported',
    })
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).toContain('+0.0%')
    expect(line).not.toContain('-0.0%')
  })

  it('normalizePriceRecord rejects boolean true (was: $1)', () => {
    const out = normalizePriceRecord({ 2330: true }, null)
    expect(out).toBeNull()
  })

  it('normalizePriceRecord rejects boolean false', () => {
    const out = normalizePriceRecord({ 2330: false }, null)
    expect(out).toBeNull()
  })

  it('normalizePriceRecord preserves real positive numerics', () => {
    const out = normalizePriceRecord({ 2330: 100, 2454: 50 }, null)
    expect(out).toEqual({ 2330: 100, 2454: 50 })
  })

  it('normalizePriceRecord drops zero and negative (existing >0 filter)', () => {
    // Pre-existing semantics: only > 0 prices accepted. Verify R2
    // helper migration didn't accidentally loosen this.
    const out = normalizePriceRecord({ 2330: 0, 2454: -10, 2603: 100 }, null)
    expect(out).toEqual({ 2603: 100 })
  })
})

describe('SWEEP-4 — normalizeEventStockOutcome per-code fallback', () => {
  const multiStockEvent = {
    pred: 'up',
    priceAtEvent: { 2330: 100, 2454: 50 },
    priceAtExit: { 2330: 110 },
  }

  it('eventUtils does not infer a missing child outcome from sibling event prices', () => {
    const outcome = normalizeEventStockOutcomeFromUtils(
      {
        code: '2454',
        name: '聯發科',
        predicted: 'up',
        outcomeLabel: 'inconclusive',
      },
      multiStockEvent
    )

    expect(outcome.actual).toBeNull()
    expect(outcome.priceAtEvent).toBeNull()
    expect(outcome.priceAtExit).toBeNull()
  })

  it('events.js re-exports the canonical implementation', () => {
    expect(normalizeEventStockOutcomeFromEvents).toBe(normalizeEventStockOutcomeFromUtils)

    const outcome = normalizeEventStockOutcomeFromEvents(
      {
        code: '2454',
        name: '聯發科',
        predicted: 'up',
        outcomeLabel: 'inconclusive',
      },
      multiStockEvent
    )

    expect(outcome.actual).toBeNull()
  })
})

describe('Audit Phase 1.5 R2 — event outcome boolean trap closure (events.js mirror)', () => {
  // Same contract on the duplicate copy in events.js.
  const normalizeEventStockOutcome = normalizeEventStockOutcomeFromEvents
  const normalizePriceRecord = normalizePriceRecordFromEvents
  const formatEventStockOutcomeLine = formatEventStockOutcomeLineFromEvents

  it('events.js rejects boolean changePct upstream', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: false,
      outcomeLabel: 'supported',
    })
    expect(outcome.changePct).toBeNull()
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).not.toContain('+0.0%')
  })

  it('events.js rejects boolean priceAtEvent / priceAtExit upstream', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: true,
      priceAtExit: true,
      outcomeLabel: 'supported',
    })
    expect(outcome.priceAtEvent).toBeNull()
    expect(outcome.priceAtExit).toBeNull()
  })

  it('events.js normalizePriceRecord rejects boolean true', () => {
    const out = normalizePriceRecord({ 2330: true }, null)
    expect(out).toBeNull()
  })

  it('events.js normalizePriceRecord rejects boolean false (Codex R3 P2 mirror)', () => {
    const out = normalizePriceRecord({ 2330: false }, null)
    expect(out).toBeNull()
  })

  it('events.js normalizePriceRecord drops zero and negative (mirror filter)', () => {
    const out = normalizePriceRecord({ 2330: 0, 2454: -10, 2603: 100 }, null)
    expect(out).toEqual({ 2603: 100 })
  })

  it('events.js preserves real changePct: 0 (mirror)', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: 0,
      outcomeLabel: 'supported',
    })
    expect(outcome.changePct).toBe(0)
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).toContain('+0.0%')
  })

  it('SWEEP-38c: events.js rounds tiny negative changePct before choosing the display sign', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: 100,
      priceAtExit: 100,
      changePct: -0.04,
      outcomeLabel: 'supported',
    })
    const line = formatEventStockOutcomeLine(outcome)
    expect(line).toContain('+0.0%')
    expect(line).not.toContain('-0.0%')
  })

  it('events.js rejects null priceAtEvent / priceAtExit / changePct (mirror)', () => {
    const outcome = normalizeEventStockOutcome({
      code: '2330',
      name: '台積電',
      predicted: 'up',
      actual: 'up',
      priceAtEvent: null,
      priceAtExit: null,
      changePct: null,
      outcomeLabel: 'supported',
    })
    expect(outcome.priceAtEvent).toBeNull()
    expect(outcome.priceAtExit).toBeNull()
    expect(outcome.changePct).toBeNull()
  })
})

// Audit Phase 1.5 R4 (Codex R3 P2) — `normalizeEventStockOutcome` falls
// back to raw parent `event.priceAtEvent` when child price is null.
// `averagePriceRecord` previously used bare `Number(true) === 1`, so
// boolean parent prices produced fake `1` average → fake `neutral`
// outcome. R4 closes `averagePriceRecord` in both copies.
import { averagePriceRecord as averagePriceRecordFromUtils } from '../../src/lib/eventUtils.js'
import { averagePriceRecord as averagePriceRecordFromEvents } from '../../src/lib/events.js'
import { normalizeEventRecord as normalizeEventRecordFromUtils } from '../../src/lib/eventUtils.js'

describe('Audit Phase 1.5 R4 — averagePriceRecord + cascade closure', () => {
  it('averagePriceRecord (eventUtils.js) rejects boolean true as fake $1', () => {
    expect(averagePriceRecordFromUtils({ 2330: true })).toBeNull()
  })

  it('averagePriceRecord (eventUtils.js) rejects boolean false', () => {
    expect(averagePriceRecordFromUtils({ 2330: false })).toBeNull()
  })

  it('averagePriceRecord (eventUtils.js) drops boolean entries from mixed input', () => {
    // 100 valid, true invalid → average of valid only.
    expect(averagePriceRecordFromUtils({ 2330: 100, 2454: true })).toBe(100)
  })

  it('averagePriceRecord (eventUtils.js) preserves real numerics', () => {
    expect(averagePriceRecordFromUtils({ 2330: 100, 2454: 50 })).toBe(75)
  })

  it('averagePriceRecord (events.js mirror) rejects boolean true', () => {
    expect(averagePriceRecordFromEvents({ 2330: true })).toBeNull()
  })

  it('averagePriceRecord (events.js mirror) preserves real numerics', () => {
    expect(averagePriceRecordFromEvents({ 2330: 100 })).toBe(100)
  })

  // Codex R3 exact cascade probe — child priceAtEvent: false → null,
  // fallback to raw parent {2330: true}, averagePriceRecord must NOT
  // produce fake $1 → fake `neutral` outcome.
  it('Codex R3 cascade: child null + parent boolean prices does NOT fabricate neutral outcome', () => {
    const out = normalizeEventRecordFromUtils({
      id: 'e',
      status: 'closed',
      stocks: ['台積電 2330'],
      pred: 'up',
      priceAtEvent: { 2330: true },
      priceAtExit: { 2330: true },
      stockOutcomes: [
        {
          code: '2330',
          predicted: 'up',
          priceAtEvent: false,
          priceAtExit: false,
          outcomeLabel: 'supported',
        },
      ],
    })
    // After R4: stockOutcome.actual must NOT be 'neutral' from fake price.
    expect(out.stockOutcomes[0].priceAtEvent).toBeNull()
    expect(out.stockOutcomes[0].priceAtExit).toBeNull()
    expect(out.stockOutcomes[0].actual).not.toBe('neutral')
  })
})

// Audit Phase 1.5 R6 (Codex R5) — close the last three boolean traps:
// events.js buildEventStockOutcomes mirror, events.js inferEventStockOutcomes,
// eventUtils.inferEventActual weighted branch.
import {
  buildEventStockOutcomes as buildEventStockOutcomesFromEvents,
  inferEventActual as inferEventActualFromEvents,
  inferEventStockOutcomes as inferEventStockOutcomesFromEvents,
} from '../../src/lib/events.js'
import { inferEventActual as inferEventActualFromUtils } from '../../src/lib/eventUtils.js'

describe('Audit Phase 1.5 R6 — events.js mirror + weighted inferEventActual', () => {
  it('events.js buildEventStockOutcomes rejects boolean true prices (Codex R5 P2)', () => {
    const out = buildEventStockOutcomesFromEvents({
      status: 'closed',
      stocks: ['台積電 2330'],
      pred: 'up',
      priceAtEvent: { 2330: true },
      priceAtExit: { 2330: true },
    })
    // After R6: no fake `neutral` outcome, no fake `priceAtEvent: 1`.
    expect(out[0].priceAtEvent).toBeNull()
    expect(out[0].priceAtExit).toBeNull()
    expect(out[0].changePct).toBeNull()
    expect(out[0].actual).not.toBe('neutral')
  })

  it('events.js buildEventStockOutcomes preserves real positive prices', () => {
    const out = buildEventStockOutcomesFromEvents({
      status: 'closed',
      stocks: ['台積電 2330'],
      pred: 'up',
      priceAtEvent: { 2330: 100 },
      priceAtExit: { 2330: 110 },
    })
    expect(out[0].priceAtEvent).toBe(100)
    expect(out[0].priceAtExit).toBe(110)
    expect(out[0].actual).toBe('up')
  })

  it('SWEEP-38c: buildEventStockOutcomes auto notes round tiny negative pct before signing', () => {
    const baseEvent = {
      status: 'closed',
      stocks: ['台積電 2330'],
      pred: 'down',
      priceAtEvent: { 2330: 100 },
      priceAtExit: { 2330: 99.96 },
    }
    const fromUtils = buildEventStockOutcomesFromUtils(baseEvent)
    const fromEvents = buildEventStockOutcomesFromEvents(baseEvent)

    expect(fromUtils[0].note).toContain('+0.0%')
    expect(fromEvents[0].note).toContain('+0.0%')
    expect(fromUtils[0].note).not.toContain('-0.0%')
    expect(fromEvents[0].note).not.toContain('-0.0%')
  })

  it('events.js inferEventStockOutcomes rejects boolean true prices (Codex R5 P3)', () => {
    const out = inferEventStockOutcomesFromEvents({ 2330: true }, { 2330: true })
    expect(out[0].outcome).toBe('inconclusive')
    expect(out[0].changePct).toBeNull()
  })

  it('events.js inferEventStockOutcomes rejects boolean false prices', () => {
    const out = inferEventStockOutcomesFromEvents({ 2330: false }, { 2330: false })
    expect(out[0].outcome).toBe('inconclusive')
  })

  it('events.js inferEventStockOutcomes still computes pct from real positive prices', () => {
    const out = inferEventStockOutcomesFromEvents({ 2330: 100 }, { 2330: 110 })
    expect(out[0].outcome).toBe('up')
    expect(out[0].changePct).toBe(10)
  })

  it('eventUtils.inferEventActual weighted branch rejects boolean prices (Codex R5 P3)', () => {
    const out = inferEventActualFromUtils({ 2330: true }, { 2330: true }, { 2330: 1 })
    // After R6: boolean prices in weighted branch fall through to
    // averagePriceRecord (now also fixed) → returns null.
    expect(out).toBeNull()
  })

  it('eventUtils.inferEventActual weighted branch still works with real prices', () => {
    const out = inferEventActualFromUtils(
      { 2330: 100, 2454: 50 },
      { 2330: 105, 2454: 60 },
      { 2330: 0.5, 2454: 0.5 }
    )
    // Weighted per-stock returns: 5% * 0.5 + 20% * 0.5 = 12.5% -> 'up'.
    expect(out).toBe('up')
  })

  it('eventUtils.inferEventActual weighted branch averages returns, not price levels', () => {
    const out = inferEventActualFromUtils(
      { 3017: 600, 3443: 20 },
      { 3017: 594, 3443: 22 },
      { 3017: 1, 3443: 1 }
    )
    expect(out).toBe('up')
  })

  it('events.js inferEventActual mirror averages returns, not price levels', () => {
    const out = inferEventActualFromEvents({ 3017: 600, 3443: 20 }, { 3017: 594, 3443: 22 })
    expect(out).toBe('up')
  })

  it('eventUtils.inferEventActual weighted branch drops boolean weight entries', () => {
    // weight for 2454 is boolean false → toNullableNumber returns null → ?? 0 → weight = 0 for that code.
    const out = inferEventActualFromUtils(
      { 2330: 100, 2454: 50 },
      { 2330: 110, 2454: 60 },
      { 2330: 1, 2454: false }
    )
    // Only 2330 contributes: pct = (110/100 - 1) * 100 = 10% → 'up'
    expect(out).toBe('up')
  })
})
