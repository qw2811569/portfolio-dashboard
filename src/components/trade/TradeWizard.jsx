import { useEffect, useMemo, useRef, useState } from 'react'
import {
  buildManualTrade,
  parseTradeCsvFile,
  parseTradeScreenshot,
  parseTradesFromText,
} from '../../lib/tradeParser.js'
import { persistTradeApply, previewTradeApply } from '../../lib/tradeApply.js'
import { normalizeTradeAction, resolveTradeSourceRowId } from '../../lib/tradeParseUtils.js'
import { publicErrorMessage } from '../../lib/safeErrorMessage.js'
import TradeWizardStep1Upload from './TradeWizardStep1Upload.jsx'
import TradeWizardStep2Parse from './TradeWizardStep2Parse.jsx'
import TradeWizardStep3Preview from './TradeWizardStep3Preview.jsx'
import TradeWizardStep4Apply from './TradeWizardStep4Apply.jsx'
import { TradeDisclaimerModal } from './TradeDisclaimerModal.jsx'
import { formatTradeBlockReasonHuman } from './tradeMessages.js'
import { todayStorageDate } from '../../lib/datetime.js'
import {
  readTradeDisclaimerAckAt,
  shouldPromptTradeDisclaimer,
  writeTradeDisclaimerAckAt,
} from '../../lib/tradeCompliance.js'

const TRADE_STEP_KEYS = ['upload', 'parse', 'preview', 'done']
const TRADE_STEP_INDEX = Object.freeze({
  upload: 1,
  parse: 2,
  preview: 3,
  done: 4,
})
const steps = [
  ['upload', '1 · 上傳'],
  ['parse', '2 · 解析'],
  ['preview', '3 · 預覽'],
  ['done', '4 · 完成'],
]
const TRADE_PARSE_ERROR = '成交單解析失敗，請改用文字或手動填單。'
const TRADE_APPLY_ERROR = '交易寫入失敗，請稍後再試。'
const CANONICAL_TRADE_STORAGE_KEY = 'screenshot-parity-trade-rows-v1'

// Audit Phase 2C R4 (Codex R3 P1) — pre-fix the demo CTA path read
// these seed rows with hardcoded `tradeDate: '2026/04/28'` and
// `confidence: 99/96`, so clicking "進入解析確認" rendered fake
// 04/28/96% rows on a non-04/28 day. Now the dates use sentinels so
// the demo seeds are anchored to whatever `fallbackDate` is passed by
// the consumer (typically today via `toSlashDate`), and confidence
// fields are omitted so the Step 2 cells render `—` instead of a
// fabricated 96%.
export const CANONICAL_TRADE_WIZARD_ROWS = Object.freeze([
  {
    id: 'trade-demo-3017-buy',
    code: '3017',
    name: '奇鋐',
    action: 'BUY',
    qty: 1,
    price: 1905,
    source: 'broker-screenshot-demo',
  },
  {
    id: 'trade-demo-3013-sell',
    code: '3013',
    name: '晟銘電',
    action: 'SELL',
    qty: 10,
    price: 99,
    source: 'broker-screenshot-demo',
  },
])

function normalizeTradeStep(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return TRADE_STEP_KEYS.includes(normalized) ? normalized : 'upload'
}

function normalizeSeedTrade(row, fallbackDate) {
  const code = String(row?.code || '').trim()
  const qty = Number(row?.qty ?? row?.quantity ?? row?.shares)
  const price = Number(row?.price ?? row?.close ?? row?.currentPrice)
  if (!code || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0) {
    return null
  }

  // Audit Phase 2C R4 (Codex R3 P1) — `Number(row?.confidence ?? 96)`
  // minted a fabricated 96 when the seed row lacked confidence. Now
  // null when not provided so Step 2 cell renders `—` instead of a
  // fake percentage.
  const rawConfidence = Number(row?.confidence ?? row?.conf)
  return {
    id: String(row?.id || `trade-${code}`).trim(),
    code,
    name: String(row?.name || code).trim(),
    action: normalizeTradeAction(row?.action || row?.side || row?.direction),
    qty,
    price,
    date: String(row?.date || row?.tradeDate || fallbackDate).trim(),
    confidence: Number.isFinite(rawConfidence) && rawConfidence > 0 ? rawConfidence : null,
    source: String(row?.source || 'broker-screenshot').trim(),
  }
}

