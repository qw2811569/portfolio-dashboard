import { describe, expect, it } from 'vitest'
import {
  buildDailyHoldingDossierContext,
  buildHoldingDossiers,
  buildResearchHoldingDossierContext,
} from '../../src/lib/dossierUtils.js'

describe('dossier prompt missing-cost boundary', () => {
  it('appends the canonical missing-cost note to the full daily context', () => {
    const context = buildDailyHoldingDossierContext(
      {
        code: '2454',
        name: '聯發科',
        position: {
          qty: 10,
          cost: null,
          price: 200,
          value: 2000,
          pnl: null,
          pct: null,
          integrityIssue: 'missing-cost',
        },
      },
      null
    )

    expect(context).toContain('【此持股缺少成本資料·損益與報酬率無法計算】')
  })

  it('renders a missing compact market value as — while preserving a real zero', () => {
    const buildContext = (value) =>
      buildDailyHoldingDossierContext(
        {
          code: '2454',
          name: '聯發科',
          position: { qty: 10, cost: 100, price: 200, value, pnl: 1000, pct: 100 },
        },
        null,
        { compact: true }
      )

    expect(buildContext(null)).toContain('市值:—')
    expect(buildContext(false)).toContain('市值:—')
    expect(buildContext(0)).toContain('市值:0')
  })

  it('does not stringify cost null when price is missing too', () => {
    const dossier = {
      code: '2308',
      name: '台達電',
      position: {
        qty: 10,
        cost: null,
        price: null,
        value: null,
        pnl: null,
        pct: null,
        integrityIssue: 'missing-price',
        type: '股票',
      },
    }
    const contexts = [
      buildDailyHoldingDossierContext(dossier, null, { compact: true }),
      buildDailyHoldingDossierContext(dossier, null),
      buildResearchHoldingDossierContext(dossier, { compact: true }),
      buildResearchHoldingDossierContext(dossier),
    ]

    for (const context of contexts) {
      expect(context).toContain('成本')
      expect(context).toContain('資料缺失')
      expect(context).toContain('此持股缺少成本資料')
      expect(context).not.toMatch(/成本[：:\s]*(?:null|0(?:\.0+)?)(?!\d)/u)
    }
  })

  it('projects internal cost-recovery candidates out of every model-bound dossier', () => {
    const [dossier] = buildHoldingDossiers({
      holdings: [
        {
          code: '2454',
          name: '聯發科',
          qty: 100,
          cost: null,
          price: 200,
          pnl: null,
          pct: null,
          integrityIssue: 'missing-cost',
          replayedCostCandidate: 130.4,
          costRecoveryEvidence: 'strict-trade-log-replay-v1',
        },
      ],
    })

    expect(dossier.position).toMatchObject({
      cost: null,
      integrityIssue: 'missing-cost',
    })
    const serializedDossier = JSON.stringify(dossier)
    expect(serializedDossier).not.toContain('replayedCostCandidate')
    expect(serializedDossier).not.toContain('130.4')
    expect(serializedDossier).not.toContain('costRecoveryEvidence')
  })
})
