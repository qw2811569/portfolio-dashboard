import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { ownOverlayPortal, overlayTargetAvailable } from '../lib/overlayIsolation.js'
import { useCallback, useEffect, useRef } from 'react'
import { APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import { displayPortfolioName } from '../lib/portfolioDisplay.js'
import { buildWeeklyReportFilename } from '../lib/weeklyReportExport.js'
import { formatTaipeiDate } from '../lib/datetime.js'
import { resolveViewMode } from '../lib/viewModeContract.js'
import {
  certifyClosePriceResponse,
  buildWeeklyExportViewModel,
} from '../lib/weeklyExportViewModel.js'
import {
  renderWeeklyReportText,
  buildWeeklyPdfDataFromViewModel,
} from '../lib/weeklyExportAdapters.js'
import { filterActiveTradeLog } from '../lib/tradeUndo.js'
import {
  applyCloseFetchCompletion,
  fetchWeeklyCloseRecord,
  initialWeeklyCloseFetchState,
} from '../lib/weeklyCloseFetchState.js'

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([String(content ?? '')], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

function copyWithSelection(report) {
  const launcher =
    document.querySelector('[data-testid="weekly-export-copy"]') || document.activeElement
  const textarea = document.createElement('textarea')
  textarea.value = report
  const release = ownOverlayPortal(textarea)
  document.body.appendChild(textarea)
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1103 reason=clipboard fallback must always remove its temporary textarea
  try {
    textarea.select()
    return document.execCommand('copy') === true
  } catch {
    return false
  } finally {
    textarea.remove()
    release()
    // Desktop's nonmodal region has no overlay owner to restore the selection fallback.
    if (document.activeElement === document.body && overlayTargetAvailable(launcher)) {
      launcher.focus({ preventScroll: true })
    }
  }
}

// Snapshot plain report data before the PDF's dynamic import yields to another render.
function copyInput(value) {
  if (Array.isArray(value)) return value.map(copyInput)
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyInput(item)]))
  }
  return value
}

