import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { API_ENDPOINTS } from './apiEndpoints.js'
import { applyTradeEntryToHoldings } from './holdings.js'
import { toNullableNumber } from './numericUtils.js'
import { pfKey } from './portfolioUtils.js'
import {
  buildTradeLogEntries,
  normalizeTradeAction,
  normalizeTradeDate,
  normalizeTradeNumber,
  normalizeTradeNumericText,
  sortTradeDraftsChronologically,
} from './tradeParseUtils.js'
import { todayStorageDate } from './datetime.js'

// What the reader and the row check note about a row on its way in. None of it is part of the trade.
const CHECK_NOTES = [
  'checkedProblems',
  'dateAssumed',
  'otherCodes',
  'qtyUnitAssumed',
  'statedAmount',
]

function withoutCheckNotes(trade) {
  return Object.fromEntries(Object.entries(trade).filter(([key]) => !CHECK_NOTES.includes(key)))
}

function normalizeTrades(trades = []) {
  // Audit Phase 3A R2 (Codex R1 P1 incomplete) — pre-R2 the filter
  // used `Number(trade.qty) || 0 > 0`, accepting boolean `true` as
  // `1 > 0` = valid trade. Strict coercion now drops boolean / null /
  // 'N/A' / empty qty + price BEFORE accept; real 0 stays rejected
  // because trades must have positive qty + price to apply.
  const normalized = (Array.isArray(trades) ? trades : []).reduce((acc, trade, inputIndex) => {
    if (!String(trade?.code || '').trim()) return acc
    const rawQtyUnit = normalizeTradeNumericText(trade?.qtyUnit).trim().toLowerCase()
    const qtyMultiplier = /^(?:張|lots?)$/.test(rawQtyUnit) ? 1000 : 1
    const signedQty = normalizeTradeNumber(trade?.qty) * qtyMultiplier
    const qty = Math.abs(signedQty)
    const price = normalizeTradeNumber(trade?.price)
    const action = signedQty < 0 ? '賣出' : normalizeTradeAction(trade?.action)
    if (qty == null || qty <= 0 || price == null || price <= 0 || !action) return acc
    const sourceIndex =
      Number.isInteger(trade?.sourceIndex) && trade.sourceIndex >= 0
        ? trade.sourceIndex
        : inputIndex
    const sourceRowId = String(trade?.sourceRowId || '').trim() || `source-row-${sourceIndex + 1}`
    acc.push({
      ...withoutCheckNotes(trade),
      sourceRowId,
      sourceIndex,
      code: String(trade.code || '').trim(),
      name: String(trade.name || trade.code || '').trim(),
      action,
      qty,
      qtyUnit: 'shares',
      price,
      date: normalizeTradeDate(trade?.date, todayStorageDate()),
    })
    return acc
  }, [])
  return sortTradeDraftsChronologically(normalized)
}

function createTradeDisclaimerRequiredError() {
  return Object.assign(new Error('trade disclaimer acknowledgement is required'), {
    status: 428,
    code: 'trade_disclaimer_required',
    publicMessage: '套用前需先簽署使用聲明。',
  })
}

function normalizeDisclaimerAckedAt(value) {
  const raw = String(value || '').trim()
  if (!raw) throw createTradeDisclaimerRequiredError()
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) throw createTradeDisclaimerRequiredError()
  return parsed.toISOString()
}

function normalizeAppliedAt(now) {
  const parsed = now instanceof Date ? now : new Date(now || Date.now())
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString()
  return parsed.toISOString()
}

function buildSellOvershootWarning({ trade, index, availableQty, requestedQty }) {
  const code = String(trade?.code || '').trim()
  const name = String(trade?.name || code).trim()
  const label = name && name !== code ? `${code} ${name}` : code
  return {
    type: 'sell-overshoot',
    index,
    sourceIndex: Number.isInteger(trade?.sourceIndex) ? trade.sourceIndex : index,
    sourceRowId: String(trade?.sourceRowId || '').trim() || `source-row-${index + 1}`,
    code,
    name,
    requestedQty,
    availableQty,
    message: `${label} 賣出 ${requestedQty.toLocaleString()} 股，但目前持有 ${availableQty.toLocaleString()} 股。`,
  }
}

