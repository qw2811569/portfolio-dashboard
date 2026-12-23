import { DailyReportSummary } from '../../src/components/reports/DailyReportSummary.jsx'
import { vi, afterEach } from 'vitest'
import { usePortfolioPanelsContextComposer } from '../../src/hooks/usePortfolioPanelsContextComposer.js'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import StockBreakdownSection from '../../src/components/reports/StockBreakdownSection.jsx'
// @vitest-environment jsdom
import React from 'react'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { render, screen, renderHook } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { OperatingContextCard } from '../../src/components/common/OperatingContextCard.jsx'
import { buildDashboardHeadline } from '../../src/lib/dashboardHeadline.js'
import { buildReportRefreshCandidates } from '../../src/lib/reportRefreshRuntime.js'
describe('reference-only context is not a fabricated missing-data alert', () => {
  it('renders a real neutral context and retains unrelated refresh deficits', () => {
    const dossier = {
      code: 'SYNTH',
      targets: [{ firm: 'Anonymous', target: 150, date: '' }],
      freshness: { targets: 'missing', analyst: 'missing' },
      position: { price: 100, asOf: '2026-10-10' },
    }
    const headline = buildDashboardHeadline([dossier], { viewMode: 'professional' })
    expect(headline.headline).not.toContain('待補齊')
    const pending = buildReportRefreshCandidates({
      holdings: [{ code: 'SYNTH' }],
      dossierByCode: new Map([['SYNTH', dossier]]),
    })
    expect(pending[0].reasons || []).not.toContain('缺目標價')
    expect(pending[0].score).toBe(4)
    render(
      <OperatingContextCard
        variant="home"
        context={{
          holdingsCount: 1,
          headline: headline.headline,
          targetComposition: '',
          portfolioLabel: '測試',
        }}
      />
    )
    expect(screen.getByText(headline.headline)).toBeTruthy()
    expect(document.body.textContent).not.toContain('NaN')
    expect(document.body.textContent).not.toContain('待補齊')
  })
})

it('drawer and drill shared reference renderer keeps source, date state and no distance', () => {
  const holding = { code: 'SYNTH', price: 100, targetPrice: 130, asOf: '2026-10-10' }
  const d = {
    code: 'SYNTH',
    targets: [
      { firm: '參考報告', target: 140, date: null, sourceUrl: 'https://reports.example/reference' },
    ],
  }
  const { container } = render(<TargetReferenceRows holding={holding} dossier={d} />)
  expect(container.querySelector('[data-testid="holding-target-consensus"]')?.textContent).toBe(
    '目前無可核對的券商共識'
  )
  expect(
    container.querySelector('[data-testid="holding-target-reference-row"]')?.textContent
  ).toContain('報告日期不明，已留作參考')
  expect(
    container.querySelector('[data-testid="holding-target-source"] a')?.getAttribute('href')
  ).toBe('https://reports.example/reference')
  expect(container.querySelector('[data-testid="holding-target-distance"]')).toBeNull()
  expect(container.textContent).not.toMatch(/NaN|undefined/)
})

it('daily cached bare aggregate keeps an honest reference strip and empty target KPI', () => {
  const change = {
    code: 'SYNTH',
    name: '合成資料',
    price: 100,
    financialEvidence: {
      targetConsensus: { avgTarget: 140, currentPrice: 100, upside: 40, coverageCount: 4 },
    },
  }
  const { container } = render(
    <StockBreakdownSection
      holdings={[]}
      dailyReport={{
        id: 'reference-witness',
        analysisStatus: 'succeeded',
        aiInsight: '合成判定',
        finmindDataCount: 1,
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          {
            ...change,
            signal: '穩 · 按計畫檢查',
            convictionTier: 'low',
            coverageStatus: 'ok',
            rowKind: 'ai',
            isAnomaly: true,
            todayPct: 1,
            weight: 5,
            verdict: '合成判定。',
            evidenceBullets: ['合成證據'],
          },
        ],
      }}
      acceptedRowKinds={['ai']}
    />
  )
  expect(container.textContent).toContain('報告日期不明，已留作參考')
  expect(container.textContent).not.toMatch(/均目標|上行空間|NaN/)
})

it('shared overview/table context ignores unverified target freshness but retains other missing facts', () => {
  const holding = { code: 'SYNTH', price: 100, asOf: '2026-10-10' }
  const d = {
    code: 'SYNTH',
    position: holding,
    targets: [{ firm: '參考', target: 120, date: null }],
    freshness: { targets: 'missing', fundamentals: 'fresh', analyst: 'fresh' },
  }
  const { result, rerender } = renderHook(
    ({ dossier }) =>
      usePortfolioPanelsContextComposer({
        activePortfolioId: 'me',
        holdings: [holding],
        holdingDossiers: [dossier],
        tradeCapture: {},
      }),
    { initialProps: { dossier: d } }
  )
  expect(result.current.portfolioPanelsData.overview.staleStatus).toBe('fresh')
  expect(result.current.portfolioPanelsData.holdingsTable.staleStatus).toBe('fresh')
  rerender({ dossier: { ...d, freshness: { ...d.freshness, fundamentals: 'missing' } } })
  expect(result.current.portfolioPanelsData.holdingsTable.staleStatus).toBe('missing')
})

it('ETF non-applicable target axis cannot make shared context missing', () => {
  const holding = { code: 'SYNTH', price: 100, type: 'ETF', asOf: '2026-10-10' }
  const d = {
    code: 'SYNTH',
    position: holding,
    targets: [],
    freshness: { targets: 'fresh', fundamentals: 'fresh', analyst: 'fresh' },
  }
  const { result } = renderHook(() =>
    usePortfolioPanelsContextComposer({
      activePortfolioId: 'me',
      holdings: [holding],
      holdingDossiers: [d],
      tradeCapture: {},
    })
  )
  expect(result.current.portfolioPanelsData.overview.staleStatus).toBe('fresh')
  expect(result.current.portfolioPanelsData.holdingsTable.staleStatus).toBe('fresh')
})

