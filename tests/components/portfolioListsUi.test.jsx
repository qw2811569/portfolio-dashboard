// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createElement as h, useState } from 'react'
import { WatchlistPanel } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { ThesisQuickFormModal } from '../../src/components/holdings/ThesisQuickFormModal.jsx'
import { resolveListsSyncNoticeText } from '../../src/components/common/ListsSyncNotice.jsx'
import TradeWizardStep4Apply from '../../src/components/trade/TradeWizardStep4Apply.jsx'
import { useWatchlistActions } from '../../src/hooks/useWatchlistActions.js'
import { useHoldingsThesisFormState } from '../../src/hooks/useHoldingsThesisFormState.js'
import { usePortfolioThesisRuntime } from '../../src/hooks/usePortfolioThesisRuntime.js'
import { buildThesisByCode } from '../../src/lib/dossierUtils.js'
import { buildHoldingStatus } from '../../src/lib/morningNoteBuilder.js'
import { LOCAL_STORAGE_FULL_MESSAGE, ME_THESES_KEY } from '../../src/lib/portfolioListsLocal.js'
import {
  __resetPortfolioListsSyncForTests,
  setPortfolioListsSyncState,
} from '../../src/lib/portfolioListsSync.js'
import {
  __resetHoldingsSyncStateForTests,
  publishHoldingsCloudSyncStatus,
} from '../../src/lib/holdingsSync.js'

afterEach(() => {
  cleanup()
  __resetPortfolioListsSyncForTests()
})

beforeEach(() => {
  __resetPortfolioListsSyncForTests()
  if (typeof __resetHoldingsSyncStateForTests === 'function') {
    __resetHoldingsSyncStateForTests()
  }
})

