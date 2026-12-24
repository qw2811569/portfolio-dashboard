// @vitest-environment jsdom
import { createElement as h } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import { FixedMarketNoteBlocks } from '../../src/components/reports/FixedMarketNoteBlocks.jsx'

afterEach(() => cleanup())

function makeNote(overrides = {}) {
  return buildFixedMarketNote({
    kind: 'morning',
    dataDate: '2026-12-22',
    complianceMode: 'retail',
    holdings: [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 200, type: '股票' },
    ],
    holdingsLastChangedDate: '2026-12-01',
    closePrices: {
      2330: { close: 1020, previousClose: 1000 },
      2317: { close: 190, previousClose: 200 },
    },
    chips: {
      2330: { verdict: '偏多', reason: '外資買超' },
      2317: { verdict: '偏空', reason: '外資賣超' },
    },
    previousChips: {
      2330: { verdict: '偏多', reason: '外資買超' },
      2317: { verdict: '偏多', reason: '外資買超' },
    },
    valuations: {
      2330: { lowerBound: 700, upperBound: 1000, confidence: 'high' },
    },
    newsItems: [
      {
        title: '台積電新聞標題 - 經濟日報',
        link: 'https://example.com/2330',
        qualityTier: 'clean',
        publishedAt: '2026-12-22T09:00:00+08:00',
        relatedStocks: ['2330'],
        source: 'rss-udn',
      },
    ],
    events: [{ date: '2026-12-23', title: '重要總經公告', impact: 'high', catalystType: 'macro' }],
    eventsStatus: 'ok',
    ...overrides,
  })
}

