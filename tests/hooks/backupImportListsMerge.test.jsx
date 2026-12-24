// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../src/components/common/Dialogs.jsx'
import { CURRENT_SCHEMA_VERSION, PORTFOLIOS_KEY, SCHEMA_VERSION_KEY } from '../../src/constants.js'
import { APP_TOAST_MESSAGES } from '../../src/lib/appMessages.js'
import { useAppConfirmationDialog } from '../../src/hooks/useAppConfirmationDialog.js'
import { usePortfolioListsSync } from '../../src/hooks/usePortfolioListsSync.js'
import {
  useLocalBackupWorkflow,
  validateBackupImportPayload,
} from '../../src/hooks/useLocalBackupWorkflow.js'
import {
  ME_THESES_KEY,
  ME_TRADE_LOG_KEY,
  ME_WATCHLIST_DELETED_KEY,
  ME_WATCHLIST_KEY,
  deleteMeWatchlistCode,
  mergeAndSaveMeLists,
  readMeLists,
  stampMeWatchlistCode,
} from '../../src/lib/portfolioListsLocal.js'
import { EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'
import {
  __resetPortfolioListsSyncForTests,
  getPortfolioListsSyncSnapshot,
  syncMePortfolioListsOnce,
} from '../../src/lib/portfolioListsSync.js'

function createRealStorage() {
  const data = new Map()
  return {
    get length() {
      return data.size
    },
    key(i) {
      return Array.from(data.keys())[i] ?? null
    },
    getItem(k) {
      return data.has(String(k)) ? data.get(String(k)) : null
    },
    setItem(k, v) {
      data.set(String(k), String(v))
    },
    removeItem(k) {
      data.delete(String(k))
    },
    clear() {
      data.clear()
    },
  }
}

describe('backup import/export lists merge (Wave 3 B)', () => {
  let prevStorage
  let storage
  let prevFetch

  beforeEach(() => {
    prevStorage = globalThis.localStorage
    prevFetch = globalThis.fetch
    storage = createRealStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
    __resetPortfolioListsSyncForTests()
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    })
    globalThis.fetch = prevFetch
    __resetPortfolioListsSyncForTests()
    vi.restoreAllMocks()
  })

  it('B-T6: validateBackupImportPayload accepts top-level theses and watchlistDeleted without putting them in storage', () => {
    const payload = {
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        [SCHEMA_VERSION_KEY]: CURRENT_SCHEMA_VERSION,
        [PORTFOLIOS_KEY]: [{ id: 'me', name: '我' }],
        [ME_WATCHLIST_KEY]: [],
      },
      theses: {
        me: [{ id: 't1', stockId: '2330', reason: 'top level only' }],
      },
      watchlistDeleted: {
        me: { 9901: '2026-12-24T01:00:00.000Z' },
      },
    }

    // Confirm storage itself has NO thesis or tombstone keys (c9511b8 compat).
    expect(Object.keys(payload.storage).some((k) => k.startsWith('pf-thesis-v1-'))).toBe(false)
    expect(Object.keys(payload.storage)).not.toContain(ME_WATCHLIST_DELETED_KEY)

    const validated = validateBackupImportPayload(payload)
    expect(validated.theses.me).toHaveLength(1)
    expect(validated.watchlistDeleted.me['9901']).toBe('2026-12-24T01:00:00.000Z')
  })

  it('Test #14 & B-T10: merges local + host + backup, keeps deleted items out, reports counts, and pauses host writes during confirm', async () => {
    // Local unsent items + deletion tombstone for 9901.
    storage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_SCHEMA_VERSION))
    storage.setItem(PORTFOLIOS_KEY, JSON.stringify([{ id: 'me', name: '我' }]))
    storage.setItem(
      ME_WATCHLIST_KEY,
      JSON.stringify([{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }])
    )
    storage.setItem(ME_WATCHLIST_DELETED_KEY, JSON.stringify({ 9901: '2026-12-24T03:00:00.000Z' }))
    storage.setItem(ME_TRADE_LOG_KEY, JSON.stringify([]))
    storage.setItem(ME_THESES_KEY, JSON.stringify([]))

    // Host has 2317.
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '2317', name: '鴻海', updatedAt: '2026-12-24T01:30:00.000Z' }],
        },
      }),
    })

    // Backup has 2454 + previously-deleted 9901 + thesis t-backup.
    const backupFile = {
      name: 'backup.json',
      size: 512,
      text: async () =>
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            [SCHEMA_VERSION_KEY]: CURRENT_SCHEMA_VERSION,
            [PORTFOLIOS_KEY]: [{ id: 'me', name: '我' }],
            [ME_WATCHLIST_KEY]: [
              { code: '2454', name: '聯發科', updatedAt: '2026-12-24T01:00:00.000Z' },
              { code: '9901', name: '已刪股', updatedAt: '2026-12-20T01:00:00.000Z' },
            ],
          },
          theses: {
            me: [
              {
                id: 't-backup',
                stockId: '2454',
                reason: 'from backup',
                updatedAt: '2026-12-24T01:00:00.000Z',
              },
            ],
          },
        }),
    }

    const toasts = []
    let pauseCheckedDuringDialog = null
    const requestConfirmation = vi.fn(async () => {
      // Simulate host sync firing while confirm dialog is open (B-T10).
      const syncResult = await syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
      pauseCheckedDuringDialog = syncResult.skipped
      return true
    })
    const readingsOwner = {
      getSnapshot: () => ({ activePortfolioId: 'me', byPortfolio: {} }),
      isSnapshotCurrent: () => true,
    }
    const importPause = {
      isPaused: () => false,
      hasPendingEdit: () => false,
      pause: () => 1,
      resume: vi.fn(),
    }

    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我' }],
        activePortfolioId: 'me',
        requestConfirmation,
        applyPortfolioSnapshot: () => true,
        flashSaved: (msg) => toasts.push(msg),
        readingsOwner,
        importPause,
        readPortfolioSnapshot: async () => ({
          readToken: 'tok-1',
          readings: { dataVersion: 1 },
        }),
      })
    )

    await act(async () => {
      await result.current.importLocalBackup({
        target: { files: [backupFile], value: 'backup.json' },
      })
    })

    expect(pauseCheckedDuringDialog).toBe('backup-import-paused')
    const merged = readMeLists()
    expect(merged.watchlist.map((r) => r.code).sort()).toEqual(['2317', '2330', '2454'])
    expect(merged.theses.map((t) => t.id)).toEqual(['t-backup'])
    expect(
      toasts.some((msg) =>
        /^✅ 已匯入 \d+ 項本機資料，清單多了 3 筆；有 1 檔你之前刪過，沒有加回來$/.test(msg)
      )
    ).toBe(true)
  })

  it('Fix 5: backupImported toast leads with item count and omits zero-added suffix', () => {
    expect(APP_TOAST_MESSAGES.backupImported(8)).toBe('✅ 已匯入 8 項本機資料')
    expect(APP_TOAST_MESSAGES.backupImported(8, { addedCount: 0, skippedDeletedCount: 0 })).toBe(
      '✅ 已匯入 8 項本機資料'
    )
    expect(APP_TOAST_MESSAGES.backupImported(8, { addedCount: 2, skippedDeletedCount: 1 })).toBe(
      '✅ 已匯入 8 項本機資料，清單多了 2 筆；有 1 檔你之前刪過，沒有加回來'
    )
  })

  it.each(['ok', 'timeout', 'http-500'])(
    'B-fix-3 #1: keeps local add/trade/delete made while waiting for host (%s)',
    async (hostOutcome) => {
      storage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_SCHEMA_VERSION))
      storage.setItem(PORTFOLIOS_KEY, JSON.stringify([{ id: 'me', name: '我' }]))
      mergeAndSaveMeLists({
        watchlist: [
          {
            code: '9901',
            name: '甲',
            createdAt: '2026-12-20T00:00:00.000Z',
            updatedAt: '2026-12-20T00:00:00.000Z',
          },
        ],
      })

      globalThis.fetch = vi.fn(async () => {
        // Simulate edits arriving while host reply is in flight.
        const at = stampMeWatchlistCode('9903')
        mergeAndSaveMeLists({
          watchlist: [{ code: '9903', name: '新加', createdAt: at, updatedAt: at }],
          tradeLog: [
            {
              id: 1,
              date: '2026/12/30',
              time: '09:01',
              action: '買進',
              code: '9903',
              qty: 1000,
              price: 100,
              loggedAt: at,
            },
          ],
        })
        deleteMeWatchlistCode('9901')

        if (hostOutcome === 'timeout') throw new Error('timeout')
        if (hostOutcome === 'http-500') return { ok: false, status: 500 }
        return { ok: true, json: async () => ({ ok: true, lists: EMPTY_PORTFOLIO_LISTS }) }
      })

      const backupFile = {
        name: 'b.json',
        size: 120,
        text: async () =>
          JSON.stringify({
            version: 1,
            app: 'portfolio-dashboard',
            storage: {
              [SCHEMA_VERSION_KEY]: CURRENT_SCHEMA_VERSION,
              [PORTFOLIOS_KEY]: [{ id: 'me', name: '我' }],
              [ME_WATCHLIST_KEY]: [
                { code: '9902', name: '備份股', updatedAt: '2026-12-10T00:00:00.000Z' },
              ],
              [ME_TRADE_LOG_KEY]: [],
            },
          }),
      }

      const { result } = renderHook(() =>
        useLocalBackupWorkflow({
          portfolios: [{ id: 'me', name: '我' }],
          activePortfolioId: 'me',
          requestConfirmation: async (opts) => {
            if (typeof opts?.onBeforeConfirm === 'function') await opts.onBeforeConfirm()
            return true
          },
          applyPortfolioSnapshot: () => true,
          flashSaved: vi.fn(),
          readingsOwner: {
            getSnapshot: () => ({ activePortfolioId: 'me', byPortfolio: {} }),
            isSnapshotCurrent: () => true,
          },
          importPause: {
            isPaused: () => false,
            hasPendingEdit: () => false,
            pause: () => 1,
            resume: vi.fn(),
          },
          readPortfolioSnapshot: async () => ({
            readToken: 'tok-1',
            readings: { dataVersion: 1 },
          }),
        })
      )

      await act(async () => {
        await result.current.importLocalBackup({
          target: { files: [backupFile], value: 'b.json' },
        })
      })

      const after = readMeLists()
      expect(after.watchlist.map((r) => r.code).sort()).toEqual(['9902', '9903'])
      expect(after.watchlistDeleted['9901']).toBeTruthy()
      expect(after.tradeLog).toHaveLength(1)
    }
  )

  it('B-fix-3 #1: disables next button with loading label and prevents double fetch', async () => {
    storage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_SCHEMA_VERSION))
    storage.setItem(PORTFOLIOS_KEY, JSON.stringify([{ id: 'me', name: '我' }]))

    let resolveFetch
    globalThis.fetch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )

    const backupFile = {
      name: 'b.json',
      size: 120,
      text: async () =>
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            [SCHEMA_VERSION_KEY]: CURRENT_SCHEMA_VERSION,
            [PORTFOLIOS_KEY]: [{ id: 'me', name: '我' }],
            [ME_WATCHLIST_KEY]: [
              { code: '9902', name: '備份股', updatedAt: '2026-12-10T00:00:00.000Z' },
            ],
          },
        }),
    }

    function Harness() {
      const dialog = useAppConfirmationDialog()
      const workflow = useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我' }],
        activePortfolioId: 'me',
        requestConfirmation: dialog.requestAppConfirmation,
        applyPortfolioSnapshot: () => true,
        flashSaved: vi.fn(),
        readingsOwner: {
          getSnapshot: () => ({ activePortfolioId: 'me', byPortfolio: {} }),
          isSnapshotCurrent: () => true,
        },
        importPause: {
          isPaused: () => false,
          hasPendingEdit: () => false,
          pause: () => 1,
          resume: vi.fn(),
        },
        readPortfolioSnapshot: async () => ({ readToken: 'tok-1', readings: { dataVersion: 1 } }),
      })
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              void workflow.importLocalBackup({
                target: { files: [backupFile], value: 'b.json' },
              })
            }
          >
            start-import
          </button>
          <ConfirmDialog
            open={dialog.appConfirmDialog.open}
            title={dialog.appConfirmDialog.title}
            message={dialog.appConfirmDialog.message}
            confirmLabel={dialog.appConfirmDialog.confirmLabel}
            cancelLabel={dialog.appConfirmDialog.cancelLabel}
            confirmDisabled={dialog.appConfirmDialog.confirmDisabled}
            tone={dialog.appConfirmDialog.tone}
            onConfirm={() => dialog.closeAppConfirmDialog(true)}
            onCancel={() => dialog.closeAppConfirmDialog(false)}
          />
        </div>
      )
    }

    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: 'start-import' }))
    const nextBtn = await screen.findByRole('button', { name: '下一步' })
    fireEvent.click(nextBtn)
    fireEvent.click(nextBtn)

    const busyBtn = await screen.findByRole('button', { name: '正在讀主機上的清單…' })
    expect(busyBtn).toBeDisabled()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFetch({ ok: true, json: async () => ({ ok: true, lists: EMPTY_PORTFOLIO_LISTS }) })
    })
    expect(await screen.findByRole('button', { name: '確認匯入' })).toBeInTheDocument()
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('B-fix-3 #2: releases review gate before post-import sync and reports pending when host returns 503', async () => {
    storage.setItem(SCHEMA_VERSION_KEY, String(CURRENT_SCHEMA_VERSION))
    storage.setItem(PORTFOLIOS_KEY, JSON.stringify([{ id: 'me', name: '我' }]))

    const sentWatchCodes = []
    let failPostImportSync = false
    globalThis.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body)
      sentWatchCodes.push(body.lists.watchlist.map((r) => r.code))
      if (failPostImportSync) return { ok: false, status: 503 }
      return { ok: true, json: async () => ({ ok: true, lists: EMPTY_PORTFOLIO_LISTS }) }
    })

    const backupFile = {
      name: 'b.json',
      size: 120,
      text: async () =>
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            [SCHEMA_VERSION_KEY]: CURRENT_SCHEMA_VERSION,
            [PORTFOLIOS_KEY]: [{ id: 'me', name: '我' }],
            [ME_WATCHLIST_KEY]: [
              { code: '9908', name: '匯入股', updatedAt: '2026-12-24T01:00:00.000Z' },
            ],
          },
        }),
    }

    const { result } = renderHook(() => {
      usePortfolioListsSync({
        ready: true,
        activePortfolioId: 'me',
        fetchImpl: globalThis.fetch,
      })
      return useLocalBackupWorkflow({
        portfolios: [{ id: 'me', name: '我' }],
        activePortfolioId: 'me',
        requestConfirmation: async (opts) => {
          if (typeof opts?.onBeforeConfirm === 'function') await opts.onBeforeConfirm()
          return true
        },
        applyPortfolioSnapshot: () => true,
        flashSaved: vi.fn(),
        readingsOwner: {
          getSnapshot: () => ({ activePortfolioId: 'me', byPortfolio: {} }),
          isSnapshotCurrent: () => true,
        },
        importPause: {
          isPaused: () => false,
          hasPendingEdit: () => false,
          pause: () => 1,
          resume: vi.fn(),
        },
        readPortfolioSnapshot: async () => ({ readToken: 'tok-1', readings: { dataVersion: 1 } }),
      })
    })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    sentWatchCodes.length = 0

    await act(async () => {
      await result.current.importLocalBackup({
        target: { files: [backupFile], value: 'b.json' },
      })
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(sentWatchCodes.some((codes) => codes.includes('9908'))).toBe(true)

    // When the immediate post-import sync fails with 503, pendingCount > 0 surfaces honestly.
    failPostImportSync = true
    storage.removeItem('pf-me-lists-host-v1')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    sentWatchCodes.length = 0

    await act(async () => {
      await result.current.importLocalBackup({
        target: { files: [backupFile], value: 'b.json' },
      })
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(getPortfolioListsSyncSnapshot().pendingCount).toBeGreaterThan(0)
  })
})
