import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { OWNER_PORTFOLIO_ID } from '../../constants.js'
import {
  buildManualTrade,
  parseTradeCsvFile,
  parseTradeScreenshot,
  parseTradesFromText,
} from '../../lib/tradeParser.js'
import { persistTradeApply, previewTradeApply } from '../../lib/tradeApply.js'
import { resolveTradeSourceRowId } from '../../lib/tradeParseUtils.js'
import {
  areProblemsChecked,
  buildTradeKnowledge,
  checkAssumedDate,
  checkTradeRows,
  describeTradeRow,
  isKnownTradeCode,
  isTradeRowSettled,
  resolveKnownTradeName,
  withSavedTradeNames,
} from '../../lib/tradeRowCheck.js'
import { publicErrorMessage } from '../../lib/safeErrorMessage.js'
import { getCachedAuditTradeEntries } from '../../lib/tradeAuditCache.js'
import { SCREENSHOT_PARSE_CODES } from '../../lib/tradeAiResponse.js'
import TradeScreenshotPreview from './TradeScreenshotPreview.jsx'
import TradeWizardStep1Upload from './TradeWizardStep1Upload.jsx'
import TradeWizardStep2Parse from './TradeWizardStep2Parse.jsx'
import TradeWizardStep3Preview from './TradeWizardStep3Preview.jsx'
import TradeWizardStep4Apply from './TradeWizardStep4Apply.jsx'
import { TradeDisclaimerModal } from './TradeDisclaimerModal.jsx'
import {
  TRADE_DATE_BLOCK_REASON,
  formatTradeBlockReasonHuman,
  formatTradeCheckBlockReason,
} from './tradeMessages.js'
import { todayStorageDate } from '../../lib/datetime.js'
import {
  readTradeDisclaimerAckAt,
  shouldPromptTradeDisclaimer,
  writeTradeDisclaimerAckAt,
} from '../../lib/tradeCompliance.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

const TRADE_STEP_KEYS = ['upload', 'parse', 'preview', 'done']
const steps = [
  ['upload', '1 · 上傳'],
  ['parse', '2 · 解析'],
  ['preview', '3 · 預覽'],
  ['done', '4 · 完成'],
]
const NO_WATCHLIST = []
const DAY_CHECK_MS = 60_000
const TRADE_PARSE_ERROR = '成交單解析失敗，請改用文字或手動填單。'
const TRADE_APPLY_ERROR = '交易寫入失敗，請稍後再試。'
const PRE_SWITCH_APPLYING_NOTICE = '剛才那筆正在記進換組合前的那個組合，不用重填。'
/** @type {Map<number, string>} */
const mountedTradeWizards = new Map()
let nextTradeWizardInstanceId = 1

function isCurrentLocationPortfolio(portfolioId) {
  if (typeof window === 'undefined' || !portfolioId) return false
  const match = String(window.location?.pathname || '').match(/^\/portfolio\/([^/]+)(?:\/|$)/)
  if (!match) return false
  return match[1] === encodeURIComponent(portfolioId) || match[1] === portfolioId
}
// Say which row a warning is about. Lines that gave no stock quote their own text instead.
function formatRowWarning(warning) {
  const issues = (warning?.issues || []).filter(Boolean).join('、')
  if (!issues) return ''
  const code = String(warning.code || '').trim()
  const name = String(warning.name || '').trim()
  const stock = [code, name === code ? '' : name].filter(Boolean).join(' ')
  return stock ? `${stock}：${issues}` : issues
}

function isImageFile(file) {
  return String(file?.type || '')
    .toLowerCase()
    .startsWith('image/')
}

function createPreviewUrl(file) {
  return isImageFile(file) && typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(file)
    : ''
}

function revokePreviewUrl(url) {
  if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}

function isTextTradeFile(file) {
  const type = String(file?.type || '').toLowerCase()
  const name = String(file?.name || '').toLowerCase()
  return (
    type === 'text/csv' || type === 'text/plain' || name.endsWith('.csv') || name.endsWith('.txt')
  )
}

