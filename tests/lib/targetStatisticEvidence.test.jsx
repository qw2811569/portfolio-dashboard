// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCnyesAggregateItem } from '../../api/_lib/cnyes-target-price.js'
import {
  buildTargetPriceSnapshot,
  withStatisticEvidence,
} from '../../api/_lib/target-price-snapshot.js'
import { targetPricesStore } from '../../api/_lib/target-prices-store.js'
import { buildPortfolioFallbackSummary } from '../../api/research.js'
import { OverlayPortal, OverlayProvider } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import { DailyReportSummary } from '../../src/components/reports/DailyReportSummary.jsx'
import StockBreakdownSection from '../../src/components/reports/StockBreakdownSection.jsx'
import { buildDashboardHeadline } from '../../src/lib/dashboardHeadline.js'
import {
  buildTaiwanMarketSignals,
  formatTaiwanMarketSignals,
} from '../../src/lib/dailyAnalysisRuntime.js'
import {
  completionReadings,
  holding as completionHolding,
  history as completionHistory,
} from '../fixtures/holding-completion.js'
import { buildHoldingCompletion } from '../../src/lib/holdingCompletion.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import {
  buildHoldingsFilterModel,
  createDefaultHoldingsFilterState,
  filterHoldingsByChipState,
} from '../../src/lib/holdingsFilters.js'
import { buildReportRefreshCandidates } from '../../src/lib/reportRefreshRuntime.js'
import {
  computeTargetConsensus,
  resolveOperationalTarget,
  summarizeQualifiedTargetsForPrompt,
} from '../../src/lib/targetConsensus.js'
import {
  formatStatisticNumber,
  isFutureTargetReportDay,
  targetCompositionLabel,
  targetConsensusLabel,
} from '../../src/lib/targetEligibility.js'
import { rankTodayPriority } from '../../src/lib/todayPriorityRanking.js'
import {
  fetchTargetPriceContext,
  renderContextSummary,
} from '../../scripts/lib/podcast-context-enricher.mjs'

const TODAY = '2026-12-30'
const TODAY_CLOCK = new Date('2026-12-30T04:00:00Z')

function buildStatisticSnapshot({
  code = '9901',
  name = '測試股',
  meanTarget = 120,
  medianTarget = 130,
  min = 100,
  max = 160,
  firmsCount = 6,
  rateDate = '2026-12-25',
} = {}) {
  const aggregate = {
    medianTarget,
    meanTarget,
    min,
    max,
    firmsCount,
    numEst: firmsCount,
    rateDate,
  }
  const item = buildCnyesAggregateItem({ code, name }, aggregate)
  return withStatisticEvidence(
    buildTargetPriceSnapshot({
      stock: { code, name, type: '股票' },
      analystPayload: {
        items: [item],
        aggregate,
        targetPriceSource: 'cnyes',
        fetchedAt: '2026-12-30T04:00:00Z',
      },
      now: TODAY_CLOCK,
    })
  )
}

function ownerAttestedRow({ code = '9901', firm = '測試券商', target = 140, date = '2026-12-25' }) {
  const sourceUrl = `https://reports.example/${code}/${encodeURIComponent(firm)}`
  return {
    code,
    firm,
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `att-${code}-${firm}-${date}`,
      binding: { code, firm, target, reportDate: date, source: sourceUrl },
    },
  }
}