describe('FixedMarketNoteBlocks', () => {
  it('renders null for invalid payloads', () => {
    const { container } = render(h(FixedMarketNoteBlocks, { note: null }))
    expect(container.textContent).toBe('')
  })

  it('renders all block types in order with safe links and no red colors', () => {
    const noteWithWarrant = makeNote({
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2317', name: '鴻海', qty: 1000, cost: 200, type: '股票' },
        { code: '030001', name: '測試權證', qty: 1000, cost: 2, type: '權證' },
      ],
    })
    const { container } = render(h(FixedMarketNoteBlocks, { note: noteWithWarrant }))
    expect(screen.getByTestId('fixed-market-note-blocks-summary')).toHaveTextContent('2/3 檔有報價')
    expect(screen.getByTestId('fixed-market-note-blocks-stats')).toHaveTextContent('12/22 損益')
    expect(screen.getByTestId('fixed-market-note-blocks-stats-footnote')).toHaveTextContent(
      '三個數字不含 1 檔權證，收盤檔沒有收權證，所以會跟首頁不同。'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-holdings-stale')).toHaveTextContent(
      '持股清單停在 12/1'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-top-movers')).toHaveTextContent('台積電')
    expect(screen.getByTestId('fixed-market-note-blocks-chips-flips')).toHaveTextContent('鴻海')
    expect(screen.getByTestId('fixed-market-note-blocks-valuation-outliers')).toHaveTextContent(
      '高於上緣 2%'
    )
    const link = screen.getByRole('link', { name: '台積電新聞標題' })
    expect(link).toHaveAttribute('href', 'https://example.com/2330')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('fixed-market-note-blocks-events')).toHaveTextContent('重要總經公告')
    expect(screen.getByTestId('fixed-market-note-blocks-missing')).toHaveTextContent('這份缺什麼')
    expect(container.innerHTML).not.toMatch(/#ff0000|rgb\(255,\s*0,\s*0\)|var\(--danger\)/i)
  })

  it('suppresses tables and links when viewMode is insider-compressed', () => {
    const { container } = render(
      h(FixedMarketNoteBlocks, { note: makeNote(), viewMode: 'insider-compressed' })
    )
    expect(container.textContent).not.toContain('台積電')
    expect(container.textContent).not.toContain('鴻海')
    expect(container.textContent).toContain('這個組合只看合計，不列個股明細。')
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('shows missing close stock name for retail and strips it for insider and insider-compressed views', () => {
    const retailNote = makeNote({
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: '股票' },
      ],
      closePrices: { 2330: { close: 1020, previousClose: 1000 } },
    })
    const retail = render(h(FixedMarketNoteBlocks, { note: retailNote }))
    expect(screen.getByTestId('fixed-market-note-blocks-missing')).toHaveTextContent(
      '1 檔持股沒有 12/22 收盤價，沒算進損益和市值：聯發科。'
    )
    retail.unmount()

    const compressed = render(
      h(FixedMarketNoteBlocks, { note: retailNote, viewMode: 'insider-compressed' })
    )
    expect(compressed.container.textContent).toContain(
      '1 檔持股沒有 12/22 收盤價，沒算進損益和市值。'
    )
    expect(compressed.container.textContent).not.toContain('聯發科')
    expect(compressed.container.textContent).not.toContain('2454')
    compressed.unmount()

    const insiderNote = makeNote({
      complianceMode: 'insider',
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
        { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: '股票' },
      ],
      closePrices: { 2330: { close: 1020, previousClose: 1000 } },
    })
    const insider = render(h(FixedMarketNoteBlocks, { note: insiderNote }))
    expect(insider.container.textContent).toContain('1 檔持股沒有 12/22 收盤價，沒算進損益和市值。')
    expect(insider.container.textContent).not.toContain('聯發科')
    expect(insider.container.textContent).not.toContain('2454')
  })

  it('never renders unsafe href even if handed a tampered block', () => {
    const note = makeNote()
    note.blocks
      .find((b) => b.id === 'news')
      .items.push({
        code: '2330',
        stockName: '台積電',
        title: '壞連結',
        url: 'javascript:alert(1)',
        source: 'bad',
      })
    render(h(FixedMarketNoteBlocks, { note }))
    expect(screen.queryByRole('link', { name: '壞連結' })).toBeNull()
    expect(screen.getByTestId('fixed-market-note-blocks-news')).toHaveTextContent('壞連結')
  })

  it('adds explicit column-count class names so only 5-column tables stack chips on mobile', () => {
    render(h(FixedMarketNoteBlocks, { note: makeNote() }))
    const topTable = screen
      .getByTestId('fixed-market-note-blocks-top-movers')
      .querySelector('table')
    const flipsTable = screen
      .getByTestId('fixed-market-note-blocks-chips-flips')
      .querySelector('table')
    const valTable = screen
      .getByTestId('fixed-market-note-blocks-valuation-outliers')
      .querySelector('table')

    expect(topTable).toHaveClass('fixed-note-table', 'is-cols-5')
    expect(flipsTable).toHaveClass('fixed-note-table', 'is-cols-4')
    expect(flipsTable).not.toHaveClass('is-cols-5')
    expect(valTable).toHaveClass('fixed-note-table', 'is-cols-4')
    expect(valTable).not.toHaveClass('is-cols-5')
  })

  it('drops malformed stats or table blocks and tolerates numeric dataDate without crashing', () => {
    const note = {
      schemaVersion: 1,
      kind: 'closing',
      dataDate: 20261224,
      blocks: [
        { id: 'summary', type: 'summary', text: '正常摘要仍在' },
        { id: 'stats-bad', type: 'stats', items: [null] },
        {
          id: 'stats-mixed',
          type: 'stats',
          items: [null, { key: 'pnl', label: '當日損益', value: '+1,000', tone: 'positive' }],
        },
        {
          id: 'table-bad',
          type: 'table',
          title: '壞表',
          columns: [null, '個股'],
          rows: [['x', 'y']],
        },
      ],
    }

    render(h(FixedMarketNoteBlocks, { note }))
    expect(screen.getByTestId('fixed-market-note-blocks')).toHaveAttribute(
      'data-note-date',
      '20261224'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-summary')).toHaveTextContent('正常摘要仍在')
    expect(screen.queryByTestId('fixed-market-note-blocks-stats-bad')).toBeNull()
    expect(screen.getByTestId('fixed-market-note-blocks-stats-mixed')).toHaveTextContent('當日損益')
    expect(screen.queryByTestId('fixed-market-note-blocks-table-bad')).toBeNull()
  })

  it('renders news item dateMd after source label', () => {
    const note = {
      schemaVersion: 1,
      kind: 'morning',
      dataDate: '2026-12-22',
      blocks: [
        {
          id: 'news',
          type: 'links',
          title: '跟你持股有關的新聞（收到 12/22 18:00 為止）',
          items: [
            {
              code: '2330',
              stockName: '台積電',
              title: '台積電擴產消息',
              url: 'https://example.com/2330',
              source: '中央社',
              dateMd: '12/21',
            },
          ],
          emptyText: '到 12/22 18:00 為止沒有。',
        },
      ],
    }
    render(h(FixedMarketNoteBlocks, { note }))
    expect(screen.getByTestId('fixed-market-note-blocks-news')).toHaveTextContent(
      '跟你持股有關的新聞（收到 12/22 18:00 為止）'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-news')).toHaveTextContent(
      '（中央社） 12/21'
    )
  })

  it('drops multi-column table rows whose detail cells are all blank', () => {
    const note = {
      schemaVersion: 1,
      kind: 'morning',
      dataDate: '2026-12-24',
      blocks: [
        {
          id: 'top-movers',
          type: 'table',
          title: '影響最大的六檔',
          columns: ['股票', '收盤', '漲跌'],
          rows: [
            ['空列甲', '', '   '],
            ['空列乙', null, { emphasis: '', text: '' }],
            ['測試甲', '112', { emphasis: '+2', text: '(+1.8%)' }],
          ],
          emptyText: '沒有。',
        },
      ],
    }
    render(h(FixedMarketNoteBlocks, { note }))
    const section = screen.getByTestId('fixed-market-note-blocks-top-movers')
    const bodyRows = section.querySelectorAll('tbody tr')
    expect(bodyRows).toHaveLength(1)
    expect(section).toHaveTextContent('測試甲')
    expect(section).not.toHaveTextContent('空列甲')
    expect(section).not.toHaveTextContent('空列乙')
  })
})