/**
 * @typedef {(...args: any[]) => any} AnyFn
 * @param {{
 *   portfolioId?: string,
 *   holdings?: any[],
 *   tradeLog?: any[],
 *   auditTrades?: any[] | null,
 *   setHoldings?: AnyFn,
 *   setTradeLog?: AnyFn,
 *   marketQuotes?: any,
 *   watchlist?: any[],
 *   toSlashDate?: AnyFn,
 *   flashSaved?: AnyFn,
 *   disclaimerAckedAt?: string,
 *   viewMode?: string,
 * }} props
 */
export default function TradeWizard({
  portfolioId,
  holdings = [],
  tradeLog = [],
  auditTrades = null,
  setHoldings = () => {},
  setTradeLog = () => {},
  marketQuotes = null,
  watchlist = NO_WATCHLIST,
  toSlashDate = () => todayStorageDate(),
  flashSaved = () => {},
  disclaimerAckedAt = '',
  viewMode = 'retail',
}) {
  const aggregateOnly = !isViewModeEnabled('showHoldingsRows', viewMode)
  // The wizard always opens empty on step 1. Trades only ever enter it through the three inputs on
  // that step (file or screenshot, pasted text, manual entry): nothing here may seed rows, because
  // whatever is on step 2 can be confirmed into the real holdings.
  const [step, setStep] = useState(1)
  const [trades, setTrades] = useState([])
  const [tradeDate, setTradeDate] = useState(() => toSlashDate())
  const [parsing, setParsing] = useState(false)
  const [applyingPortfolioIds, setApplyingPortfolioIds] = useState(() => new Set())
  const [error, setError] = useState('')
  const [parseNotice, setParseNotice] = useState('')
  const [rowWarnings, setRowWarnings] = useState([])
  // What was on screen about the shared date when the owner ticked it.
  const [checkedDateProblems, setCheckedDateProblems] = useState([])
  const [applyResult, setApplyResult] = useState(null)
  const [selectedErrorRowIds, setSelectedErrorRowIds] = useState([])
  const [localDisclaimerAckedAt, setLocalDisclaimerAckedAt] = useState(
    () => disclaimerAckedAt || readTradeDisclaimerAckAt()
  )
  const [disclaimerModalOpen, setDisclaimerModalOpen] = useState(false)
  const [disclaimerChecked, setDisclaimerChecked] = useState(false)
  const inFlightPortfoliosRef = useRef(new Set())
  const stageRef = useRef(null)
  const prevStepRef = useRef(step)
  const [frozenPreview, setFrozenPreview] = useState(null)
  // B-NEW-001 (full-sweep 2026-05-25): Step 2 free-text note. Lives
  // here so the value survives back/next navigation between steps
  // and is forwarded to `persistTradeApply` at apply time.
  const [tradeNote, setTradeNote] = useState('')
  // The chosen file lives here, not in step 1, so the picture survives moving between steps. `wasRead`
  // tells reset() whether the owner still needs it for the next trade on the same picture.
  const [upload, setUpload] = useState({ file: null, url: '', wasRead: false })
  const [screenshotUnavailable, setScreenshotUnavailable] = useState(false)
  const uploadUrlRef = useRef('')

  const normalizedPortfolioId = String(portfolioId || '').trim()
  const currentPortfolioIdRef = useRef(normalizedPortfolioId)
  currentPortfolioIdRef.current = normalizedPortfolioId
  const instanceIdRef = useRef(0)
  if (!instanceIdRef.current) instanceIdRef.current = nextTradeWizardInstanceId++
  const isMountedRef = useRef(true)

  useEffect(() => {
    const id = instanceIdRef.current
    isMountedRef.current = true
    mountedTradeWizards.set(id, normalizedPortfolioId)
    return () => {
      isMountedRef.current = false
      mountedTradeWizards.delete(id)
    }
  }, [normalizedPortfolioId])
  const isCurrentPortfolioApplying =
    Boolean(normalizedPortfolioId) && applyingPortfolioIds.has(normalizedPortfolioId)
  const draftPortfolioIdRef = useRef(normalizedPortfolioId)
  const inProgressDraftRef = useRef(false)
  inProgressDraftRef.current =
    step > 1 &&
    step < 4 &&
    trades.length > 0 &&
    !applyResult &&
    !inFlightPortfoliosRef.current.has(normalizedPortfolioId)
  const toSlashDateRef = useRef(toSlashDate)
  toSlashDateRef.current = toSlashDate
  const uploadRef = useRef(upload)
  uploadRef.current = upload

  useEffect(() => () => revokePreviewUrl(uploadRef.current.url), [])

  useEffect(() => {
    const previousPortfolioId = draftPortfolioIdRef.current
    if (previousPortfolioId === normalizedPortfolioId) return
    const wasApplyingPrevious = Boolean(
      previousPortfolioId && inFlightPortfoliosRef.current.has(previousPortfolioId)
    )
    const hadInProgressDraft = !wasApplyingPrevious && inProgressDraftRef.current
    draftPortfolioIdRef.current = normalizedPortfolioId
    setStep(1)
    setTrades([])
    setTradeDate(toSlashDateRef.current())
    setParseNotice('')
    setRowWarnings([])
    setCheckedDateProblems([])
    setApplyResult(null)
    setSelectedErrorRowIds([])
    setFrozenPreview(null)
    setTradeNote('')
    setDisclaimerModalOpen(false)
    setDisclaimerChecked(false)
    setError(
      wasApplyingPrevious
        ? PRE_SWITCH_APPLYING_NOTICE
        : hadInProgressDraft
          ? '已切換組合，剛才填到一半的交易已清空，請重新填單。'
          : ''
    )
    if (uploadRef.current.wasRead) {
      revokePreviewUrl(uploadRef.current.url)
      uploadUrlRef.current = ''
      setUpload({ file: null, url: '', wasRead: false })
      setScreenshotUnavailable(false)
    }
  }, [normalizedPortfolioId])

  useEffect(() => {
    if (prevStepRef.current === step) return
    prevStepRef.current = step
    stageRef.current?.scrollIntoView?.({ block: 'start', behavior: 'auto' })
  }, [step])

  // The page may stay open past midnight, so today is asked for again every minute.
  const [, readDayAgain] = useReducer((count) => count + 1, 0)
  useEffect(() => {
    const timer = setInterval(readDayAgain, DAY_CHECK_MS)
    return () => clearInterval(timer)
  }, [])

  const selectFile = (file) => {
    revokePreviewUrl(uploadUrlRef.current)
    uploadUrlRef.current = createPreviewUrl(file)
    setUpload({ file: file || null, url: uploadUrlRef.current, wasRead: false })
    setScreenshotUnavailable(false)
  }

  useEffect(() => {
    const nextAckedAt = String(disclaimerAckedAt || '').trim()
    if (nextAckedAt) setLocalDisclaimerAckedAt(nextAckedAt)
  }, [disclaimerAckedAt])

  const preview = useMemo(
    () => previewTradeApply({ holdings, trades, marketQuotes, tradeLog, aggregateOnly }),
    [aggregateOnly, holdings, marketQuotes, tradeLog, trades]
  )
  const effectiveDisclaimerAckedAt = String(
    disclaimerAckedAt || localDisclaimerAckedAt || ''
  ).trim()
  const disclaimerAcked = !shouldPromptTradeDisclaimer(effectiveDisclaimerAckedAt)
  const hasUnconfirmedActions = useMemo(
    () => trades.some((trade) => trade?.needsActionConfirmation),
    [trades]
  )
  const unconfirmedActionCount = useMemo(
    () => trades.filter((trade) => trade?.needsActionConfirmation).length,
    [trades]
  )
  // Every row is checked again whenever a value, the holdings or the quotes change, whichever way it
  // was typed in. A tick only covers the words it was given for.
  const today = toSlashDate()
  const effectiveAuditTrades = useMemo(() => {
    const cached = getCachedAuditTradeEntries(normalizedPortfolioId)
    return Array.isArray(auditTrades) ? [...auditTrades, ...cached] : cached
  }, [auditTrades, normalizedPortfolioId])
  const known = useMemo(
    () =>
      buildTradeKnowledge({
        today,
        holdings,
        watchlist,
        marketQuotes,
        tradeLog,
        auditTrades: effectiveAuditTrades,
        aggregateOnly,
      }),
    [aggregateOnly, effectiveAuditTrades, holdings, marketQuotes, today, tradeLog, watchlist]
  )
  const rowProblems = useMemo(
    () => checkTradeRows(trades, known, rowWarnings),
    [known, rowWarnings, trades]
  )
  const uncheckedCount = trades.filter(
    (trade, index) => !isTradeRowSettled(trade, rowProblems[index])
  ).length
  // Rows without a date of their own share one date field and one tick.
  const assumedDate = useMemo(() => checkAssumedDate(trades, known), [known, trades])
  const isDateChecked =
    !assumedDate || areProblemsChecked(assumedDate.problems, checkedDateProblems)
  const checkBlockReason = [
    isDateChecked ? '' : TRADE_DATE_BLOCK_REASON,
    uncheckedCount > 0 ? formatTradeCheckBlockReason(uncheckedCount) : '',
  ]
    .filter(Boolean)
    .join('。')
  const applyBlockReason = Array.isArray(preview?.blockReasons)
    ? preview.blockReasons.join('；')
    : ''
  const actionBlockReason = hasUnconfirmedActions
    ? formatTradeBlockReasonHuman(unconfirmedActionCount)
    : checkBlockReason || applyBlockReason

  const acceptParsed = (parsed) => {
    const nextTrades = Array.isArray(parsed?.trades) ? parsed.trades : []
    const nextRowWarnings = Array.isArray(parsed?.rowWarnings) ? parsed.rowWarnings : []
    const rowWarningText = nextRowWarnings.map(formatRowWarning).filter(Boolean).join('；')
    const nextParseNotice = [String(parsed?.note || '').trim(), rowWarningText]
      .filter(Boolean)
      .join('；')
    if (!nextTrades.length) {
      setParseNotice(nextParseNotice)
      setError(
        nextParseNotice
          ? `${nextParseNotice}；沒有解析到有效交易，請改用手動填單。`
          : '沒有解析到有效交易，請改用手動填單。'
      )
      return
    }
    draftPortfolioIdRef.current = normalizedPortfolioId
    setTradeDate(parsed.tradeDate || nextTrades[0]?.date || toSlashDate())
    setTrades(nextTrades)
    setParseNotice(nextParseNotice)
    setRowWarnings(nextRowWarnings)
    setCheckedDateProblems([])
    setSelectedErrorRowIds([])
    setError('')
    setStep(2)
  }

  const handleParseText = (text) => {
    setError('')
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: CSV/table paste validation should surface inline instead of silently returning 0 rows
    try {
      acceptParsed(
        parseTradesFromText(text, {
          fallbackDate: toSlashDate(),
          isKnownCode: (code) => isKnownTradeCode(code, known),
        })
      )
    } catch (err) {
      setError(publicErrorMessage(err, TRADE_PARSE_ERROR))
    }
  }

  const handleParseFile = async (file) => {
    if (!file) return
    setParsing(true)
    setError('')
    setScreenshotUnavailable(false)
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: user-facing inline error pattern; ErrorBoundary would over-disrupt for file-parse failure
    try {
      const options = { fallbackDate: toSlashDate() }
      const parsed = await (isTextTradeFile(file)
        ? parseTradeCsvFile(file, options)
        : parseTradeScreenshot(file, options))
      if (parsed?.trades?.length) setUpload((current) => ({ ...current, wasRead: true }))
      acceptParsed(parsed)
    } catch (err) {
      // Not a failure of this picture: say so in step 1 next to it, with the other two ways in.
      if (err?.code === SCREENSHOT_PARSE_CODES.UNAVAILABLE) setScreenshotUnavailable(true)
      else setError(publicErrorMessage(err, TRADE_PARSE_ERROR))
    } finally {
      setParsing(false)
    }
  }

  const handleManualTrade = (manual) => {
    acceptParsed(buildManualTrade({ ...manual, tradeDate: manual?.date || toSlashDate() }))
  }

  const updateTrade = (index, patch) => {
    setTrades((current) =>
      current.map((trade, tradeIndex) =>
        // An edited row has to be looked at again.
        tradeIndex === index ? { ...trade, checkedProblems: [], ...patch } : trade
      )
    )
  }

  const checkTrade = (index, checked) =>
    updateTrade(index, { checkedProblems: checked ? rowProblems[index] : [] })

  const changeAssumedDate = (date) => {
    setTrades((current) => current.map((trade) => (trade.dateAssumed ? { ...trade, date } : trade)))
    setCheckedDateProblems([])
  }

  const goToPreview = () => {
    if (hasUnconfirmedActions) {
      setError(`${formatTradeBlockReasonHuman(unconfirmedActionCount)}。`)
      return
    }
    if (checkBlockReason) {
      setError(`${checkBlockReason}。`)
      return
    }
    setSelectedErrorRowIds([])
    setError('')
    setStep(3)
  }

  const toggleErrorRowSelection = (sourceRowId) => {
    const normalizedSourceRowId = String(sourceRowId || '').trim()
    if (!normalizedSourceRowId) return
    setSelectedErrorRowIds((current) =>
      current.includes(normalizedSourceRowId)
        ? current.filter((rowId) => rowId !== normalizedSourceRowId)
        : [...current, normalizedSourceRowId]
    )
  }

  const confirmFilteredBatch = (sourceRowIds = selectedErrorRowIds) => {
    const selected = new Set(
      (Array.isArray(sourceRowIds) ? sourceRowIds : [])
        .map((sourceRowId) => String(sourceRowId || '').trim())
        .filter(Boolean)
    )
    if (selected.size === 0) return

    // This only edits the in-memory TradeDraft batch. It never calls persist:
    // after the filtered preview recomputes, the user must still press the
    // ordinary confirm button to apply the remaining rows.
    setTrades((current) =>
      current.filter((trade, index) => !selected.has(resolveTradeSourceRowId(trade, index)))
    )
    setSelectedErrorRowIds([])
    setError('')
  }

  const openDisclaimerModal = () => {
    setError('')
    setDisclaimerChecked(false)
    setDisclaimerModalOpen(true)
  }

  const requestDisclaimerBeforeApply = () => {
    if (
      inFlightPortfoliosRef.current.has(normalizedPortfolioId) ||
      isCurrentPortfolioApplying ||
      hasUnconfirmedActions ||
      checkBlockReason ||
      applyBlockReason ||
      !preview?.trades?.length
    )
      return
    openDisclaimerModal()
  }

  const applyTrades = async ({ ackedAt = '' } = {}) => {
    const submitPortfolioId = normalizedPortfolioId
    const submitTradeCount = Array.isArray(preview?.trades) ? preview.trades.length : trades.length
    if (!submitPortfolioId) {
      setError('不知道要記到哪個組合，這筆沒有記')
      return
    }
    if (inFlightPortfoliosRef.current.has(submitPortfolioId) || applyResult) return
    inFlightPortfoliosRef.current.add(submitPortfolioId)
    let startedApplying = false

    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: user-facing inline error pattern (apply trade); ErrorBoundary too disruptive
    try {
      if (draftPortfolioIdRef.current && submitPortfolioId !== draftPortfolioIdRef.current) {
        setError('已切換組合，這筆沒有記，請重新填單。')
        return
      }
      if (hasUnconfirmedActions) {
        setError(`${formatTradeBlockReasonHuman(unconfirmedActionCount)}。`)
        return
      }
      if (checkBlockReason || applyBlockReason) {
        setError(checkBlockReason || applyBlockReason)
        return
      }
      const nextDisclaimerAckedAt = String(ackedAt || effectiveDisclaimerAckedAt || '').trim()
      if (shouldPromptTradeDisclaimer(nextDisclaimerAckedAt)) {
        openDisclaimerModal()
        return
      }

      startedApplying = true
      setFrozenPreview(preview)
      setApplyingPortfolioIds((prev) => {
        const next = new Set(prev)
        next.add(submitPortfolioId)
        return next
      })
      setError('')
      const appliedAt = new Date()
      const result = await persistTradeApply({
        portfolioId: submitPortfolioId,
        holdings,
        tradeLog,
        setHoldings,
        setTradeLog,
        trades: withSavedTradeNames(trades, known),
        tradeDate,
        marketQuotes,
        aggregateOnly,
        now: appliedAt,
        disclaimerAckedAt: nextDisclaimerAckedAt,
        // B-NEW-001: forward Step 2 note (may be empty); persistTradeApply
        // skips memo wiring if normalized note is empty.
        tradeNote,
      })
      const appliedCount = result?.entries?.length || submitTradeCount
      const isNonOwner = submitPortfolioId !== OWNER_PORTFOLIO_ID
      // Z-#109: the toast is the first thing the user reads. When the audit POST failed it must not
      // say a flat 已寫入 — the split outcome is spelled out on Step 4, and the toast has to point
      // there rather than contradict it.
      const sameOriginToast =
        result.auditSaved === false
          ? isNonOwner
            ? `已寫入 ${appliedCount} 筆成交（這個組合的日誌只留在這台）`
            : result.auditTimedOut === true
              ? `已寫入 ${appliedCount} 筆成交（稽核紀錄尚未收到伺服器確認，見下方說明）`
              : `已寫入 ${appliedCount} 筆成交（稽核紀錄未寫入，見下方說明）`
          : `已寫入 ${appliedCount} 筆成交`
      const isBackOnSubmitPortfolio =
        [...mountedTradeWizards.values()].includes(submitPortfolioId) ||
        (!isMountedRef.current && isCurrentLocationPortfolio(submitPortfolioId))
      if (isMountedRef.current && currentPortfolioIdRef.current === submitPortfolioId) {
        setApplyResult({ ...result, appliedAt: result.appliedAt || appliedAt.toISOString() })
        setStep(4)
        setError('')
        flashSaved?.(sameOriginToast, 3000)
      } else if (isBackOnSubmitPortfolio) {
        flashSaved?.(sameOriginToast, 3000)
      } else {
        if (isMountedRef.current) {
          setError((prev) => {
            const existing = String(prev || '').trim()
            return !existing || existing === PRE_SWITCH_APPLYING_NOTICE
              ? `剛才那 ${appliedCount} 筆已記進換組合前的那個組合，不用重填。`
              : prev
          })
        }
        flashSaved?.(
          result.auditSaved === false
            ? isNonOwner
              ? `已將 ${appliedCount} 筆成交記進換組合前的那個組合（這個組合的日誌只留在這台）`
              : result.auditTimedOut === true
                ? `已將 ${appliedCount} 筆成交記進換組合前的那個組合（稽核紀錄尚未收到伺服器確認）`
                : `已將 ${appliedCount} 筆成交記進換組合前的那個組合（稽核紀錄未寫入）`
            : `已將 ${appliedCount} 筆成交記進換組合前的那個組合`,
          3000
        )
      }
    } catch (err) {
      if (isMountedRef.current) {
        if (currentPortfolioIdRef.current === submitPortfolioId) {
          setError(publicErrorMessage(err, TRADE_APPLY_ERROR))
        } else {
          setError('換組合前的那筆沒有記成功，請回那個組合看。')
        }
      }
    } finally {
      inFlightPortfoliosRef.current.delete(submitPortfolioId)
      if (isMountedRef.current && currentPortfolioIdRef.current === submitPortfolioId) {
        setFrozenPreview(null)
      }
      if (startedApplying && isMountedRef.current) {
        setApplyingPortfolioIds((prev) => {
          if (!prev.has(submitPortfolioId)) return prev
          const next = new Set(prev)
          next.delete(submitPortfolioId)
          return next
        })
      }
    }
  }

  const acknowledgeDisclaimerAndApply = async () => {
    const ackedAt = writeTradeDisclaimerAckAt()
    setLocalDisclaimerAckedAt(ackedAt)
    setDisclaimerChecked(false)
    setDisclaimerModalOpen(false)
    await applyTrades({ ackedAt })
  }

  const reset = () => {
    setStep(1)
    setTrades([])
    setTradeDate(toSlashDate())
    setError('')
    setParseNotice('')
    setRowWarnings([])
    setCheckedDateProblems([])
    setApplyResult(null)
    setSelectedErrorRowIds([])
    // B-NEW-001 R2 (Codex R1 finding 1 · 2026-05-25): clear `tradeNote`
    // on reset, otherwise the previous batch's note silently attaches
    // to the next "再上傳一筆" trade because state survives across the
    // reset() path. Real data-contamination class.
    setTradeNote('')
    if (upload.wasRead) selectFile(null)
  }

  return (
    <div data-testid="trade-wizard" className="trade-wizard-canonical">
      <div className="trade-step-indicator" aria-label="成交流程">
        {steps.map(([key, label], index) => {
          const stepNumber = index + 1
          const active = step === stepNumber
          const done = step > stepNumber
          // Once a batch is written, going back would let it be confirmed and written again. Only a
          // new upload (reset) opens the earlier steps.
          const canOpen = active || (done && !applyResult)

          return (
            <div key={key} className="trade-step-item">
              <button
                type="button"
                className={['trade-step-chip', active ? 'is-active' : '', done ? 'is-done' : '']
                  .filter(Boolean)
                  .join(' ')}
                disabled={!canOpen}
                onClick={() => setStep(stepNumber)}
              >
                {label}
              </button>
              {index < steps.length - 1 ? <span className="trade-step-divider" /> : null}
            </div>
          )
        })}
      </div>

      {error ? (
        <div data-testid="trade-wizard-error" className="trade-wizard-error">
          {/* safe-error-render: error state is normalized through publicErrorMessage before render */}
          {error}
        </div>
      ) : null}

      <div
        ref={stageRef}
        className="trade-stage"
        data-trade-step={TRADE_STEP_KEYS[step - 1] || 'upload'}
      >
        {step === 1 ? (
          <TradeWizardStep1Upload
            parsing={parsing}
            onParseText={handleParseText}
            onParseFile={handleParseFile}
            onManualTrade={handleManualTrade}
            file={upload.file}
            fileUrl={upload.url}
            onSelectFile={selectFile}
            screenshotUnavailable={screenshotUnavailable}
            defaultTradeDate={toSlashDate()}
          />
        ) : null}
        {step === 2 ? <TradeScreenshotPreview url={upload.url} name={upload.file?.name} /> : null}
        {step === 2 ? (
          <TradeWizardStep2Parse
            trades={trades}
            onChangeTrade={updateTrade}
            onBack={() => setStep(1)}
            onNext={goToPreview}
            hasUnconfirmedActions={hasUnconfirmedActions}
            notice={parseNotice}
            rowWarnings={rowWarnings}
            rowProblems={rowProblems}
            readbacks={trades.map((trade) => describeTradeRow(trade, known))}
            onCheckTrade={checkTrade}
            assumedDate={assumedDate}
            isAssumedDateChecked={isDateChecked}
            onChangeAssumedDate={changeAssumedDate}
            onCheckAssumedDate={(checked) =>
              setCheckedDateProblems(checked ? assumedDate.problems : [])
            }
            checkBlockReason={checkBlockReason}
            sameDayOrderNote={preview?.sameDayOrderNote || ''}
            lateBackfillNote={preview?.lateBackfillNote || ''}
            resolveCodeName={(code) => resolveKnownTradeName(code, known)}
            tradeNote={tradeNote}
            onChangeTradeNote={setTradeNote}
          />
        ) : null}
        {step === 3 ? (
          <TradeWizardStep3Preview
            preview={isCurrentPortfolioApplying && frozenPreview ? frozenPreview : preview}
            onBack={() => {
              setSelectedErrorRowIds([])
              setStep(2)
            }}
            onApply={applyTrades}
            onRequestDisclaimer={requestDisclaimerBeforeApply}
            rowErrors={isCurrentPortfolioApplying ? [] : preview?.errors}
            selectedErrorRowIds={selectedErrorRowIds}
            onToggleErrorRow={toggleErrorRowSelection}
            onConfirmFiltered={confirmFilteredBatch}
            applying={isCurrentPortfolioApplying}
            blockReason={isCurrentPortfolioApplying ? '' : actionBlockReason}
            disclaimerAcked={disclaimerAcked}
            aggregateOnly={aggregateOnly}
          />
        ) : null}
        {step === 4 ? (
          <TradeWizardStep4Apply portfolioId={portfolioId} result={applyResult} onReset={reset} />
        ) : null}
      </div>
      <TradeDisclaimerModal
        open={disclaimerModalOpen}
        checked={disclaimerChecked}
        onCheckedChange={setDisclaimerChecked}
        onConfirm={acknowledgeDisclaimerAndApply}
        onCancel={() => {
          setDisclaimerChecked(false)
          setDisclaimerModalOpen(false)
        }}
        mode="confirm"
      />
    </div>
  )
}
