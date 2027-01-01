import { describe, it, expect } from 'vitest'
import {
  buildTodayEvents,
  buildHoldingStatus,
  buildInstitutionalSummary,
  buildWatchlistAlerts,
  buildMorningNote,
  buildMorningNoteDateLabel,
  buildMorningNoteDeepLinks,
  renderMorningNotePlainText,
  stripMorningNoteMarkdown,
} from '../../src/lib/morningNoteBuilder.js'
import { normalizeWatchlist } from '../../src/lib/watchlistUtils.js'

// ROOT-D (sign): a breached stop (negative 距停損) was rendered「距停損 +-5.9%」by a
// hardcoded `+`. The canonical formatSignedPct carries the sign itself.
describe('renderMorningNotePlainText · 距停損 sign (ROOT-D)', () => {
  const noteWith = (stopLossDistance) => ({
    sections: {
      holdingStatus: [
        { name: '台積電', conviction: null, price: 950, stopLossDistance, pillarSummary: '' },
      ],
    },
  })

  it('shows 距停損 -5.9% (not +-5.9%) when the stop is breached', () => {
    const text = renderMorningNotePlainText(noteWith(-5.9))
    expect(text).toContain('距停損 -5.9%')
    expect(text).not.toContain('+-')
  })

  it('shows 距停損 +5.9% when there is positive headroom', () => {
    expect(renderMorningNotePlainText(noteWith(5.9))).toContain('距停損 +5.9%')
  })

  it('omits the 距停損 segment entirely when distance is null', () => {
    expect(renderMorningNotePlainText(noteWith(null))).not.toContain('距停損')
  })
})

describe('buildTodayEvents', () => {
  it('filters events for today and formats with impact', () => {
    const events = [
      {
        title: '台積電3月營收公布',
        date: '2026/03/29',
        catalystType: 'earnings',
        impact: 'high',
        stocks: ['台積電 2330'],
      },
      {
        title: '昨天的事件',
        date: '2026/03/28',
        catalystType: 'corporate',
        impact: 'medium',
        stocks: ['台達電 2308'],
      },
      {
        title: '奇鋐法說會',
        date: '2026/03/29',
        catalystType: 'earnings',
        impact: 'medium',
        stocks: ['奇鋐 3017'],
      },
    ]
    const theses = [{ stockId: '2330', pillars: [{ id: 'p1', text: '月營收成長' }] }]
    const result = buildTodayEvents(events, theses, '2026/03/29')
    expect(result).toHaveLength(2)
    expect(result[0].title).toBe('台積電3月營收公布')
    expect(result[0].impactLabel).toBe('HIGH')
    expect(result[0].relatedPillars).toHaveLength(1)
  })

  it('returns empty array when no events for today', () => {
    const result = buildTodayEvents([], [], '2026/03/29')
    expect(result).toEqual([])
  })
})

describe('buildHoldingStatus', () => {
  it('formats holding with thesis scorecard summary', () => {
    const holdings = [{ code: '2330', name: '台積電', price: 1845, cost: 1700, qty: 1000 }]
    const theses = [
      {
        stockId: '2330',
        conviction: 'high',
        stopLoss: 1650,
        pillars: [{ status: 'on_track' }, { status: 'on_track' }, { status: 'watch' }],
      },
    ]
    const result = buildHoldingStatus(holdings, theses)
    expect(result).toHaveLength(1)
    expect(result[0].code).toBe('2330')
    expect(result[0].conviction).toBe('high')
    expect(result[0].pillarSummary).toContain('on_track')
    expect(result[0].pillarSummary).toContain('watch')
    expect(result[0].stopLossDistance).toBeCloseTo(10.57, 1)
  })

  it('handles holding without thesis', () => {
    const holdings = [{ code: '3017', name: '奇鋐', price: 498, cost: 450, qty: 500 }]
    const result = buildHoldingStatus(holdings, [])
    expect(result[0].conviction).toBeNull()
    expect(result[0].pillarSummary).toBe('')
  })

  it('PD-96 B2 sibling: parses formatted stopLoss "1,080" and rejects unreadable strings', () => {
    const holdings = [{ code: '2330', name: '台積電', price: 1200, cost: 1000, qty: 1000 }]
    const formatted = buildHoldingStatus(holdings, [
      { stockId: '2330', conviction: 'high', stopLoss: '1,080', pillars: [] },
    ])
    expect(formatted[0].stopLoss).toBe(1080)
    expect(formatted[0].stopLossDistance).toBeCloseTo(10, 1)

    for (const bad of [undefined, null, '', '—', 0]) {
      const res = buildHoldingStatus(holdings, [
        { stockId: '2330', conviction: 'high', stopLoss: bad, pillars: [] },
      ])
      expect(res[0].stopLossDistance).toBeNull()
    }
  })
})

