// @vitest-environment jsdom
import fs from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCnyesAggregateItem } from '../../api/_lib/cnyes-target-price.js'
import {
  buildTargetPriceSnapshot,
  withStatisticEvidence,
} from '../../api/_lib/target-price-snapshot.js'
import { buildPortfolioFallbackSummary } from '../../api/research.js'
import { OverlayPortal, OverlayProvider } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import { HoldingsTable } from '../../src/components/holdings/HoldingsTable.jsx'
import StockBreakdownSection from '../../src/components/reports/StockBreakdownSection.jsx'
import { buildDashboardHeadline } from '../../src/lib/dashboardHeadline.js'
import { TARGETS_FRESHNESS_THRESHOLDS } from '../../src/lib/dateUtils.js'
import { buildTodayActions } from '../../src/lib/holdingsActionRail.js'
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
import {
  computeTargetConsensus,
  resolveDisplayTarget,
  resolveOperationalTarget,
  sanitizeTargetFinancialEvidence,
  summarizeQualifiedTargetsForPrompt,
} from '../../src/lib/targetConsensus.js'
import {
  TARGET_PRICE_STALE_DAYS,
  formatTargetPriceStaleLabel,
  isTargetPriceStale,
} from '../../src/lib/targetEligibility.js'
import { createPersonalTargetOrigin } from '../../src/lib/targetProvenance.js'
import { buildOwnerTargetReport } from '../../src/lib/ownerTargetReport.js'
import { rankTodayPriority } from '../../src/lib/todayPriorityRanking.js'

const TODAY = '2026-12-30'
const TODAY_CLOCK = new Date('2026-12-30T04:00:00Z')
const STALE_LABEL = '已過 90 天，只供參考'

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
        fetchedAt: TODAY_CLOCK.toISOString(),
      },
      now: TODAY_CLOCK,
    })
  )
}

function ownerAttestedRow({
  code = '9901',
  firm = '測試券商',
  target = 140,
  date = '2026-12-25',
} = {}) {
  const result = buildOwnerTargetReport(
    {
      code,
      firm,
      target,
      date,
      sourceUrl: `https://reports.example/${code}/${encodeURIComponent(firm)}`,
    },
    { today: TODAY }
  )
  if (!result.row) throw new Error(result.error || 'failed to build owner report')
  return result.row
}

function makeHolding({ code = '9901', price = 100, asOf = TODAY, extra = {} } = {}) {
  return {
    code,
    name: '測試股',
    type: '股票',
    qty: 100,
    cost: 90,
    price,
    value: price * 100,
    asOf,
    dayQuote: { state: 'close', current: true, asOf },
    ...extra,
  }
}

function renderBreakdown(dossier, { currentPrice = 100, today = TODAY } = {}) {
  return render(
    <StockBreakdownSection
      holdings={[]}
      acceptedRowKinds={['ai']}
      dailyReport={{
        id: `pd82-breakdown-${dossier.code}-${Math.random()}`,
        analysisStatus: 'succeeded',
        aiInsight: '個股判定完成。',
        finmindDataCount: 1,
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          {
            code: dossier.code,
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
                code: dossier.code,
                targets: dossier.targets || [],
                targetAggregate: dossier.targetAggregate || null,
                currentPrice,
                currentPriceAsOf: today,
              },
              targetConsensus: {
                code: dossier.code,
                contributions: (dossier.targets || []).map((row) => ({ ...row })),
                statistic: dossier.targetAggregate || null,
                currentPrice,
                currentPriceAsOf: today,
              },
              valuation: {},
              institutionalStreak: {},
            },
          },
        ],
      }}
    />
  )
}

function buildCompletionValues(dossier) {
  const result = buildHoldingCompletion({
    portfolioId: 'me',
    readings: completionReadings([
      completionHolding(dossier.code, { name: '測試股', qty: 10, cost: 90, price: 100 }),
    ]),
    history: completionHistory({
      holdingDossiers: {
        terminal: true,
        value: [dossier],
      },
    }),
  })
  return (result.rows[0]?.target?.values || []).join(' ')
}

function renderDetail(dossier, holding) {
  const detail = buildHoldingDetailDossier({
    code: holding.code,
    holdings: [holding],
    holdingDossiers: [{ ...dossier, position: holding }],
  })
  return render(
    <OverlayProvider>
      <HoldingDetailPane
        open
        detail={detail}
        portfolioTotalValue={holding.value || 10000}
        onClose={() => {}}
      />
      <OverlayPortal />
    </OverlayProvider>
  )
}

