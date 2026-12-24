import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLocalBackupWorkflow } from '../../src/hooks/useLocalBackupWorkflow.js'
import { useThesisTracking } from '../../src/hooks/useThesisTracking.js'
import { usePortfolioManagement } from '../../src/hooks/usePortfolioManagement.js'
import { useWeeklyReportClipboard } from '../../src/hooks/useWeeklyReportClipboard.js'
import { downloadWeeklyPdf } from '../../src/lib/weeklyPdfBuilder.js'
import { WeeklyPdfPrepareError } from '../../src/lib/weeklyPdfPrepare.js'

import {
  readClientDiagnostics,
  registerRuntimeDiagnosticsSink,
  resetRuntimeDiagnosticsState,
  flushRuntimeDiagnosticsQueue,
} from '../../src/lib/runtimeLogger.js'

vi.mock('../../src/lib/weeklyPdfBuilder.js', async () => {
  const actual = await vi.importActual('../../src/lib/weeklyPdfBuilder.js')
  return { ...actual, downloadWeeklyPdf: vi.fn() }
})

const privateText = 'PRIVATE-PORTFOLIO-NOTE-AND-TOKEN-MARKER'
const privateError = () =>
  Object.assign(new Error(privateText), {
    issues: [{ path: privateText, context: privateText }],
    payload: { holdings: privateText },
  })
let logged
let send
beforeEach(() => {
  resetRuntimeDiagnosticsState()
  window.__PORTFOLIO_RUNTIME_MONITORING__ = { analytics: { enabled: true }, sampleRate: 1 }
  send = vi.fn().mockResolvedValue({ ok: true, accepted: 1 })
  registerRuntimeDiagnosticsSink({ name: 'privacy-test', send })
  // tests/setup.js supplies persistent vi.fn storage methods; restoreAllMocks does not reset their implementation.
  for (const method of ['getItem', 'setItem', 'removeItem', 'clear', 'key'])
    localStorage[method].mockReset()
  localStorage.clear()
  sessionStorage.clear()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  resetRuntimeDiagnosticsState()
  delete window.__PORTFOLIO_RUNTIME_MONITORING__
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function expectSinglePrivateSafeDiagnostic(kind, context = { errorName: 'Error' }) {
  await flushRuntimeDiagnosticsQueue()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toHaveLength(1)
  expect(logged).toHaveBeenCalledTimes(1)
  expect(logged).toHaveBeenCalledWith(
    `[runtime:${kind}]`,
    expect.objectContaining({
      kind,
      context,
      error: expect.objectContaining({ name: 'Error', message: kind }),
    })
  )
  expect(readClientDiagnostics()).toHaveLength(1)
  expect(readClientDiagnostics()[0].kind).toBe(kind)
  expect(readClientDiagnostics()[0].context).toEqual(context)
  expect(send.mock.calls[0][0][0].context).toEqual(context)
  expect(
    JSON.stringify({
      console: logged.mock.calls,
      cache: readClientDiagnostics(),
      remote: send.mock.calls,
    })
  ).not.toContain(privateText)
}

describe('terminating operation owners emit one private-safe diagnostic (#1123/#1278)', () => {
  it.each(['Error', 'QuotaExceededError', 'TypeError', 'AbortError', undefined])(
    'backup export preserves error name %s without exporting private error fields',
    async (name) => {
      vi.stubGlobal('URL', {
        createObjectURL: () => {
          throw Object.assign(privateError(), { name })
        },
        revokeObjectURL: vi.fn(),
      })
      const flashSaved = vi.fn()
      const { result } = renderHook(
        () =>
          useLocalBackupWorkflow({
            activePortfolioId: 'me',
            viewMode: 'portfolio',
            portfolios: [{ id: 'me', name: privateText }],
            flashSaved,
          }),
        { wrapper: StrictMode }
      )
      await act(async () => result.current.exportLocalBackup())
      expect(flashSaved).toHaveBeenCalledWith(expect.stringContaining('失敗'))
      await expectSinglePrivateSafeDiagnostic('backup-export-failed', {
        errorName: name ?? 'unknown',
      })
    }
  )
  it('thesis storage consumes the exception once and returns a failed save result', async () => {
    const store = new Map()
    vi.spyOn(localStorage, 'getItem').mockImplementation((key) => store.get(String(key)) ?? null)
    vi.spyOn(localStorage, 'removeItem').mockImplementation((key) => {
      store.delete(String(key))
    })
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.startsWith('pf-thesis')) throw privateError()
      store.set(String(key), String(value))
    })
    const { result } = renderHook(() => useThesisTracking('me'), { wrapper: StrictMode })
    let outcome
    await act(async () => {
      outcome = await result.current.addThesis({ stockId: '2330', statement: privateText })
    })
    expect(outcome.success).toBe(false)
    await expectSinglePrivateSafeDiagnostic('thesis-save-failed')
  })
  it('event review storage failure is recorded once under StrictMode updater replay', async () => {
    const { result } = renderHook(() => useThesisTracking('me'), { wrapper: StrictMode })
    await act(async () => result.current.addThesis({ stockId: '2330', statement: privateText }))
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw privateError()
    })
    await act(async () =>
      result.current.applyEventReviewToTheses({
        event: { id: 'event-1', stocks: ['2330'], title: privateText },
        snapshot: { savedNote: privateText, wasCorrect: true },
        reviewDate: '2026/11/06',
      })
    )
    await expectSinglePrivateSafeDiagnostic('thesis-save-failed')
  })
  it('two event reviews in one turn preserve both logs and persist once per operation', async () => {
    const store = new Map()
    vi.spyOn(localStorage, 'getItem').mockImplementation((key) => store.get(key) ?? null)
    const write = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation((key, value) => store.set(key, value))
    const { result } = renderHook(() => useThesisTracking('me'), { wrapper: StrictMode })
    await act(async () => result.current.addThesis({ stockId: '2330' }))
    write.mockClear()
    await act(async () => {
      for (const id of ['first', 'second'])
        await result.current.applyEventReviewToTheses({
          event: { id, stocks: ['2330'], title: id },
          snapshot: { wasCorrect: true },
          reviewDate: '2026/11/06',
        })
    })
    expect(result.current.theses[0].updateLog.map((entry) => entry.sourceEventId)).toEqual([
      'first',
      'second',
    ])
    expect(
      JSON.parse(store.get('pf-thesis-v1-me'))[0].updateLog.map((entry) => entry.sourceEventId)
    ).toEqual(['first', 'second'])
    expect(write).toHaveBeenCalledTimes(2)
    expect(logged).not.toHaveBeenCalled()
    expect(readClientDiagnostics()).toEqual([])
  })
  it('portfolio switch owns a rejected load; the consuming UI does not record it a second time', async () => {
    const { result } = renderHook(
      () =>
        usePortfolioManagement({
          initialPortfolios: [
            { id: 'me', isOwner: true },
            { id: 'other', name: privateText },
          ],
          initialActivePortfolioId: 'me',
          initialViewMode: 'portfolio',
          loadPortfolio: vi.fn().mockRejectedValue(privateError()),
        }),
      { wrapper: StrictMode }
    )
    await act(async () => result.current.switchPortfolio('other'))
    await expectSinglePrivateSafeDiagnostic('portfolio-switch-failed')
  })
})

