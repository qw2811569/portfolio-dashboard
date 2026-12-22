import { describe, expect, it } from 'vitest'
import {
  buildDailyHoldingDossierContext,
  buildFinMindChipContext,
} from '../../src/lib/dossierUtils.js'
import { buildDailyAnalysisRequest } from '../../src/lib/dailyAnalysisRuntime.js'

describe('dossierUtils nullable percentile boundary', () => {
  it('does not turn a missing percentile into a fabricated zero percentile', () => {
    const text = buildFinMindChipContext({ valuation: [{ date: '2026-08-01', per: 15, pbr: 3.1 }] })

    expect(text).toContain('PER=15.0（缺 5y 資料）')
    expect(text).not.toContain('0 分位')
  })

  it('keeps the missing percentile honest through compact context and the final daily prompt', () => {
    const compactContext = buildDailyHoldingDossierContext(
      {
        code: '2330',
        name: '台積電',
        position: { qty: 1, cost: 10, price: 15, value: 15, pnl: 5, pct: 50 },
        finmind: { valuation: [{ date: '2026-08-01', per: 15, pbr: 3.1 }] },
      },
      {},
      { compact: true }
    )
    const request = buildDailyAnalysisRequest({
      today: '2026/08/02',
      holdingSummary: compactContext,
    })

    expect(compactContext).toContain('PER 15.0(缺5y)')
    expect(request.userPrompt).toContain('PER 15.0(缺5y)')
    expect(request.userPrompt).not.toContain('0 分位')
  })
})
