import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  _resetProvenanceWarnSeen,
  buildFinMindProvenance,
} from '../../../src/lib/dataAdapters/finmindClient.js'

function officialProvenance(source) {
  return {
    source,
    fetchedAt: '2026-05-16T08:00:00.000Z',
    freshness: 'live',
    preliminary: false,
    fallbackReason: null,
  }
}

describe('finmindClient provenance handoff', () => {
  let warnSpy

  beforeEach(() => {
    _resetProvenanceWarnSeen()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    warnSpy.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('preserves payload.provenance when present (TWSE shareholding handoff)', () => {
    const mockPayload = {
      source: 'official-shareholding',
      provenance: officialProvenance('twse'),
      rows: [{ date: '2026-05-16', foreignShareRatio: 72.4 }],
    }

    const result = buildFinMindProvenance(mockPayload, 'shareholding')

    expect(result.source).toBe('twse')
    expect(result).toBe(mockPayload.provenance)
  })

  it('falls back to source derivation when payload.provenance is missing', () => {
    const mockPayload = {
      source: 'finmind',
      fetchedAt: '2026-05-16T08:00:00.000Z',
      rows: [{ date: '2026-05-16', foreignShareRatio: 72.4 }],
    }

    const result = buildFinMindProvenance(mockPayload, 'shareholding')

    expect(result.source).toBe('finmind')
    expect(result.freshness).toBe('live')
  })

  it('preserves payload.provenance for TPEx official shareholding handoff', () => {
    const mockPayload = {
      source: 'official-shareholding',
      provenance: officialProvenance('tpex'),
      rows: [{ date: '2026-05-16', foreignShareRatio: 18.9 }],
    }

    expect(buildFinMindProvenance(mockPayload, 'shareholding').source).toBe('tpex')
  })

  it('warns and marks fallback when payload.provenance is malformed', () => {
    const mockPayload = {
      source: 'official-shareholding',
      fetchedAt: '2026-05-16T08:00:00.000Z',
      provenance: {
        source: 'twse',
        freshness: 'live',
      },
    }

    const result = buildFinMindProvenance(mockPayload, 'shareholding')

    expect(result).toMatchObject({
      source: 'fallback',
      freshness: 'fallback',
      preliminary: false,
      fallbackReason: 'invalid-provenance-shape',
      fetchedAt: '2026-05-16T08:00:00.000Z',
    })
    expect(warnSpy).toHaveBeenCalledWith(
      '[buildFinMindProvenance] invalid payload.provenance shape',
      {
        sourceType: 'string',
        sourceLen: 4,
        sourceInEnum: true,
        freshnessType: 'string',
        freshnessInEnum: true,
      }
    )
  })

  it('warn redacts raw provenance values (no token/PII leak)', () => {
    buildFinMindProvenance(
      {
        provenance: {
          source: 'token=SECRET_123 from 203.0.113.10',
          freshness: 'live-ish',
        },
      },
      'shareholding'
    )

    const [, payload] = warnSpy.mock.calls[0]
    const logged = JSON.stringify(warnSpy.mock.calls[0])
    expect(logged).not.toContain('SECRET_123')
    expect(logged).not.toContain('203.0.113.10')
    expect(payload).toMatchObject({
      sourceType: 'string',
      sourceInEnum: false,
      freshnessInEnum: false,
    })
  })

  it('rate-limits warn for same shape combo (once per session)', () => {
    buildFinMindProvenance({ provenance: { source: 'bad-1', freshness: 'live' } }, 'shareholding')
    expect(warnSpy).toHaveBeenCalledTimes(1)

    buildFinMindProvenance({ provenance: { source: 'bad-2', freshness: 'live' } }, 'shareholding')
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })

  it('different shape combos warn separately', () => {
    buildFinMindProvenance({ provenance: { source: 123, freshness: 'live' } }, 'shareholding')
    buildFinMindProvenance({ provenance: { source: 'bad', freshness: 'live' } }, 'shareholding')

    expect(warnSpy).toHaveBeenCalledTimes(2)
  })

  it('hard cap 10 warnings even with distinct shapes', () => {
    const cases = [
      { source: 'bad', freshness: 'bad' },
      { source: 'bad', freshness: 'live' },
      { source: 'bad', freshness: 123 },
      { source: 'bad', freshness: true },
      { source: 'bad', freshness: undefined },
      { source: 'bad', freshness: null },
      { source: 'bad', freshness: Symbol('freshness') },
      { source: 'bad', freshness: 1n },
      { source: 'bad', freshness: () => 'freshness' },
      { source: 'twse', freshness: 'bad' },
      { source: 123, freshness: 'bad' },
      { source: true, freshness: 'bad' },
      { source: undefined, freshness: 'bad' },
      { source: null, freshness: 'bad' },
      { source: Symbol('source'), freshness: 'bad' },
    ]

    for (const input of cases) {
      buildFinMindProvenance({ provenance: input }, 'shareholding')
    }

    expect(warnSpy).toHaveBeenCalledTimes(10)
  })
})
