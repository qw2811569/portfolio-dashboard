import { describe, expect, it } from 'vitest'
import { render, within } from '@testing-library/react'
import { mapFinMindToFundamentals } from '../../src/lib/dataAdapters/finmindFundamentalsMapper.js'
import { buildHoldingCompletion, completionBook } from '../../src/lib/holdingCompletion.js'
import { CompletionDataset } from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

describe('Claude #881 R1: fetchedAt is not a financial source day (HOLDINGS 13.2 / 12 H-UT, H-KQ)', () => {
  it('mapped FinMind entry fetched 2026-10-17(Sat) for revenue period 2026-09 keeps source day unknown', () => {
    // Synthetic: the original source day is not carried by the mapped entry; fetch clock = 2026-10-17.
    const mapped = mapFinMindToFundamentals(
      {
        revenue: [
          { date: '2026-09-30', revenueYear: 2026, revenueMonth: 9, revenue: 1, revenueYoY: 5 },
        ],
      },
      { code: '2330', now: new Date('2026-10-17T02:00:00.000Z') }
    )
    expect(mapped.entry.updatedAt).toBe('2026-10-17T02:00:00.000Z') // writer semantics: fetch clock
    const readings = completionReadings([holding()])
    const scope = completionBook(readings, 'me').scope
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings,
      history: history(),
      live: {
        portfolioId: 'me',
        scope,
        targets: {},
        fundamentals: {},
        dossiers: [
          {
            code: '2330',
            completionScope: scope,
            fundamentals: mapped.entry,
            completionFinancialErrors: { revenue: { reason: 'api-timeout' } },
          },
        ],
      },
    })
    const fundamentals = data.rows[0].fundamentals
    expect(fundamentals.state).toBe('available')
    expect(fundamentals.sourceDay).toBeNull()
    expect(fundamentals.values.join(' ')).not.toContain(mapped.entry.updatedAt)
    expect(fundamentals.values.join(' ')).toContain('2026-09')
    // values slot checked in witness-fetchedat.log (first run)
    const { container } = render(<CompletionDataset dataset="fundamentals" value={fundamentals} />)
    expect(within(container).getByTestId('finmind-degraded-message').textContent).toBe(
      'FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。'
    )
  })
  it('owner-entered entry stamped with the write day (toSlashDate default) is not shown as 截至 write day', () => {
    // usePortfolioDossierActions.upsertFundamentalsEntry: updatedAt = patch.updatedAt || existing || toSlashDate()
    const entry = {
      code: '2330',
      eps: 1,
      quarter: '2026Q2',
      source: '本人輸入',
      updatedAt: '2026/10/17',
    }
    const readings = completionReadings([holding()])
    const scope = completionBook(readings, 'me').scope
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings,
      history: history(),
      live: {
        portfolioId: 'me',
        scope,
        targets: {},
        fundamentals: {},
        dossiers: [
          {
            code: '2330',
            completionScope: scope,
            fundamentals: entry,
            completionFinancialErrors: { financials: { reason: 'quota-exceeded' } },
          },
        ],
      },
    })
    const { container } = render(
      <CompletionDataset dataset="fundamentals" value={data.rows[0].fundamentals} />
    )
    expect(within(container).getByTestId('finmind-degraded-message').textContent).toBe(
      'FinMind 本輪查詢額度已用盡。沿用已保存資料。來源日期未知。本輪未取得資料。'
    )
  })
})
