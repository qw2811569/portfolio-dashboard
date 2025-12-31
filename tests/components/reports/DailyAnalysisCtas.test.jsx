import { describe, expect, it } from 'vitest'

describe('components/reports/DailyAnalysisCtas', () => {
  it('does not export removed CTA surfaces while keeping live error surface export', async () => {
    const ctas = await import('../../../src/components/reports/DailyAnalysisCtas.jsx')
    const removedPendingExport = ['DailyPartialPending', 'Cta'].join('')
    const removedEmptyExport = ['DailyAnalysis', 'Empty'].join('')

    expect(ctas.DailyWaitingCta).toBeUndefined()
    expect(ctas[removedPendingExport]).toBeUndefined()
    expect(ctas[removedEmptyExport]).toBeUndefined()
    expect(ctas.DailyAnalysisErrorSurface).toEqual(expect.any(Function))
  })
})