function buildTradeApplyRowError(warning) {
  return {
    ...warning,
    errorCode: warning?.type === 'sell-overshoot' ? 'sell_overshoot' : 'trade_row_invalid',
    selectable: true,
  }
}

function detectTradeApplyWarnings({ holdings = [], trades = [] } = {}) {
  const qtyByCode = new Map(
    (Array.isArray(holdings) ? holdings : []).map((holding) => [
      String(holding?.code || '').trim(),
      toNullableNumber(holding?.qty) ?? 0,
    ])
  )
  const warnings = []

  trades.forEach((trade, index) => {
    const code = String(trade?.code || '').trim()
    if (!code) return
    const currentQty = qtyByCode.get(code) ?? 0
    const qty = toNullableNumber(trade?.qty) ?? 0

    if (trade.action === '買進') {
      qtyByCode.set(code, currentQty + qty)
      return
    }

    if (trade.action === '賣出') {
      if (qty > currentQty) {
        warnings.push(
          buildSellOvershootWarning({
            trade,
            index,
            availableQty: currentQty,
            requestedQty: qty,
          })
        )
        return
      }
      qtyByCode.set(code, currentQty - qty)
    }
  })

  return warnings
}

function createTradeApplyBlockedError(blockReasons = [], errors = []) {
  const rowErrors = Array.isArray(errors) ? errors : []
  return Object.assign(new Error(blockReasons[0] || 'trade apply blocked'), {
    status: 422,
    code: 'trade_apply_blocked',
    publicMessage: blockReasons.join('；') || '交易內容無法套用。',
    applied: false,
    blockReasons,
    // Keep one canonical per-row collection (`errors`) while retaining the
    // explicit alias for callers that distinguish row errors from transport
    // errors. Both point to the same immutable decision set: persist never
    // auto-applies the remaining rows.
    errors: rowErrors,
    rowErrors,
  })
}

function createTradeApplyStorageError(cause) {
  return Object.assign(new Error('trade apply localStorage persistence failed'), {
    status: 507,
    code: 'trade_local_storage_failed',
    publicMessage: '本機儲存失敗（空間不足？），未寫入部位，請清理空間後重試',
    cause,
  })
}

function restoreLocalStorageValue(storage, key, previousValue) {
  if (previousValue == null) {
    storage.removeItem(key)
    return
  }
  storage.setItem(key, previousValue)
}

function persistTradeApplyStorage({ portfolioId, holdings, tradeLog }) {
  if (typeof window === 'undefined' || !window.localStorage) return

  const storage = window.localStorage
  const holdingsKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.holdings)
  const tradeLogKey = pfKey(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX.tradeLog)
  const previousHoldings = storage.getItem(holdingsKey)
  const previousTradeLog = storage.getItem(tradeLogKey)
  const holdingsPayload = JSON.stringify(holdings)
  const tradeLogPayload = JSON.stringify(tradeLog)
  let wroteHoldings = false

  try {
    storage.setItem(holdingsKey, holdingsPayload)
    wroteHoldings = true
    storage.setItem(tradeLogKey, tradeLogPayload)
  } catch (err) {
    if (wroteHoldings) {
      try {
        restoreLocalStorageValue(storage, holdingsKey, previousHoldings)
        restoreLocalStorageValue(storage, tradeLogKey, previousTradeLog)
      } catch {
        // Keep the original storage failure as the public error source.
      }
    }
    throw createTradeApplyStorageError(err)
  }
}

/**
 * Realised profit and loss of one sale: quantity × (price − average cost held at
 * that moment). The fee and tax of the sale are not deducted, and the pages that
 * show the figure say so. An unknown average cost gives `realized: null` with a
 * note, never a figure that treats the missing cost as 0.
 *
 * @param {any[]} rows holdings right before this trade
 * @param {any} trade normalised trade
 */