// Audit Phase 2C R5 (Codex R4 P1) — strip retired date / confidence
// from stored rows BEFORE normalization so stale localStorage from
// older fixture versions (e.g. `screenshot-parity-trade-rows-v1` with
// `tradeDate: '2026/04/28'` + `confidence: 99/96`) cannot reintroduce
// fabricated values via the demo CTA path. Stored rows now contribute
// only structural fields (code/name/qty/price/action); date is forced
// to `fallbackDate` and confidence is dropped.
function sanitizeStoredDemoRow(row) {
  if (!row || typeof row !== 'object') return row
  // eslint-disable-next-line no-unused-vars -- reason: explicitly drop date/tradeDate/confidence/conf from stored seed
  const { date, tradeDate, confidence, conf, ...rest } = row
  return rest
}

function readCanonicalTradeRows(fallbackDate) {
  const fallbackRows = CANONICAL_TRADE_WIZARD_ROWS.map((row) =>
    normalizeSeedTrade(row, fallbackDate)
  ).filter(Boolean)

  if (typeof window === 'undefined') return fallbackRows

  // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: localStorage JSON may be malformed; fallback keeps capture deterministic
  try {
    const stored = window.localStorage?.getItem(CANONICAL_TRADE_STORAGE_KEY)
    const parsed = stored ? JSON.parse(stored) : null
    const rows = Array.isArray(parsed)
      ? parsed
          .map((row) => normalizeSeedTrade(sanitizeStoredDemoRow(row), fallbackDate))
          .filter(Boolean)
      : []
    return rows.length ? rows : fallbackRows
  } catch {
    return fallbackRows
  }
}

function readCaptureTradeStep() {
  if (!isTradeSeedCaptureEnabled()) return 'upload'
  if (typeof window === 'undefined') return 'upload'
  const params = new URLSearchParams(window.location.search)
  const screenshotState =
    window.__screenshotParityState && typeof window.__screenshotParityState === 'object'
      ? window.__screenshotParityState.captureState
      : null
  const designState =
    window.__designState && typeof window.__designState === 'object' ? window.__designState : null
  const injectedState =
    screenshotState && typeof screenshotState === 'object' ? screenshotState : designState || {}

  return normalizeTradeStep(params.get('tradeStep') || injectedState.tradeStep)
}

function isTradeSeedCaptureEnabled() {
  if (typeof window !== 'undefined' && window.__TRADE_WIZARD_SEED_ENV__ === 'production') {
    return false
  }

  const env = import.meta.env || {}
  return Boolean(env.DEV || env.MODE === 'test' || env.VITEST)
}

function isTextTradeFile(file) {
  const type = String(file?.type || '').toLowerCase()
  const name = String(file?.name || '').toLowerCase()
  return (
    type === 'text/csv' || type === 'text/plain' || name.endsWith('.csv') || name.endsWith('.txt')
  )
}

function buildInitialState(toSlashDate) {
  const fallbackDate = toSlashDate()
  const stepKey = readCaptureTradeStep()
  const step = TRADE_STEP_INDEX[stepKey] || 1
  const seededTrades = step > 1 ? readCanonicalTradeRows(fallbackDate) : []
  const tradeDate = seededTrades[0]?.date || fallbackDate

  return {
    step,
    trades: seededTrades,
    tradeDate,
    applyResult:
      step === 4
        ? {
            entries: seededTrades.map((trade) => ({
              ...trade,
              tradeDate,
            })),
            appliedAt: new Date().toISOString(),
          }
        : null,
  }
}

/**
 * @typedef {(...args: any[]) => any} AnyFn
 * @param {{
 *   portfolioId?: string,
 *   holdings?: any[],
 *   tradeLog?: any[],
 *   setHoldings?: AnyFn,
 *   setTradeLog?: AnyFn,
 *   marketQuotes?: any,
 *   toSlashDate?: AnyFn,
 *   flashSaved?: AnyFn,
 *   disclaimerAckedAt?: string,
 * }} props
 */
