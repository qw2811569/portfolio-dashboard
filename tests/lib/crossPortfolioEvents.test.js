import { describe, expect, it } from 'vitest'
import {
  buildCrossPortfolioEventMatrix,
  formatCrossPortfolioEventsForPrompt,
} from '../../src/lib/crossPortfolioEvents.js'

describe('lib/crossPortfolioEvents', () => {
  it('builds matrix grouping events by date+type+stock', () => {
    const matrix = buildCrossPortfolioEventMatrix({
      activePortfolioId: 'me',
      portfolios: [
        {
          id: 'me',
          name: 'me',
          events: [
            {
              id: 'tsmc-event',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
            {
              id: 'mtk-event',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['聯發科 2454'],
            },
          ],
        },
        {
          id: 'family',
          name: 'family',
          events: [
            {
              id: 'tsmc-event',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
            {
              id: 'mtk-event',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['聯發科 2454'],
            },
          ],
        },
      ],
    })

    expect(matrix).toHaveLength(2)
    expect(matrix.map((item) => item.dedupKey)).toEqual(
      expect.arrayContaining(['2026-05-20-earnings-1-2330', '2026-05-20-earnings-1-2454'])
    )
    expect(matrix.map((item) => item.eventLabel)).toEqual(
      expect.arrayContaining(['2026-05-20 法說會 (台積電 2330)', '2026-05-20 法說會 (聯發科 2454)'])
    )
  })

  it('keeps distinct event identities separate when date+type+stock match', () => {
    const matrix = buildCrossPortfolioEventMatrix({
      activePortfolioId: 'me',
      portfolios: [
        {
          id: 'me',
          name: 'me',
          events: [
            {
              id: 'evt-q1-call',
              date: '2026-05-20',
              eventType: 'conference',
              title: 'Q1 法說會',
              stocks: ['台積電 2330'],
            },
            {
              id: 'evt-q2-call',
              date: '2026-05-20',
              eventType: 'conference',
              title: 'Q2 法說會',
              stocks: ['台積電 2330'],
            },
          ],
        },
        {
          id: 'family',
          name: 'family',
          events: [
            {
              id: 'evt-q1-call',
              date: '2026-05-20',
              eventType: 'conference',
              title: 'Q1 法說會',
              stocks: ['台積電 2330'],
            },
            {
              id: 'evt-q2-call',
              date: '2026-05-20',
              eventType: 'conference',
              title: 'Q2 法說會',
              stocks: ['台積電 2330'],
            },
          ],
        },
      ],
    })

    expect(matrix).toHaveLength(2)
    expect(matrix.map((item) => item.eventLabel)).toEqual(
      expect.arrayContaining([
        '2026-05-20 Q1 法說會 (台積電 2330)',
        '2026-05-20 Q2 法說會 (台積電 2330)',
      ])
    )
    expect(matrix.map((item) => item.eventId)).toEqual(
      expect.arrayContaining(['evt-q1-call', 'evt-q2-call'])
    )
    expect(matrix.every((item) => item.dedupKey === '2026-05-20-earnings-1-2330')).toBe(true)
    expect(
      matrix.every((item) => !item.eventId.includes('::') && !item.dedupKey.includes('::'))
    ).toBe(true)
    expect(matrix.every((item) => item.portfolios.length === 2)).toBe(true)
  })

  it('dedupes same event across portfolios', () => {
    const matrix = buildCrossPortfolioEventMatrix({
      activePortfolioId: 'me',
      portfolios: [
        {
          id: 'me',
          name: 'me',
          events: [
            {
              id: 'e1',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
            {
              id: 'e1',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
          ],
        },
        {
          id: 'kid',
          name: 'kid',
          events: [
            {
              id: 'e1',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
          ],
        },
      ],
    })

    expect(matrix).toEqual([
      expect.objectContaining({
        eventLabel: '2026-05-20 法說會 (台積電 2330)',
        portfolios: [
          { id: 'me', name: 'me', sharedStockCodes: ['2330'] },
          { id: 'kid', name: 'kid', sharedStockCodes: ['2330'] },
        ],
      }),
    ])
    expect(formatCrossPortfolioEventsForPrompt(matrix)).toContain(
      '- 2026-05-20 法說會 (台積電 2330) · 影響 portfolio: me / kid'
    )
  })

  it('returns empty when only one portfolio', () => {
    const matrix = buildCrossPortfolioEventMatrix({
      activePortfolioId: 'me',
      portfolios: [
        {
          id: 'me',
          name: 'me',
          events: [
            {
              id: 'e1',
              date: '2026-05-20',
              eventType: 'conference',
              title: '法說會',
              stocks: ['台積電 2330'],
            },
          ],
        },
      ],
    })

    expect(matrix).toEqual([])
  })

  it('excludes news records from the cross-portfolio event matrix', () => {
    const newsItems = Array.from({ length: 5 }, (_, index) => ({
      id: `news-${index + 1}`,
      recordType: 'news',
      date: '2026-12-24',
      eventType: 'conference',
      title: `新聞 ${index + 1}`,
      stocks: ['台積電 2330'],
    }))
    const matrix = buildCrossPortfolioEventMatrix({
      activePortfolioId: 'me',
      portfolios: [
        { id: 'me', name: '我', events: newsItems },
        { id: '9990', name: '示範乙', events: newsItems },
      ],
    })

    expect(matrix).toEqual([])
  })
})