function withSaleResult(rows, trade) {
  // A parsed row can carry fields of the same name; only this function may set them.
  const rest = { ...trade }
  delete rest.realized
  delete rest.realizedCost
  delete rest.realizedNote
  if (rest.action !== '賣出') return rest
  const held = rows.find((row) => String(row?.code || '').trim() === rest.code)
  const averageCost = toNullableNumber(held?.cost)
  if (averageCost == null) return { ...rest, realized: null, realizedNote: 'cost-unknown' }
  return {
    ...rest,
    realized: Math.round(rest.qty * (rest.price - averageCost) * 100) / 100,
    realizedCost: averageCost,
  }
}

function summarizeSaleResults(trades) {
  const sales = trades.filter((trade) => trade.action === '賣出')
  const known = sales.filter((trade) => trade.realized != null)
  const total = known.reduce((sum, trade) => sum + trade.realized, 0)
  return {
    realizedPnl: sales.length > 0 && known.length === 0 ? null : Math.round(total * 100) / 100,
    realizedUnknownCount: sales.length - known.length,
  }
}

export function previewTradeApply({ holdings = [], trades = [], marketQuotes = null } = {}) {
  const normalizedTrades = normalizeTrades(trades)
  const before = Array.isArray(holdings) ? holdings : []
  const warnings = detectTradeApplyWarnings({ holdings: before, trades: normalizedTrades })
  const errors = warnings.map(buildTradeApplyRowError)
  const blockReasons = warnings.map((warning) => warning.message)
  const appliedTrades = []
  const after = normalizedTrades.reduce((rows, trade) => {
    appliedTrades.push(withSaleResult(rows, trade))
    return applyTradeEntryToHoldings(rows, trade, marketQuotes)
  }, before)
  const saleSummary = summarizeSaleResults(appliedTrades)
  const beforeByCode = new Map(before.map((holding) => [String(holding.code), holding]))
  const afterByCode = new Map(after.map((holding) => [String(holding.code), holding]))
  const codes = Array.from(new Set([...beforeByCode.keys(), ...afterByCode.keys()])).sort()

  return {
    before,
    after,
    trades: appliedTrades,
    // A blocked batch sells more than is held, so no part of it has a result yet.
    realizedPnl: blockReasons.length > 0 ? null : saleSummary.realizedPnl,
    realizedUnknownCount: saleSummary.realizedUnknownCount,
    warnings,
    errors,
    blockReasons,
    changes: codes
      .map((code) => {
        const prev = beforeByCode.get(code) || null
        const next = afterByCode.get(code) || null
        // Audit Phase 3A R3 (Codex R2 P1) — corrupted holdings with
        // `qty: true` / `value: true` previously showed `beforeQty: 1`
        // / `beforeValue: 1` in trade preview via `Number(true) === 1`.
        // Strict coercion now collapses boolean / null / 'N/A' to 0
        // so preview reflects honest "missing data" not fake "1 share".
        const prevQty = toNullableNumber(prev?.qty) ?? 0
        const nextQty = toNullableNumber(next?.qty) ?? 0
        // ROOT-A: distinguish an EMPTY/absent side (qty<=0 → genuinely $0) from a HELD position whose
        // price is unresolvable (qty>0 && value missing → null → preview card shows 「市值 —」). Keying off
        // value alone conflated them, so a brand-new buy's before side and a sold-out after side (both
        // qty 0) showed 「市值 —」 instead of the correct 「市值 0」 (Codex R2 P1). A corrupt qty (`true`)
        // collapses to 0 → empty side → $0, preserving the Audit-Phase-3A intent (no fake "1 share").
        const sideValue = (row, qty) => (qty <= 0 ? 0 : toNullableNumber(row?.value))
        const prevValue = sideValue(prev, prevQty)
        const nextValue = sideValue(next, nextQty)
        const beforeValue = prevValue == null ? null : Math.round(prevValue)
        const afterValue = nextValue == null ? null : Math.round(nextValue)
        // null === null (both missing) counts as "unchanged"; a missing↔priced flip is a real change.
        if (prevQty === nextQty && beforeValue === afterValue) return null
        return {
          code,
          name: next?.name || prev?.name || code,
          beforeQty: prevQty,
          afterQty: nextQty,
          beforeValue,
          afterValue,
        }
      })
      .filter(Boolean),
  }
}

