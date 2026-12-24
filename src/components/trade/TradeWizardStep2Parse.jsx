import { useIsMobile } from '../../hooks/useIsMobile.js'
import { formatTradeBlockReasonHuman } from './tradeMessages.js'
import { parseManualTradeNumericInputs } from '../../lib/tradeParseUtils.js'
import { LOT_ISSUES } from '../../lib/tradeParser.js'
import { isApplicableTradeRow, isTradeRowSettled, needsTick } from '../../lib/tradeRowCheck.js'

const DASH = '—'

function displayDate(value) {
  // Audit Phase 2C R3 (Codex R2 P1) — pre-fix returned hardcoded
  // `04/28` for missing dates, fabricating a specific date users
  // never traded on. Now returns `—` so callers can render a
  // sentinel that signals "no real date" instead of a fake one.
  const raw = String(value || '').trim()
  if (!raw) return DASH
  const parts = raw.replace(/-/g, '/').split('/')
  return parts.length >= 2
    ? `${parts.at(-2)?.padStart(2, '0')}/${parts.at(-1)?.padStart(2, '0')}`
    : raw
}

function toDateInputValue(value) {
  const raw = String(value || '').trim()
  const match = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/)
  if (!match) return ''
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
}

function displayAction(value) {
  const raw = String(value || '')
  if (raw.includes('賣')) return 'SELL'
  if (raw.includes('買')) return 'BUY'
  return ''
}

function isBlank(value) {
  return value == null || String(value).trim() === ''
}

// A figure the reader could not make out arrives blank, never as 0. Say which one is missing, and
// that the row is not applied until it is filled in.
function readNumericWarning(trade) {
  const missing = [
    isBlank(trade?.code) ? '代號' : '',
    isBlank(trade?.qty) ? '股數' : '',
    isBlank(trade?.price) ? '成交價' : '',
  ].filter(Boolean)
  if (missing.length > 0) return `讀不出${missing.join('和')}，請補上。沒補的話這筆不會套用。`
  const numeric = parseManualTradeNumericInputs({ qty: trade?.qty, price: trade?.price })
  return numeric.valid ? '' : numeric.error
}

function readConfidenceValue(trade) {
  const raw = trade?.confidence ?? trade?.conf
  if (raw == null || raw === '') return null
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}

// Audit Phase 2C R3 (Codex R2 P1) — derive the kicker date + confidence
// from real parsed trades instead of hardcoded `04/28` / `96%`. When
// trades are present and share a date, show that date; otherwise omit.
// Confidence averages across trades that report it; otherwise hide.
function buildParseKicker(trades) {
  const trimmed = (Array.isArray(trades) ? trades : []).filter(Boolean)
  if (trimmed.length === 0) return '解析結果'
  const dates = trimmed
    .map((trade) => displayDate(trade?.date))
    .filter((date) => date && date !== DASH)
  const uniqueDates = Array.from(new Set(dates))
  const dateText = uniqueDates.length === 1 ? uniqueDates[0] : ''
  const confidences = trimmed.map(readConfidenceValue).filter((value) => value != null)
  const confidenceAvg =
    confidences.length > 0
      ? Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length)
      : null
  const parts = ['解析結果']
  if (dateText) parts.push(dateText)
  if (confidenceAvg != null) parts.push(`信心 ${confidenceAvg}%`)
  return parts.join(' · ')
}