describe('portfolioListsUi', () => {
  it('renders exact host sync notice copy for loading/error/pending/non-me and hides when synced', () => {
    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'p2',
        isListEmpty: true,
        snapshot: { status: 'idle', pendingCount: 0, hasLoadedOnce: false },
      })
    ).toBe('這個投組的清單只存在這台裝置')

    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: true,
        snapshot: { status: 'loading', pendingCount: 0, hasLoadedOnce: false },
      })
    ).toBe('正在讀主機上的清單…')

    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: true,
        snapshot: { status: 'error', pendingCount: 0, hasLoadedOnce: false },
      })
    ).toBe('現在連不到主機，清單沒有不見，連上後會自己出現。')

    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: false,
        snapshot: { status: 'error', pendingCount: 3, hasLoadedOnce: true },
      })
    ).toBe('有 3 筆還沒存到主機，連上後會自動存。')

    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: false,
        snapshot: { status: 'synced', pendingCount: 0, hasLoadedOnce: true },
      })
    ).toBeNull()
  })

  it('suppresses 「還沒有觀察股」 while me is loading or offline on an empty device', () => {
    setPortfolioListsSyncState({
      status: 'error',
      errorKind: 'network',
      pendingCount: 0,
      hasLoadedOnce: false,
      isLocalOnly: false,
      portfolioId: 'me',
    })
    render(<WatchlistPanel portfolioId="me" watchlistRows={[]} />)
    expect(screen.getByTestId('lists-sync-notice')).toHaveTextContent(
      '現在連不到主機，清單沒有不見，連上後會自己出現。'
    )
    expect(screen.queryByText('還沒有觀察股')).not.toBeInTheDocument()
  })

  it('B-fix-3 #3: shows storage-full copy instead of offline copy when host replied but local storage is full', () => {
    setPortfolioListsSyncState({
      status: 'error',
      errorKind: 'storage-full',
      pendingCount: 0,
      hasLoadedOnce: false,
      isLocalOnly: false,
      portfolioId: 'me',
    })
    render(<WatchlistPanel portfolioId="me" watchlistRows={[]} />)
    const notice = screen.getByTestId('lists-sync-notice')
    expect(notice).toHaveTextContent(
      '這台的儲存空間滿了，主機上的清單放不進來。先按「備份」存一份。不要清除這個網站的資料，別的投組只存在這裡。'
    )
    expect(notice).not.toHaveTextContent('清掉瀏覽器')
    expect(notice).not.toHaveTextContent('現在連不到主機')
    expect(notice).not.toHaveTextContent('自己出現')
    expect(screen.queryByText('還沒有觀察股')).not.toBeInTheDocument()
  })

  it('Test #0: blocks adding duplicate code and opens the existing row without overwriting', () => {
    const existing = {
      code: '2330',
      name: '台積電',
      currentPrice: 950,
      entryPrice: 900,
      note: 'keep-this-note',
    }
    render(
      <WatchlistPanel
        portfolioId="me"
        watchlistRows={[{ item: existing, relatedEvents: [] }]}
        onUpsertItem={() => ({
          ok: false,
          duplicate: true,
          existingItem: existing,
          error: '清單裡已經有這一檔',
        })}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
    fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '2330' } })
    fireEvent.change(screen.getByLabelText('名稱'), { target: { value: '新名字' } })
    fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))

    expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent('清單裡已經有這一檔')
    expect(screen.getByLabelText('補充備註')).toHaveValue('keep-this-note')
  })

  it('Test #15: dossierUtils and morningNoteBuilder pick the same newest active thesis', () => {
    const theses = [
      {
        id: 't-old',
        stockId: '2330',
        status: 'active',
        reason: 'old',
        conviction: 'low',
        updatedAt: '2026-12-20T01:00:00.000Z',
      },
      {
        id: 't-new',
        stockId: '2330',
        status: 'active',
        reason: 'newest',
        conviction: 'high',
        updatedAt: '2026-12-24T01:00:00.000Z',
      },
      {
        id: 't-archived',
        stockId: '2330',
        status: 'archived',
        reason: 'archived-newer',
        conviction: 'medium',
        updatedAt: '2026-12-25T01:00:00.000Z',
      },
    ]
    const byCode = buildThesisByCode(theses)
    expect(byCode.get('2330')?.id).toBe('t-new')

    const status = buildHoldingStatus([{ code: '2330', name: '台積電', price: 950 }], theses)
    expect(status[0].conviction).toBe('high')
  })

  it('B-T11: TradeWizardStep4Apply separates holdings saved from unsaved trade log', () => {
    publishHoldingsCloudSyncStatus('me', 'saved')
    setPortfolioListsSyncState({
      status: 'error',
      pendingCount: 1,
      hasLoadedOnce: true,
      isLocalOnly: false,
      portfolioId: 'me',
    })
    render(
      <TradeWizardStep4Apply
        portfolioId="me"
        result={{ entries: [{ code: '2330' }], appliedAt: '2026-12-24T02:00:00.000Z' }}
        onReset={() => {}}
      />
    )
    expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
      '部位已存到主機，日誌還沒，連上後會自動存。'
    )
    expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('都同步好了')
  })

  it('Fix 1: WatchlistPanel shows honest storage-full error on add and delete without closing editor', () => {
    const store = new Map()
    const realStorage = {
      get length() {
        return store.size
      },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      setItem: (k, v) => {
        if (String(k) === 'pf-me-watchlist-v1' || String(k) === 'pf-me-watchlist-deleted-v1') {
          const err = new Error('QuotaExceededError')
          err.name = 'QuotaExceededError'
          throw err
        }
        store.set(String(k), String(v))
      },
      removeItem: (k) => store.delete(String(k)),
      clear: () => store.clear(),
    }
    const existing = { code: '2330', name: '台積電', currentPrice: 950, entryPrice: 900 }
    store.set('pf-me-watchlist-v1', JSON.stringify([existing]))
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      value: realStorage,
      configurable: true,
      writable: true,
    })

    try {
      function Harness() {
        const [rows, setRows] = useState([existing])
        const { upsertWatchlist, removeWatchlist } = useWatchlistActions({
          portfolioId: 'me',
          setWatchlist: setRows,
        })
        return h(WatchlistPanel, {
          portfolioId: 'me',
          watchlistRows: rows.map((item) => ({ item, relatedEvents: [] })),
          onUpsertItem: upsertWatchlist,
          handleWatchlistDelete: removeWatchlist,
        })
      }

      render(h(Harness))
      // Add failure keeps editor open and typed input intact.
      fireEvent.click(screen.getByRole('button', { name: '＋ 新增觀察股' }))
      fireEvent.change(screen.getByLabelText('代碼'), { target: { value: '2454' } })
      fireEvent.change(screen.getByLabelText('名稱'), { target: { value: '聯發科' } })
      fireEvent.click(screen.getByRole('button', { name: '加入觀察' }))
      expect(screen.getByTestId('watchlist-editor-error')).toHaveTextContent(
        LOCAL_STORAGE_FULL_MESSAGE
      )
      expect(screen.getByLabelText('名稱')).toHaveValue('聯發科')
      fireEvent.click(screen.getByRole('button', { name: '取消' }))

      // Row delete failure shows panel error and keeps row visible.
      fireEvent.click(screen.getByRole('button', { name: '刪除', exact: true }))
      fireEvent.click(screen.getByRole('button', { name: '確認刪除' }))
      expect(screen.getByTestId('watchlist-storage-error')).toHaveTextContent(
        LOCAL_STORAGE_FULL_MESSAGE
      )
      expect(screen.getByText('台積電')).toBeInTheDocument()
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevStorage,
        configurable: true,
        writable: true,
      })
    }
  })

  it('Fix 1: ThesisQuickFormModal keeps dialog and text open when localStorage is full', async () => {
    const store = new Map()
    const realStorage = {
      get length() {
        return store.size
      },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      setItem: (k, v) => {
        if (String(k) === ME_THESES_KEY) {
          const err = new Error('QuotaExceededError')
          err.name = 'QuotaExceededError'
          throw err
        }
        store.set(String(k), String(v))
      },
      removeItem: (k) => store.delete(String(k)),
      clear: () => store.clear(),
    }
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      value: realStorage,
      configurable: true,
      writable: true,
    })

    try {
      function Harness() {
        const { theses, upsertThesis } = usePortfolioThesisRuntime('me')
        const form = useHoldingsThesisFormState()
        return h(
          'div',
          null,
          h('output', { 'data-testid': 'thesis-count' }, String(theses.length)),
          h(
            'button',
            { type: 'button', onClick: () => form.open({ code: '2330' }) },
            'open-thesis'
          ),
          h(ThesisQuickFormModal, {
            open: Boolean(form.thesisQuickFormCode),
            code: form.thesisQuickFormCode,
            stockName: '台積電',
            values: form.thesisQuickForm || {},
            errors: form.thesisQuickFormErrors,
            saving: form.thesisSaving,
            onChange: form.change,
            onSave: () => form.save({ onUpsertThesis: upsertThesis }),
            onRequestClose: () => form.close({ confirmDirtyIfNeeded: false }),
          })
        )
      }

      render(h(Harness))
      fireEvent.click(screen.getByRole('button', { name: 'open-thesis' }))
      const reasonInput = screen.getByLabelText('我買進這檔是因為...')
      const invInput = screen.getByLabelText('如果...發生，代表我錯了')
      fireEvent.change(reasonInput, { target: { value: '保留這段文字' } })
      fireEvent.change(invInput, { target: { value: '毛利率下滑' } })
      fireEvent.click(screen.getByRole('button', { name: '存為買進理由' }))

      await screen.findByText(LOCAL_STORAGE_FULL_MESSAGE)
      expect(screen.getByTestId('holding-thesis-quick-form-modal')).toBeInTheDocument()
      expect(reasonInput).toHaveValue('保留這段文字')
      expect(screen.getByTestId('thesis-count')).toHaveTextContent('0')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevStorage,
        configurable: true,
        writable: true,
      })
    }
  })
})
