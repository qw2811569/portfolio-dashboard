// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { SilentDropLogBadge } from '../../src/components/ops/SilentDropLogBadge.jsx'

function buildSummary(overrides = {}) {
  return {
    ok: true,
    date: '2026-05-31',
    totalEntries: 4,
    sources: [
      {
        source: 'twse',
        label: 'TWSE',
        count: 2,
        latestAt: '2026-05-31T03:00:00.000Z',
        topReasons: [{ reason: '5xx', label: '5xx', count: 2 }],
        statuses: [{ status: 503, count: 2 }],
        datasets: [{ dataset: 'twse-stock-day-all', count: 2 }],
        attemptsMax: 3,
        durationMsP95: 1200,
        endpoint: '/raw-endpoint',
        error: 'raw error',
        stack: 'raw stack',
      },
      {
        source: 'mops',
        label: 'MOPS',
        count: 1,
        topReasons: [{ reason: 'mops-html-throttle', label: 'MOPS throttle', count: 1 }],
        statuses: [{ status: 429, count: 1 }],
        datasets: [{ dataset: 'mops-revenue', count: 1 }],
      },
      {
        source: 'news',
        label: 'News',
        count: 1,
        topReasons: [{ reason: 'news-timeout', label: 'News timeout', count: 1 }],
        statuses: [{ status: 504, count: 1 }],
        datasets: [{ dataset: 'google-news', count: 1 }],
      },
      {
        source: 'finmind',
        label: 'FinMind',
        count: 1,
        topReasons: [{ reason: 'quota-exceeded', label: 'Quota exceeded', count: 1 }],
      },
    ],
    ...overrides,
  }
}

describe('SilentDropLogBadge', () => {
  it('renders null for zero observations by default', () => {
    const { container } = render(<SilentDropLogBadge summary={buildSummary({ totalEntries: 0 })} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('can render a muted zero state when showZero is true', () => {
    render(<SilentDropLogBadge summary={buildSummary({ totalEntries: 0 })} showZero />)

    expect(screen.getByTestId('silent-drop-log-badge-zero')).toHaveTextContent('來源正常')
  })

  it('renders nonzero compact copy and expands sanitized source details', () => {
    render(<SilentDropLogBadge summary={buildSummary()} maxSources={3} />)

    const toggle = screen.getByRole('button', { name: /來源異常 4/ })
    expect(toggle).toHaveTextContent('來源異常 4')
    expect(toggle).toHaveAttribute('title', '失敗觀測，不代表新鮮度')

    fireEvent.click(toggle)

    expect(screen.getByTestId('silent-drop-log-badge-details')).toHaveTextContent('失敗觀測')
    const rows = screen.getAllByTestId('silent-drop-log-badge-source-row')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('TWSE 2')
    expect(rows[0]).toHaveTextContent('HTTP 503 x2')
    expect(rows[0]).toHaveTextContent('twse-stock-day-all x2')
    expect(screen.queryByText('/raw-endpoint')).not.toBeInTheDocument()
    expect(screen.queryByText('raw error')).not.toBeInTheDocument()
    expect(screen.queryByText('raw stack')).not.toBeInTheDocument()
    expect(screen.queryByText('FinMind')).not.toBeInTheDocument()
  })

  it('SWEEP-42: renders the latest-drop time in 24-hour form (13:30), not 12-hour 下午01:30', () => {
    // 2026-05-31T05:30:00Z = Asia/Taipei 13:30. Without hour12:false zh-TW would render 下午01:30 —
    // inconsistent with the sibling TradeLastUploadCard and the app's canonical 24-hour stamps.
    const summary = buildSummary({
      sources: [
        {
          source: 'twse',
          label: 'TWSE',
          count: 2,
          latestAt: '2026-05-31T05:30:00.000Z',
          topReasons: [{ reason: '5xx', label: '5xx', count: 2 }],
          statuses: [{ status: 503, count: 2 }],
          datasets: [{ dataset: 'twse-stock-day-all', count: 2 }],
        },
      ],
    })
    render(<SilentDropLogBadge summary={summary} />)
    fireEvent.click(screen.getByRole('button', { name: /來源異常/ }))
    const row = screen.getByTestId('silent-drop-log-badge-source-row')
    expect(row).toHaveTextContent('13:30')
    expect(row.textContent).not.toMatch(/上午|下午/)
  })

  it('keeps a compact mobile layout with a 44px tap target', () => {
    render(<SilentDropLogBadge summary={buildSummary()} compact />)

    const root = screen.getByTestId('silent-drop-log-badge')
    const toggle = screen.getByTestId('silent-drop-log-badge-toggle')
    expect(root).toHaveAttribute('data-compact', 'true')
    expect(root).toHaveStyle({ width: '100%' })
    expect(toggle).toHaveStyle({ minHeight: '44px' })
  })
})
