// @vitest-environment jsdom

/**
 * Log page visual contract lock.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/LOG-PAGE-DESIGN-LOCK.md
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/trade-log.jsx:628-929
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'

const originalMatchMedia = window.matchMedia
const originalInnerWidth = window.innerWidth
const originalInnerHeight = window.innerHeight

const INDEX_CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

function extractCssRule(selector) {
  const selectorIndex = INDEX_CSS.indexOf(selector)
  if (selectorIndex === -1) return ''
  const openIndex = INDEX_CSS.indexOf('{', selectorIndex)
  const closeIndex = INDEX_CSS.indexOf('}', openIndex)
  if (openIndex === -1 || closeIndex === -1) return ''
  return INDEX_CSS.slice(selectorIndex, closeIndex + 1)
}

function setViewportMatch({ width, height, pointer = 'fine' }) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  })
  const matches = width <= 768 || (pointer === 'coarse' && height <= 500)
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function countGridTracks(template = '') {
  let depth = 0
  let count = 0
  let inTrack = false

  for (const character of String(template).trim()) {
    if (character === '(') depth += 1
    if (character === ')') depth = Math.max(0, depth - 1)
    if (/\s/u.test(character) && depth === 0) {
      inTrack = false
      continue
    }
    if (!inTrack) {
      count += 1
      inTrack = true
    }
  }

  return count
}

function buildRows() {
  return [
    {
      id: 'lock-buy',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 2,
      price: 958,
      amount: 1916,
      date: '2026/07/24',
      time: '09:12',
      source: 'manual',
      memo: '視覺契約 fixture',
    },
    {
      id: 'lock-sell',
      action: 'SELL',
      code: '3013',
      name: '晟銘電',
      qty: 10,
      price: 99,
      amount: 990,
      realized: -269,
      date: '2026/07/23',
      time: '14:08',
      source: 'parse',
      memo: '保留 list-detail split',
    },
  ]
}

let logLayoutStyle

beforeAll(() => {
  logLayoutStyle = document.createElement('style')
  logLayoutStyle.textContent = [
    extractCssRule('.trade-log-layout'),
    extractCssRule(".trade-log-canonical[data-layout='mobile-single-column'] .trade-log-layout"),
  ].join('\n')
  document.head.append(logLayoutStyle)
})

afterAll(() => {
  logLayoutStyle?.remove()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: originalInnerHeight,
  })
  if (typeof originalMatchMedia === 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  } else {
    delete window.matchMedia
  }
})

describe('Log · DESIGN-LOCK · editorial structure', () => {
  it('keeps the canonical hero, four-stat order, controls, list, and detail', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical')
    setViewportMatch({ width: 1440, height: 900 })
    render(<LogPanel tradeLog={buildRows()} portfolioId="me" />)

    expect(screen.getByText('所有成交，一覽到底。')).toHaveClass('trade-log-title')
    expect(screen.getByText(/交易日誌 \+ 後台 audit 合併/)).toHaveClass('trade-log-lead')
    const statLabels = [...document.querySelectorAll('.trade-log-stat > .caps')].map(
      (node) => node.textContent
    )
    expect(statLabels).toEqual(['今年總筆數', '本月', '累積實現損益', '後台同步'])
    expect(screen.getByTestId('trade-log-filters')).toBeVisible()
    expect(screen.getByTestId('trade-log-list')).toBeVisible()
    expect(screen.getByTestId('trade-log-detail')).toBeVisible()
  })

  it('replaces the complete-data hero when the N+1 probe finds older records', async () => {
    setViewportMatch({ width: 1440, height: 900 })
    const currentYear = new Date().getFullYear()
    const entries = Array.from({ length: 81 }, (_, index) => ({
      ts: `${currentYear}-07-24T06:08:00.000Z`,
      portfolioId: 'me',
      action: 'portfolio.reconcile',
      after: {
        holdings: [],
        tradeLogCount: index + 1,
        targetPriceUpdates: [],
      },
    }))
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 81,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={[]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByText('先看近期成交，更早紀錄尚未列入。')).toHaveClass('trade-log-title')
    })
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
  })

  it('replaces the complete-data hero when every row is present but a date is unknown', () => {
    setViewportMatch({ width: 1440, height: 900 })
    const currentYear = new Date().getFullYear()
    const rows = buildRows()
    rows[0] = { ...rows[0], date: `${currentYear}/07/24` }
    rows[1] = { ...rows[1], date: '07/23' }

    render(<LogPanel tradeLog={rows} portfolioId="" />)

    expect(screen.getByText('成交都在，部分日期待確認。')).toHaveClass('trade-log-title')
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
    expect(screen.queryByText('先看近期成交，更早紀錄尚未列入。')).not.toBeInTheDocument()
  })

  it('keeps the unknown-date hero for a year-less row even when its audit record carries a year (#877)', async () => {
    setViewportMatch({ width: 1440, height: 900 })
    const currentYear = new Date().getFullYear()
    const rows = buildRows().slice(0, 2)
    rows[0] = { ...rows[0], date: `${currentYear}/07/24` }
    rows[1] = { ...rows[1], date: '07/23' }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [
          {
            ts: `${currentYear}-07-24T06:08:00.000Z`,
            portfolioId: 'me',
            action: 'trade.confirm',
            disclaimerAckedAt: `${currentYear}-07-24T06:00:00.000Z`,
            before: { holdings: [], tradeLogCount: 0 },
            after: {
              holdings: [{ code: rows[1].code, qty: rows[1].qty }],
              tradeLogCount: 1,
              appendedTradeLogEntries: [rows[1]],
              targetPriceUpdates: [],
            },
            sourceFile: 'trade-audit-fixture.jsonl',
          },
        ],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={rows} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(2)
    })
    expect(screen.getByText('成交都在，部分日期待確認。')).toHaveClass('trade-log-title')
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
  })

  it('uses the combined hero when truncation and an unknown date occur together', async () => {
    setViewportMatch({ width: 1440, height: 900 })
    const currentYear = new Date().getFullYear()
    const currentMonth = String(new Date().getMonth() + 1).padStart(2, '0')
    const entries = Array.from({ length: 81 }, (_, index) => ({
      ts: `${currentYear}-${currentMonth}-24T06:08:00.000Z`,
      portfolioId: 'me',
      action: 'portfolio.reconcile',
      after: {
        holdings: [],
        tradeLogCount: index + 1,
        targetPriceUpdates: [],
      },
    }))
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 81,
          lastUpdatedAt: `${currentYear}-${currentMonth}-24T06:08:00.000Z`,
        },
      }),
    })
    const unknownDateRow = {
      ...buildRows()[0],
      id: 'lock-unknown-date',
      date: `${currentMonth}/23`,
    }

    render(<LogPanel tradeLog={[unknownDateRow]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByText('先看近期成交，部分日期也待確認。')).toHaveClass('trade-log-title')
    })
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
    expect(screen.queryByText('先看近期成交，更早紀錄尚未列入。')).not.toBeInTheDocument()
    expect(screen.queryByText('成交都在，部分日期待確認。')).not.toBeInTheDocument()
  })

  it('computes one grid track at 375px instead of only declaring a mobile attribute', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical')
    setViewportMatch({ width: 375, height: 812, pointer: 'coarse' })
    render(<LogPanel tradeLog={buildRows()} portfolioId="me" />)

    const grid = screen.getByTestId('trade-log-layout')
    expect(countGridTracks(getComputedStyle(grid).gridTemplateColumns)).toBe(1)
  })

  it('computes two grid tracks at 1440px', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical')
    setViewportMatch({ width: 1440, height: 900 })
    render(<LogPanel tradeLog={buildRows()} portfolioId="me" />)

    const grid = screen.getByTestId('trade-log-layout')
    expect(countGridTracks(getComputedStyle(grid).gridTemplateColumns)).toBe(2)
  })

  it('keeps 900px coarse-pointer landscape data-layout and computed grid aligned', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical')
    setViewportMatch({ width: 900, height: 400, pointer: 'coarse' })
    render(<LogPanel tradeLog={buildRows()} portfolioId="me" />)

    const panel = screen.getByTestId('trade-log-panel')
    const grid = screen.getByTestId('trade-log-layout')
    expect(panel).toHaveAttribute('data-layout', 'mobile-single-column')
    expect(countGridTracks(getComputedStyle(grid).gridTemplateColumns)).toBe(1)
  })

  it('locks undo button touch height and renders undone badge without breaking editorial layout', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical')
    setViewportMatch({ width: 375, height: 812, pointer: 'coarse' })
    const rows = buildRows()
    rows[0] = { ...rows[0], undoneAt: '2026-07-24T05:00:00.000Z' }
    render(<LogPanel tradeLog={rows} portfolioId="me" />)

    expect(screen.getByTestId('trade-log-undone-badge')).toHaveTextContent('已復原')
    const btnRule = extractCssRule('.trade-log-undo-btn,')
    expect(btnRule).toContain('min-height: 44px')
  })
})
