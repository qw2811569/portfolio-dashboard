// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { ThesisQuickFormCard } from '../../src/components/holdings/ThesisQuickFormCard.jsx'
import { shouldBypassAnalysisHistoryTtl } from '../../src/hooks/usePortfolioPersistence.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import {
  LATE_BACKFILL_TRADE_NOTE,
  detectLateBackfillTradeNote,
  previewTradeApply,
} from '../../src/lib/tradeApply.js'
import { normalizeWatchlistCode } from '../../src/lib/watchlistUtils.js'
import DailyReportStateRouter from '../../src/components/reports/DailyReportStateRouter.jsx'

afterEach(cleanup)

describe('Wave 3 bundled small items (W3, W5, W9, D3, D4, T-2, T-3, Trade #6)', () => {
  it('W3: auto-fills known name when code is entered and shows error if name is missing', () => {
    const onUpsert = vi.fn(() => true)
    render(
      <WatchlistPanel
        portfolioId="me"
        watchlistRows={[]}
        stockMeta={{ 2330: { name: '台積電' } }}
        onUpsertItem={onUpsert}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '2330' } })
    expect(screen.getByLabelText('名稱')).toHaveValue('台積電')

    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '999999' } })
    fireEvent.change(screen.getByLabelText('名稱'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))
    expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('請輸入股票名稱')
    expect(onUpsert).not.toHaveBeenCalled()
  })

  it('W5: deleting the item being edited closes the edit modal immediately', () => {
    const onDelete = vi.fn()
    render(
      <WatchlistPanel
        portfolioId="me"
        watchlistRows={[
          {
            item: { code: '2330', name: '台積電', currentPrice: 950, entryPrice: 900 },
            relatedEvents: [],
          },
        ]}
        handleWatchlistDelete={onDelete}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '編輯', exact: true }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '刪除' }))
    fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))

    expect(onDelete).toHaveBeenCalledWith('2330')
    expect(screen.queryByRole('dialog', { name: '編輯觀察股' })).not.toBeInTheDocument()
  })

  it('W9: normalizes code inputs and rejects letter-O typos and unknown codes', async () => {
    expect(normalizeWatchlistCode('00981a')).toBe('00981A')
    expect(normalizeWatchlistCode('２３３０')).toBe('2330')
    expect(normalizeWatchlistCode('9905.TW')).toBe('9905')

    const verifyWatchlistCode = vi.fn(async () => ({ found: false, name: '' }))
    render(
      <WatchlistPanel
        portfolioId="me"
        watchlistRows={[]}
        verifyWatchlistCode={verifyWatchlistCode}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '233O' } })
    fireEvent.change(screen.getByLabelText('名稱'), { target: { value: '誤打' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))
    expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('查無此代號')

    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '998877' } })
    fireEvent.change(screen.getByLabelText('名稱'), { target: { value: '假代號' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))
    await waitFor(() => {
      expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('查無此代號')
    })
  })

  it('D3: reports read failure honestly with cached date and on empty waiting state', () => {
    render(
      <DailyReportStateRouter
        variant="waiting"
        state={{
          routedDailyState: 'waiting',
          isDailyWaiting: true,
          lastClosedTradingDay: '2026-12-23',
          historyLoadFailed: true,
        }}
      />
    )
    expect(screen.getByText('收盤分析讀取失敗，請稍後再試。')).toBeInTheDocument()
    expect(screen.queryByText('目前沒有可顯示的最新收盤分析。')).not.toBeInTheDocument()

    cleanup()
    render(
      <DailyReportStateRouter
        variant="partial"
        state={{
          routedDailyState: 'partial',
          isDailyPartial: true,
          lastClosedTradingDay: '2026-12-23',
          newestOutdatedDay: '2026-12-22',
          reportDay: '2026-12-22',
          historyLoadFailed: true,
        }}
        reports={{ stateSurfaceReport: { date: '2026/12/22' } }}
      />
    )
    expect(screen.getByTestId('daily-outdated-report')).toHaveTextContent(
      '收盤分析讀取失敗，下面是這台裝置上次存的 2026-12-22。'
    )
  })

  it('D4: bypasses 30-min TTL past 22:35 when missing today and past 22:55 when unconfirmed', () => {
    const before2235 = Date.parse('2026-12-23T22:34:00+08:00')
    const after2235 = Date.parse('2026-12-23T22:36:00+08:00')
    const after2255 = Date.parse('2026-12-23T22:56:00+08:00')

    expect(
      shouldBypassAnalysisHistoryTtl({
        nowMs: after2235,
        lastAnalysisSyncAt: before2235,
        lastAttemptAt: 0,
        reportEntries: [{ date: '2026-12-22', analysisStage: 't1-confirmed' }],
      })
    ).toEqual({ shouldFetch: true, waiting: true })

    expect(
      shouldBypassAnalysisHistoryTtl({
        nowMs: after2255,
        lastAnalysisSyncAt: after2235,
        lastAttemptAt: 0,
        reportEntries: [{ date: '2026-12-23', analysisStage: 't0-preliminary' }],
      })
    ).toEqual({ shouldFetch: true, waiting: true })
  })

  it('T-2: buildHoldingDetailDossier preserves expectation and invalidation fields in thesis slice', () => {
    const dossier = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          thesis: {
            reason: '先進製程領先',
            expectation: 'Q4 營收創新高',
            invalidation: '毛利率低於 50%',
          },
        },
      ],
    })
    expect(dossier.thesis.text).toBe('先進製程領先')
    expect(dossier.thesis.expectation).toBe('Q4 營收創新高')
    expect(dossier.thesis.invalidation).toBe('毛利率低於 50%')
  })

  it('T-3: ThesisQuickFormCard unifies wording to 「買進理由」 and changes subtitle when editing existing', () => {
    render(<ThesisQuickFormCard code="2330" name="台積電" hasExistingThesis />)
    expect(screen.getByText('修改 台積電 的買進理由、預期與破壞條件。')).toBeInTheDocument()
    expect(screen.queryByText(/還沒整理投資理由/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '存為買進理由' })).toBeInTheDocument()
  })

  it('Trade #6: warns when a trade predates the newest tradeLog entry without changing PnL math', () => {
    const tradeLog = [{ date: '2026-12-21', code: '2330', action: '買進', qty: 1000, price: 200 }]
    const earlierTrades = [
      { date: '2026-12-10', code: '2330', action: '賣出', qty: 1000, price: 180 },
    ]

    expect(detectLateBackfillTradeNote({ trades: earlierTrades, tradeLog })).toBe(
      LATE_BACKFILL_TRADE_NOTE
    )
    const preview = previewTradeApply({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 150, price: 180 }],
      trades: earlierTrades,
      tradeLog,
    })
    expect(preview.lateBackfillNote).toBe(LATE_BACKFILL_TRADE_NOTE)
    expect(preview.realizedPnl).toBe(30000)
  })
})
