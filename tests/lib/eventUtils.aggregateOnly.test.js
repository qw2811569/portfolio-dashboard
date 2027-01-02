// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  filterAggregateOnlyEvents,
  isEventMentioningPortfolioStock,
} from '../../src/lib/eventUtils.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import {
  buildWeeklyPdfDataFromViewModel,
  renderWeeklyReportText,
} from '../../src/lib/weeklyExportAdapters.js'
import { buildWeeklyPdfData, buildWeeklyPdfDefinition } from '../../src/lib/weeklyPdfBuilder.js'

const HOLDINGS = [
  { code: '9901', name: '甲股', qty: 1000, cost: 100, price: 110, alert: '甲股法說' },
  { code: '9902', name: '乙股', qty: 500, cost: 200, price: 190, alert: '' },
]

describe('filterAggregateOnlyEvents (F2-fix-1)', () => {
  it.each([
    ['示範材料-KY', '示範材料下季展望'],
    ['示範電*', '示範電法說會'],
    ['示範ＡＩ', '示範AI 新廠動土'],
  ])('knows %s by the short name news uses', (name, title) => {
    const event = { date: '2026/12/29', title, stocks: [], status: 'pending' }
    expect(isEventMentioningPortfolioStock(event, [{ code: '9907', name }])).toBe(true)
    expect(
      isEventMentioningPortfolioStock({ ...event, title: '美國利率決議' }, [{ code: '9907', name }])
    ).toBe(false)
  })

  it('says the closing reports are left out, not that there are none', () => {
    const text = (viewMode) =>
      buildWeeklyReportTemplate({
        portfolio: { id: 'x', name: '示範組合' },
        viewMode,
        holdings: HOLDINGS,
        analysisHistory: [],
      })
    expect(text('insider-compressed')).toContain('這個組合只看合計，不列收盤分析內容。')
    expect(text('insider-compressed')).not.toContain('尚無分析紀錄')
    expect(text('retail')).toContain('尚無分析紀錄')
  })

  it('filters untagged events whose title, detail, or metadata mentions a holding code or 2-char exact name, while keeping macro and partial matches', () => {
    const events = [
      {
        date: '2026/12/24',
        title: '甲股法說會即將登場',
        detail: '',
        stocks: [],
        status: 'pending',
      },
      {
        date: '2026/12/24',
        title: '供應鏈更新',
        detail: '關注乙股毛利率',
        stocks: [],
        status: 'pending',
      },
      {
        date: '2026/12/24',
        title: '法說前瞻',
        detail: '代號 9901 說明',
        stocks: [],
        status: 'pending',
      },
      {
        date: '2026/12/24',
        title: '美國 CPI 公布',
        detail: '總經觀察',
        stocks: [],
        status: 'pending',
      },
      {
        date: '2026/12/24',
        title: '甲級債券殖利率走勢',
        detail: '總經債市',
        stocks: [],
        status: 'pending',
      },
      {
        date: '2026/12/24',
        title: '央行利率決策',
        detail: '季會',
        stocks: ['9901'],
        status: 'pending',
      },
    ]

    expect(isEventMentioningPortfolioStock(events[0], HOLDINGS)).toBe(true)
    expect(isEventMentioningPortfolioStock(events[1], HOLDINGS)).toBe(true)
    expect(isEventMentioningPortfolioStock(events[2], HOLDINGS)).toBe(true)
    expect(isEventMentioningPortfolioStock(events[3], HOLDINGS)).toBe(false)
    expect(isEventMentioningPortfolioStock(events[4], HOLDINGS)).toBe(false)
    expect(isEventMentioningPortfolioStock(events[5], HOLDINGS)).toBe(true)

    expect(filterAggregateOnlyEvents(events, HOLDINGS).map((e) => e.title)).toEqual([
      '美國 CPI 公布',
      '甲級債券殖利率走勢',
    ])
  })

  it('strips untagged stock-mentioning events from weekly Markdown, PDF view-model, and direct PDF', () => {
    const events = [
      { date: '2026/12/24', title: '甲股法說會', detail: '', stocks: [], status: 'pending' },
      {
        date: '2026/12/24',
        title: '美國 CPI 公布',
        detail: '總經觀察',
        stocks: [],
        status: 'pending',
      },
    ]
    const model = {
      portfolioName: '示範乙',
      today: '2026-12-24',
      now: new Date('2026-12-24T08:00:00.000Z'),
      viewMode: 'insider-compressed',
      complianceMode: 'insider',
      holdingValuationNeed: 'needed',
      valuationUnavailable: false,
      partial: false,
      degraded: false,
      closePrice: {
        state: 'certified',
        snapshot: { asOf: '2026-12-24', basis: 'TWSE 收盤', fallback: false },
      },
      valuation: {
        coverage: { eligible: 2, priced: 2 },
        aggregate: {
          costBasis: 200000,
          pricedValue: 205000,
          knownCostBasis: 200000,
          knownMarketValue: 205000,
          pnl: 5000,
          retPct: 2.5,
          missingPriceCount: 0,
          missingCostCount: 0,
          zeroCostCount: 0,
          invalidQtyCount: 0,
          invalidQtyHoldings: [],
        },
        rows: HOLDINGS,
      },
      watchlistRows: [],
      newsEvents: events,
      analysisHistory: [],
      isClosedEvent: (e) => e.status === 'closed',
    }
    const text = renderWeeklyReportText(model)
    const pdfJson = JSON.stringify(buildWeeklyPdfDataFromViewModel(model))
    const directJson = JSON.stringify(
      buildWeeklyPdfDefinition(
        buildWeeklyPdfData({
          portfolioName: '示範乙',
          complianceMode: 'insider-compressed',
          now: new Date('2026-12-24T08:00:00.000Z'),
          holdings: HOLDINGS,
          newsEvents: events,
        })
      )
    )
    for (const out of [text, pdfJson, directJson]) {
      expect(out).not.toContain('甲股')
      expect(out).not.toContain('9901')
      expect(out).toContain('美國 CPI 公布')
    }
  })
})
