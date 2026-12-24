// @ts-check
import { describe, expect, it } from 'vitest'
import { buildHoldingDossiers, normalizeHoldingDossier } from '../../src/lib/dossierUtils.js'
import { HoldingDossierSchema } from '../../src/lib/contracts/index.mjs'

describe('PD-70 item #1 · dossier target & thesis formatted/unreadable numbers', () => {
  const cases = [
    ['1,080', 1080],
    ['１０８０', 1080],
    ['—', null],
    ['12%', null],
    ['', null],
    [null, null],
  ]

  it.each(cases)(
    'buildHoldingDossiers parses %j into %j without throwing',
    (rawValue, expected) => {
      const [dossier] = buildHoldingDossiers({
        holdings: [{ code: '9901', name: '測試甲', qty: 1000, cost: 900, price: 1000 }],
        targets: {
          9901: { reports: [{ firm: '測試券商', target: rawValue, date: '2026-12-23' }] },
        },
        theses: [
          {
            stockId: '9901',
            targetPrice: rawValue,
            stopLoss: rawValue,
            stopLossPercent: rawValue,
          },
        ],
      })

      expect(dossier.targets[0].target).toBe(expected)
      expect(dossier.thesis?.targetPrice).toBe(expected)
      expect(dossier.thesis?.stopLoss).toBe(expected)
      expect(dossier.thesis?.stopLossPercent).toBe(expected)
    }
  )

  it.each(cases)(
    'HoldingDossierSchema.parse and normalizeHoldingDossier handle %j without throwing',
    (rawValue, expected) => {
      const parsed = HoldingDossierSchema.parse({
        code: '9901',
        name: '測試甲',
        targets: [{ firm: '測試券商', target: rawValue }],
        thesis: {
          targetPrice: rawValue,
          stopLoss: rawValue,
          stopLossPercent: rawValue,
        },
      })
      expect(parsed.targets[0].target).toBe(expected)
      expect(parsed.thesis?.targetPrice).toBe(expected)
      expect(parsed.thesis?.stopLoss).toBe(expected)
      expect(parsed.thesis?.stopLossPercent).toBe(expected)

      const normalized = normalizeHoldingDossier({
        code: '9901',
        name: '測試甲',
        targets: [{ firm: '測試券商', target: rawValue }],
        thesis: { targetPrice: rawValue },
      })
      expect(normalized?.targets[0].target).toBe(expected)
      expect(normalized?.thesis?.targetPrice).toBe(expected)
    }
  )
})