/** @param {any} options */
export function useWeeklyReportClipboard({
  activePortfolioId = '',
  portfolios = [],
  holdings = [],
  watchlist = [],
  tradeLog = [],
  analysisHistory = [],
  newsEvents = [],
  strategyBrain = null,
  isClosedEvent = () => false,
  brainRuleSummary = () => '',
  flashSaved = () => {},
  now = () => new Date(),
}) {
  const fetchState = useRef(initialWeeklyCloseFetchState())
  const nextRequestId = useRef(0)
  const lifecycle = useRef(0)

  const refreshClose = useCallback(async () => {
    const requestId = ++nextRequestId.current
    const generation = lifecycle.current
    const record = await fetchWeeklyCloseRecord()
    if (generation === lifecycle.current) {
      fetchState.current = applyCloseFetchCompletion(fetchState.current, { requestId, record })
    }
  }, [])

  useEffect(() => {
    lifecycle.current += 1
    let active = true
    const refresh = () => {
      if (active) void refreshClose()
    }
    refresh()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, 600000)
    return () => {
      active = false
      lifecycle.current += 1
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(timer)
    }
  }, [refreshClose])

  const capture = useCallback(() => {
    const clickedAt = now()
    const portfolio = (Array.isArray(portfolios) ? portfolios : []).find(
      (item) => item?.id === activePortfolioId
    )
    const viewMode = resolveViewMode({ portfolio: portfolio || { id: activePortfolioId } })
    const rawComplianceMode = String(
      portfolio?.compliance_mode || portfolio?.complianceMode || 'retail'
    )
      .trim()
      .toLowerCase()
    const frozen = copyInput({
      activePortfolioId,
      portfolio,
      portfolioName: displayPortfolioName(portfolio || { id: activePortfolioId }),
      viewMode,
      complianceMode: viewMode === 'insider-compressed' ? 'insider' : rawComplianceMode,
      holdings,
      watchlist,
      tradeLog: filterActiveTradeLog(tradeLog),
      analysisHistory,
      newsEvents,
      strategyBrain,
    })
    const record = fetchState.current.lastGood ?? fetchState.current.lastAttempt ?? null
    const closePrice = certifyClosePriceResponse({ record, now: clickedAt })
    if (closePrice.state === 'unavailable') void refreshClose()
    const model = buildWeeklyExportViewModel({
      ...frozen,
      isClosedEvent,
      brainRuleSummary,
      today: formatTaipeiDate(clickedAt).replace(/-/g, '/'),
      closePrice,
      now: clickedAt,
    })
    return { model, clickedAt }
  }, [
    activePortfolioId,
    portfolios,
    holdings,
    watchlist,
    tradeLog,
    analysisHistory,
    newsEvents,
    strategyBrain,
    isClosedEvent,
    brainRuleSummary,
    now,
    refreshClose,
  ])

  const generateWeeklyReport = useCallback(() => renderWeeklyReportText(capture().model), [capture])

  const copyWeeklyReport = useCallback(async () => {
    let report
    // 組裝也要看得到失敗（#1231）：capture 或 template seam 丟錯時，async handler 原本直接 reject、按了沒反應
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1231 reason=report build failure is a visible copy failure
    try {
      report = generateWeeklyReport()
    } catch (error) {
      captureClientDiagnostic('weekly-report-copy-failed', new Error('weekly-report-copy-failed'), {
        errorName: error?.name ?? 'unknown',
      })
      flashSaved(APP_TOAST_MESSAGES.weeklyReportCopyFailed)
      return undefined
    }
    let pending
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1103 reason=synchronous clipboard failure retains user activation
    try {
      pending = navigator.clipboard.writeText(report)
    } catch {
      const copied = copyWithSelection(report)
      flashSaved(
        copied ? APP_TOAST_MESSAGES.weeklyReportCopied : APP_TOAST_MESSAGES.weeklyReportCopyFailed
      )
      return report
    }
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1103 reason=asynchronous clipboard rejection is a visible copy failure
    try {
      await pending
      flashSaved(APP_TOAST_MESSAGES.weeklyReportCopiedClipboard)
    } catch {
      flashSaved(APP_TOAST_MESSAGES.weeklyReportCopyFailed)
    }
    return report
  }, [flashSaved, generateWeeklyReport])

  const downloadWeeklyReportMarkdown = useCallback(() => {
    let report
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1231 reason=report build and download failure need a user toast
    try {
      // 組裝也在 try 裡（#1231）：capture 或 template seam 丟錯時要看得到失敗 toast，不是按了沒反應
      const { model, clickedAt } = capture()
      report = renderWeeklyReportText(model)
      downloadTextFile(
        buildWeeklyReportFilename('md', clickedAt),
        report,
        'text/markdown;charset=utf-8'
      )
      flashSaved(APP_TOAST_MESSAGES.weeklyReportDownloaded('md'))
    } catch (error) {
      captureClientDiagnostic(
        'weekly-report-markdown-failed',
        new Error('weekly-report-markdown-failed'),
        { errorName: error?.name ?? 'unknown' }
      )
      flashSaved(APP_TOAST_MESSAGES.weeklyReportDownloadFailed('md'))
    }
    return report
  }, [capture, flashSaved])

  const downloadWeeklyReportPdf = useCallback(async () => {
    let definition
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=#1231 reason=PDF build, import and download failure need a user toast
    try {
      // 建置也在 try 裡（#1185 W2）：時間驗證或 seam 丟錯時要看得到失敗 toast，不是按了沒反應；
      // capture 也是（#1231）。capture 仍在 import 之前，持股與時間在點擊當下凍結
      const { model, clickedAt } = capture()
      definition = buildWeeklyPdfDataFromViewModel(model)
      const { downloadWeeklyPdf } = await import('../lib/weeklyPdfBuilder.js')
      await downloadWeeklyPdf(buildWeeklyReportFilename('pdf', clickedAt), definition)
      flashSaved(APP_TOAST_MESSAGES.weeklyReportDownloaded('pdf'))
    } catch (error) {
      // 缺字診斷只留 code／路徑／U+ 碼；context、char、from 可能含私人文字，不送進診斷。
      // 名稱比對而不 import 類別：prepare 模組帶覆蓋表，只在下載時才載入。
      captureClientDiagnostic('weekly-report-pdf-failed', new Error('weekly-report-pdf-failed'), {
        errorName: error?.name ?? 'unknown',
        ...(error?.name === 'WeeklyPdfPrepareError'
          ? {
              issues: error.issues
                .slice(0, 10)
                .map(({ code, at, codePoints }) => ({ code, at, codePoints })),
            }
          : {}),
      })
      flashSaved(
        error?.name === 'WeeklyPdfPrepareError'
          ? APP_TOAST_MESSAGES.weeklyReportPdfUnprintableText
          : APP_TOAST_MESSAGES.weeklyReportDownloadFailed('pdf')
      )
    }
    return definition
  }, [capture, flashSaved])

  return {
    generateWeeklyReport,
    copyWeeklyReport,
    downloadWeeklyReportMarkdown,
    downloadWeeklyReportPdf,
  }
}