describe('buildInstitutionalSummary', () => {
  it('formats institutional flow data', () => {
    const institutional = {
      foreign: { buy: 1000000, sell: 800000, net: 200000 },
      investment: { buy: 500000, sell: 300000, net: 200000 },
      dealer: { buy: 100000, sell: 150000, net: -50000 },
    }
    const result = buildInstitutionalSummary(institutional)
    expect(result.foreign.net).toBe(200000)
    expect(result.investment.net).toBe(200000)
    expect(result.dealer.net).toBe(-50000)
  })

  it('returns null for missing data', () => {
    expect(buildInstitutionalSummary(null)).toBeNull()
    expect(buildInstitutionalSummary(undefined)).toBeNull()
  })
})

describe('buildWatchlistAlerts', () => {
  it('flags stocks near entry price', () => {
    const watchlist = [{ code: '3037', name: '欣興', entryPrice: 285, currentPrice: 290 }]
    const result = buildWatchlistAlerts(watchlist)
    expect(result).toHaveLength(1)
    expect(result[0].code).toBe('3037')
    expect(result[0].nearEntry).toBe(true)
  })

  it('does not flag stocks far from entry', () => {
    const watchlist = [{ code: '3037', name: '欣興', entryPrice: 285, currentPrice: 350 }]
    const result = buildWatchlistAlerts(watchlist)
    expect(result).toHaveLength(0)
  })

  it('does not build a proximity alert from a market row whose current price is zero', () => {
    const watchlist = [
      {
        code: '2330',
        name: '台積電',
        entryPrice: 1450,
        currentPrice: 0,
        priceSource: 'market',
      },
    ]

    expect(buildWatchlistAlerts(watchlist)).toEqual([])
  })

  it('D-#94: normalized persisted watchlist fields feed the morning-note watchlist section', () => {
    const watchlist = normalizeWatchlist([
      {
        code: '3037',
        name: '欣興',
        price: 290,
        target: 285,
        updatedAt: '2026-07-18T08:00:00+08:00',
      },
    ])

    const result = buildMorningNote({
      watchlist,
      today: '2026/07/20',
    })

    expect(result.sections.watchlistAlerts).toEqual([
      expect.objectContaining({
        code: '3037',
        entryPrice: 285,
        currentPrice: 290,
        nearEntry: true,
      }),
    ])
  })

  it('F1: manual-only prices render as dated references, never as a current quote', () => {
    const note = buildMorningNote({
      watchlist: [
        {
          code: '2454',
          name: '聯發科',
          entryPrice: 100,
          currentPrice: 102,
          asOf: '2026-07-18',
        },
      ],
      today: '2026/07/20',
    })

    expect(note.sections.watchlistAlerts[0].asOf).toBe('2026-07-18')

    const text = renderMorningNotePlainText(note)
    expect(text).toContain('聯發科(2454) 接近進場價 100，手動參考價102（截至 2026-07-18，偏舊）')
    expect(text).toContain('手動參考價')
    expect(text).toContain('偏舊')
    expect(text).not.toContain('目前')
  })

  it('does not claim proximity or distance when an exported alert has no quote', () => {
    const text = renderMorningNotePlainText({
      date: '2026/07/20',
      sections: {
        watchlistAlerts: [
          {
            code: '2317',
            name: '鴻海',
            entryPrice: 100,
            currentPrice: 0,
            distance: 0.5,
          },
        ],
      },
    })

    expect(text).toContain('鴻海(2317) 報價未取得')
    expect(text).not.toContain('接近進場價')
    expect(text).not.toContain('距離')
  })

  it('stripMorningNoteMarkdown removes bold, heading, list dash, backticks, and links', () => {
    const input = '# 標題\n**重點甲** 與 [經濟日報](https://example.com) 的 `2330` 追蹤\n- 項目一'
    const output = stripMorningNoteMarkdown(input)
    expect(output).toContain('標題')
    expect(output).toContain('重點甲')
    expect(output).toContain('經濟日報')
    expect(output).toContain('2330')
    expect(output).toContain('項目一')
    expect(output).not.toContain('**')
    expect(output).not.toContain('#')
    expect(output).not.toContain('`')
    expect(output).not.toContain('https://example.com')
    expect(output).not.toContain('[')
    expect(output).not.toMatch(/(?:^|\n)\s*-\s/)
  })
})

