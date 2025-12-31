// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWeeklyReportClipboard } from '../../src/hooks/useWeeklyReportClipboard.js'
import { downloadWeeklyPdf } from '../../src/lib/weeklyPdfBuilder.js'
import { renderWeeklyReportText } from '../../src/lib/weeklyExportAdapters.js'
import { APP_TOAST_MESSAGES } from '../../src/lib/appMessages.js'
import { WeeklyPdfPrepareError, WeeklyPdfSchemaError } from '../../src/lib/weeklyPdfPrepare.js'

vi.mock('../../src/lib/weeklyPdfBuilder.js', async () => {
  const actual = await vi.importActual('../../src/lib/weeklyPdfBuilder.js')
  return { ...actual, downloadWeeklyPdf: vi.fn(() => Promise.resolve()) }
})
// 預設照原本的實作跑；#1231 的測試單次換成丟錯（template seam 找不到是 render 唯一會丟的路徑，靠程式漂移才觸發）
vi.mock('../../src/lib/weeklyExportAdapters.js', async () => {
  const actual = await vi.importActual('../../src/lib/weeklyExportAdapters.js')
  return { ...actual, renderWeeklyReportText: vi.fn(actual.renderWeeklyReportText) }
})

const instant = Date.parse('2026-09-24T07:00:00Z') // 2026-09-24(Thu)
const response = (asOf = '2026-09-24', prices = { 2330: { close: 100 } }) => ({
  status: 'resolved',
  asOf,
  serverToday: '2026-09-24',
  basis: 'shioaji-raw',
  prices,
  collectorErrorCount: 0,
  degraded: false,
})
const options = (extra = {}) => ({
  activePortfolioId: 'p1',
  portfolios: [{ id: 'p1', name: '測試組合', compliance_mode: 'insider-compressed' }],
  holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 50, price: 999 }],
  watchlist: [],
  flashSaved: vi.fn(),
  now: () => new Date(Date.now()),
  ...extra,
})
const flush = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('live weekly export', () => {
  let blobs
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(instant)
    blobs = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ status: 200, json: async () => response() }))
    )
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn((blob) => {
        blobs.push(blob)
        return 'blob:weekly'
      }),
      revokeObjectURL: vi.fn(),
    })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('mount, visible timer, visibility return, rerender, and unavailable click obey fetch triggers', async () => {
    const props = options()
    const { result, rerender, unmount } = renderHook((input) => useWeeklyReportClipboard(input), {
      initialProps: props,
    })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('/api/close-price', { cache: 'no-store' })
    rerender(options({ holdings: [{ code: '2330', qty: 3, cost: 50 }] }))
    await flush()
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(fetch).toHaveBeenCalledTimes(2)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetch).toHaveBeenCalledTimes(3)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600001)
    })
    vi.setSystemTime(Date.now() + 600001)
    await act(async () => {
      result.current.generateWeeklyReport()
    })
    expect(fetch).toHaveBeenCalledTimes(5) // visible timer plus unavailable click
    unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000)
    })
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('writes actual clipboard, Markdown Blob and final PDF tree from certified close', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { result } = renderHook(() => useWeeklyReportClipboard(options()))
    await flush()
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain('截至 9/24')
    expect(copied).toContain('1/1 檔有收盤價')
    expect(copied).toContain('現價100')
    expect(copied).not.toContain('現價999')
    act(() => {
      result.current.downloadWeeklyReportMarkdown()
    })
    expect(await blobs[0].text()).toBe(copied)
    let definition
    await act(async () => {
      definition = await result.current.downloadWeeklyReportPdf()
    })
    expect(JSON.stringify(definition.content)).toContain('截至 9/24')
    expect(JSON.stringify(definition.content)).toContain('持股市值 200')
    expect(JSON.stringify(definition.content)).toContain('Insider section · 測試組合')
    expect(downloadWeeklyPdf).toHaveBeenCalledWith('jiucaivoice-weekly-2026-39.pdf', definition)
  })

  it('shows the missing-cost count at the clipboard, Markdown and PDF sinks', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { result } = renderHook(() =>
      useWeeklyReportClipboard(
        options({
          holdings: [{ code: '2330', name: '台積電', qty: 2, cost: null, price: 999 }],
        })
      )
    )
    await flush()
    const expected = '持股市值：200｜未實現損益／報酬率無法計算（1 檔缺成本）'
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect.soft(writeText.mock.calls[0][0].split(expected).length - 1).toBe(2)
    act(() => {
      result.current.downloadWeeklyReportMarkdown()
    })
    expect.soft((await blobs[0].text()).split(expected).length - 1).toBe(2)
    let definition
    await act(async () => {
      definition = await result.current.downloadWeeklyReportPdf()
    })
    expect.soft(JSON.stringify(definition.content).split(expected).length - 1).toBe(2)
  })

  it('uses the synchronous fallback only on synchronous throw, and reports false or rejection as failure', async () => {
    const flashSaved = vi.fn()
    const writeText = vi.fn(() => {
      throw new Error('sync')
    })
    const execCommand = vi.fn(() => true)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    const { result } = renderHook(() => useWeeklyReportClipboard(options({ flashSaved })))
    await flush()
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect(execCommand).toHaveBeenCalledTimes(1)
    expect(document.querySelector('textarea')).toBeNull()
    expect(flashSaved).toHaveBeenLastCalledWith(expect.stringContaining('已複製'))
    execCommand.mockReturnValue(false)
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect(flashSaved).toHaveBeenLastCalledWith(expect.stringContaining('複製失敗'))
    writeText.mockImplementation(() => Promise.reject(new Error('async')))
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect(execCommand).toHaveBeenCalledTimes(2)
    expect(flashSaved).toHaveBeenLastCalledWith(expect.stringContaining('複製失敗'))
  })

  it('keeps an in-flight failed fetch from reviving expired valuation', async () => {
    let rejectLater
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 200, json: async () => response() })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectLater = reject
          })
      )
      .mockRejectedValue(new Error('network'))
    vi.stubGlobal('fetch', fetchMock)
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { result } = renderHook(() => useWeeklyReportClipboard(options()))
    await flush()
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    vi.setSystemTime(instant + 600001)
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect(writeText.mock.calls[0][0]).toContain('本次匯出不含當期估值數字')
    await act(async () => {
      rejectLater(new Error('network'))
      await Promise.resolve()
    })
    expect(result.current.generateWeeklyReport()).toContain('本次匯出不含當期估值數字')
  })

  it('captures PDF holdings and its single clock instant before the asynchronous import', async () => {
    let clock = instant
    const once = vi.fn(() => new Date(clock))
    const holdings = [{ code: '2330', name: '台積電', qty: 2, cost: 50 }]
    const { result } = renderHook(() => useWeeklyReportClipboard(options({ now: once, holdings })))
    await flush()
    let pending
    act(() => {
      pending = result.current.downloadWeeklyReportPdf()
    })
    // The awaited import resumes after these source values change. A rerender alone
    // keeps the old callback closure and cannot distinguish early from late capture.
    holdings[0].qty = 50
    clock += 60000
    let definition
    await act(async () => {
      definition = await pending
    })
    expect(once).toHaveBeenCalledTimes(1)
    const tree = JSON.stringify(definition.content)
    expect(tree).toContain('股數2')
    expect(tree).not.toContain('股數50')
    expect(downloadWeeklyPdf).toHaveBeenCalledWith('jiucaivoice-weekly-2026-39.pdf', definition)
  })

  // #1185（W2）：PDF 的建置原本在 try 外面。definition 或 builder 丟錯時 async 的 click handler 直接 reject，
  // 沒有人接——使用者按了沒反應、也沒有失敗 toast。無效的時間是會讓建置丟錯的一條真路徑。
  it('a PDF build failure shows the download-failed toast instead of an unhandled rejection', async () => {
    const flashSaved = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() =>
      useWeeklyReportClipboard(options({ flashSaved, now: () => new Date(Number.NaN) }))
    )
    await flush()
    let outcome = 'not awaited'
    await act(async () => {
      outcome = await result.current.downloadWeeklyReportPdf()
    })
    expect(outcome).toBeUndefined()
    expect(downloadWeeklyPdf).not.toHaveBeenCalled()
    expect(flashSaved).toHaveBeenCalledWith(APP_TOAST_MESSAGES.weeklyReportDownloadFailed('pdf'))
  })

  // #1231：三個動作的「組裝」原本有一部分在 try 外面——複製的 generateWeeklyReport、md 的 capture＋render、
  // PDF 的 capture。丟錯時 handler 直接 throw／reject，使用者按了沒反應、也沒有失敗 toast。
  it.each([
    ['copy', 'copyWeeklyReport', APP_TOAST_MESSAGES.weeklyReportCopyFailed],
    ['md', 'downloadWeeklyReportMarkdown', APP_TOAST_MESSAGES.weeklyReportDownloadFailed('md')],
  ])('%s：render 丟錯 → 失敗 toast，不寫剪貼簿、不產生檔案', async (_, handler, toast) => {
    const flashSaved = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useWeeklyReportClipboard(options({ flashSaved })))
    await flush()
    vi.mocked(renderWeeklyReportText).mockImplementationOnce(() => {
      throw new Error('Weekly template seam missing: test')
    })
    let outcome = 'not awaited'
    await act(async () => {
      outcome = await result.current[handler]()
    })
    expect(outcome).toBeUndefined()
    expect(flashSaved).toHaveBeenCalledTimes(1)
    expect(flashSaved).toHaveBeenCalledWith(toast)
    expect(writeText).not.toHaveBeenCalled()
    expect(blobs).toHaveLength(0)
  })

  it.each([
    ['copy', 'copyWeeklyReport', APP_TOAST_MESSAGES.weeklyReportCopyFailed],
    ['md', 'downloadWeeklyReportMarkdown', APP_TOAST_MESSAGES.weeklyReportDownloadFailed('md')],
    ['pdf', 'downloadWeeklyReportPdf', APP_TOAST_MESSAGES.weeklyReportDownloadFailed('pdf')],
  ])('%s：capture 丟錯（策略資料有循環參照）→ 失敗 toast、不下載', async (_, handler, toast) => {
    const flashSaved = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const strategyBrain = { rules: [] }
    strategyBrain.self = strategyBrain
    const { result } = renderHook(() =>
      useWeeklyReportClipboard(options({ flashSaved, strategyBrain }))
    )
    await flush()
    let outcome = 'not awaited'
    await act(async () => {
      outcome = await result.current[handler]()
    })
    expect(outcome).toBeUndefined()
    expect(flashSaved).toHaveBeenCalledTimes(1)
    expect(flashSaved).toHaveBeenCalledWith(toast)
    expect(writeText).not.toHaveBeenCalled()
    expect(blobs).toHaveLength(0)
    expect(downloadWeeklyPdf).not.toHaveBeenCalled()
  })

  it('對照組：沒有循環參照時三個動作都成功（同一份 options）', async () => {
    const flashSaved = vi.fn()
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { result } = renderHook(() =>
      useWeeklyReportClipboard(options({ flashSaved, strategyBrain: { rules: [] } }))
    )
    await flush()
    await act(async () => {
      await result.current.copyWeeklyReport()
      result.current.downloadWeeklyReportMarkdown()
      await result.current.downloadWeeklyReportPdf()
    })
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(blobs).toHaveLength(1)
    expect(downloadWeeklyPdf).toHaveBeenCalledTimes(1)
    expect(flashSaved.mock.calls.map(([message]) => message)).toEqual([
      APP_TOAST_MESSAGES.weeklyReportCopiedClipboard,
      APP_TOAST_MESSAGES.weeklyReportDownloaded('md'),
      APP_TOAST_MESSAGES.weeklyReportDownloaded('pdf'),
    ])
  })

  // #1188 R30 #5：印不出的字有自己的 toast（不叫使用者開 console）；其他錯誤照舊是下載失敗
  it.each([
    [
      '印不出的字（WeeklyPdfPrepareError）→ 無法顯示的文字',
      () =>
        new WeeklyPdfPrepareError([
          {
            code: 'MISSING_GLYPH',
            at: 'content[3].text',
            char: '−',
            codePoints: 'U+2212',
            context: '−',
          },
        ]),
      APP_TOAST_MESSAGES.weeklyReportPdfUnprintableText,
    ],
    [
      '定義形狀錯（WeeklyPdfSchemaError）→ 下載失敗',
      () => new WeeklyPdfSchemaError(['content[0].italics']),
      APP_TOAST_MESSAGES.weeklyReportDownloadFailed('pdf'),
    ],
    [
      '其他錯誤 → 下載失敗',
      () => new Error('font fetch failed'),
      APP_TOAST_MESSAGES.weeklyReportDownloadFailed('pdf'),
    ],
  ])('PDF 下載丟錯：%s；definition 照樣回傳', async (_label, errorOf, toast) => {
    const flashSaved = vi.fn()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = errorOf()
    downloadWeeklyPdf.mockRejectedValueOnce(error)
    const { result } = renderHook(() => useWeeklyReportClipboard(options({ flashSaved })))
    await flush()
    let definition
    await act(async () => {
      definition = await result.current.downloadWeeklyReportPdf()
    })
    expect(flashSaved).toHaveBeenCalledTimes(1)
    expect(flashSaved).toHaveBeenCalledWith(toast)
    expect(downloadWeeklyPdf).toHaveBeenCalledWith('jiucaivoice-weekly-2026-39.pdf', definition)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged).toHaveBeenCalledWith(
      '[runtime:weekly-report-pdf-failed]',
      expect.objectContaining({
        kind: 'weekly-report-pdf-failed',
        error: expect.objectContaining({ message: 'weekly-report-pdf-failed' }),
        context: {
          errorName: error.name,
          ...(error.name === 'WeeklyPdfPrepareError'
            ? { issues: [{ code: 'MISSING_GLYPH', at: 'content[3].text', codePoints: 'U+2212' }] }
            : {}),
        },
      })
    )
    expect(logged.mock.calls.flat()).not.toContain(error)
    expect(JSON.stringify(logged.mock.calls)).not.toContain(
      JSON.stringify(error.issues ?? 'font fetch failed')
    )
    const context = logged.mock.calls[0][1].context
    if (error.name === 'WeeklyPdfPrepareError') {
      expect(context.issues).toEqual([
        { code: 'MISSING_GLYPH', at: 'content[3].text', codePoints: 'U+2212' },
      ])
      expect(context.issues[0]).not.toHaveProperty('context')
      expect(context.issues[0]).not.toHaveProperty('char')
      expect(context.issues[0]).not.toHaveProperty('from')
    }
  })

  it('印不出的字的 toast 是使用者看得懂的一句話，不提 console', () => {
    expect(APP_TOAST_MESSAGES.weeklyReportPdfUnprintableText).toBe(
      '❌ 週報 PDF 有無法顯示的文字，未下載'
    )
    expect(APP_TOAST_MESSAGES.weeklyReportPdfUnprintableText).not.toMatch(/console|主控台|開發者/u)
  })

  it('discards a prior StrictMode effect response after its replacement has completed', async () => {
    let resolveFirst
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve
            })
        )
        .mockResolvedValueOnce({ status: 200, json: async () => response() })
    )
    const { result } = renderHook(() => useWeeklyReportClipboard(options()), {
      wrapper: StrictMode,
    })
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current.generateWeeklyReport()).toContain('現價100')
    vi.setSystemTime(instant + 1000)
    await act(async () => {
      resolveFirst({
        status: 200,
        json: async () => response('2026-09-24', { 2330: { close: 200 } }),
      })
      await Promise.resolve()
    })
    expect(result.current.generateWeeklyReport()).toContain('現價100')
    expect(result.current.generateWeeklyReport()).not.toContain('現價200')
  })

  it('reports fallback throw as failure and never leaves the textarea behind', async () => {
    const flashSaved = vi.fn()
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => {
          throw new Error('sync')
        },
      },
    })
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: () => {
        throw new Error('denied')
      },
    })
    const { result } = renderHook(() => useWeeklyReportClipboard(options({ flashSaved })))
    await flush()
    await act(async () => {
      await result.current.copyWeeklyReport()
    })
    expect(flashSaved).toHaveBeenLastCalledWith(expect.stringContaining('複製失敗'))
    expect(document.querySelector('textarea')).toBeNull()
  })
  it.each(['missing', 'sync-throw'])(
    'restores the actual copy control from BODY for %s clipboard capability',
    async (capability) => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value:
          capability === 'missing'
            ? undefined
            : {
                writeText() {
                  throw new Error('controlled sync failure')
                },
              },
      })
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: vi.fn(() => true),
      })
      const button = document.createElement('button')
      button.dataset.testid = 'weekly-export-copy'
      button.textContent = '複製'
      document.body.appendChild(button)
      const { result } = renderHook(() => useWeeklyReportClipboard(options()))
      await flush()
      expect(document.activeElement).toBe(document.body)
      try {
        await act(async () => {
          await result.current.copyWeeklyReport()
        })
        expect(document.activeElement).toBe(button)
        expect(document.querySelectorAll('body > textarea')).toHaveLength(0)
      } finally {
        button.remove()
      }
    }
  )
})