/**
 * @param {{
 *   portfolioId?: string,
 *   holdings?: any[],
 *   tradeLog?: any[],
 *   setHoldings?: (next: any[]) => void,
 *   setTradeLog?: (next: any[]) => void,
 *   trades?: any[],
 *   tradeDate?: string,
 *   marketQuotes?: any,
 *   now?: Date,
 *   disclaimerAckedAt?: string,
 * }} [options]
 */
export async function persistTradeApply({
  portfolioId = 'me',
  holdings,
  tradeLog,
  setHoldings,
  setTradeLog,
  trades = [],
  tradeDate = todayStorageDate(),
  marketQuotes = null,
  now = new Date(),
  disclaimerAckedAt = '',
  // B-NEW-001 (full-sweep 2026-05-25): optional free-text note from
  // the Step 2 textarea. When non-empty, it flows through the trade
  // log entries as the `交易備註` memo answer so subsequent reviews
  // see the note alongside the trade. Pre-B-NEW-001 the textarea was
  // disabled and any typing was silently discarded.
  tradeNote = '',
} = {}) {
  const normalizedDisclaimerAckedAt = normalizeDisclaimerAckedAt(disclaimerAckedAt)
  const appliedAt = normalizeAppliedAt(now)
  const preview = previewTradeApply({ holdings, trades, marketQuotes })
  if (preview.blockReasons.length > 0) {
    throw createTradeApplyBlockedError(preview.blockReasons, preview.errors)
  }
  const parsed = { trades: preview.trades }
  const normalizedNote = String(tradeNote || '').trim()
  const memoQuestions = normalizedNote ? ['交易備註'] : []
  const memoAnswers = normalizedNote ? [normalizedNote] : []
  const entries = buildTradeLogEntries({
    parsed,
    tradeDate,
    memoQuestions,
    memoAnswers,
    now,
  })
  const beforeTradeLog = Array.isArray(tradeLog) ? tradeLog : []
  const nextTradeLog = [...entries, ...beforeTradeLog]

  persistTradeApplyStorage({
    portfolioId,
    holdings: preview.after,
    tradeLog: nextTradeLog,
  })
  setHoldings?.(preview.after)
  setTradeLog?.(nextTradeLog)

  let auditSaved = false
  let auditResponse = null
  if (typeof fetch === 'function') {
    try {
      auditResponse = await fetch(API_ENDPOINTS.TRADE_AUDIT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portfolioId,
          action: 'trade.confirm',
          appliedAt,
          disclaimerAckedAt: normalizedDisclaimerAckedAt,
          before: {
            holdings: Array.isArray(holdings) ? holdings : [],
            tradeLogCount: beforeTradeLog.length,
          },
          after: {
            holdings: preview.after,
            tradeLogCount: nextTradeLog.length,
            appendedTradeLogEntries: entries,
            targetPriceUpdates: [],
            // B-NEW-001: surface the note in the audit payload too so
            // the trade-audit log can be reviewed for unexpected/blank
            // note discipline issues.
            memoAnswers,
          },
        }),
      })
      auditSaved = auditResponse?.ok === true
    } catch {
      // Local holdings + trade log are already durably applied. Report the
      // split outcome below so callers can retry the audit write specifically;
      // throwing here would falsely label the whole apply as failed and invite
      // a duplicate batch resubmission.
      auditSaved = false
    }
  }

  return {
    ...preview,
    entries,
    nextTradeLog,
    appliedAt,
    applied: true,
    auditSaved,
    retryable: auditResponse ? auditResponse.status >= 500 : true,
  }
}