it('real derived-data hook keeps raw recent observations out of attention, freshness and target refresh', async () => {
  const { vi } = await import('vitest')
  const { usePortfolioDerivedData } = await import('../../src/hooks/usePortfolioDerivedData.js')
  const utils = await import('../../src/utils.js')
  const dossierUtils = await import('../../src/lib/dossierUtils.js')
  const events = await import('../../src/lib/eventUtils.js')
  const dates = await import('../../src/lib/datetime.js')
  const portfolio = await import('../../src/lib/portfolioUtils.js')
  const constants = await import('../../src/constants.js')
  const seed = await import('../../src/seedData.js')
  const { C } = await import('../../src/theme.js')
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-09T04:00:00Z'))
  const holding = {
    code: 'SYNTH',
    name: '合成資料',
    price: 100,
    cost: 90,
    qty: 1,
    asOf: '2026-10-09',
  }
  const entry = {
    reports: [{ firm: '參考', target: 120, date: null }],
    isNew: true,
    updatedAt: '2026-10-09',
  }
  const props = {
    holdings: [holding],
    watchlist: [],
    sortBy: 'value',
    holdingDossiers: [
      {
        code: 'SYNTH',
        name: '合成資料',
        position: holding,
        targets: entry.reports,
        freshness: { targets: 'fresh', fundamentals: 'fresh', analyst: 'fresh' },
        finmind: { institutional: [], valuation: [], revenue: [] },
      },
    ],
    targets: { SYNTH: entry },
    fundamentals: {},
    analystReports: {},
    theses: [],
    newsEvents: [],
    researchHistory: [],
    strategyBrain: null,
    marketPriceCache: { marketDate: '2026-10-09', prices: { SYNTH: { price: 100 } } },
    marketPriceSync: null,
    activePortfolioId: 'me',
    portfolioSummaries: [],
    currentUser: 'me',
    portfolioNotes: {},
    reportRefreshMeta: {},
    helpers: { ...utils, ...dossierUtils, ...events, ...dates, ...portfolio },
    constants: { ...constants, ...seed, C },
  }
  try {
    const { result, unmount } = renderHook(() => usePortfolioDerivedData(props))
    expect(result.current.dossierByCode.get('SYNTH').freshness.targets).toBe('unverified')
    expect(result.current.scanRows[0].priority).toBe('C')
    expect(result.current.attentionCount).toBe(0)
    expect(result.current.targetUpdateCount).toBe(0)
    expect(result.current.dataRefreshRows.every((row) => row.targetStatus !== 'missing')).toBe(true)
    expect(result.current.todayAlertSummary.targetLabel).not.toBe('缺目標價')
    expect(result.current.totalVal).toBe(100)
    unmount()
  } finally {
    vi.useRealTimers()
  }
})

it('canonical drawer ignores raw target arithmetic even when the qualified helper is merely called', () => {
  const raw = {
    code: 'SYNTH',
    position: { code: 'SYNTH', price: 100, asOf: '2026-10-10' },
    targets: [{ firm: '未核對', target: 120, date: null }],
  }
  render(
    <HoldingDetailPane
      open
      onClose={() => {}}
      detail={{
        code: 'SYNTH',
        displayName: '合成資料',
        position: raw.position,
        targetDossier: raw,
        valuation: { currentPrice: 100, targetPrice: 120 },
      }}
    />
  )
  expect(screen.queryByTestId('holding-drawer-valuation-grid')).toBeNull()
  expect(screen.getByTestId('holding-target-consensus').textContent).toBe('目前無可核對的券商共識')
  expect(document.body.textContent).not.toContain('券商均目標')
  expect(document.body.textContent).not.toContain('距目標價')
})

// Aggregate cards cannot turn per-stock firm counts into an unkeyed portfolio count.
it('keeps aggregate owner composition generic across different per-stock counts', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
  const dossiers = [1, 2, 1].map((count, stockIndex) => {
    const code = `SYNTH-${stockIndex}`
    const targets = Array.from({ length: count }, (_, firmIndex) => {
      const firm = `Composition firm ${firmIndex}`
      const sourceUrl = `https://example.test/composition/${stockIndex}/${firmIndex}`
      return {
        code,
        firm,
        target: 140,
        date: '2026-10-10',
        sourceUrl,
        provenance: {
          evidenceKind: 'owner-attested',
          ingestionChannel: 'owner-form',
          attestedBy: 'owner',
          attestationId: `composition-${stockIndex}-${firmIndex}`,
          binding: { code, firm, target: 140, reportDate: '2026-10-10', source: sourceUrl },
        },
      }
    })
    return { code, targets, position: { code, price: 100, asOf: '2026-10-10' } }
  })
  const headline = buildDashboardHeadline(dossiers)
  expect(headline.targetComposition).toBe('目標相關訊號含本人登錄來源，家數見個股明細')
  const changes = dossiers.map((d) => ({
    code: d.code,
    financialEvidence: { targetReadEvidence: d, targetConsensus: { avgTarget: 140 } },
  }))
  render(<DailyReportSummary report={{ date: '2026-10-10', changes }} expanded={false} />)
  expect(screen.getByTestId('daily-target-composition').textContent).toBe(
    '目標資料含本人登錄來源，家數見個股拆解'
  )
  expect(headline.targetComposition).not.toMatch(/\d+ 家/)
  expect(screen.getByTestId('daily-target-composition').textContent).not.toMatch(/\d+ 家/)
})
afterEach(() => vi.useRealTimers())