describe('PD-73 target statistic evidence and display rules', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    cleanup()
  })

  it('30d, 31d, and 90d show distance; 91d hides distance and keeps value/date/count without empty consensus copy', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const s30 = buildStatisticSnapshot({ rateDate: '2026-11-30', firmsCount: 6 })
    const s31 = buildStatisticSnapshot({ rateDate: '2026-11-29', firmsCount: 6 })
    const s90 = buildStatisticSnapshot({ rateDate: '2026-10-01', firmsCount: 6 })
    const s91 = buildStatisticSnapshot({ rateDate: '2026-09-30', firmsCount: 6 })
    const holding = { code: '9901', name: '測試股', qty: 100, cost: 90, price: 100, asOf: TODAY }

    const { rerender } = render(
      <TargetReferenceRows
        holding={holding}
        dossier={{
          code: '9901',
          targets: [],
          targetAggregate: s30.targets.aggregate,
          targetSource: 'cnyes',
        }}
      />
    )
    expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent(
      '機構統計平均 120 元 · 統計截至 2026-11-30(Mon)，6 家 · 鉅亨網'
    )
    expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距統計平均')
    expect(screen.queryByTestId('holding-target-distance')).not.toHaveTextContent('距券商目標')
    expect(screen.queryByText(/https:\/\//)).toBeNull()

    rerender(
      <TargetReferenceRows
        holding={holding}
        dossier={{
          code: '9901',
          targets: [],
          targetAggregate: s31.targets.aggregate,
          targetSource: 'cnyes',
        }}
      />
    )
    expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent(
      '機構統計平均 120 元 · 統計截至 2026-11-29(Sun)，6 家 · 鉅亨網'
    )
    expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距統計平均')

    rerender(
      <TargetReferenceRows
        holding={holding}
        dossier={{
          code: '9901',
          targets: [],
          targetAggregate: s90.targets.aggregate,
          targetSource: 'cnyes',
        }}
      />
    )
    expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent(
      '機構統計平均 120 元 · 統計截至 2026-10-01(Thu)，6 家 · 鉅亨網'
    )
    expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距統計平均')

    rerender(
      <TargetReferenceRows
        holding={holding}
        dossier={{
          code: '9901',
          targets: [],
          targetAggregate: s91.targets.aggregate,
          targetSource: 'cnyes',
        }}
      />
    )
    expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent(
      '機構統計平均 120 元 · 統計截至 2026-09-30(Wed)，6 家 · 已過 90 天，只供參考 · 鉅亨網'
    )
    expect(screen.queryByTestId('holding-target-distance')).toBeNull()
    expect(screen.queryByText('目前無可核對的券商共識')).toBeNull()
    expect(screen.queryByTestId('holding-target-reference-row')).toBeNull()
  })

  it('M1 & M3 & Item 1: real HoldingsTable expanded row keeps 30d/31d/90d/91d/782d statistics visible without target marker or 已達目標', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const cases = [
      { rateDate: '2026-11-30', expectedDay: '2026-11-30(Mon)', expired: false },
      { rateDate: '2026-11-29', expectedDay: '2026-11-29(Sun)', expired: false },
      { rateDate: '2026-10-01', expectedDay: '2026-10-01(Thu)', expired: false },
      { rateDate: '2026-09-30', expectedDay: '2026-09-30(Wed)', expired: true },
      { rateDate: '2024-11-08', expectedDay: '2024-11-08(Fri)', expired: true },
    ]
    const holding = {
      code: '9901',
      name: '測試股',
      type: '股票',
      qty: 100,
      cost: 90,
      price: 140,
      value: 14000,
      asOf: TODAY,
      dayQuote: { state: 'close', current: true, asOf: TODAY },
    }
    for (const c of cases) {
      const snap = buildStatisticSnapshot({ rateDate: c.rateDate, meanTarget: 120, firmsCount: 6 })
      const dossier = {
        code: '9901',
        name: '測試股',
        position: holding,
        targets: [],
        targetAggregate: snap.targets.aggregate,
        targetSource: 'cnyes',
      }
      const { unmount } = render(
        <HoldingsTable
          holdings={[holding]}
          dossierByCode={new Map([['9901', dossier]])}
          expandedStock="9901"
          setExpandedStock={() => {}}
          onOpenDetail={() => {}}
          portfolioTotalValue={14000}
        />
      )
      const panel = screen.getByTestId('holding-price-position-9901')
      const expected = c.expired
        ? `機構統計平均 120 元 · 統計截至 ${c.expectedDay}，6 家 · 已過 90 天，只供參考`
        : `機構統計平均 120 元 · 統計截至 ${c.expectedDay}，6 家`
      expect(panel).toHaveTextContent(expected)
      if (!c.expired) expect(panel.textContent || '').not.toContain('已過 90 天')
      expect(panel.textContent || '').not.toContain('已達目標')
      expect(panel.querySelector('[data-marker="target"]')).toBeNull()
      unmount()
    }
  })

  it('M2 & M6 & Item 3 & Item 6 & Item 7: real HoldingDetailPane omits statistic bar marker, uses 距統計平均/距統計中位數 with unified decimals, and hides empty copy', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const holding = {
      code: '9901',
      name: '測試股',
      type: '股票',
      qty: 100,
      cost: 90,
      price: 140,
      value: 14000,
      asOf: TODAY,
      dayQuote: { state: 'close', current: true, asOf: TODAY },
    }
    const renderDetail = (snap) => {
      const dossier = {
        code: '9901',
        name: '測試股',
        position: holding,
        targets: [],
        targetAggregate: snap.targets.aggregate,
        targetSource: 'cnyes',
      }
      const detail = buildHoldingDetailDossier({
        code: '9901',
        holdings: [holding],
        holdingDossiers: [dossier],
      })
      return render(
        <OverlayProvider>
          <HoldingDetailPane open detail={detail} portfolioTotalValue={14000} onClose={() => {}} />
          <OverlayPortal />
        </OverlayProvider>
      )
    }

    // Fresh mean with decimal 120.5
    const freshRender = renderDetail(
      buildStatisticSnapshot({ meanTarget: 120.5, firmsCount: 6, rateDate: '2026-12-25' })
    )
    const barPanel = screen.getByTestId('holding-drawer-price-position-9901')
    expect(barPanel.textContent || '').not.toContain('已達目標')
    expect(barPanel.querySelector('[data-marker="target"]')).toBeNull()
    const grid = screen.getByTestId('holding-drawer-valuation-grid')
    expect(grid).toHaveTextContent('機構統計平均')
    expect(grid).toHaveTextContent('$120.5')
    expect(grid).toHaveTextContent('距統計平均')
    expect(grid.textContent || '').not.toMatch(/單一來源|低覆蓋均值|券商均目標|距目標價/)
    freshRender.unmount()

    // Median-only with decimal 130.25
    const medianRender = renderDetail(
      buildStatisticSnapshot({
        meanTarget: null,
        medianTarget: 130.25,
        firmsCount: 4,
        rateDate: '2026-12-25',
      })
    )
    const medGrid = screen.getByTestId('holding-drawer-valuation-grid')
    expect(medGrid).toHaveTextContent('機構統計中位數')
    expect(medGrid).toHaveTextContent('$130.25')
    expect(medGrid).toHaveTextContent('距統計中位數')
    expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距統計中位數')
    medianRender.unmount()

    // Expired 91d without valuation bands -> no contradictory empty copy
    renderDetail(buildStatisticSnapshot({ meanTarget: 120, firmsCount: 6, rateDate: '2026-09-30' }))
    expect(screen.queryByTestId('holding-drawer-valuation-empty')).toBeNull()
    expect(screen.getByTestId('holding-target-consensus')).toHaveTextContent('已過 90 天，只供參考')
  })

  it('M5: fetchTargetPriceContext carries statistic source and rateDate into renderContextSummary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const rawSnapshot = buildTargetPriceSnapshot({
      stock: { code: '9901', name: '測試股', type: '股票' },
      analystPayload: {
        items: [
          buildCnyesAggregateItem(
            { code: '9901', name: '測試股' },
            {
              medianTarget: 130,
              meanTarget: 120,
              min: 100,
              max: 160,
              firmsCount: 6,
              numEst: 6,
              rateDate: '2026-12-25',
            }
          ),
        ],
        aggregate: {
          medianTarget: 130,
          meanTarget: 120,
          min: 100,
          max: 160,
          firmsCount: 6,
          numEst: 6,
          rateDate: '2026-12-25',
        },
        targetPriceSource: 'cnyes',
        fetchedAt: TODAY_CLOCK.toISOString(),
      },
      now: TODAY_CLOCK,
    })
    // Simulate readTargetPriceSnapshot attaching evidence on read
    vi.spyOn(targetPricesStore, 'read').mockResolvedValue(rawSnapshot)
    const target = await fetchTargetPriceContext('9901', 100, {
      now: TODAY_CLOCK.getTime(),
      currentPriceAsOf: TODAY,
    })
    expect(target.source).toBe('aggregate')
    expect(target.latestTargetDate).toBe('2026-12-25')
    const rendered = renderContextSummary({ tags: null, news: null, target })
    expect(rendered).toBe('機構統計平均 120 (+20%) · 統計截至 2026-12-25(Fri)，6 家')
    expect(rendered).not.toContain('分析師目標中位')
  })

  it('Item 4: StockBreakdownSection shows label, value, as-of date, and 已過 90 天，只供參考 for 91d and 782d statistics', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    for (const { rateDate, expectedDay } of [
      { rateDate: '2026-09-30', expectedDay: '2026-09-30(Wed)' },
      { rateDate: '2024-11-08', expectedDay: '2024-11-08(Fri)' },
    ]) {
      const snap = buildStatisticSnapshot({ meanTarget: 120, firmsCount: 6, rateDate })
      const { unmount } = render(
        <StockBreakdownSection
          holdings={[]}
          acceptedRowKinds={['ai']}
          dailyReport={{
            id: `pd73-stale-${rateDate}`,
            analysisStatus: 'succeeded',
            aiInsight: '個股判定完成。',
            finmindDataCount: 1,
            stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
            stockBreakdownRows: [
              {
                code: '9901',
                name: '測試股',
                signal: '穩 · 按計畫檢查',
                isAnomaly: true,
                todayPct: 0.5,
                weight: 0.2,
                verdict: '持續觀察。',
                evidenceBullets: ['今日 +0.50%'],
                rowKind: 'ai',
                financialEvidence: {
                  targetReadEvidence: {
                    code: '9901',
                    targets: [],
                    targetAggregate: snap.targets.aggregate,
                    currentPrice: 110,
                    currentPriceAsOf: TODAY,
                  },
                  targetConsensus: {
                    code: '9901',
                    statistic: snap.targets.aggregate,
                    currentPrice: 110,
                    currentPriceAsOf: TODAY,
                  },
                  valuation: {},
                  institutionalStreak: {},
                },
              },
            ],
          }}
        />
      )
      const strip = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
      expect(strip).toContain(
        `目標價：機構統計平均 120 元 · 統計截至 ${expectedDay}，6 家 · 已過 90 天，只供參考`
      )
      const kpiCell = within(document.body)
        .getAllByTestId('stock-breakdown-kpi-cell')
        .find((item) => item.getAttribute('data-kpi-key') === 'analystTarget')
      expect(kpiCell.textContent || '').toContain('$120')
      expect(kpiCell.textContent || '').toContain(
        `機構統計平均 · 統計截至 ${expectedDay}，6 家 · 已過 90 天，只供參考`
      )
      unmount()
    }
  })

  it('Item 5, Item 7 & Item 9: completion masks URLs with reasons, formatStatisticNumber handles decimals, and research fallback summary matches', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    // Item 7
    expect(formatStatisticNumber(120)).toBe('120')
    expect(formatStatisticNumber(120.5)).toBe('120.5')
    expect(formatStatisticNumber(1200.25)).toBe('1,200.25')

    // Item 5: future date and zero firms never leak API URL
    const futureAgg = buildStatisticSnapshot({ rateDate: '2027-01-01', firmsCount: 6 }).targets
      .aggregate
    const zeroAgg = buildStatisticSnapshot({ rateDate: '2026-12-25', firmsCount: 0 }).targets
      .aggregate
    const makeCompletion = (agg) =>
      buildHoldingCompletion({
        portfolioId: 'me',
        readings: completionReadings([
          completionHolding('9901', { name: '測試股', qty: 10, cost: 90, price: 140 }),
        ]),
        history: completionHistory({
          holdingDossiers: {
            terminal: true,
            value: [
              {
                code: '9901',
                name: '測試股',
                targets: [],
                targetAggregate: {
                  ...agg,
                  sourceUrl:
                    'https://marketinfo.api.cnyes.com/mi/api/v1/financialIndicator/targetPrice/TWS:9901:STOCK',
                },
                targetSource: 'cnyes',
              },
            ],
          },
        }),
      })
    const futureVals = makeCompletion(futureAgg).rows[0]?.target?.values || []
    expect(futureVals.join(' ')).toContain('統計日期在今天之後，先不用')
    expect(futureVals.join(' ')).toContain('鉅亨網')
    expect(futureVals.join(' ')).not.toMatch(/https?:\/\//)

    const zeroVals = makeCompletion(zeroAgg).rows[0]?.target?.values || []
    expect(zeroVals.join(' ')).toContain('統計家數為 0，先不用')
    expect(zeroVals.join(' ')).toContain('鉅亨網')
    expect(zeroVals.join(' ')).not.toMatch(/https?:\/\//)

    // Item 9: api/research.js buildPortfolioFallbackSummary
    const s5 = buildStatisticSnapshot({ rateDate: '2026-12-25', meanTarget: 120, firmsCount: 6 })
    const s91 = buildStatisticSnapshot({ rateDate: '2026-09-30', meanTarget: 120, firmsCount: 6 })
    const freshSummary = buildPortfolioFallbackSummary(
      { code: '9901', type: '股票' },
      {
        code: '9901',
        position: { code: '9901', price: 100, asOf: TODAY },
        targets: [],
        targetAggregate: s5.targets.aggregate,
      },
      {}
    )
    expect(freshSummary).toContain('機構統計平均 120 元 · 統計截至 2026-12-25(Fri)，6 家')
    expect(freshSummary).not.toContain('合格目標')

    const staleSummary = buildPortfolioFallbackSummary(
      { code: '9901', type: '股票' },
      {
        code: '9901',
        position: { code: '9901', price: 100, asOf: TODAY },
        targets: [],
        targetAggregate: s91.targets.aggregate,
      },
      {}
    )
    expect(staleSummary).toContain(
      '機構統計平均 120 元 · 統計截至 2026-09-30(Wed)，6 家 · 已過 90 天，只供參考'
    )
    expect(staleSummary).not.toContain('目前無可核對的券商共識')
  })

  it('never uses 共識 / 單一來源 / 均目標 for 1, 3, or 12 firm statistics across report, prompt, and podcast', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    for (const firmsCount of [1, 3, 12]) {
      const snap = buildStatisticSnapshot({ firmsCount, rateDate: '2026-12-25' })
      const dossier = {
        code: '9901',
        name: '測試股',
        targets: [],
        targetAggregate: snap.targets.aggregate,
        targetSource: 'cnyes',
      }
      const consensus = computeTargetConsensus({
        ...dossier,
        currentPrice: 100,
        currentPriceAsOf: TODAY,
        today: TODAY,
      })
      expect(targetConsensusLabel(consensus)).toBe('機構統計平均')
      expect(targetCompositionLabel(consensus)).toBe(`統計截至 2026-12-25(Fri)，${firmsCount} 家`)

      const prompt = summarizeQualifiedTargetsForPrompt(dossier, { today: TODAY })
      const podcast = renderContextSummary({
        tags: null,
        news: null,
        target: {
          hasTargets: true,
          count: consensus.coverageCount,
          median: consensus.avgTarget,
          upsidePct: consensus.upside,
          source: consensus.source,
          coverageCount: consensus.coverageCount,
          latestTargetDate: consensus.latestTargetDate,
          statistic: consensus.statistic,
          ownerAttestedFirmCount: 0,
        },
      })
      const signals = formatTaiwanMarketSignals(
        buildTaiwanMarketSignals({
          holdings: [{ code: '9901', name: '測試股', price: 100, asOf: TODAY }],
          dossiers: [dossier],
          newsEvents: [],
          today: TODAY,
        }),
        { now: TODAY }
      )
      const combined = `${prompt}\n${podcast}\n${signals}`
      expect(combined).not.toMatch(/共識|單一來源|均目標/)
      expect(podcast).not.toContain('分析師目標中位')
      expect(signals.match(new RegExp(`${firmsCount} 家`, 'g'))?.length).toBe(1)
    }
  })

  it('A-T4: StockBreakdownSection puts label before 統計截至 and prints firm count once', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const snap = buildStatisticSnapshot({ firmsCount: 6, rateDate: '2026-12-25' })
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['ai']}
        dailyReport={{
          id: 'pd73-stock-breakdown-stat',
          analysisStatus: 'succeeded',
          aiInsight: '個股判定完成。',
          finmindDataCount: 1,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            {
              code: '9901',
              name: '測試股',
              signal: '穩 · 按計畫檢查',
              isAnomaly: true,
              todayPct: 0.5,
              weight: 0.2,
              verdict: '持續觀察。',
              evidenceBullets: ['今日 +0.50%'],
              rowKind: 'ai',
              financialEvidence: {
                targetReadEvidence: {
                  code: '9901',
                  targets: [],
                  targetAggregate: snap.targets.aggregate,
                  currentPrice: 110,
                  currentPriceAsOf: TODAY,
                },
                targetConsensus: {
                  code: '9901',
                  statistic: snap.targets.aggregate,
                  currentPrice: 110,
                  currentPriceAsOf: TODAY,
                },
                valuation: {},
                institutionalStreak: {},
              },
            },
          ],
        }}
      />
    )
    const strip = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
    expect(strip).toContain('機構統計平均 120 · 統計截至 2026-12-25(Fri)，6 家')
    expect(strip.match(/6 家/g)?.length).toBe(1)
    expect(strip).not.toMatch(/共識|單一來源|均目標/)
    const kpiCell = screen
      .getAllByTestId('stock-breakdown-kpi-cell')
      .find((item) => item.getAttribute('data-kpi-key') === 'analystTarget')
    expect(kpiCell).toBeDefined()
    expect(kpiCell.textContent || '').toContain('機構統計平均')
    expect((kpiCell.textContent || '').match(/6 家/g)?.length).toBe(1)
  })

  it('price 1300 / mean 1200 / max 1500 triggers zero alerts, headline warnings, or review flags', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const snap = buildStatisticSnapshot({
      meanTarget: 1200,
      medianTarget: 1250,
      max: 1500,
      firmsCount: 6,
      rateDate: '2026-12-25',
    })
    const holding = {
      code: '9901',
      name: '測試股',
      qty: 100,
      cost: 900,
      price: 1300,
      asOf: TODAY,
      dayQuote: { state: 'close', asOf: TODAY },
    }
    const dossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [],
      targetAggregate: snap.targets.aggregate,
      freshness: { targets: 'fresh' },
    }
    expect(resolveOperationalTarget(holding, dossier, { today: TODAY })?.upperBound).toBeNull()
    expect(
      rankTodayPriority({ holdings: [holding], holdingDossiers: [dossier], totalVal: 130000 }).items
    ).toEqual([])
    const insider = rankTodayPriority({
      holdings: [holding],
      holdingDossiers: [dossier],
      totalVal: 130000,
      viewMode: 'insider-compressed',
    })
    expect(insider.aggregateCounts['target-breach'] || 0).toBe(0)
    const headline = buildDashboardHeadline([dossier], { viewMode: 'insider-compressed' })
    expect(headline.headline).not.toMatch(/已到上緣|接近估值上緣/)
    expect(headline.targetComposition).toBe('')

    const defaultState = createDefaultHoldingsFilterState()
    const reviewState = {
      ...defaultState,
      filterGroups: { ...defaultState.filterGroups, review: ['needsReview'] },
    }
    const model = buildHoldingsFilterModel({
      holdings: [holding],
      holdingDossiers: [dossier],
      state: reviewState,
    })
    expect(filterHoldingsByChipState(model.rows, reviewState)).toEqual([])
  })

  it('statistic-only DailyReportSummary does not claim owner-attested source', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const snap = buildStatisticSnapshot({ firmsCount: 6, rateDate: '2026-12-25' })
    render(
      <DailyReportSummary
        report={{
          date: TODAY,
          changes: [
            {
              code: '9901',
              financialEvidence: {
                targetReadEvidence: {
                  code: '9901',
                  targets: [],
                  targetAggregate: snap.targets.aggregate,
                },
                targetConsensus: {
                  code: '9901',
                  statistic: snap.targets.aggregate,
                },
              },
            },
          ],
        }}
        expanded={false}
      />
    )
    expect(screen.queryByTestId('daily-target-composition')).toBeNull()
  })

  it('782d daily analysis statistic does not say 發報告 and shows statistic label + date', () => {
    const snap = buildStatisticSnapshot({ rateDate: '2024-11-08', firmsCount: 4 })
    const text = formatTaiwanMarketSignals(
      buildTaiwanMarketSignals({
        holdings: [{ code: '9901', name: '測試股', price: 100, asOf: TODAY }],
        dossiers: [
          { code: '9901', name: '測試股', targets: [], targetAggregate: snap.targets.aggregate },
        ],
        newsEvents: [],
        today: TODAY,
      }),
      { now: TODAY }
    )
    expect(text).toContain('機構統計平均 120')
    expect(text).toContain('統計截至 2024-11-08(Fri)，4 家')
    expect(text).not.toContain('發報告')
  })

  it('A-T2 & A-T6 & A-T8: completion single clean line, future date copy, and no refresh score boost', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const s5 = buildStatisticSnapshot({ rateDate: '2026-12-25', firmsCount: 6 })
    const completion = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([
        completionHolding('9901', { name: '測試股', qty: 10, cost: 90, price: 140 }),
      ]),
      history: completionHistory({
        holdingDossiers: {
          terminal: true,
          value: [
            {
              code: '9901',
              name: '測試股',
              targets: [],
              targetAggregate: s5.targets.aggregate,
              targetSource: 'cnyes',
            },
          ],
        },
      }),
    })
    const values = completion.rows[0]?.target?.values || []
    expect(values).toHaveLength(1)
    expect(values[0]).toContain('機構統計平均 120 元')
    expect(values[0]).toContain('鉅亨網')
    expect(values[0]).not.toMatch(/https?:\/\/|meanTarget|medianTarget/)

    const futureSnap = buildStatisticSnapshot({ rateDate: '2027-01-01', firmsCount: 6 })
    expect(isFutureTargetReportDay('2027-01-01', TODAY)).toBe(true)
    render(
      <TargetReferenceRows
        holding={{ code: '9901', name: '測試股', qty: 10, cost: 90, price: 100, asOf: TODAY }}
        dossier={{
          code: '9901',
          targets: [],
          targetAggregate: futureSnap.targets.aggregate,
          targetSource: 'cnyes',
        }}
      />
    )
    expect(screen.getByTestId('holding-target-date-status')).toHaveTextContent(
      '統計日期在今天之後，先不用'
    )
    expect(screen.getByTestId('holding-target-source')).toHaveTextContent('鉅亨網')
    expect(screen.queryByText(/https:\/\//)).toBeNull()

    const s90 = buildStatisticSnapshot({ rateDate: '2026-10-01', firmsCount: 6 })
    const s91 = buildStatisticSnapshot({ rateDate: '2026-09-30', firmsCount: 6 })
    const c90 = buildReportRefreshCandidates({
      holdings: [{ code: '9901', name: '測試股', qty: 10, price: 100 }],
      dossierByCode: new Map([
        ['9901', { code: '9901', targets: [], targetAggregate: s90.targets.aggregate }],
      ]),
    })
    const c91 = buildReportRefreshCandidates({
      holdings: [{ code: '9901', name: '測試股', qty: 10, price: 100 }],
      dossierByCode: new Map([
        ['9901', { code: '9901', targets: [], targetAggregate: s91.targets.aggregate }],
      ]),
    })
    expect(c91[0].score).toBe(c90[0].score)

    // Non-statistic owner-attested report keeps original boost (>90d) & empty targetConsensusLabel
    const r91 = buildReportRefreshCandidates({
      holdings: [{ code: '9901', name: '測試股', qty: 10, price: 100 }],
      dossierByCode: new Map([
        ['9901', { code: '9901', targets: [ownerAttestedRow({ date: '2026-09-30' })] }],
      ]),
    })
    expect(r91[0].score).toBe(c90[0].score + 3)
    expect(targetConsensusLabel({ source: 'reports', evidenceKind: 'owner-attested' })).toBe('')
  })

  it('rounds statistic meanTarget 123.4567 to 123.46 across all 4 prompt/report surfaces', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const snap = buildStatisticSnapshot({
      meanTarget: 123.4567,
      firmsCount: 6,
      rateDate: '2026-12-25',
    })
    const dossier = {
      code: '9901',
      name: '測試股',
      targets: [],
      targetAggregate: snap.targets.aggregate,
      targetSource: 'cnyes',
    }
    const consensus = computeTargetConsensus({
      ...dossier,
      currentPrice: 100,
      currentPriceAsOf: TODAY,
      today: TODAY,
    })

    // 1. AI prompt
    const signals = formatTaiwanMarketSignals(
      buildTaiwanMarketSignals({
        holdings: [{ code: '9901', name: '測試股', price: 100, asOf: TODAY }],
        dossiers: [dossier],
        newsEvents: [],
        today: TODAY,
      }),
      { now: TODAY }
    )
    expect(signals).toContain('123.46')
    expect(signals).not.toContain('123.4567')

    // 2. Podcast
    const podcast = renderContextSummary({
      tags: null,
      news: null,
      target: {
        hasTargets: true,
        count: consensus.coverageCount,
        median: consensus.avgTarget,
        upsidePct: consensus.upside,
        source: consensus.source,
        coverageCount: consensus.coverageCount,
        latestTargetDate: consensus.latestTargetDate,
        statistic: consensus.statistic,
        ownerAttestedFirmCount: 0,
      },
    })
    expect(podcast).toContain('123.46')
    expect(podcast).not.toContain('123.4567')

    // 3. AI report (StockBreakdownSection + buildPortfolioFallbackSummary)
    render(
      <StockBreakdownSection
        holdings={[]}
        acceptedRowKinds={['ai']}
        dailyReport={{
          id: 'pd77-stat-decimal-12346',
          analysisStatus: 'succeeded',
          aiInsight: '個股判定完成。',
          finmindDataCount: 1,
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            {
              code: '9901',
              name: '測試股',
              signal: '穩 · 按計畫檢查',
              isAnomaly: true,
              todayPct: 0.5,
              weight: 0.2,
              verdict: '持續觀察。',
              evidenceBullets: ['今日 +0.50%'],
              rowKind: 'ai',
              financialEvidence: {
                targetReadEvidence: {
                  code: '9901',
                  targets: [],
                  targetAggregate: snap.targets.aggregate,
                  currentPrice: 100,
                  currentPriceAsOf: TODAY,
                },
                targetConsensus: consensus,
                valuation: {},
                institutionalStreak: {},
              },
            },
          ],
        }}
      />
    )
    const strip = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
    expect(strip).toContain('123.46')
    expect(strip).not.toContain('123.4567')
    const kpiCell = within(document.body)
      .getAllByTestId('stock-breakdown-kpi-cell')
      .find((item) => item.getAttribute('data-kpi-key') === 'analystTarget')
    expect(kpiCell.textContent || '').toContain('123.46')
    expect(kpiCell.textContent || '').not.toContain('123.4567')

    const fallbackSummary = buildPortfolioFallbackSummary(
      { code: '9901', type: '股票' },
      {
        code: '9901',
        position: { code: '9901', price: 100, asOf: TODAY },
        targets: [],
        targetAggregate: snap.targets.aggregate,
      },
      {}
    )
    expect(fallbackSummary).toContain('123.46')
    expect(fallbackSummary).not.toContain('123.4567')

    // 4. Target summary for AI
    const targetSummary = summarizeQualifiedTargetsForPrompt(dossier, { today: TODAY })
    expect(targetSummary).toContain('123.46')
    expect(targetSummary).not.toContain('123.4567')
  })
})