export default function TradeWizard({
  portfolioId = 'me',
  holdings = [],
  tradeLog = [],
  setHoldings = () => {},
  setTradeLog = () => {},
  marketQuotes = null,
  toSlashDate = () => todayStorageDate(),
  flashSaved = () => {},
  disclaimerAckedAt = '',
}) {
  const [initialState] = useState(() => buildInitialState(toSlashDate))
  const [step, setStep] = useState(initialState.step)
  const [trades, setTrades] = useState(initialState.trades)
  const [tradeDate, setTradeDate] = useState(initialState.tradeDate)
  const [parsing, setParsing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [parseNotice, setParseNotice] = useState('')
  const [applyResult, setApplyResult] = useState(initialState.applyResult)
  const [selectedErrorRowIds, setSelectedErrorRowIds] = useState([])
  const [localDisclaimerAckedAt, setLocalDisclaimerAckedAt] = useState(
    () => disclaimerAckedAt || readTradeDisclaimerAckAt()
  )
  const [disclaimerModalOpen, setDisclaimerModalOpen] = useState(false)
  const [disclaimerChecked, setDisclaimerChecked] = useState(false)
  const applyingRef = useRef(false)
  // B-NEW-001 (full-sweep 2026-05-25): Step 2 free-text note. Lives
  // here so the value survives back/next navigation between steps
  // and is forwarded to `persistTradeApply` at apply time.
  const [tradeNote, setTradeNote] = useState('')

  useEffect(() => {
    const nextAckedAt = String(disclaimerAckedAt || '').trim()
    if (nextAckedAt) setLocalDisclaimerAckedAt(nextAckedAt)
  }, [disclaimerAckedAt])

  const preview = useMemo(
    () => previewTradeApply({ holdings, trades, marketQuotes }),
    [holdings, marketQuotes, trades]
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
  const applyBlockReason = Array.isArray(preview?.blockReasons)
    ? preview.blockReasons.join('；')
    : ''
  const actionBlockReason = hasUnconfirmedActions
    ? formatTradeBlockReasonHuman(unconfirmedActionCount)
    : applyBlockReason

  const acceptParsed = (parsed) => {
    const nextTrades = Array.isArray(parsed?.trades) ? parsed.trades : []
    const rowWarningText = (Array.isArray(parsed?.rowWarnings) ? parsed.rowWarnings : [])
      .flatMap((warning) => warning?.issues || [])
      .filter(Boolean)
      .join('；')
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
    setTradeDate(parsed.tradeDate || nextTrades[0]?.date || toSlashDate())
    setTrades(nextTrades)
    setParseNotice(nextParseNotice)
    setSelectedErrorRowIds([])
    setError('')
    setStep(2)
  }

  const handleParseText = (text) => {
    setError('')
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: CSV/table paste validation should surface inline instead of silently returning 0 rows
    try {
      acceptParsed(parseTradesFromText(text, { fallbackDate: toSlashDate() }))
    } catch (err) {
      setError(publicErrorMessage(err, TRADE_PARSE_ERROR))
    }
  }

  const handleParseFile = async (file) => {
    if (!file) return
    setParsing(true)
    setError('')
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: user-facing inline error pattern; ErrorBoundary would over-disrupt for file-parse failure
    try {
      const options = { fallbackDate: toSlashDate() }
      acceptParsed(
        await (isTextTradeFile(file)
          ? parseTradeCsvFile(file, options)
          : parseTradeScreenshot(file, options))
      )
    } catch (err) {
      setError(publicErrorMessage(err, TRADE_PARSE_ERROR))
    } finally {
      setParsing(false)
    }
  }

  const handleManualTrade = (manual) => {
    acceptParsed(buildManualTrade({ ...manual, tradeDate: manual?.date || toSlashDate() }))
  }

  const handleDemoTrade = () => {
    const fallbackDate = toSlashDate()
    const seededTrades = readCanonicalTradeRows(fallbackDate)
    acceptParsed({
      tradeDate: seededTrades[0]?.date || fallbackDate,
      trades: seededTrades,
    })
  }

  const updateTrade = (index, patch) => {
    setTrades((current) =>
      current.map((trade, tradeIndex) => (tradeIndex === index ? { ...trade, ...patch } : trade))
    )
  }

  const goToPreview = () => {
    if (hasUnconfirmedActions) {
      setError(`${formatTradeBlockReasonHuman(unconfirmedActionCount)}。`)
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
      applyingRef.current ||
      applying ||
      hasUnconfirmedActions ||
      applyBlockReason ||
      !preview?.trades?.length
    )
      return
    openDisclaimerModal()
  }

  const applyTrades = async ({ ackedAt = '' } = {}) => {
    if (applyingRef.current) return
    applyingRef.current = true
    let startedApplying = false

    // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: user-facing inline error pattern (apply trade); ErrorBoundary too disruptive
    try {
      if (hasUnconfirmedActions) {
        setError(`${formatTradeBlockReasonHuman(unconfirmedActionCount)}。`)
        return
      }
      if (applyBlockReason) {
        setError(applyBlockReason)
        return
      }
      const nextDisclaimerAckedAt = String(ackedAt || effectiveDisclaimerAckedAt || '').trim()
      if (shouldPromptTradeDisclaimer(nextDisclaimerAckedAt)) {
        openDisclaimerModal()
        return
      }

      startedApplying = true
      setApplying(true)
      setError('')
      const appliedAt = new Date()
      const result = await persistTradeApply({
        portfolioId,
        holdings,
        tradeLog,
        setHoldings,
        setTradeLog,
        trades,
        tradeDate,
        marketQuotes,
        now: appliedAt,
        disclaimerAckedAt: nextDisclaimerAckedAt,
        // B-NEW-001: forward Step 2 note (may be empty); persistTradeApply
        // skips memo wiring if normalized note is empty.
        tradeNote,
      })
      setApplyResult({ ...result, appliedAt: result.appliedAt || appliedAt.toISOString() })
      setStep(4)
      // Z-#109: the toast is the first thing the user reads. When the audit POST failed it must not
      // say a flat 已寫入 — the split outcome is spelled out on Step 4, and the toast has to point
      // there rather than contradict it.
      flashSaved?.(
        result.auditSaved === false
          ? `已寫入 ${result.entries.length} 筆成交（稽核紀錄未寫入，見下方說明）`
          : `已寫入 ${result.entries.length} 筆成交`,
        3000
      )
    } catch (err) {
      setError(publicErrorMessage(err, TRADE_APPLY_ERROR))
    } finally {
      applyingRef.current = false
      if (startedApplying) setApplying(false)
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
    setApplyResult(null)
    setSelectedErrorRowIds([])
    // B-NEW-001 R2 (Codex R1 finding 1 · 2026-05-25): clear `tradeNote`
    // on reset, otherwise the previous batch's note silently attaches
    // to the next "再上傳一筆" trade because state survives across the
    // reset() path. Real data-contamination class.
    setTradeNote('')
  }

  return (
    <div data-testid="trade-wizard" className="trade-wizard-canonical">
      <div className="trade-step-indicator" aria-label="成交流程">
        {steps.map(([key, label], index) => {
          const stepNumber = index + 1
          const active = step === stepNumber
          const done = step > stepNumber

          return (
            <div key={key} className="trade-step-item">
              <button
                type="button"
                className={['trade-step-chip', active ? 'is-active' : '', done ? 'is-done' : '']
                  .filter(Boolean)
                  .join(' ')}
                disabled={!done && !active}
                onClick={() => {
                  if (done || active) setStep(stepNumber)
                }}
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

      <div className="trade-stage" data-trade-step={TRADE_STEP_KEYS[step - 1] || 'upload'}>
        {step === 1 ? (
          <TradeWizardStep1Upload
            parsing={parsing}
            onParseText={handleParseText}
            onParseFile={handleParseFile}
            onManualTrade={handleManualTrade}
            onDemoNext={handleDemoTrade}
            defaultTradeDate={toSlashDate()}
          />
        ) : null}
        {step === 2 ? (
          <TradeWizardStep2Parse
            trades={trades}
            onChangeTrade={updateTrade}
            onBack={() => setStep(1)}
            onNext={goToPreview}
            hasUnconfirmedActions={hasUnconfirmedActions}
            notice={parseNotice}
            tradeNote={tradeNote}
            onChangeTradeNote={setTradeNote}
          />
        ) : null}
        {step === 3 ? (
          <TradeWizardStep3Preview
            preview={preview}
            onBack={() => {
              setSelectedErrorRowIds([])
              setStep(2)
            }}
            onApply={applyTrades}
            onRequestDisclaimer={requestDisclaimerBeforeApply}
            rowErrors={preview?.errors}
            selectedErrorRowIds={selectedErrorRowIds}
            onToggleErrorRow={toggleErrorRowSelection}
            onConfirmFiltered={confirmFilteredBatch}
            applying={applying}
            blockReason={actionBlockReason}
            disclaimerAcked={disclaimerAcked}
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
