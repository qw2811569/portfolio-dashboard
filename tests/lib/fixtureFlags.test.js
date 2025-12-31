// @vitest-environment jsdom
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import {
  ACCURACY_GATE_VALUES,
  FIXTURE_FLAG_KEYS,
  MORNING_NOTE_VALUES,
  TODAY_PRIORITY_VALUES,
  VIEW_MODE_VALUES,
  getFixtureFlag,
  parseFixtureFlags,
  readFixtureFlagsFromWindow,
  resolveViewModeFlagOverride,
} from '../../src/lib/fixtureFlags.js'

/**
 * B-031 (full-sweep 2026-05-25): centralized URL fixture flag
 * parser. Tests lock the contract — legal values, normalization,
 * empty fallback, and the `useAppShellUiState` strip-list alignment.
 */
describe('lib/fixtureFlags · B-031 parser', () => {
  it('exposes the canonical 4-key flag set with the documented priority order', () => {
    // Wave 4b (B-014 design, full-sweep 2026-05-25) added `todayPriority`.
    expect([...FIXTURE_FLAG_KEYS]).toEqual([
      'accuracyGate',
      'morningNote',
      'viewMode',
      'todayPriority',
    ])
  })

  it('exposes the legal value lists', () => {
    expect([...ACCURACY_GATE_VALUES]).toEqual(['hard', 'soft', 'off'])
    expect([...MORNING_NOTE_VALUES]).toEqual(['demo', 'empty', 'off'])
    expect([...VIEW_MODE_VALUES]).toEqual(['insider', 'retail', 'owner'])
    expect([...TODAY_PRIORITY_VALUES]).toEqual(['demo', 'empty', 'off'])
  })

  // B-031 R2 (Codex R1 P3): the legal-value arrays + canonical key
  // list are frozen in code via `Object.freeze`. Lock that contract
  // here so a future contributor can't accidentally mutate the
  // exported references (e.g. `ACCURACY_GATE_VALUES.push('warn')`
  // would silently widen the legal set).
  it('R2: exported arrays + key list are frozen', () => {
    expect(Object.isFrozen(ACCURACY_GATE_VALUES)).toBe(true)
    expect(Object.isFrozen(MORNING_NOTE_VALUES)).toBe(true)
    expect(Object.isFrozen(VIEW_MODE_VALUES)).toBe(true)
    expect(Object.isFrozen(TODAY_PRIORITY_VALUES)).toBe(true)
    expect(Object.isFrozen(FIXTURE_FLAG_KEYS)).toBe(true)
  })

  it('returns all-null for null / undefined / non-URLSearchParams input', () => {
    const expectEmpty = {
      accuracyGate: null,
      morningNote: null,
      viewMode: null,
      todayPriority: null,
    }
    expect(parseFixtureFlags(null)).toEqual(expectEmpty)
    expect(parseFixtureFlags(undefined)).toEqual(expectEmpty)
    expect(parseFixtureFlags(/** @type {any} */ ({}))).toEqual(expectEmpty)
  })

  it('returns the parsed flag set when all four are supplied and legal', () => {
    const params = new URLSearchParams(
      '?accuracyGate=hard&morningNote=demo&viewMode=insider&todayPriority=demo'
    )
    expect(parseFixtureFlags(params)).toEqual({
      accuracyGate: 'hard',
      morningNote: 'demo',
      viewMode: 'insider',
      todayPriority: 'demo',
    })
  })

  it('normalizes case + whitespace', () => {
    const params = new URLSearchParams('?accuracyGate= SOFT &viewMode=Retail')
    expect(parseFixtureFlags(params)).toMatchObject({
      accuracyGate: 'soft',
      viewMode: 'retail',
    })
  })

  it('rejects illegal values without throwing — they map to null', () => {
    const params = new URLSearchParams(
      '?accuracyGate=banana&morningNote=&viewMode=corporate&todayPriority=auto'
    )
    expect(parseFixtureFlags(params)).toEqual({
      accuracyGate: null,
      morningNote: null,
      viewMode: null,
      todayPriority: null,
    })
  })

  it('ignores unrelated query keys (no cross-contamination)', () => {
    const params = new URLSearchParams('?date=2026-04-26&dailyDemoState=ready&unrelated=x')
    expect(parseFixtureFlags(params)).toEqual({
      accuracyGate: null,
      morningNote: null,
      viewMode: null,
      todayPriority: null,
    })
  })

  // Wave 4b (B-014 design): lock todayPriority parsing + getFixtureFlag access.
  it('Wave 4b: parses todayPriority=demo|empty|off case-insensitively', () => {
    expect(parseFixtureFlags(new URLSearchParams('?todayPriority=demo')).todayPriority).toBe('demo')
    expect(parseFixtureFlags(new URLSearchParams('?todayPriority=EMPTY')).todayPriority).toBe(
      'empty'
    )
    expect(parseFixtureFlags(new URLSearchParams('?todayPriority= off ')).todayPriority).toBe('off')
  })

  it('Wave 4b: getFixtureFlag returns todayPriority value', () => {
    const params = new URLSearchParams('?todayPriority=demo')
    expect(getFixtureFlag('todayPriority', params)).toBe('demo')
  })

  it('getFixtureFlag returns one named value from supplied params', () => {
    const params = new URLSearchParams('?accuracyGate=hard')
    expect(getFixtureFlag('accuracyGate', params)).toBe('hard')
    expect(getFixtureFlag('morningNote', params)).toBeNull()
  })

  it('resolveViewModeFlagOverride maps insider → insider-compressed (alias)', () => {
    expect(resolveViewModeFlagOverride('insider')).toBe('insider-compressed')
    expect(resolveViewModeFlagOverride('retail')).toBe('retail')
    expect(resolveViewModeFlagOverride('owner')).toBe('owner')
    expect(resolveViewModeFlagOverride(null)).toBeNull()
  })
})

// B-031 R2 (Codex R1 P3): direct coverage of the `window.location`
// branch (`readFixtureFlagsFromWindow` + `getFixtureFlag(name)`
// without explicit params).
describe('lib/fixtureFlags · readFixtureFlagsFromWindow + getFixtureFlag(default)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/')
  })

  it('R2: readFixtureFlagsFromWindow normalizes case + whitespace from live URL', () => {
    window.history.replaceState(
      {},
      '',
      '/portfolio/me/daily?accuracyGate= HARD &morningNote=EMPTY&viewMode=Owner'
    )
    expect(readFixtureFlagsFromWindow()).toEqual({
      accuracyGate: 'hard',
      morningNote: 'empty',
      viewMode: 'owner',
      todayPriority: null,
    })
  })

  it('R2: getFixtureFlag(name) without params reads from window.location.search', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?viewMode=insider')
    expect(getFixtureFlag('viewMode')).toBe('insider')
    expect(getFixtureFlag('accuracyGate')).toBeNull()
  })

  it('R2: readFixtureFlagsFromWindow returns all-null for empty location.search', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily')
    expect(readFixtureFlagsFromWindow()).toEqual({
      accuracyGate: null,
      morningNote: null,
      viewMode: null,
      todayPriority: null,
    })
  })
})
