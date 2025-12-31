import { describe, expect, it } from 'vitest'
import { predictEventDirection } from '../../src/lib/eventPredictionEngine.js'

/**
 * Locks the CURRENT, dishonest-if-unstated state: the engine does not learn.
 *
 * `historicalAccuracy` has no producer anywhere in src/ or api/, and the branch
 * that reads it only appends a reason string — it never touches `score`, which
 * is the sole input to `direction` and `confidence`.
 *
 * This test is deliberately self-deleting. When the feedback loop is actually
 * wired (docs/decisions/2026-08-30-event-prediction-self-evolution-loop.md), it
 * MUST go red — a green run after that work would mean the new coefficient is
 * decoration too, which is the exact thing that decision exists to kill.
 */
describe('eventPredictionEngine · the feedback loop is not wired', () => {
  const event = { title: '法說會前擴產訂單', type: '擴產', stocks: ['2330'], date: '2026-08-28' }

  it.each([
    ['absent', {}],
    ['below the branch threshold', { historicalAccuracy: 0.3 }],
    ['just above it', { historicalAccuracy: 0.61 }],
    ['perfect', { historicalAccuracy: 1 }],
    ['zero', { historicalAccuracy: 0 }],
  ])('produces the same direction and confidence when accuracy is %s', (_label, extra) => {
    const baseline = predictEventDirection(event, { revenueYoY: 12, foreignFlow: 5000 })
    const withAccuracy = predictEventDirection(event, {
      revenueYoY: 12,
      foreignFlow: 5000,
      ...extra,
    })
    expect(withAccuracy.direction).toBe(baseline.direction)
    expect(withAccuracy.confidence).toBe(baseline.confidence)
  })

  it('marks the accuracy line as not counted, so the reason cannot read as evidence', () => {
    const result = predictEventDirection(event, {
      revenueYoY: 12,
      foreignFlow: 5000,
      historicalAccuracy: 0.8,
    })
    const line = result.reasons.find((reason) => reason.includes('歷史同類事件準確度'))
    expect(line).toBeDefined()
    // Without this, a reader (or an LLM summarising the reasons) takes a line
    // that changed nothing as a factor that drove the call.
    expect(line).toContain('未計入分數')
  })

  it('has no producer: the only call site never supplies historicalAccuracy', async () => {
    // A syntactic anchor, not a claim. If a producer appears, this goes red and
    // whoever added it must come here and wire the score properly.
    const { readFileSync } = await import('node:fs')
    const store = readFileSync('src/stores/eventStore.js', 'utf8')
    expect(store).toContain('predictAllEvents')
    expect(store).not.toContain('historicalAccuracy')
  })
})