describe('buildMorningNote', () => {
  it('assembles all sections', () => {
    const result = buildMorningNote({
      holdings: [{ code: '2330', name: '台積電', price: 1845, cost: 1700, qty: 1000 }],
      theses: [{ stockId: '2330', conviction: 'high', pillars: [], stopLoss: 1650 }],
      events: [],
      watchlist: [],
      institutional: null,
      announcements: [],
      today: '2026/03/29',
    })
    expect(result.date).toBe('2026/03/29')
    // SCAN-R4: 2026/03/29 is a Sunday — the note must resolve to the last complete trading day (Fri 3/27),
    // not echo the non-trading device day. isFallback stays false because a weekend naturally resolves to
    // the latest close (not a degraded rollback).
    expect(result.resolvedTradingDay).toBe('2026-03-27')
    expect(result.isFallback).toBe(false)
    expect(result.sections).toHaveProperty('todayEvents')
    expect(result.sections).toHaveProperty('holdingStatus')
    expect(result.sections).toHaveProperty('institutional')
    expect(result.sections).toHaveProperty('watchlistAlerts')
    expect(result.sections).toHaveProperty('announcements')
  })

  it('SCAN-R4: the date label shows the last trading day, not a non-trading device day', () => {
    // Opening the dashboard on a Sunday (device-today 2026/03/29) while the morning-note API is down falls
    // back to this local builder. The label must read the real close day (Fri 3/27), never "3/29".
    const label = buildMorningNoteDateLabel(buildMorningNote({ today: '2026/03/29' }))
    expect(label).toBe('每日交易備忘 — 3/27')
    expect(label).not.toContain('3/29')
  })

  it('builds cross-page handoff links for dashboard surfaces', () => {
    const note = buildMorningNote({
      holdings: [{ code: '2330', name: '台積電', price: 1845 }],
      theses: [{ stockId: '2330', conviction: 'high', pillars: [], stopLoss: 1650 }],
      events: [
        {
          title: '台積電法說',
          date: '2026/03/29',
          stocks: ['台積電 2330'],
        },
      ],
      watchlist: [],
      announcements: [],
      today: '2026/03/29',
    })

    expect(buildMorningNoteDeepLinks(note)).toEqual([
      expect.objectContaining({ target: 'events', label: '前往事件' }),
      expect.objectContaining({ target: 'holdings', label: '查看持倉' }),
      expect.objectContaining({ target: 'daily', label: '盤後接續' }),
    ])
  })
})

describe('buildMorningNoteDateLabel', () => {
  it('uses resolvedTradingDay instead of echoing a requested date on fallback', () => {
    const label = buildMorningNoteDateLabel({
      date: '2026/06/14',
      requestedTradingDay: '2026-06-14',
      resolvedTradingDay: '2026-06-12',
      isFallback: true,
    })

    expect(label).toBe('每日交易備忘 — 截至 6/12')
  })

  it('uses resolvedTradingDay for current snapshots', () => {
    const label = buildMorningNoteDateLabel({
      date: '2026/06/14',
      resolvedTradingDay: '2026-06-12',
      isFallback: false,
    })

    expect(label).toBe('每日交易備忘 — 6/12')
  })

  it('uses dataDate for fixed-format fallback label while keeping resolvedTradingDay for legacy notes', () => {
    expect(
      buildMorningNoteDateLabel({
        schemaVersion: 1,
        kind: 'morning',
        dataDate: '2026-12-18',
        resolvedTradingDay: '2026-12-21',
        isFallback: true,
        blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價。' }],
      })
    ).toBe('每日交易備忘 — 截至 12/18')
  })
})

