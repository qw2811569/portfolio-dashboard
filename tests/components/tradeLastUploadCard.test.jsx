// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import TradeLastUploadCard from '../../src/components/trade/TradeLastUploadCard.jsx'

describe('components/TradeLastUploadCard', () => {
  it('shows an honest empty state nudging screenshot upload when nothing logged', () => {
    render(<TradeLastUploadCard tradeLog={[]} now={new Date('2026-06-14T02:00:00.000Z')} />)

    const card = screen.getByTestId('trade-last-upload')
    expect(card).toHaveAttribute('data-state', 'empty')
    expect(screen.getByTestId('trade-last-upload-empty')).toHaveTextContent('尚無上傳紀錄')
    expect(screen.getByTestId('trade-last-upload-empty')).toHaveTextContent('截圖')
  })

  it('shows the most-recent upload moment, counts, and deduped codes', () => {
    const tradeLog = [
      {
        loggedAt: '2026-06-14T01:00:00.000Z',
        date: '2026/06/14',
        action: '買進',
        code: '00878',
        name: '國泰永續高股息',
        qty: 1000,
        price: 22,
      },
      {
        loggedAt: '2026-06-14T01:00:00.000Z',
        date: '2026/06/14',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      },
      // Older batch — must NOT be counted in the "last upload".
      {
        loggedAt: '2026-05-20T03:00:00.000Z',
        date: '2026/05/20',
        action: '買進',
        code: '2454',
        name: '聯發科',
        qty: 500,
        price: 1250,
      },
    ]

    render(<TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-14T02:00:00.000Z')} />)

    expect(screen.getByTestId('trade-last-upload')).toHaveAttribute('data-state', 'filled')
    // Taipei time (UTC+8) of 01:00Z = 09:00 on 06/14.
    expect(screen.getByTestId('trade-last-upload-when')).toHaveTextContent('06/14 09:00')
    expect(screen.getByTestId('trade-last-upload-ago')).toHaveTextContent('今天')
    const what = screen.getByTestId('trade-last-upload-what')
    expect(what).toHaveTextContent('2 筆')
    expect(what).toHaveTextContent('1 買')
    expect(what).toHaveTextContent('1 賣')
    const codes = screen.getByTestId('trade-last-upload-codes')
    expect(codes).toHaveTextContent('00878')
    expect(codes).toHaveTextContent('2330')
    // The older 聯發科 entry belongs to a different batch — excluded.
    expect(codes).not.toHaveTextContent('聯發科')
  })

  it('flags a stale gap (>=14 days) so a long silence is loud', () => {
    const tradeLog = [
      {
        loggedAt: '2026-05-20T01:00:00.000Z',
        date: '2026/05/20',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      },
    ]

    render(<TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-14T01:00:00.000Z')} />)

    const ago = screen.getByTestId('trade-last-upload-ago')
    expect(ago).toHaveTextContent('25 天前')
    expect(ago).toHaveAttribute('data-stale', 'true')
  })

  it('counts Taipei calendar days and flips stale exactly at the 14-day boundary', () => {
    // loggedAt = 09:00 Taipei on 2026/06/01 (01:00Z).
    const tradeLog = [
      {
        loggedAt: '2026-06-01T01:00:00.000Z',
        date: '2026/06/01',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      },
    ]

    // 13 Taipei-calendar-days later (06/14) → not yet stale.
    const { unmount } = render(
      <TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-14T01:00:00.000Z')} />
    )
    const ago13 = screen.getByTestId('trade-last-upload-ago')
    expect(ago13).toHaveTextContent('13 天前')
    expect(ago13).toHaveAttribute('data-stale', 'false')
    unmount()

    // 14 days later (06/15) → stale flips on.
    render(<TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-15T01:00:00.000Z')} />)
    const ago14 = screen.getByTestId('trade-last-upload-ago')
    expect(ago14).toHaveTextContent('14 天前')
    expect(ago14).toHaveAttribute('data-stale', 'true')
  })

  it('counts the next Taipei calendar day even when <24h elapsed (late-night upload)', () => {
    // Uploaded 23:30 Taipei on 2026/06/13 (= 15:30Z 06/13), checked 08:00
    // Taipei 06/14 (= 00:00Z 06/14): only ~8.5h elapsed, but it is the next
    // Taipei calendar day → "1 天前", not "今天".
    const tradeLog = [
      {
        loggedAt: '2026-06-13T15:30:00.000Z',
        date: '2026/06/13',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      },
    ]
    render(<TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-14T00:00:00.000Z')} />)
    expect(screen.getByTestId('trade-last-upload-ago')).toHaveTextContent('1 天前')
  })

  it('does not crash on legacy entries without loggedAt (falls back to date label)', () => {
    const tradeLog = [
      { date: '2026/05/20', action: '買進', code: '2454', name: '聯發科', qty: 500, price: 1250 },
    ]

    render(<TradeLastUploadCard tradeLog={tradeLog} now={new Date('2026-06-14T01:00:00.000Z')} />)

    expect(screen.getByTestId('trade-last-upload')).toHaveAttribute('data-state', 'filled')
    expect(screen.getByTestId('trade-last-upload-when')).toHaveTextContent('2026/05/20')
    // No loggedAt → no relative "N 天前" badge (we can't compute a real gap).
    expect(screen.queryByTestId('trade-last-upload-ago')).toBeNull()
  })
})
