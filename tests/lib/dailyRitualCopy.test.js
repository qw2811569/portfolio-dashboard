// @ts-check
import { describe, expect, it } from 'vitest'
import { RITUAL_STATE_LABELS } from '../../src/lib/dailyRitualCopy.js'

/**
 * B-016 + B-021 (full-sweep 2026-05-25 · Codex R1 coverage ask):
 * the action-oriented zh-TW labels for the 3 ritual states must live
 * in the centralized `RITUAL_STATE_LABELS.action` field, so that any
 * future surface that hardcodes the same strings would fail UI tests
 * but pass this contract test — making the centralization drift
 * detectable.
 *
 * The `english` field is the legacy state-stamp token consumed by
 * `buildRitualStatusStamp` and must stay byte-stable.
 */
describe('lib/dailyRitualCopy · RITUAL_STATE_LABELS shape', () => {
  it('exposes the WAITING shape with english + action', () => {
    expect(RITUAL_STATE_LABELS.waiting).toEqual({ english: 'WAITING', action: '先別動' })
  })

  it('exposes the PARTIAL shape with english + action', () => {
    expect(RITUAL_STATE_LABELS.partial).toEqual({ english: 'PARTIAL', action: '半套' })
  })

  it('exposes the READY shape with english + action', () => {
    expect(RITUAL_STATE_LABELS.ready).toEqual({ english: 'READY', action: '齊了' })
  })

  it('freezes the registry so accidental mutation is caught', () => {
    expect(Object.isFrozen(RITUAL_STATE_LABELS)).toBe(true)
  })

  it('exposes exactly the 3 ritual states (no extras, no drops)', () => {
    expect(Object.keys(RITUAL_STATE_LABELS).sort()).toEqual(['partial', 'ready', 'waiting'])
  })
})