describe('weekly PDF maintenance diagnostics retain only safe issue fields (#1278)', () => {
  it('projects at most ten issues into console, cache and remote without private text', async () => {
    const issues = Array.from({ length: 12 }, (_, index) => ({
      code: 'MISSING_GLYPH',
      at: `content[${index}].text`,
      codePoints: 'U+2212',
      context: privateText,
      char: privateText,
      from: privateText,
    }))
    const error = new WeeklyPdfPrepareError(issues)
    error.message = privateText
    downloadWeeklyPdf.mockRejectedValueOnce(error)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ prices: {}, asOf: '2026-09-24' }),
      })
    )
    const flashSaved = vi.fn()
    const { result } = renderHook(() =>
      useWeeklyReportClipboard({
        activePortfolioId: 'me',
        portfolios: [{ id: 'me', name: privateText }],
        holdings: [],
        now: () => new Date('2026-09-24T07:00:00Z'),
        flashSaved,
      })
    )
    await act(async () => result.current.downloadWeeklyReportPdf())
    expect(downloadWeeklyPdf).toHaveBeenCalledTimes(1)
    expect(flashSaved).toHaveBeenCalledWith('❌ 週報 PDF 有無法顯示的文字，未下載')
    await expectSinglePrivateSafeDiagnostic('weekly-report-pdf-failed', {
      errorName: 'WeeklyPdfPrepareError',
      issues: Array.from({ length: 10 }, (_, index) => ({
        code: 'MISSING_GLYPH',
        at: `content[${index}].text`,
        codePoints: 'U+2212',
      })),
    })
  })
})
