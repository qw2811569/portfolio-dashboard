import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import { normalizeSourceProvenance } from '../../src/lib/dataAdapters/sourceAdapter.js'

const TWSE_PROVENANCE = normalizeSourceProvenance({
  source: 'twse',
  fetchedAt: '2026-05-17T08:00:00.000Z',
  freshness: 'live',
  preliminary: false,
  fallbackReason: null,
})

describe('holdingDetailDossier risk augmentation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-17T08:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('dossier.risk.active contains current warnings', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          risk: {
            active: [
              {
                type: 'warning',
                startDate: '2026-05-15',
                endDate: null,
                reason: '股價異常波動',
              },
            ],
            source: TWSE_PROVENANCE,
          },
        },
      ],
    })

    expect(result.risk.active).toEqual([
      {
        type: 'warning',
        startDate: '2026-05-15',
        endDate: null,
        reason: '股價異常波動',
        daysRemaining: null,
      },
    ])
  })

  it('dossier.risk.source=twse with provenance', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          risk: {
            active: [
              {
                type: 'disposition',
                startDate: '2026-05-15',
                endDate: '2026-05-20',
                reason: '連續三次達注意標準',
              },
            ],
            source: TWSE_PROVENANCE,
          },
        },
      ],
    })

    expect(result.risk.source).toMatchObject({
      source: 'twse',
      fetchedAt: '2026-05-17T08:00:00.000Z',
      freshness: 'live',
      preliminary: false,
      fallbackReason: null,
    })
    expect(result.risk.active[0]).toMatchObject({ daysRemaining: 3 })
  })

  it('no risk → dossier.risk.active empty array', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
    })

    expect(result.risk).toEqual({
      active: [],
      source: null,
    })
  })
})