describe('PD-82 target price 90-day staleness unification and date display', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    cleanup()
  })

  it('exports TARGET_PRICE_STALE_DAYS = 90 and exact stale helpers', () => {
    expect(TARGET_PRICE_STALE_DAYS).toBe(90)

    for (const age of [0, 30, 31, 90]) {
      expect(isTargetPriceStale(age)).toBe(false)
      expect(formatTargetPriceStaleLabel(age)).toBe('')
    }
    for (const age of [91, 180]) {
      expect(isTargetPriceStale(age)).toBe(true)
      expect(formatTargetPriceStaleLabel(age)).toBe(STALE_LABEL)
    }
    for (const invalid of [null, undefined, NaN, Infinity, -Infinity, '91', true, {}]) {
      expect(isTargetPriceStale(invalid)).toBe(false)
      expect(formatTargetPriceStaleLabel(invalid)).toBe('')
    }
  })

  it.each([
    { age: 30, date: '2026-11-30', expectedDay: '2026-11-30(Mon)', stale: false },
    { age: 31, date: '2026-11-29', expectedDay: '2026-11-29(Sun)', stale: false },
    { age: 90, date: '2026-10-01', expectedDay: '2026-10-01(Thu)', stale: false },
    { age: 91, date: '2026-09-30', expectedDay: '2026-09-30(Wed)', stale: true },
  ])(
    'verified statistic boundary age=$age ($date) agrees across all surfaces',
    ({ date, expectedDay, stale }) => {
      vi.useFakeTimers()
      vi.setSystemTime(TODAY_CLOCK)

      const holding = makeHolding({ code: '9901', price: 100 })
      const snap = buildStatisticSnapshot({
        code: '9901',
        meanTarget: 120,
        firmsCount: 6,
        rateDate: date,
      })
      const dossier = {
        code: '9901',
        name: '測試股',
        position: holding,
        targets: [],
        targetAggregate: snap.targets.aggregate,
        targetSource: 'cnyes',
      }

      // Operational target resolver
      const selected = resolveOperationalTarget(holding, dossier, { today: TODAY })
      if (stale) {
        expect(selected).toBeNull()
      } else {
        expect(selected?.value).toBe(120)
        expect(selected?.consensus?.isStale).toBe(false)
      }

      // 持倉頁: HoldingsTable
      const tableView = render(
        <HoldingsTable
          holdings={[holding]}
          dossierByCode={new Map([['9901', dossier]])}
          expandedStock="9901"
          setExpandedStock={() => {}}
          onOpenDetail={() => {}}
          portfolioTotalValue={10000}
        />
      )
      const panelText = screen.getByTestId('holding-price-position-9901').textContent || ''
      expect(panelText).toContain(expectedDay)
      expect(panelText).not.toContain('已過 30 天')
      if (stale) expect(panelText).toContain(STALE_LABEL)
      else expect(panelText).not.toContain(STALE_LABEL)
      tableView.unmount()

      // 詳情: TargetReferenceRows
      const drillView = render(<TargetReferenceRows holding={holding} dossier={dossier} />)
      const consensusText = screen.getByTestId('holding-target-consensus').textContent || ''
      expect(consensusText).toContain(expectedDay)
      expect(consensusText).not.toContain('已過 30 天')
      if (stale) {
        expect(consensusText).toContain(STALE_LABEL)
        expect(screen.queryByTestId('holding-target-distance')).toBeNull()
      } else {
        expect(consensusText).not.toContain(STALE_LABEL)
        expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距統計平均')
      }
      drillView.unmount()

      // 詳情: HoldingDetailPane valuation grid
      const detailView = renderDetail(dossier, holding)
      if (stale) {
        expect(screen.getByTestId('holding-target-consensus').textContent || '').toContain(
          STALE_LABEL
        )
      } else {
        const gridText = screen.getByTestId('holding-drawer-valuation-grid').textContent || ''
        expect(gridText).toContain(`統計截至 ${expectedDay}`)
        expect(gridText).not.toContain(STALE_LABEL)
      }
      detailView.unmount()

      // 收盤分析: StockBreakdownSection
      const breakdownView = renderBreakdown(dossier)
      const stripText = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
      const kpiText =
        within(document.body)
          .getAllByTestId('stock-breakdown-kpi-cell')
          .find((el) => el.getAttribute('data-kpi-key') === 'analystTarget')?.textContent || ''
      expect(stripText).toContain(expectedDay)
      expect(kpiText).toContain(expectedDay)
      if (stale) {
        expect(stripText).toContain(STALE_LABEL)
        expect(kpiText).toContain(STALE_LABEL)
      } else {
        expect(stripText).not.toContain(STALE_LABEL)
        expect(kpiText).not.toContain(STALE_LABEL)
      }
      breakdownView.unmount()

      // 給 AI 的字: prompt, research fallback, daily signal
      const promptText = summarizeQualifiedTargetsForPrompt(dossier, { today: TODAY })
      const researchText = buildPortfolioFallbackSummary(
        { code: '9901', type: '股票' },
        dossier,
        {}
      )
      const dailyText = formatTaiwanMarketSignals(
        buildTaiwanMarketSignals({
          holdings: [holding],
          dossiers: [dossier],
          newsEvents: [],
          today: TODAY,
        }),
        { now: TODAY }
      )
      for (const aiText of [promptText, researchText, dailyText]) {
        expect(aiText).toContain(expectedDay)
        expect(aiText).not.toContain('已過 30 天')
        if (stale) expect(aiText).toContain(STALE_LABEL)
        else expect(aiText).not.toContain(STALE_LABEL)
      }

      // 補齊清單: holdingCompletion
      const completionText = buildCompletionValues(dossier)
      expect(completionText).toContain(expectedDay)
      expect(completionText).not.toContain('已過 30 天')
      if (stale) expect(completionText).toContain(STALE_LABEL)
      else expect(completionText).not.toContain(STALE_LABEL)
    }
  )

  it.each([
    { age: 30, date: '2026-11-30', expectedDay: '2026-11-30(Mon)', stale: false },
    { age: 31, date: '2026-11-29', expectedDay: '2026-11-29(Sun)', stale: false },
    { age: 90, date: '2026-10-01', expectedDay: '2026-10-01(Thu)', stale: false },
    { age: 91, date: '2026-09-30', expectedDay: '2026-09-30(Wed)', stale: true },
  ])(
    'owner-attested broker report boundary age=$age ($date) agrees across all surfaces',
    ({ date, expectedDay, stale }) => {
      vi.useFakeTimers()
      vi.setSystemTime(TODAY_CLOCK)

      const holding = makeHolding({ code: '9901', price: 100 })
      const row = ownerAttestedRow({ code: '9901', firm: '測試券商', target: 140, date })
      const dossier = {
        code: '9901',
        name: '測試股',
        position: holding,
        targets: [row],
      }

      // 持倉頁: HoldingsTable
      const tableView = render(
        <HoldingsTable
          holdings={[holding]}
          dossierByCode={new Map([['9901', dossier]])}
          expandedStock="9901"
          setExpandedStock={() => {}}
          onOpenDetail={() => {}}
          portfolioTotalValue={10000}
        />
      )
      const panelText = screen.getByTestId('holding-price-position-9901').textContent || ''
      expect(panelText).toContain(expectedDay)
      if (stale) expect(panelText).toContain(STALE_LABEL)
      else expect(panelText).not.toContain(STALE_LABEL)
      tableView.unmount()

      // 詳情: TargetReferenceRows
      const drillView = render(<TargetReferenceRows holding={holding} dossier={dossier} />)
      const rowStatus = screen.getByTestId('holding-target-date-status').textContent || ''
      expect(rowStatus).toContain(expectedDay)
      expect(rowStatus).not.toContain('過期，僅參考')
      if (stale) {
        expect(rowStatus).toContain(STALE_LABEL)
        expect(screen.queryByTestId('holding-target-distance')).toBeNull()
      } else {
        expect(rowStatus).not.toContain(STALE_LABEL)
        expect(screen.getByTestId('holding-target-consensus').textContent || '').toContain(
          expectedDay
        )
        expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('距券商目標')
      }
      drillView.unmount()

      // 詳情: HoldingDetailPane valuation grid
      const detailView = renderDetail(dossier, holding)
      if (stale) {
        expect(screen.getByTestId('holding-target-date-status').textContent || '').toContain(
          STALE_LABEL
        )
      } else {
        const gridText = screen.getByTestId('holding-drawer-valuation-grid').textContent || ''
        expect(gridText).toContain(`報告日 ${expectedDay}`)
        expect(gridText).not.toContain(STALE_LABEL)
      }
      detailView.unmount()

      // 收盤分析: StockBreakdownSection
      const breakdownView = renderBreakdown(dossier)
      const stripText = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
      const kpiText =
        within(document.body)
          .getAllByTestId('stock-breakdown-kpi-cell')
          .find((el) => el.getAttribute('data-kpi-key') === 'analystTarget')?.textContent || ''
      expect(stripText).toContain(expectedDay)
      expect(kpiText).toContain(expectedDay)
      if (stale) {
        expect(stripText).toContain(STALE_LABEL)
        expect(kpiText).toContain(STALE_LABEL)
      } else {
        expect(stripText).not.toContain(STALE_LABEL)
        expect(kpiText).not.toContain(STALE_LABEL)
      }
      breakdownView.unmount()

      // 給 AI 的字: prompt, research fallback, daily signal
      const promptText = summarizeQualifiedTargetsForPrompt(dossier, { today: TODAY })
      const researchText = buildPortfolioFallbackSummary(
        { code: '9901', type: '股票' },
        dossier,
        {}
      )
      const dailyText = formatTaiwanMarketSignals(
        buildTaiwanMarketSignals({
          holdings: [holding],
          dossiers: [dossier],
          newsEvents: [],
          today: TODAY,
        }),
        { now: TODAY }
      )
      for (const aiText of [promptText, researchText, dailyText]) {
        expect(aiText).toContain(expectedDay)
        if (stale) expect(aiText).toContain(STALE_LABEL)
        else expect(aiText).not.toContain(STALE_LABEL)
      }

      // 補齊清單: holdingCompletion
      const completionText = buildCompletionValues(dossier)
      expect(completionText).toContain(expectedDay)
      if (stale) expect(completionText).toContain(STALE_LABEL)
      else expect(completionText).not.toContain(STALE_LABEL)
    }
  )

  it('non-age unusable targets never falsely display 已過 90 天，只供參考', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    // Case 1: 45-day-old statistic, but holding has NO asOf
    const noAsOfHolding = {
      code: '9901',
      name: '測試股',
      type: '股票',
      qty: 100,
      cost: 90,
      price: 100,
      value: 10000,
      asOf: null,
      dayQuote: null,
    }
    const stat45 = buildStatisticSnapshot({
      code: '9901',
      meanTarget: 120,
      firmsCount: 6,
      rateDate: '2026-11-15',
    })
    const statDossier = {
      code: '9901',
      name: '測試股',
      position: noAsOfHolding,
      targets: [],
      targetAggregate: stat45.targets.aggregate,
      targetSource: 'cnyes',
    }
    const v1 = render(<TargetReferenceRows holding={noAsOfHolding} dossier={statDossier} />)
    expect(screen.queryByTestId('holding-target-distance')).toBeNull()
    expect(screen.getByTestId('holding-target-consensus').textContent || '').not.toContain(
      STALE_LABEL
    )
    expect(screen.getByTestId('holding-target-consensus').textContent || '').not.toContain(
      '已過 30 天'
    )
    v1.unmount()

    const t1 = render(
      <HoldingsTable
        holdings={[noAsOfHolding]}
        dossierByCode={new Map([['9901', statDossier]])}
        expandedStock="9901"
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        portfolioTotalValue={10000}
      />
    )
    expect(screen.getByTestId('holding-price-position-9901').textContent || '').not.toContain(
      STALE_LABEL
    )
    t1.unmount()

    const r1 = buildPortfolioFallbackSummary({ code: '9901', type: '股票' }, statDossier, {})
    expect(r1).not.toContain(STALE_LABEL)
    expect(r1).not.toContain('已過 30 天')

    // Case 2: 45-day-old high-dispersion owner-attested targets
    const holding = makeHolding({ code: '9901', price: 100 })
    const dispDossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [
        ownerAttestedRow({ code: '9901', firm: '甲券商', target: 86, date: '2026-11-15' }),
        ownerAttestedRow({ code: '9901', firm: '乙券商', target: 1150, date: '2026-11-15' }),
      ],
    }
    const v2 = render(<TargetReferenceRows holding={holding} dossier={dispDossier} />)
    expect(screen.queryByTestId('holding-target-distance')).toBeNull()
    const dispConsensus = screen.getByTestId('holding-target-consensus').textContent || ''
    expect(dispConsensus).toContain('券商目標價差很大，不算平均')
    expect(dispConsensus).not.toMatch(/合格券商共識|低覆蓋均值|618/)
    expect(document.body.textContent || '').not.toContain(STALE_LABEL)
    expect(document.body.textContent || '').not.toContain('過期，僅參考')
    const dispRows = screen.getAllByTestId('holding-target-reference-row')
    expect(dispRows).toHaveLength(2)
    for (const rowEl of dispRows) {
      expect(rowEl.textContent || '').toContain('2026-11-15(Sun)')
    }
    v2.unmount()
    // Case 3: 45-day-old owner-attested report with missing asOf in research fallback
    const reportNoAsOf = buildPortfolioFallbackSummary(
      { code: '9901', type: '股票' },
      {
        code: '9901',
        name: '測試股',
        position: noAsOfHolding,
        targets: [
          ownerAttestedRow({ code: '9901', firm: '測試券商', target: 140, date: '2026-11-15' }),
        ],
      },
      {}
    )
    expect(reportNoAsOf).not.toContain(STALE_LABEL)
    expect(reportNoAsOf).toContain('2026-11-15(Sun)')
  })

  it('31–90d verified statistics still never trigger 上緣 / 到價 / 需復盤 judgments', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const holding = makeHolding({ code: '9901', price: 150 })
    const stat45 = buildStatisticSnapshot({
      code: '9901',
      meanTarget: 120,
      medianTarget: 125,
      max: 160,
      firmsCount: 6,
      rateDate: '2026-11-15',
    })
    const dossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [],
      targetAggregate: stat45.targets.aggregate,
      freshness: { targets: 'stale' },
    }
    expect(resolveOperationalTarget(holding, dossier, { today: TODAY })?.upperBound).toBeNull()
    expect(
      rankTodayPriority({ holdings: [holding], holdingDossiers: [dossier], totalVal: 15000 }).items
    ).toEqual([])
    const headline = buildDashboardHeadline([dossier], { viewMode: 'insider-compressed' })
    expect(headline.headline).not.toMatch(/已到上緣|接近估值上緣/)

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

  it('personal target price has no date and no stale label across all surfaces', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const holding = makeHolding({
      code: '9901',
      price: 100,
      extra: {
        targetPrice: 150,
        targetOrigin: createPersonalTargetOrigin('9901', 150),
      },
    })
    const dossier = { code: '9901', name: '測試股', position: holding, targets: [] }

    const t = render(
      <HoldingsTable
        holdings={[holding]}
        dossierByCode={new Map([['9901', dossier]])}
        expandedStock="9901"
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        portfolioTotalValue={10000}
      />
    )
    const tableText = screen.getByTestId('holding-price-position-9901').textContent || ''
    expect(tableText).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(tableText).not.toContain(STALE_LABEL)
    t.unmount()

    const r = render(<TargetReferenceRows holding={holding} dossier={dossier} />)
    expect(document.body.textContent || '').not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(document.body.textContent || '').not.toContain(STALE_LABEL)
    r.unmount()

    const d = renderDetail(dossier, holding)
    const gridText = screen.getByTestId('holding-drawer-valuation-grid').textContent || ''
    expect(gridText).toContain('個人目標價')
    expect(gridText).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(gridText).not.toContain(STALE_LABEL)
    d.unmount()

    const ai = buildPortfolioFallbackSummary({ code: '9901', type: '股票' }, dossier, {})
    expect(ai).toBe('股票 | 需補研究 | 合格目標150 | FinMind缺')
    expect(ai).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(ai).not.toContain(STALE_LABEL)
  })

  it('uses Taipei calendar days across UTC midnight and holiday boundaries', () => {
    vi.useFakeTimers()
    const rateDate = '2026-10-01'
    const snap = buildStatisticSnapshot({
      code: '2330',
      meanTarget: 120,
      firmsCount: 6,
      rateDate,
    })
    const makeDossier = (asOf) => ({
      code: '2330',
      name: '台積電',
      position: makeHolding({ code: '2330', price: 100, asOf }),
      targets: [],
      targetAggregate: snap.targets.aggregate,
      targetSource: 'cnyes',
    })

    // 2026-12-30 15:30Z = Taipei 2026-12-30 23:30 (age 90d), Tokyo 2026-12-31 00:30
    const beforeTaipeiMidnight = new Date('2026-12-30T15:30:00Z')
    vi.setSystemTime(beforeTaipeiMidnight)
    const d90 = makeDossier('2026-12-30')
    expect(
      computeTargetConsensus({
        code: '2330',
        targetAggregate: snap.targets.aggregate,
        currentPrice: 100,
        currentPriceAsOf: '2026-12-30',
        today: beforeTaipeiMidnight,
      })
    ).toMatchObject({ freshnessDays: 90, isStale: false })
    expect(
      resolveOperationalTarget(d90.position, d90, { today: beforeTaipeiMidnight })?.value
    ).toBe(120)
    expect(summarizeQualifiedTargetsForPrompt(d90, { today: beforeTaipeiMidnight })).not.toContain(
      STALE_LABEL
    )
    const v90 = render(<TargetReferenceRows holding={d90.position} dossier={d90} />)
    expect(screen.getByTestId('holding-target-consensus').textContent || '').not.toContain(
      STALE_LABEL
    )
    v90.unmount()

    // 2026-12-30 16:30Z = Taipei 2026-12-31 00:30 (age 91d), UTC 2026-12-30 16:30
    const afterTaipeiMidnight = new Date('2026-12-30T16:30:00Z')
    vi.setSystemTime(afterTaipeiMidnight)
    const d91 = makeDossier('2026-12-30')
    expect(
      computeTargetConsensus({
        code: '2330',
        targetAggregate: snap.targets.aggregate,
        currentPrice: 100,
        currentPriceAsOf: '2026-12-30',
        today: afterTaipeiMidnight,
      })
    ).toBeNull()
    expect(resolveOperationalTarget(d91.position, d91, { today: afterTaipeiMidnight })).toBeNull()
    expect(summarizeQualifiedTargetsForPrompt(d91, { today: afterTaipeiMidnight })).toContain(
      STALE_LABEL
    )
    const v91 = render(<TargetReferenceRows holding={d91.position} dossier={d91} />)
    expect(screen.getByTestId('holding-target-consensus').textContent || '').toContain(STALE_LABEL)
    v91.unmount()

    // Closed-market / holiday checks: 2026-12-25, 2026-12-26, 2027-01-01, 2027-01-04
    const dChristmas = makeDossier('2026-12-24')
    expect(
      resolveOperationalTarget(dChristmas.position, dChristmas, { today: '2026-12-25' })?.consensus
        ?.freshnessDays
    ).toBe(85)
    expect(
      resolveOperationalTarget(dChristmas.position, dChristmas, { today: '2026-12-26' })?.consensus
        ?.freshnessDays
    ).toBe(86)
    expect(
      resolveOperationalTarget(dChristmas.position, dChristmas, { today: '2027-01-01' })
    ).toBeNull()
    expect(
      resolveOperationalTarget(dChristmas.position, dChristmas, { today: '2027-01-04' })
    ).toBeNull()
  })

  it('M1/O1: holdingsActionRail suppresses buy/trim cues for statistics (mean and median) at 10d/31d/90d while keeping broker reports and personal targets', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const statDates = ['2026-12-20', '2026-11-29', '2026-10-01']
    for (const rateDate of statDates) {
      for (const variant of [
        { label: 'mean', meanTarget: 120, medianTarget: 130 },
        { label: 'median', meanTarget: null, medianTarget: 120 },
      ]) {
        const snap = buildStatisticSnapshot({
          code: '9901',
          meanTarget: variant.meanTarget,
          medianTarget: variant.medianTarget,
          firmsCount: 6,
          rateDate,
        })
        const nearHolding = makeHolding({ code: '9901', price: 114 })
        const nearDossier = {
          code: '9901',
          name: '測試股',
          position: nearHolding,
          targets: [],
          targetAggregate: snap.targets.aggregate,
        }
        const nearActions = buildTodayActions({
          holdings: [nearHolding],
          dossiers: [nearDossier],
          now: TODAY_CLOCK,
        })
        expect(
          nearActions.doItems.map((i) => i.body).join(' '),
          `${variant.label} ${rateDate} near`
        ).not.toMatch(/接近券商目標價|分批調節/)

        const farHolding = makeHolding({ code: '9901', price: 100 })
        const farDossier = {
          code: '9901',
          name: '測試股',
          position: farHolding,
          targets: [],
          targetAggregate: snap.targets.aggregate,
        }
        const farActions = buildTodayActions({
          holdings: [farHolding],
          dossiers: [farDossier],
          now: TODAY_CLOCK,
        })
        expect(
          farActions.dontItems.map((i) => i.body).join(' '),
          `${variant.label} ${rateDate} far`
        ).not.toContain('尚未到加碼條件')
      }
    }

    // Owner-attested broker report keeps both action-rail cues
    const reportRow = ownerAttestedRow({
      code: '9901',
      firm: '測試券商',
      target: 120,
      date: '2026-11-29',
    })
    const reportNearHolding = makeHolding({ code: '9901', price: 114 })
    const reportNearActions = buildTodayActions({
      holdings: [reportNearHolding],
      dossiers: [
        { code: '9901', name: '測試股', position: reportNearHolding, targets: [reportRow] },
      ],
      now: TODAY_CLOCK,
    })
    expect(reportNearActions.doItems.map((i) => i.body).join(' ')).toContain('接近券商目標價')

    const reportFarHolding = makeHolding({ code: '9901', price: 100 })
    const reportFarActions = buildTodayActions({
      holdings: [reportFarHolding],
      dossiers: [
        { code: '9901', name: '測試股', position: reportFarHolding, targets: [reportRow] },
      ],
      now: TODAY_CLOCK,
    })
    expect(reportFarActions.dontItems.map((i) => i.body).join(' ')).toContain('尚未到加碼條件')

    // Personal target keeps both action-rail cues
    const personalNearHolding = makeHolding({
      code: '9901',
      price: 114,
      extra: { targetPrice: 120, targetOrigin: createPersonalTargetOrigin('9901', 120) },
    })
    const personalNearActions = buildTodayActions({
      holdings: [personalNearHolding],
      dossiers: [{ code: '9901', name: '測試股', position: personalNearHolding, targets: [] }],
      now: TODAY_CLOCK,
    })
    expect(personalNearActions.doItems.map((i) => i.body).join(' ')).toContain('接近個人目標')

    const personalFarHolding = makeHolding({
      code: '9901',
      price: 100,
      extra: { targetPrice: 120, targetOrigin: createPersonalTargetOrigin('9901', 120) },
    })
    const personalFarActions = buildTodayActions({
      holdings: [personalFarHolding],
      dossiers: [{ code: '9901', name: '測試股', position: personalFarHolding, targets: [] }],
      now: TODAY_CLOCK,
    })
    expect(personalFarActions.dontItems.map((i) => i.body).join(' ')).toContain('尚未到加碼條件')
  })

  it('M3: mixed expired broker report (92d, 2026-10-04) and statistic (91d, 2026-10-05) never cross-label dates across all four surfaces', () => {
    const M3_TODAY = '2027-01-04'
    const M3_CLOCK = new Date('2027-01-04T04:00:00Z')
    vi.useFakeTimers()
    vi.setSystemTime(M3_CLOCK)

    const holding = makeHolding({ code: '9901', price: 100, asOf: M3_TODAY })
    const reportResult = buildOwnerTargetReport(
      {
        code: '9901',
        firm: '測試券商',
        target: 140,
        date: '2026-10-04',
        sourceUrl: 'https://reports.example/9901/m3',
      },
      { today: M3_TODAY }
    )
    if (!reportResult.row) throw new Error(reportResult.error || 'failed to build owner report')
    const snap = buildStatisticSnapshot({
      code: '9901',
      meanTarget: 120,
      firmsCount: 6,
      rateDate: '2026-10-05',
    })
    const dossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [reportResult.row],
      targetAggregate: snap.targets.aggregate,
      targetSource: 'cnyes',
    }

    const sanitized = sanitizeTargetFinancialEvidence(
      {
        targetReadEvidence: {
          code: '9901',
          targets: dossier.targets,
          targetAggregate: dossier.targetAggregate,
          currentPrice: 100,
          currentPriceAsOf: M3_TODAY,
        },
        targetConsensus: { code: '9901', currentPrice: 100, currentPriceAsOf: M3_TODAY },
      },
      { code: '9901', today: M3_TODAY }
    )
    expect(sanitized.targetReadState.latestBrokerReportDate).toBe('2026-10-04')
    expect(sanitized.targetReadState.statisticAsOf).toBe('2026-10-05')

    // StockBreakdownSection: non-statistic expired branch uses broker report date
    const breakdownView = renderBreakdown(dossier, { currentPrice: 100, today: M3_TODAY })
    const stripText = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
    const kpiText =
      within(document.body)
        .getAllByTestId('stock-breakdown-kpi-cell')
        .find((el) => el.getAttribute('data-kpi-key') === 'analystTarget')?.textContent || ''
    expect(stripText).toContain('報告日 2026-10-04(Sun)')
    expect(stripText).not.toContain('報告日 2026-10-05')
    expect(kpiText).toContain('報告日 2026-10-04(Sun)')
    expect(kpiText).not.toContain('報告日 2026-10-05')
    breakdownView.unmount()

    // HoldingsTable: statistic summary shows statistic as-of date
    const tableView = render(
      <HoldingsTable
        holdings={[holding]}
        dossierByCode={new Map([['9901', dossier]])}
        expandedStock="9901"
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        portfolioTotalValue={10000}
      />
    )
    const tableText = screen.getByTestId('holding-price-position-9901').textContent || ''
    expect(tableText).toContain('機構統計平均 120 元')
    expect(tableText).toContain('統計截至 2026-10-05(Mon)')
    expect(tableText).not.toContain('統計截至 2026-10-04')
    tableView.unmount()

    // TargetReferenceRows: consensus header shows statistic as-of; report row shows report date
    const drillView = render(<TargetReferenceRows holding={holding} dossier={dossier} />)
    expect(screen.getByTestId('holding-target-consensus').textContent || '').toContain(
      '統計截至 2026-10-05(Mon)'
    )
    expect(screen.getByTestId('holding-target-date-status').textContent || '').toContain(
      '本人登錄 · 2026-10-04(Sun)'
    )
    drillView.unmount()

    // dailyAnalysisRuntime: prioritizes broker report, prints broker report date
    const dailyText = formatTaiwanMarketSignals(
      buildTaiwanMarketSignals({
        holdings: [holding],
        dossiers: [dossier],
        newsEvents: [],
        today: M3_TODAY,
      }),
      { now: M3_TODAY }
    )
    expect(dailyText).toContain('報告日 2026-10-04(Sun)')
    expect(dailyText).not.toContain('報告日 2026-10-05')

    // summarizeQualifiedTargetsForPrompt: statistic summary uses statistic date, row uses report date
    const promptText = summarizeQualifiedTargetsForPrompt(dossier, { today: M3_TODAY })
    expect(promptText).toContain('統計截至 2026-10-05(Mon)')
    expect(promptText).toContain('報告日 2026-10-04(Sun)')

    // buildPortfolioFallbackSummary: prioritizes broker report date
    const researchText = buildPortfolioFallbackSummary({ code: '9901', type: '股票' }, dossier, {})
    expect(researchText).toContain('報告日 2026-10-04(Sun)')
    expect(researchText).toContain(STALE_LABEL)
    expect(researchText).not.toContain('2026-10-05')
  })

  it('F1: TARGETS_FRESHNESS_THRESHOLDS aligns aging to 90d so day 31–90 is aging and day 91 is stale', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    expect(TARGETS_FRESHNESS_THRESHOLDS).toEqual({ fresh: 7, aging: 90 })

    const makeCase = (date) => {
      const holding = makeHolding({ code: '9901', price: 100 })
      const dossier = {
        code: '9901',
        name: '測試股',
        position: holding,
        targets: [ownerAttestedRow({ code: '9901', firm: '測試券商', target: 140, date })],
      }
      return { holding, dossier }
    }

    const d31 = makeCase('2026-11-29')
    expect(summarizeQualifiedTargetsForPrompt(d31.dossier, { today: TODAY })).toContain(
      'freshness=aging'
    )
    expect(summarizeQualifiedTargetsForPrompt(d31.dossier, { today: TODAY })).not.toContain(
      'freshness=stale'
    )

    const d90 = makeCase('2026-10-01')
    expect(summarizeQualifiedTargetsForPrompt(d90.dossier, { today: TODAY })).toContain(
      'freshness=aging'
    )
    const v90 = renderDetail(d90.dossier, d90.holding)
    expect(
      screen.getByTestId('holding-drawer-freshness-chip-targets').textContent || ''
    ).not.toContain('偏舊')
    v90.unmount()

    const d91 = makeCase('2026-09-30')
    expect(summarizeQualifiedTargetsForPrompt(d91.dossier, { today: TODAY })).toContain(
      'freshness=stale'
    )
    const v91 = renderDetail(d91.dossier, d91.holding)
    expect(screen.getByTestId('holding-drawer-freshness-chip-targets').textContent || '').toContain(
      '偏舊'
    )
    v91.unmount()
  })

  it('m1/O2: stale wording appears once with 距今 N 天 and no duplicate 已過時/僅供參考', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const holding = makeHolding({ code: '9901', price: 100 })
    const snap91 = buildStatisticSnapshot({
      code: '9901',
      meanTarget: 120,
      firmsCount: 6,
      rateDate: '2026-09-30',
    })
    const statDossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [],
      targetAggregate: snap91.targets.aggregate,
      targetSource: 'cnyes',
    }
    const statDaily = formatTaiwanMarketSignals(
      buildTaiwanMarketSignals({
        holdings: [holding],
        dossiers: [statDossier],
        newsEvents: [],
        today: TODAY,
      }),
      { now: TODAY }
    )
    expect(statDaily).toContain('距今 91 天')
    expect(statDaily.split(STALE_LABEL).length - 1).toBe(1)
    expect(statDaily).not.toMatch(/已過時|僅供參考/)

    const reportDossier = {
      code: '9901',
      name: '測試股',
      position: holding,
      targets: [
        ownerAttestedRow({ code: '9901', firm: '測試券商', target: 140, date: '2026-09-30' }),
      ],
    }
    const reportDaily = formatTaiwanMarketSignals(
      buildTaiwanMarketSignals({
        holdings: [holding],
        dossiers: [reportDossier],
        newsEvents: [],
        today: TODAY,
      }),
      { now: TODAY }
    )
    expect(reportDaily).toContain('報告日 2026-09-30(Wed)')
    expect(reportDaily).toContain('距今 91 天')
    expect(reportDaily.split(STALE_LABEL).length - 1).toBe(1)
    expect(reportDaily).not.toMatch(/已過時|僅供參考/)

    const bv = renderBreakdown(reportDossier)
    const strip = screen.getByTestId('stock-breakdown-evidence-strip').textContent || ''
    expect(strip).toContain('報告日 2026-09-30(Wed)')
    expect(strip).toContain('距今 91 天')
    expect(strip.split(STALE_LABEL).length - 1).toBe(1)
    expect(strip).not.toMatch(/過時 \d+ 天|僅參考/)
    bv.unmount()
  })

  it('O3: src/index.css styles .holding-drawer-dcell-sub with label scale and theme variables', () => {
    const css = fs.readFileSync('src/index.css', 'utf8')
    const match = css.match(/\.holding-drawer-dcell-sub\s*\{([^}]*)\}/)
    expect(match, '.holding-drawer-dcell-sub rule missing').not.toBeNull()
    const body = match[1]
    expect(body).toContain('font-size: 11px')
    expect(body).toContain('color: var(--ink-soft)')
    expect(body).toContain('font-family: var(--font-mono)')
    expect(body).not.toContain('#')
  })

  describe('M7: resolveDisplayTarget and buildPortfolioFallbackSummary 18-cell matrix', () => {
    const M7_TODAY = '2027-01-04'
    const M7_CLOCK = new Date('2027-01-04T06:00:00Z')

    const makeM7Report = (date, target = 650) => {
      const built = buildOwnerTargetReport(
        {
          code: '2330',
          firm: '測試券商',
          target,
          date,
          sourceUrl: 'https://reports.example/2330',
        },
        { today: M7_TODAY }
      )
      if (!built.row) throw new Error(built.error || 'failed to build owner report')
      return built.row
    }

    const makeM7Stat = (rateDate, meanTarget = 1200, firmsCount = 6) => {
      const aggregate = {
        meanTarget,
        medianTarget: meanTarget + 20,
        min: meanTarget - 100,
        max: meanTarget + 100,
        firmsCount,
        numEst: firmsCount,
        rateDate,
      }
      const item = buildCnyesAggregateItem({ code: '2330', name: '台積電' }, aggregate)
      return withStatisticEvidence(
        buildTargetPriceSnapshot({
          stock: { code: '2330', name: '台積電', type: '股票' },
          analystPayload: {
            items: [item],
            aggregate,
            targetPriceSource: 'cnyes',
            fetchedAt: M7_CLOCK.toISOString(),
          },
          now: M7_CLOCK,
        })
      ).targets.aggregate
    }

    const m7Cases = []
    for (const report of ['active', 'expired', 'none']) {
      for (const stat of ['active', 'expired', 'none']) {
        for (const hasQuoteDate of [true, false]) {
          let expectedKind = 'none'
          let expectedText = '目前無可核對的券商共識'
          let expectedCanDistance = false
          if (report === 'active') {
            expectedKind = 'active-report'
            expectedText = '合格目標650 · 含本人登錄 1 家 · 報告日 2026-12-04(Fri)'
            expectedCanDistance = hasQuoteDate
          } else if (stat === 'active') {
            expectedKind = 'active-statistic'
            expectedText = '機構統計平均 1,200 元 · 統計截至 2026-12-25(Fri)，6 家'
            expectedCanDistance = hasQuoteDate
          } else if (report === 'expired') {
            expectedKind = 'expired-report'
            expectedText = `含本人登錄 1 家 · 報告日 2026-10-04(Sun) · ${STALE_LABEL}`
            expectedCanDistance = false
          } else if (stat === 'expired') {
            expectedKind = 'expired-statistic'
            expectedText = `機構統計平均 1,200 元 · 統計截至 2026-10-05(Mon)，6 家 · ${STALE_LABEL}`
            expectedCanDistance = false
          }
          m7Cases.push({
            report,
            stat,
            hasQuoteDate,
            expectedKind,
            expectedText,
            expectedCanDistance,
          })
        }
      }
    }

    it.each(m7Cases)(
      'M7 matrix: report=$report stat=$stat quoteDate=$hasQuoteDate -> $expectedKind',
      ({ report, stat, hasQuoteDate, expectedKind, expectedText, expectedCanDistance }) => {
        vi.useFakeTimers()
        vi.setSystemTime(M7_CLOCK)
        const holding = {
          code: '2330',
          name: '台積電',
          type: '股票',
          qty: 100,
          cost: 900,
          price: 1000,
          value: 100000,
          pnl: 10000,
          pct: 11.11,
          asOf: hasQuoteDate ? M7_TODAY : null,
        }
        const targets =
          report === 'active'
            ? [makeM7Report('2026-12-04', 650)]
            : report === 'expired'
              ? [makeM7Report('2026-10-04', 650)]
              : []
        const targetAggregate =
          stat === 'active'
            ? makeM7Stat('2026-12-25', 1200, 6)
            : stat === 'expired'
              ? makeM7Stat('2026-10-05', 1200, 6)
              : null
        const dossier = {
          code: '2330',
          name: '台積電',
          position: holding,
          targets,
          targetAggregate,
        }

        const display = resolveDisplayTarget(holding, dossier, { today: M7_TODAY })
        expect(display.kind).toBe(expectedKind)
        expect(display.canComputeDistance).toBe(expectedCanDistance)

        const summary = buildPortfolioFallbackSummary({ code: '2330', type: '股票' }, dossier, {})
        expect(summary).toContain(expectedText)
        if (expectedKind === 'active-report' || expectedKind === 'active-statistic') {
          expect(summary).not.toContain(STALE_LABEL)
        }
      }
    )

    it.each([true, false])(
      'M7 personal target with quoteDate=%s never falls back to 目前無可核對的券商共識',
      (hasQuoteDate) => {
        vi.useFakeTimers()
        vi.setSystemTime(M7_CLOCK)
        const holding = {
          code: '2454',
          name: '聯發科',
          type: '股票',
          qty: 50,
          cost: 1100,
          price: 1200,
          value: 60000,
          pnl: 5000,
          pct: 9.09,
          asOf: hasQuoteDate ? M7_TODAY : null,
          targetPrice: 1500,
          targetOrigin: createPersonalTargetOrigin('2454', 1500),
        }
        const dossier = { code: '2454', name: '聯發科', position: holding, targets: [] }

        const display = resolveDisplayTarget(holding, dossier, { today: M7_TODAY })
        expect(display.kind).toBe('personal')
        expect(display.canComputeDistance).toBe(hasQuoteDate)

        const summary = buildPortfolioFallbackSummary({ code: '2454', type: '股票' }, dossier, {})
        expect(summary).toContain('合格目標1500')
        expect(summary).not.toContain('目前無可核對的券商共識')
        expect(summary).not.toContain(STALE_LABEL)
        expect(summary).not.toMatch(/\d{4}-\d{2}-\d{2}/)
      }
    )
  })

  it('V1: wraps YYYY-MM-DD(Day) target dates in .target-date-nowrap across table, drill, and drawer', () => {
    vi.useFakeTimers()
    vi.setSystemTime(TODAY_CLOCK)

    const css = fs.readFileSync('src/index.css', 'utf8')
    const match = css.match(/\.target-date-nowrap\s*\{([^}]*)\}/)
    expect(match, '.target-date-nowrap rule missing').not.toBeNull()
    expect(match[1]).toContain('white-space: nowrap')
    expect(match[1]).toContain('overflow-wrap: normal')
    const mobileGridMatch = css.match(
      /\.holding-drawer-valuation-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);[^}]*gap:\s*12px;/
    )
    expect(mobileGridMatch, 'mobile 2-col .holding-drawer-valuation-grid rule missing').not.toBeNull()

    const holding = makeHolding({ code: '2317', price: 180 })
    const expiredStat = buildStatisticSnapshot({
      code: '2317',
      name: '鴻海',
      meanTarget: 220,
      medianTarget: 225,
      min: 180,
      max: 260,
      firmsCount: 5,
      rateDate: '2026-09-22',
    })
    const activeStat = buildStatisticSnapshot({
      code: '2330',
      name: '台積電',
      meanTarget: 1200,
      medianTarget: 1220,
      min: 1100,
      max: 1300,
      firmsCount: 6,
      rateDate: '2026-11-11',
    })
    const expiredDossier = {
      code: '2317',
      name: '鴻海',
      position: holding,
      targets: [],
      targetAggregate: expiredStat.targets.aggregate,
      targetSource: 'cnyes',
    }
    const tableView = render(
      <HoldingsTable
        holdings={[holding]}
        dossierByCode={new Map([['2317', expiredDossier]])}
        expandedStock="2317"
        setExpandedStock={() => {}}
        onOpenDetail={() => {}}
        portfolioTotalValue={18000}
      />
    )
    const tableNoWrap = tableView.container.querySelector('.target-date-nowrap')
    expect(tableNoWrap?.textContent).toBe('2026-09-22(Tue)')
    expect(screen.getByTestId('holding-price-position-2317').textContent || '').toContain(
      '2026-09-22(Tue)'
    )
    tableView.unmount()

    const drillExpired = render(<TargetReferenceRows holding={holding} dossier={expiredDossier} />)
    const drillExpiredNoWrap = drillExpired.container.querySelector('.target-date-nowrap')
    expect(drillExpiredNoWrap?.textContent).toBe('2026-09-22(Tue)')
    drillExpired.unmount()

    const activeHolding = makeHolding({ code: '2330', price: 1000 })
    const activeDossier = {
      code: '2330',
      name: '台積電',
      position: activeHolding,
      targets: [
        ownerAttestedRow({ code: '2330', firm: '測試券商', target: 1250, date: '2026-11-11' }),
      ],
      targetAggregate: activeStat.targets.aggregate,
      targetSource: 'cnyes',
    }
    const drillActive = render(<TargetReferenceRows holding={activeHolding} dossier={activeDossier} />)
    const drillActiveDates = [...drillActive.container.querySelectorAll('.target-date-nowrap')].map(
      (el) => el.textContent
    )
    expect(drillActiveDates.length).toBeGreaterThanOrEqual(2)
    expect(drillActiveDates.every((txt) => txt === '2026-11-11(Wed)')).toBe(true)
    drillActive.unmount()

    const statOnlyHolding = makeHolding({ code: '2330', price: 1000 })
    const statOnlyDossier = {
      code: '2330',
      name: '台積電',
      position: statOnlyHolding,
      targets: [],
      targetAggregate: activeStat.targets.aggregate,
      targetSource: 'cnyes',
    }
    const detail = buildHoldingDetailDossier({
      code: '2330',
      holdings: [statOnlyHolding],
      holdingDossiers: [statOnlyDossier],
    })
    const drawerView = render(
      <OverlayProvider>
        <HoldingDetailPane
          open
          detail={detail}
          portfolioTotalValue={100000}
          onClose={() => {}}
        />
        <OverlayPortal />
      </OverlayProvider>
    )
    const subEl = document.querySelector('.holding-drawer-dcell-sub')
    expect(subEl?.textContent).toBe('統計截至 2026-11-11(Wed)')
    expect(subEl?.querySelector('.target-date-nowrap')?.textContent).toBe('2026-11-11(Wed)')
    drawerView.unmount()
  })
})
