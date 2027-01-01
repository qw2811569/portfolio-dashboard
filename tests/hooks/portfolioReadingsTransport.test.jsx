import { describe, expect, it } from 'vitest'
import { composeAppHeaderProps } from '../../src/hooks/useAppRuntimeComposer.header.js'
import { composePortfolioDerivedDataInput } from '../../src/hooks/useAppRuntimeComposer.derived.js'
import {
  composePortfolioPanelsContextInput,
  composePortfolioPanelsReadingsTransport,
} from '../../src/hooks/useAppRuntimeComposer.panels.js'
import { composePortfolioReadingsTransport } from '../../src/hooks/usePortfolioReadingsRuntime.js'

describe('shadow transport contracts', () => {
  const readings = composePortfolioReadingsTransport(
    { activePortfolioId: 'a', byPortfolio: { a: { revision: 3, dataVersion: 7, fields: {} } } },
    {
      priceRead: {
        portfolioId: 'a',
        requestId: 'qp-1',
        baseRevision: 3,
        dataVersion: 8,
        status: 'loading',
      },
      priceEvidence: { dataVersion: 8 },
    }
  )
  it('header carries exact readings and portfolioHeadlineEnvelope without dead legacy P&L props', () => {
    const envelope = { money: 12, percent: 3, asOf: '2026-10-07', state: 'available' }
    const props = composeAppHeaderProps({
      theme: {},
      sync: {},
      pnl: { portfolioHeadlineEnvelope: envelope },
      portfolio: { readings },
      overview: {},
      notes: {},
      tabs: {},
      dialogs: {},
      constants: {},
    })
    expect(props.portfolioReadings).toBe(readings)
    expect(props.portfolioHeadlineEnvelope).toBe(envelope)
    expect('displayedTotalPnl' in props).toBe(false)
    expect('displayedRetPct' in props).toBe(false)
  })
  it('derived and panel composers carry identities without inventing confirmation', () => {
    expect(
      composePortfolioDerivedDataInput({
        data: { portfolioReadings: readings },
        helperFns: {},
        constants: {},
      }).portfolioReadings
    ).toBe(readings)
    expect(
      composePortfolioPanelsContextInput({
        data: { portfolioReadings: readings },
        ui: {},
        asyncState: {},
        resources: {},
        controls: {},
        actions: {},
      }).portfolioReadings
    ).toBe(readings)
  })
  it('the actual post-workflow boundary forwards one transport to all three panels', () => {
    const daily = { dailyReport: {} }
    const base = {
      dashboard: { totalVal: 5 },
      holdings: { holdings: [] },
      overview: { totalValue: 5 },
      daily,
    }
    const result = composePortfolioPanelsReadingsTransport(base, readings)
    for (const key of ['dashboard', 'holdings', 'overview'])
      expect(result[key].portfolioReadings).toBe(readings)
    expect(result.daily).toBe(daily)
    expect(result.dashboard.totalVal).toBe(5)
    expect(base.dashboard.portfolioReadings).toBeUndefined()
  })
})