export default function TradeWizardStep2Parse({
  trades = [],
  onChangeTrade,
  onNext,
  onBack,
  hasUnconfirmedActions = false,
  notice = '',
  rowWarnings = [],
  // One entry per trade: what the shared check found, and the trade read back as a sentence.
  rowProblems = [],
  readbacks = [],
  onCheckTrade = null,
  // The one question about the rows without a date of their own, and the date they share.
  assumedDate = null,
  isAssumedDateChecked = false,
  onChangeAssumedDate = null,
  onCheckAssumedDate = null,
  checkBlockReason = '',
  sameDayOrderNote = '',
  lateBackfillNote = '',
  resolveCodeName = null,
  // B-NEW-001 (full-sweep 2026-05-25): note state lifted to
  // `TradeWizard.jsx` so it survives Back/Next + flows into
  // `persistTradeApply` as `tradeNote`. Both props optional: if the
  // host doesn't supply `onChangeTradeNote`, the textarea stays
  // read-only and shows the legacy "持久化規劃中" placeholder.
  tradeNote = '',
  onChangeTradeNote = null,
}) {
  const isMobile = useIsMobile()
  const hasApplicableTrades = trades.some(isApplicableTradeRow)
  const invalidTradeBlockReason = !hasApplicableTrades
    ? '沒有可套用的有效成交，請修正代號、股數或價格。'
    : ''
  const unconfirmedActionCount = trades.filter((trade) => trade?.needsActionConfirmation).length
  const nextBlockReason = hasUnconfirmedActions
    ? formatTradeBlockReasonHuman(unconfirmedActionCount)
    : invalidTradeBlockReason || checkBlockReason
  const isNoteEnabled = typeof onChangeTradeNote === 'function'
  const mobileTouchStyle = isMobile ? { minHeight: 44 } : undefined

  return (
    <div data-testid="trade-parse-results" className="trade-parse-step">
      <div className="caps trade-parse-kicker">{buildParseKicker(trades)}</div>
      {notice ? (
        <div data-testid="trade-parse-notice" className="trade-action-warning">
          {notice}
        </div>
      ) : null}
      {sameDayOrderNote ? (
        <div data-testid="trade-same-day-order-note" className="trade-action-warning">
          {sameDayOrderNote}
        </div>
      ) : null}
      {lateBackfillNote ? (
        <div data-testid="trade-late-backfill-note" className="trade-action-warning">
          {lateBackfillNote}
        </div>
      ) : null}
      {assumedDate ? (
        <div data-testid="trade-batch-date" className="trade-batch-date">
          <ul className="trade-row-problems">
            {assumedDate.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
          <label className="trade-parse-date trade-batch-date-field">
            <span>這幾筆的成交日</span>
            <input
              data-testid="trade-batch-date-input"
              type="date"
              value={toDateInputValue(assumedDate.date)}
              onChange={(event) => onChangeAssumedDate?.(event.target.value.replace(/-/g, '/'))}
            />
          </label>
          <label className="trade-row-check">
            <input
              type="checkbox"
              data-testid="trade-batch-date-check"
              checked={isAssumedDateChecked}
              onChange={(event) => onCheckAssumedDate?.(event.target.checked)}
            />
            <span>成交日我核對過</span>
          </label>
        </div>
      ) : null}
      <div className="trade-parse-table" role="table" aria-label="解析後成交">
        {trades.map((trade, index) => {
          const action = displayAction(trade.action)
          const numericWarning = readNumericWarning(trade)
          // What does not fit about this row. A missing figure already has its warning below, and such
          // a row is not applied.
          const problems = numericWarning ? [] : (rowProblems[index] ?? [])
          // Lots turned into shares because the table said so: worth saying, nothing to confirm.
          const lotNotes = rowWarnings
            .filter((warning) => warning?.sourceRowId === trade.sourceRowId)
            .flatMap((warning) =>
              (warning.issues ?? []).filter((issue) => LOT_ISSUES.includes(issue))
            )
          const notes = numericWarning ? [] : [...lotNotes, ...problems]
          return (
            <div
              // Not the code: it can be edited here, and a new key would take the focus away.
              key={trade.sourceRowId || index}
              data-testid="trade-wizard-trade-row"
              className="trade-parse-row"
              role="row"
            >
              <div className="trade-parse-date" role="cell">
                <input
                  data-testid="trade-row-date-input"
                  aria-label={`第 ${index + 1} 筆成交日期`}
                  type="date"
                  value={toDateInputValue(trade.date)}
                  onChange={(event) =>
                    onChangeTrade(index, {
                      // The native date input yields 'YYYY-MM-DD'; store the
                      // app's canonical 'YYYY/MM/DD' so edited dates match parsed
                      // ones everywhere (Qwen Batch A #2). Empty → '' → fallback.
                      date: event.target.value ? event.target.value.replace(/-/g, '/') : '',
                      dateAssumed: false,
                    })
                  }
                />
              </div>
              <div
                className={[
                  'trade-parse-action',
                  action === 'BUY' ? 'is-buy' : '',
                  action === 'SELL' ? 'is-sell' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                role="cell"
              >
                <select
                  aria-label={`第 ${index + 1} 筆方向`}
                  value={trade.action}
                  style={mobileTouchStyle}
                  onChange={(event) => {
                    const nextAction = event.target.value
                    onChangeTrade(index, {
                      action: nextAction,
                      confidence: nextAction ? 'medium' : 'low',
                      needsActionConfirmation: !nextAction,
                    })
                  }}
                >
                  <option value="">選擇</option>
                  <option value="買進">BUY</option>
                  <option value="賣出">SELL</option>
                </select>
              </div>
              <div className="trade-parse-name-cell" role="cell">
                <input
                  data-testid="trade-row-code-input"
                  aria-label={`第 ${index + 1} 筆代號`}
                  className="num trade-parse-code"
                  value={trade.code ?? ''}
                  onChange={(event) => {
                    const code = event.target.value.trim().toUpperCase()
                    const prevCode = String(trade.code || '')
                      .trim()
                      .toUpperCase()
                    if (code !== prevCode) {
                      const resolvedName = resolveCodeName?.(code) || ''
                      onChangeTrade(index, { code, name: resolvedName || code })
                    } else {
                      onChangeTrade(index, { code })
                    }
                  }}
                />
                <div className="trade-parse-name">{trade.name}</div>
              </div>
              <div className="num trade-parse-qty trade-parse-number" role="cell">
                <label>
                  <input
                    data-testid="trade-row-qty-input"
                    aria-label={`第 ${index + 1} 筆股數`}
                    type="text"
                    inputMode="numeric"
                    value={trade.qty == null ? '' : String(trade.qty)}
                    style={mobileTouchStyle}
                    onChange={(event) =>
                      // The field says 股, so a figure typed here has its unit.
                      onChangeTrade(index, { qty: event.target.value, qtyUnitAssumed: false })
                    }
                  />
                  <span>股</span>
                </label>
              </div>
              <div className="num trade-parse-price trade-parse-number" role="cell">
                <label>
                  <span>$</span>
                  <input
                    data-testid="trade-row-price-input"
                    aria-label={`第 ${index + 1} 筆成交價`}
                    type="text"
                    inputMode="decimal"
                    value={trade.price == null ? '' : String(trade.price)}
                    style={mobileTouchStyle}
                    onChange={(event) => onChangeTrade(index, { price: event.target.value })}
                  />
                </label>
              </div>
              <div className="num trade-parse-confidence" role="cell">
                {(() => {
                  // Audit Phase 2C R3 (Codex R2 P1) — show DASH instead
                  // of hardcoded `96` when no real confidence exists.
                  const conf = readConfidenceValue(trade)
                  return conf != null ? `${conf}%` : DASH
                })()}
              </div>
              {trade.needsActionConfirmation ? (
                <div data-testid="trade-action-warning" className="trade-action-warning">
                  未指定動作，請確認這筆是買進或賣出。
                </div>
              ) : null}
              {readbacks[index] ? (
                <p data-testid="trade-row-readback" className="trade-parse-readback" role="cell">
                  {readbacks[index]}
                </p>
              ) : null}
              {notes.length > 0 ? (
                <div data-testid="trade-row-read-warning" className="trade-action-warning">
                  <ul className="trade-row-problems">
                    {notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                  {problems.some(needsTick) ? (
                    <label className="trade-row-check">
                      <input
                        type="checkbox"
                        data-testid="trade-row-check"
                        aria-label={`第 ${index + 1} 筆，我核對過這筆`}
                        checked={isTradeRowSettled(trade, problems)}
                        onChange={(event) => onCheckTrade?.(index, event.target.checked)}
                      />
                      <span>我核對過這筆</span>
                    </label>
                  ) : null}
                </div>
              ) : null}
              {numericWarning ? (
                <div data-testid="trade-row-warning" className="trade-action-warning">
                  {numericWarning}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>

      <div className="trade-note-panel">
        <div className="caps">備註 · 可選</div>
        {/* B-NEW-001 (full-sweep 2026-05-25): the textarea is now a
         * real controlled input when `onChangeTradeNote` is supplied.
         * The note flows into the trade log entry as a memo answer
         * (`交易備註`) and into the audit payload. When the host omits
         * the handler the legacy disabled affordance is preserved
         * (used by isolated tests / canonical screenshot capture). */}
        <textarea
          data-testid="trade-note-textarea"
          value={isNoteEnabled ? tradeNote : ''}
          onChange={isNoteEnabled ? (event) => onChangeTradeNote(event.target.value) : undefined}
          placeholder={
            isNoteEnabled
              ? '這次進場 / 出場理由 · 為下次復盤留線索'
              : '這次進場 / 出場理由 · 為下次復盤留線索（備註持久化規劃中）'
          }
          aria-label="交易備註"
          disabled={!isNoteEnabled}
        />
      </div>

      {checkBlockReason ? (
        <p data-testid="trade-check-block-reason" className="trade-check-block-reason">
          {/* safe-error-render: curated local Chinese copy, not an Error.message */}
          {checkBlockReason}。
        </p>
      ) : null}

      <div className="trade-action-row trade-action-row-between">
        <button type="button" className="btn ghost" onClick={onBack}>
          ← 退回上傳
        </button>
        <button
          data-testid="trade-wizard-to-preview"
          type="button"
          className="btn primary"
          aria-label="跳過備忘，先看預覽"
          onClick={onNext}
          disabled={
            !trades.length ||
            hasUnconfirmedActions ||
            !hasApplicableTrades ||
            Boolean(checkBlockReason)
          }
          title={nextBlockReason}
        >
          看部位變動 →
        </button>
      </div>
    </div>
  )
}
