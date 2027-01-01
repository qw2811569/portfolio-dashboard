// @ts-check
import { describe, expect, it, vi } from 'vitest'

import {
  evaluateFinMindTierHealth,
  fetchFinMindUserInfo,
  runFinMindHealthCheck,
} from '../../api/cron/finmind-health.js'

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

describe('finmind-health cron helpers', () => {
  it('fetches v2 user_info with Bearer token', async () => {
    const fetchImpl = vi.fn(async (_url, init) => {
      expect(init.headers.Authorization).toBe('Bearer test-token')
      return jsonResponse({ status: 200, level_title: 'Backer' })
    })

    await expect(fetchFinMindUserInfo({ token: 'test-token', fetchImpl })).resolves.toMatchObject({
      level_title: 'Backer',
    })
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://api.web.finmindtrade.com/v2/user_info')
  })

  it('creates a Backer expiry warning marker inside 7 days', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Backer',
        BackerInfo: {
          subscription_expired_date: '2026-06-12',
        },
      },
      { now: new Date('2026-06-08T00:00:00+08:00') }
    )

    expect(markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-expiry-warning',
        levelTitle: 'Backer',
        fetchedAt: '2026-06-07T16:00:00.000Z',
      }),
    ])
    expect(markers[0].daysRemaining).toBeGreaterThan(3)
    expect(markers[0].daysRemaining).toBeLessThan(5)
  })

  // D-#137: once daysRemaining <= 0 the severity must escalate from warning → critical,
  // because the pipeline is now running on a dead tier (outage, not forecast).
  it('creates a critical expired marker when subscription is already past expiry', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Backer',
        BackerInfo: {
          subscription_expired_date: '2026-06-05',
        },
      },
      { now: new Date('2026-06-08T00:00:00+08:00') }
    )

    expect(markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-expiry-warning',
        severity: 'critical',
        levelTitle: 'Backer',
      }),
    ])
    expect(markers[0].daysRemaining).toBeLessThan(0)
  })

  it('keeps the exact expiry instant (daysRemaining == 0) at warning', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Backer',
        BackerInfo: {
          subscription_expired_date: '2026-06-08',
        },
      },
      { now: new Date('2026-06-08T00:00:00+08:00') }
    )
    expect(markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-expiry-warning',
        severity: 'warning',
        daysRemaining: 0,
      }),
    ])
  })

  it('creates a degraded marker when level_title is not Backer', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Free',
        BackerInfo: {
          subscription_expired_date: '2026-06-07',
        },
      },
      { now: new Date('2026-06-08T00:00:00+08:00') }
    )

    expect(markers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'finmind-tier-degraded',
          tier: 'Free',
          fetchedAt: '2026-06-07T16:00:00.000Z',
        }),
      ])
    )
  })

  it('creates a healthy status marker when Backer tier is current', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Backer',
        BackerInfo: {
          subscription_expired_date: '2026-07-07',
        },
      },
      { now: new Date('2026-06-08T00:00:00+08:00') }
    )

    expect(markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-status',
        status: 'healthy',
        tier: 'Backer',
        fetchedAt: '2026-06-07T16:00:00.000Z',
      }),
    ])
    expect(markers[0].daysRemaining).toBeGreaterThan(28)
  })

  it('writes warning and degraded health markers from a live user_info payload', async () => {
    const writeHealthMarker = vi.fn(async () => ({ ok: true }))
    const result = await runFinMindHealthCheck({
      token: 'test-token',
      now: new Date('2026-06-08T00:00:00+08:00'),
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          status: 200,
          level_title: 'Free',
          BackerInfo: {
            subscription_expired_date: '2026-06-07',
          },
        })
      ),
      writeHealthMarker,
    })

    expect(result.ok).toBe(true)
    // D-#137: the stable expiry marker escalates to critical after expiry. Reusing
    // the warning key ensures the health store replaces the old warning row.
    expect(result.markers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'finmind-tier-expiry-warning',
          severity: 'critical',
        }),
        expect.objectContaining({ key: 'finmind-tier-degraded' }),
      ])
    )
    expect(writeHealthMarker).toHaveBeenCalledTimes(2)
  })

  it('writes a recovered healthy status marker from a live Backer payload', async () => {
    const writeHealthMarker = vi.fn(async () => ({ ok: true }))
    const result = await runFinMindHealthCheck({
      token: 'test-token',
      now: new Date('2026-06-08T00:00:00+08:00'),
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          status: 200,
          level_title: 'Backer',
          BackerInfo: {
            subscription_expired_date: '2026-07-07',
          },
        })
      ),
      writeHealthMarker,
    })

    expect(result.ok).toBe(true)
    expect(result.markers.map((marker) => marker.key)).toEqual(['finmind-tier-status'])
    expect(writeHealthMarker).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'finmind-tier-status',
        status: 'healthy',
        fetchedAt: '2026-06-07T16:00:00.000Z',
      }),
      expect.any(Object)
    )
  })

  it.each(['SponsorYear', 'Sponsor'])(
    'treats %s without expiry date as healthy rather than degraded',
    (levelTitle) => {
      const markers = evaluateFinMindTierHealth(
        { level_title: levelTitle },
        { now: new Date('2026-12-26T07:05:00+08:00') }
      )

      expect(markers).toEqual([
        expect.objectContaining({
          key: 'finmind-tier-status',
          status: 'healthy',
          severity: 'info',
          tier: levelTitle,
          levelTitle,
          expiresAt: null,
        }),
      ])
    }
  )

  it.each([
    ['Register', 'Register'],
    ['', 'unknown'],
    ['   ', 'unknown'],
    ['Basic', 'Basic'],
  ])('creates a degraded marker for tier %j', (rawTier, expectedTier) => {
    const markers = evaluateFinMindTierHealth(
      { level_title: rawTier },
      { now: new Date('2026-12-26T07:05:00+08:00') }
    )

    expect(markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-degraded',
        severity: 'critical',
        tier: expectedTier,
        levelTitle: expectedTier,
        expiresAt: null,
      }),
    ])
  })

  it('returns markerCount 1 for SponsorYear without BackerInfo', async () => {
    const writeHealthMarker = vi.fn(async () => ({ ok: true }))
    const result = await runFinMindHealthCheck({
      token: 'test-token',
      now: new Date('2026-12-26T07:05:00+08:00'),
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          status: 200,
          level_title: 'SponsorYear',
        })
      ),
      writeHealthMarker,
    })

    expect(result.ok).toBe(true)
    expect(result.markerCount).toBe(1)
    expect(result.markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-status',
        status: 'healthy',
        severity: 'info',
        tier: 'SponsorYear',
        levelTitle: 'SponsorYear',
        expiresAt: null,
      }),
    ])
    expect(writeHealthMarker).toHaveBeenCalledTimes(1)
  })

  it('writes exactly one healthy status marker at the 7-day boundary', () => {
    const markers = evaluateFinMindTierHealth(
      {
        level_title: 'Backer',
        BackerInfo: {
          subscription_expired_date: '2027-01-12',
        },
      },
      { now: new Date('2027-01-05T00:00:00+08:00') }
    )

    expect(markers).toHaveLength(1)
    expect(markers[0]).toMatchObject({
      key: 'finmind-tier-status',
      status: 'healthy',
      severity: 'info',
      levelTitle: 'Backer',
      expiresAt: '2027-01-12',
      daysRemaining: 7,
    })
  })

  it('returns markerCount 1 for Backer without expiry date', async () => {
    const writeHealthMarker = vi.fn(async () => ({ ok: true }))
    const result = await runFinMindHealthCheck({
      token: 'test-token',
      now: new Date('2027-01-05T07:05:00+08:00'),
      fetchImpl: vi.fn(async () =>
        jsonResponse({
          status: 200,
          level_title: 'Backer',
        })
      ),
      writeHealthMarker,
    })

    expect(result.ok).toBe(true)
    expect(result.markerCount).toBe(1)
    expect(result.markers).toHaveLength(1)
    expect(result.markers[0]).toMatchObject({
      key: 'finmind-tier-status',
      status: 'healthy',
      severity: 'info',
      levelTitle: 'Backer',
      expiresAt: null,
    })
    expect(writeHealthMarker).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['empty object', {}],
    ['null payload', null],
    ['error payload without tier', { status: 200, msg: 'error' }],
    ['blank level_title', { level_title: '   ' }],
    ['object level_title', { level_title: {} }],
    ['boolean level_title', { level_title: true }],
  ])(
    'PD-102 M5: rejects HTTP 200 %s without account tier as check failure (does not write degraded completion)',
    async (_label, body) => {
      const writeHealthMarker = vi.fn(async () => ({ ok: true }))
      await expect(
        runFinMindHealthCheck({
          token: 'test-token',
          now: new Date('2026-12-30T07:05:00+08:00'),
          fetchImpl: vi.fn(async () => jsonResponse(body)),
          writeHealthMarker,
        })
      ).rejects.toThrow(/missing account tier/i)
      expect(writeHealthMarker).not.toHaveBeenCalled()
    }
  )

  it('PD-102 M5/M8: falls back to level when level_title is empty string and completes as degraded', async () => {
    const writeHealthMarker = vi.fn(async () => ({ ok: true }))
    const result = await runFinMindHealthCheck({
      token: 'test-token',
      now: new Date('2026-12-30T07:05:00+08:00'),
      fetchImpl: vi.fn(async () => jsonResponse({ level_title: '', level: 'Free' })),
      writeHealthMarker,
    })
    expect(result.ok).toBe(true)
    expect(result.levelTitle).toBe('Free')
    expect(result.markers).toEqual([
      expect.objectContaining({
        key: 'finmind-tier-degraded',
        tier: 'Free',
        levelTitle: 'Free',
      }),
    ])
    expect(writeHealthMarker).toHaveBeenCalledTimes(1)
  })
})