describe('renderMorningNotePlainText', () => {
  it('renders plain text output', () => {
    const note = {
      date: '2026/03/29',
      sections: {
        todayEvents: [{ title: '台積電3月營收公布', impactLabel: 'HIGH', relatedPillars: [] }],
        holdingStatus: [
          {
            code: '2330',
            name: '台積電',
            conviction: 'high',
            price: 1845,
            stopLossDistance: 10.57,
            pillarSummary: '3/3 on_track',
          },
        ],
        institutional: {
          foreign: { net: 200000 },
          investment: { net: 100000 },
          dealer: { net: -50000 },
        },
        watchlistAlerts: [],
        announcements: [{ code: '2308', name: '台達電', title: '董事會通過配息12元' }],
      },
    }
    const text = renderMorningNotePlainText(note)
    expect(text).toContain('每日交易備忘')
    expect(text).toContain('台積電3月營收公布')
    expect(text).toContain('台積電')
    expect(text).toContain('HIGH')
    expect(text).toContain('台達電')
    // deep-scan R4: institutional net is labelled by sign — a negative net is 淨賣超,
    // not a self-contradictory「淨買超 -50,000」.
    expect(text).toContain('外資 淨買超 200,000')
    expect(text).toContain('投信 淨買超 100,000')
    expect(text).toContain('自營 淨賣超 50,000')
    expect(text).not.toContain('淨買超 -')
  })

  it('labels institutional net by sign: positive 淨買超, negative 淨賣超, zero/null 持平', () => {
    const note = {
      sections: {
        institutional: {
          foreign: { net: -120000 },
          investment: { net: 0 },
          dealer: { net: null },
        },
      },
    }
    const text = renderMorningNotePlainText(note)
    expect(text).toContain('外資 淨賣超 120,000')
    expect(text).toContain('投信 持平')
    expect(text).toContain('自營 持平')
    expect(text).not.toContain('淨買超 -')
  })

  it('SWEEP-11 (#17): matches today events across ISO/slash format mismatch', () => {
    const events = [
      {
        id: 'e1',
        title: 'ISO event',
        date: '2026-03-29',
        catalystType: 'earnings',
        impact: 'high',
        stocks: ['台積電 2330'],
      },
      {
        id: 'e2',
        title: 'slash event',
        date: '2026/03/29',
        catalystType: 'earnings',
        impact: 'medium',
        stocks: ['聯發科 2454'],
      },
      {
        id: 'e3',
        title: 'other day',
        date: '2026-03-28',
        catalystType: 'news',
        impact: 'low',
        stocks: ['a 1'],
      },
    ]
    // today in slash format (morningNoteBuilder uses todaySlashDate) must still match an ISO event date.
    const result = buildTodayEvents(events, [], '2026/03/29')
    expect(result.map((e) => e.title)).toEqual(['ISO event', 'slash event'])
  })

  it('delegates renderMorningNotePlainText to fixed-format blocks when schemaVersion and blocks exist', () => {
    const text = renderMorningNotePlainText({
      resolvedTradingDay: '2026-12-23',
      isFallback: false,
      schemaVersion: 1,
      kind: 'morning',
      dataDate: '2026-12-22',
      blocks: [
        { id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' },
        { id: 'missing', type: 'list', title: '這份缺什麼', items: ['缺少新聞資料。'] },
      ],
    })

    expect(text).toContain('每日交易備忘 — 12/23')
    expect(text).toContain('2/2 檔有報價，沒有用 AI。')
    expect(text).toContain('── 這份缺什麼 ──')
    expect(text).toContain('- 缺少新聞資料。')
  })
})
