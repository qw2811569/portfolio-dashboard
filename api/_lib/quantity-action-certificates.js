// @ts-check
/**
 * Quantity-action certificates (PR-HPI-2, docs/decisions/2026-09-09-holdings-price-index.md
 * §1 精度／來源 v20, §2.4 v20, §6).
 *
 * For one `(market, code, instrumentType)` and one economic window `[periodStart, periodEnd]`:
 *
 * 1. OFFICIAL quantity assertions (decimal strings) → per-family EVENTS with an exact
 *    rational factor: token grammar → family domain → BigInt rational, gcd-reduced
 *    (§1 精度 v20 two-stage gate). `stockDividend` `(1000+A)/1000`, `capitalReduction`
 *    `y/1000`, `parValueChange` `oldPar/newPar`, `split | reverseSplit` = the announced
 *    `afterUnits/beforeUnits` ratio. Prices NEVER become a factor.
 * 2. FinMind assertions only cross-check EVENT + EFFECTIVE DATE (and before/after PRICE
 *    where the dataset carries one); the par-denominated stock-dividend amount is a
 *    diagnostic, never a status input.
 * 3. Coverage: every applicable `(family, endpoint)` of the applicability matrix must have
 *    a replayable coverage bundle (an official summary/result response or a FinMind row
 *    set for the window, echoed range verified, or `TWTC9U`-style current-only marked as
 *    NOT coverage). All present + every official event matched by FinMind → `complete`;
 *    anything else → `incomplete`. Never a judgement of who is right.
 * 4. Two aggregate manifests (official / finmind) are published as immutable versions
 *    through the manifests store; the certificate pins their `v{N}` keys and hashes.
 *
 * This module is pure over ASSERTIONS and RAW TEXT; `buildQuantityActionCertificate`
 * is the orchestration seam with every fetcher and the store injected.
 */
import { hashRecord, isCalendarDate, jcsStringify, sha256Hex } from './jcs.js'
import { canonicalQuantityToken } from './quantity-token-grammar.js'
import { toNullableNumber } from '../../src/lib/numericUtils.js'
import {
  QUANTITY_ACTION_FAMILIES,
  buildRawObject,
  getRawObjectKey,
  isRawKey,
  parseManifestVersionKey,
  publishManifest,
  putRawObject,
  readManifestHead,
  sortCoverages,
} from './corporate-action-manifests-store.js'
import {
  extractTpexQuantityAssertions,
  fetchTpexBulletin,
  parseTpexBulletin,
  parseTpexDate,
} from './adapters/tpex-corporate-actions.js'
import {
  extractTwseEtfSplitAssertions,
  fetchTwseEtfSplitTable,
  parseTwseEtfSplitTable,
} from './adapters/twse-etf-split.js'
import {
  OFFICIAL_EVENT_ENDPOINTS,
  buildOfficialEventUrl,
} from '../../scripts/lib/podcast-official-events.mjs'
import { hasDuplicateFields, parseRwdDate } from '../../scripts/lib/official-corporate-actions.mjs'
import { isFinMindMaintenanceError } from './finmind-maintenance.js'

export { QUANTITY_ACTION_FAMILIES }
export const CORPORATE_ACTION_UNCERTIFIED = 'corporate_action_uncertified'
export const QUANTITY_ACTION_DOMAIN = 'quantity-actions'

// ---------------------------------------------------------------------------------------
// §1 精度 v20 · two-stage gate: raw token grammar → family domain → exact rational
// ---------------------------------------------------------------------------------------

/** stage 1: `^\+?(0|[1-9][0-9]{0,2}(,[0-9]{3})*|[1-9][0-9]*)(\.[0-9]+)?$` → canonical `^[0-9]+(\.[0-9]+)?$` */
export function parseQuantityToken(raw) {
  if (typeof raw !== 'string')
    return { ok: false, why: `token must be a string, got ${typeof raw}` }
  const canonical = canonicalQuantityToken(raw)
  if (canonical === null)
    return { ok: false, why: `token ${JSON.stringify(raw)} fails the finite-decimal grammar` }
  return { ok: true, canonical }
}

/** a canonical finite decimal string → exact rational `{ numerator, denominator }` (BigInt, reduced) */
export function decimalToRational(canonical) {
  const [whole, fraction = ''] = String(canonical).split('.')
  const scale = 10n ** BigInt(fraction.length)
  return reduce(BigInt(whole) * scale + BigInt(fraction || '0'), scale)
}

function gcd(a, b) {
  let x = a < 0n ? -a : a
  let y = b < 0n ? -b : b
  while (y !== 0n) [x, y] = [y, x % y]
  return x
}

export function reduce(numerator, denominator) {
  if (denominator === 0n) throw new Error('[quantity-action] zero denominator')
  const g = gcd(numerator, denominator) || 1n
  return { numerator: numerator / g, denominator: denominator / g }
}

function multiply(a, b) {
  return reduce(a.numerator * b.numerator, a.denominator * b.denominator)
}

function divide(a, b) {
  return reduce(a.numerator * b.denominator, a.denominator * b.numerator)
}

const THOUSAND = { numerator: 1000n, denominator: 1n }
const ONE = Object.freeze({ numerator: 1n, denominator: 1n })

/**
 * Build the family factor from an official assertion (stage 2 domain checks).
 * @returns {{ ok: true, factor: { numerator: bigint, denominator: bigint } } | { ok: false, why: string }}
 */
export function factorFromAssertion(assertion) {
  const need = (value, label) => {
    const token = parseQuantityToken(value == null ? '' : String(value))
    if (!token.ok) return { ok: false, why: `${label}: ${token.why}` }
    return { ok: true, rational: decimalToRational(token.canonical) }
  }
  switch (assertion.family) {
    case 'stockDividend': {
      const a = need(assertion.stockDividendPerThousand, 'A (每千股無償配股)')
      if (!a.ok) return a
      // A ≥ 0 (A = 0 is a legal 1/1); the grammar already excludes negatives
      const factor = divide(
        {
          numerator: THOUSAND.numerator * a.rational.denominator + a.rational.numerator,
          denominator: a.rational.denominator,
        },
        THOUSAND
      )
      return { ok: true, factor }
    }
    case 'capitalReduction': {
      const y = need(assertion.newSharesPerThousand, 'y (每壹仟股換發新股票)')
      if (!y.ok) return y
      if (y.rational.numerator === 0n)
        return { ok: false, why: 'y (每壹仟股換發新股票) must be > 0' }
      return { ok: true, factor: divide(y.rational, THOUSAND) }
    }
    case 'parValueChange': {
      const oldPar = need(assertion.oldPar, 'oldPar')
      if (!oldPar.ok) return oldPar
      const newPar = need(assertion.newPar, 'newPar')
      if (!newPar.ok) return newPar
      if (oldPar.rational.numerator === 0n || newPar.rational.numerator === 0n)
        return { ok: false, why: 'oldPar / newPar must be > 0' }
      const factor = divide(oldPar.rational, newPar.rational)
      if (assertion.exchangeRatio != null) {
        // the announced 換股率 must agree with oldPar/newPar exactly (a source contradiction is invalid)
        const announced = need(assertion.exchangeRatio, 'exchangeRatio')
        if (!announced.ok) return announced
        if (
          announced.rational.numerator !== factor.numerator ||
          announced.rational.denominator !== factor.denominator
        ) {
          return {
            ok: false,
            why: `exchangeRatio ${assertion.exchangeRatio} ≠ oldPar/newPar ${factor.numerator}/${factor.denominator}`,
          }
        }
      }
      return { ok: true, factor }
    }
    case 'split':
    case 'reverseSplit': {
      const ratio = need(assertion.ratio, 'ratio (afterUnits/beforeUnits)')
      if (!ratio.ok) return ratio
      if (ratio.rational.numerator === 0n) return { ok: false, why: 'ETF ratio must be > 0' }
      if (assertion.family === 'split' && ratio.rational.numerator <= ratio.rational.denominator)
        return { ok: false, why: 'a split ratio must be > 1' }
      if (
        assertion.family === 'reverseSplit' &&
        ratio.rational.numerator >= ratio.rational.denominator
      )
        return { ok: false, why: 'a reverse-split ratio must be < 1' }
      return { ok: true, factor: ratio.rational }
    }
    default:
      return { ok: false, why: `unknown family ${JSON.stringify(assertion.family)}` }
  }
}

// ---------------------------------------------------------------------------------------
// applicability matrix (§2.4 v20) — which (family, endpoint/dataset) a class must cover
// ---------------------------------------------------------------------------------------

export const APPLICABILITY = Object.freeze({
  'equity/twse': Object.freeze({
    official: Object.freeze([
      { family: 'stockDividend', endpoint: 'TWT49U' },
      { family: 'capitalReduction', endpoint: 'TWTAUU' },
      { family: 'parValueChange', endpoint: 'TWTB8U' },
    ]),
    finmind: Object.freeze([
      { family: 'stockDividend', dataset: 'TaiwanStockDividend' },
      { family: 'capitalReduction', dataset: 'TaiwanStockCapitalReductionReferencePrice' },
      { family: 'parValueChange', dataset: 'TaiwanStockParValueChange' },
    ]),
  }),
  'equity/tpex': Object.freeze({
    official: Object.freeze([
      { family: 'stockDividend', endpoint: 'exDailyQ' },
      { family: 'capitalReduction', endpoint: 'revivt' },
      { family: 'parValueChange', endpoint: 'pvChgRslt' },
    ]),
    finmind: Object.freeze([
      { family: 'stockDividend', dataset: 'TaiwanStockDividend' },
      { family: 'capitalReduction', dataset: 'TaiwanStockCapitalReductionReferencePrice' },
      { family: 'parValueChange', dataset: 'TaiwanStockParValueChange' },
    ]),
  }),
  'etf/twse': Object.freeze({
    official: Object.freeze([
      { family: 'split', endpoint: 'TWTCAU' },
      { family: 'reverseSplit', endpoint: 'TWTCAU' },
    ]),
    finmind: Object.freeze([
      { family: 'split', dataset: 'TaiwanStockSplitPrice' },
      { family: 'reverseSplit', dataset: 'TaiwanStockSplitPrice' },
    ]),
  }),
})

export function applicabilityOf(instrumentType, market) {
  return APPLICABILITY[`${instrumentType}/${market}`] || null
}

// ---------------------------------------------------------------------------------------
// TWSE summary + detail (the official quantity fields live in the DETAIL tables)
// ---------------------------------------------------------------------------------------

const TWSE_RWD_BASE = 'https://www.twse.com.tw/rwd/zh'
const TWSE_DETAIL = Object.freeze({
  TWT49U: Object.freeze({
    path: `${TWSE_RWD_BASE}/exRight/TWT49UDetail`,
    params: ['STK_NO', 'T1'],
    quantityField: 'A. 按普通股股東持股比例每千股無償配股',
  }),
  TWTAUU: Object.freeze({
    path: `${TWSE_RWD_BASE}/reducation/TWTAVUDetail`,
    params: ['STK_NO', 'FILE_DATE'],
    quantityField: '每壹仟股換發新股票：',
  }),
})
const TWSE_SUMMARY_FAMILY = Object.freeze({
  TWT49U: 'dividendRights',
  TWTAUU: 'capitalReduction',
  TWTB8U: 'parValueChange',
})

export function buildTwseSummaryUrl(endpoint, window) {
  const family = TWSE_SUMMARY_FAMILY[endpoint]
  if (!family) throw new Error(`[quantity-action] unknown TWSE summary ${JSON.stringify(endpoint)}`)
  return buildOfficialEventUrl(family, window)
}

/** the `詳細資料` cell `'1773,20250613'` / `'3432  ,20240110'` → detail URL */
export function buildTwseDetailUrl(endpoint, detailCell) {
  const spec = TWSE_DETAIL[endpoint]
  if (!spec) throw new Error(`[quantity-action] no detail endpoint for ${JSON.stringify(endpoint)}`)
  const parts = String(detailCell ?? '')
    .split(',')
    .map((part) => part.trim())
  if (parts.length < 2 || !/^[0-9A-Z]{4,7}$/u.test(parts[0]) || !/^\d{8}$/u.test(parts[1]))
    return null
  const params = new URLSearchParams({
    [spec.params[0]]: parts[0],
    [spec.params[1]]: parts[1],
    response: 'json',
  })
  return `${spec.path}?${params.toString()}`
}

const ARCHIVE_KEY_RE =
  /^corporate-action-preannouncements\/(twse|tpex)\/[A-Za-z0-9]+\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{64}\.json$/u

/**
 * The preannouncement archive answers for ONE `(code, family, effectiveDate)`; its result must
 * name that tuple and a content-addressed capture key, or it is not evidence for this row
 * (Codex R13 fix 7). `null` (no archive row) stays `null`; a mismatch is reported, never adopted.
 * @returns {{ ok: true, archived: any } | { ok: false, why: string }}
 */
export function validateArchiveResult(archived, { code, family, effectiveDate }) {
  if (archived == null) return { ok: true, archived: null }
  if (typeof archived !== 'object')
    return { ok: false, why: 'preannouncement archive tuple mismatch (not an object)' }
  const mismatches = []
  if (archived.code !== code) mismatches.push(`code ${JSON.stringify(archived.code)} ≠ ${code}`)
  if (archived.family !== family)
    mismatches.push(`family ${JSON.stringify(archived.family)} ≠ ${family}`)
  if (archived.effectiveDate !== effectiveDate)
    mismatches.push(`effectiveDate ${JSON.stringify(archived.effectiveDate)} ≠ ${effectiveDate}`)
  if (!ARCHIVE_KEY_RE.test(String(archived.objectKey)))
    mismatches.push(
      `objectKey ${JSON.stringify(archived.objectKey)} is not a content-addressed capture key`
    )
  return mismatches.length === 0
    ? { ok: true, archived }
    : { ok: false, why: `preannouncement archive tuple mismatch (${mismatches.join('; ')})` }
}

const TWSE_NO_DATA_STAT = '很抱歉，沒有符合條件的資料!'

/**
 * Parse a TWSE RWD summary table against the requested window (pure): stat OK, scalar
 * unique fields including the endpoint's required ones, an exact range echo.
 * An exact single-key `{ stat: "很抱歉，沒有符合條件的資料!" }` reply carries no echo and means zero events.
 */
export function parseTwseSummary(endpoint, payload, window) {
  const family = TWSE_SUMMARY_FAMILY[endpoint]
  const spec = OFFICIAL_EVENT_ENDPOINTS[family]
  const base = { endpoint }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return { ...base, status: 'failed', why: 'response is not an object' }
  const keys = Object.keys(payload)
  if (keys.length === 1 && keys[0] === 'stat' && payload.stat === TWSE_NO_DATA_STAT) {
    return { ...base, status: 'ok', echo: null, fields: [], rows: [] }
  }
  if (typeof payload.stat !== 'string' || payload.stat.toUpperCase() !== 'OK')
    return { ...base, status: 'failed', why: `stat ${JSON.stringify(payload.stat)}` }
  const fields =
    Array.isArray(payload.fields) && payload.fields.every((field) => typeof field === 'string')
      ? payload.fields.map((field) => field.trim())
      : null
  if (!fields || hasDuplicateFields(fields))
    return { ...base, status: 'malformed', why: 'fields are not scalar / unique' }
  const missing = spec.requiredFields.filter((field) => !fields.includes(field))
  if (missing.length)
    return { ...base, status: 'malformed', why: `missing fields ${missing.join(', ')}` }
  if (!Array.isArray(payload.data))
    return { ...base, status: 'malformed', why: 'data is not an array' }
  const rawEcho = spec.readEcho(payload) || {}
  const scalar = (value) =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : null
  const echo = { start: scalar(rawEcho.start), end: scalar(rawEcho.end) }
  const compact = (iso) => String(iso).replace(/-/gu, '')
  if (echo.start !== compact(window.startDate) || echo.end !== compact(window.endDate)) {
    return {
      ...base,
      status: 'range-mismatch',
      why: `echo ${echo.start}~${echo.end} ≠ requested ${compact(window.startDate)}~${compact(window.endDate)}`,
      echo,
    }
  }
  return { ...base, status: 'ok', echo, fields, rows: payload.data }
}

function cell(row, fields, name) {
  const index = fields.indexOf(name)
  return index >= 0 && Array.isArray(row) ? String(row[index] ?? '').trim() : ''
}

/** the detail tables answer `{ stat, fields, data:[row] }`; return the label→value map */
export function parseTwseDetail(payload) {
  if (
    !payload ||
    typeof payload !== 'object' ||
    typeof payload.stat !== 'string' ||
    payload.stat.toUpperCase() !== 'OK'
  )
    return null
  const fields =
    Array.isArray(payload.fields) && payload.fields.every((field) => typeof field === 'string')
      ? payload.fields.map((field) => field.trim())
      : null
  if (
    !fields ||
    hasDuplicateFields(fields) ||
    !Array.isArray(payload.data) ||
    payload.data.length !== 1 ||
    !Array.isArray(payload.data[0]) ||
    payload.data[0].length !== fields.length
  )
    return null
  const map = new Map()
  fields.forEach((field, index) => map.set(field, String(payload.data[0][index] ?? '').trim()))
  return map
}

/**
 * `'200 股'` / `'10.00 元/股'` → the raw token; only a KNOWN trailing unit is peeled and only the
 * ends are trimmed — whitespace inside the token (`'1 000'`) is not a digit-group separator in
 * the §1 v20 raw grammar, so it stays in the token and the grammar rejects it (null).
 */
function decimalOnly(value) {
  const text = String(value ?? '')
    .replace(/^\s+|\s+$/gu, '')
    .replace(/\s*(?:股|元\/股|元／股)$/u, '')
  return /^\+?[0-9][0-9,]*(\.[0-9]+)?$/u.test(text) ? text : null
}

/**
 * Official TWSE assertions for ONE code from a parsed summary and a detail loader.
 * `TWTB8U` (par value result) carries NO quantity: its rows are events whose ratio must
 * come from the PR-HPI-2b preannouncement archive (`archiveRatio`), else the family is
 * incomplete for that event.
 */
export async function extractTwseAssertions(
  endpoint,
  parsed,
  { code, loadDetail, archiveRatioFor }
) {
  if (parsed.status !== 'ok') return []
  const { fields, rows } = parsed
  const out = []
  for (const row of rows) {
    const rowCode = cell(row, fields, '股票代號')
    if (rowCode !== code) continue
    if (endpoint === 'TWT49U') {
      const kind = cell(row, fields, '權/息')
      const effectiveDate = parseRwdDate(cell(row, fields, '資料日期'))
      const detailUrl = buildTwseDetailUrl('TWT49U', cell(row, fields, '詳細資料'))
      const detail = detailUrl ? await loadDetail(detailUrl) : null
      const map = detail ? parseTwseDetail(detail.payload) : null
      out.push({
        family: 'stockDividend',
        market: 'twse',
        code: rowCode,
        effectiveDate,
        kind,
        // a cash-only 除息 row (權/息 = 息) has A = 0: the detail still says '0 股'
        stockDividendPerThousand: map
          ? decimalOnly(map.get(TWSE_DETAIL.TWT49U.quantityField))
          : null,
        row: Object.freeze([...row]),
        detailUrl,
        detailRawText: detail?.rawText ?? null,
        malformed: detailUrl && !map ? 'detail missing or malformed' : null,
      })
      continue
    }
    if (endpoint === 'TWTAUU') {
      const effectiveDate = parseRwdDate(cell(row, fields, '恢復買賣日期'))
      const detailUrl = buildTwseDetailUrl('TWTAUU', cell(row, fields, '詳細資料'))
      const detail = detailUrl ? await loadDetail(detailUrl) : null
      const map = detail ? parseTwseDetail(detail.payload) : null
      out.push({
        family: 'capitalReduction',
        market: 'twse',
        code: rowCode,
        effectiveDate,
        reason: cell(row, fields, '減資原因'),
        newSharesPerThousand: map ? decimalOnly(map.get(TWSE_DETAIL.TWTAUU.quantityField)) : null,
        beforeClose: decimalOnly(cell(row, fields, '停止買賣前收盤價格')),
        referencePrice: decimalOnly(cell(row, fields, '恢復買賣參考價')),
        row: Object.freeze([...row]),
        detailUrl,
        detailRawText: detail?.rawText ?? null,
        malformed: detailUrl && !map ? 'detail missing or malformed' : null,
      })
      continue
    }
    if (endpoint === 'TWTB8U') {
      const effectiveDate = parseRwdDate(cell(row, fields, '恢復買賣日期'))
      const verdict = validateArchiveResult(
        archiveRatioFor
          ? await archiveRatioFor({ code: rowCode, family: 'parValueChange', effectiveDate })
          : null,
        { code: rowCode, family: 'parValueChange', effectiveDate }
      )
      const archived = verdict.ok ? verdict.archived : null
      out.push({
        family: 'parValueChange',
        market: 'twse',
        code: rowCode,
        effectiveDate,
        beforeClose: decimalOnly(cell(row, fields, '停止買賣前收盤價格')),
        referencePrice: decimalOnly(cell(row, fields, '恢復買賣參考價')),
        // the result table has no par / ratio: only the preannouncement archive can supply them
        oldPar: archived?.oldPar ?? null,
        newPar: archived?.newPar ?? null,
        exchangeRatio: archived?.exchangeRatio ?? null,
        archiveKey: archived?.objectKey ?? null,
        row: Object.freeze([...row]),
        detailUrl: null,
        detailRawText: null,
        malformed: !verdict.ok
          ? verdict.why
          : archived
            ? null
            : 'no preannouncement archive ratio (TWTB8U carries none)',
      })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------
// FinMind assertions (event / date / price only)
// ---------------------------------------------------------------------------------------

/**
 * FinMind's par-denominated stock-dividend amount (earnings + statutory surplus) — a diagnostic
 * only (§1 v20), never a ratio source. A missing or non-numeric field is `null`, not 0: a 0 would
 * read as "no stock dividend" while the truth is "FinMind did not say".
 * @param {Record<string, unknown>} row
 * @returns {number | null}
 */
function parDenominatedStockAmount(row) {
  const parts = [row.StockEarningsDistribution, row.StockStatutorySurplus].map((value) =>
    toNullableNumber(value)
  )
  return parts.every((part) => part !== null) ? parts[0] + parts[1] : null
}

function inWindow(date, periodStart, periodEnd) {
  return typeof date === 'string' && date > periodStart && date <= periodEnd
}

/**
 * FinMind rows → event assertions for the code + window. `stockDividend` uses
 * `StockExDividendTradingDate` (never the top-level `date`), and only rows with a STOCK
 * component are dividend events (cash-only rows are not quantity events).
 */
export function extractFinMindAssertions(dataset, rows, { code, periodStart, periodEnd }) {
  const out = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || String(row.stock_id ?? '').trim() !== code) continue
    if (dataset === 'TaiwanStockDividend') {
      const effectiveDate = String(row.StockExDividendTradingDate || '').trim()
      const stockAmount = parDenominatedStockAmount(row)
      if (!inWindow(effectiveDate, periodStart, periodEnd)) continue
      // a cash-only row (both stock components exactly 0) is not a quantity event; an UNKNOWN amount (null) still is a candidate
      if (stockAmount === 0) continue
      out.push({
        family: 'stockDividend',
        code,
        effectiveDate,
        stockAmountPerShareParDenominated: stockAmount,
        row,
      })
      continue
    }
    if (dataset === 'TaiwanStockSplitPrice') {
      const effectiveDate = String(row.date || '').trim()
      if (!inWindow(effectiveDate, periodStart, periodEnd)) continue
      const family = row.type === '分割' ? 'split' : row.type === '反分割' ? 'reverseSplit' : null
      out.push({
        family,
        code,
        effectiveDate,
        beforePrice: row.before_price,
        afterPrice: row.after_price,
        row,
      })
      continue
    }
    if (dataset === 'TaiwanStockParValueChange') {
      const effectiveDate = String(row.date || '').trim()
      if (!inWindow(effectiveDate, periodStart, periodEnd)) continue
      out.push({
        family: 'parValueChange',
        code,
        effectiveDate,
        beforePrice: row.before_close,
        afterPrice: row.after_ref_close,
        row,
      })
      continue
    }
    if (dataset === 'TaiwanStockCapitalReductionReferencePrice') {
      const effectiveDate = String(row.date || '').trim()
      if (!inWindow(effectiveDate, periodStart, periodEnd)) continue
      out.push({
        family: 'capitalReduction',
        code,
        effectiveDate,
        beforePrice: row.ClosingPriceonTheLastTradingDay,
        afterPrice: row.PostReductionReferencePrice,
        row,
      })
    }
  }
  return out
}

function priceEqual(a, b) {
  if (a == null || b == null) return true // no price on one side → nothing to compare
  const x = parseQuantityToken(String(a))
  const y = parseQuantityToken(String(b))
  if (!x.ok || !y.ok) return false
  const ra = decimalToRational(x.canonical)
  const rb = decimalToRational(y.canonical)
  return ra.numerator === rb.numerator && ra.denominator === rb.denominator
}

// ---------------------------------------------------------------------------------------
// reconciliation → events + coverage status (pure)
// ---------------------------------------------------------------------------------------

/**
 * @param {{ code: string, market: string, periodStart: string, periodEnd: string, official: any[], finmind: any[] }} input
 *   `official` / `finmind` are assertion lists already filtered to the code; official
 *   assertions outside `(periodStart, periodEnd]` are ignored.
 * @returns {{ events: any[], problems: string[] }}
 */
export function reconcileQuantityEvents({
  code,
  market,
  periodStart,
  periodEnd,
  official,
  finmind,
}) {
  const problems = []
  const events = []
  const finmindPool = [...finmind]
  // FinMind rows carry no stable discriminator, so two official events of one family on one day
  // cannot be paired one-to-one with FinMind by anything but their date: fail closed (Codex R13 fix 6)
  const sameDay = new Map()
  for (const assertion of official) {
    if (!assertion.effectiveDate || !inWindow(assertion.effectiveDate, periodStart, periodEnd))
      continue
    const key = `${assertion.family}@${assertion.effectiveDate}`
    sameDay.set(key, (sameDay.get(key) ?? 0) + 1)
  }
  const ambiguous = new Set()
  for (const [key, count] of sameDay) {
    if (count > 1) {
      ambiguous.add(key)
      const finmindCount = finmind.filter(
        (row) => `${row.family}@${row.effectiveDate}` === key
      ).length
      problems.push(
        `${key}: ${count} official events of one family on one day cannot be paired one-to-one with FinMind (${finmindCount} FinMind row(s); FinMind rows carry no shared stable discriminator)`
      )
    }
  }
  for (const assertion of official) {
    if (!assertion.effectiveDate || !inWindow(assertion.effectiveDate, periodStart, periodEnd))
      continue
    if ((sameDay.get(`${assertion.family}@${assertion.effectiveDate}`) ?? 0) > 1) continue
    if (
      assertion.family === 'stockDividend' &&
      assertion.kind &&
      !/權/u.test(assertion.kind) &&
      assertion.stockDividendPerThousand === '0'
    ) {
      // a cash-only 除息 row is not a quantity event (A = 0 → factor 1/1, no event)
      continue
    }
    if (assertion.malformed) {
      problems.push(`${assertion.family}@${assertion.effectiveDate}: ${assertion.malformed}`)
      continue
    }
    const factor = factorFromAssertion(assertion)
    if (!factor.ok) {
      problems.push(`${assertion.family}@${assertion.effectiveDate}: ${factor.why}`)
      continue
    }
    if (factor.factor.numerator === factor.factor.denominator) continue // A = 0: no quantity change, no event
    const matchIndex = finmindPool.findIndex(
      (row) => row.family === assertion.family && row.effectiveDate === assertion.effectiveDate
    )
    if (matchIndex < 0) {
      problems.push(
        `${assertion.family}@${assertion.effectiveDate}: official event has no FinMind counterpart`
      )
      continue
    }
    const [match] = finmindPool.splice(matchIndex, 1)
    if (
      !priceEqual(assertion.beforeClose, match.beforePrice) ||
      !priceEqual(assertion.referencePrice, match.afterPrice)
    ) {
      problems.push(
        `${assertion.family}@${assertion.effectiveDate}: before/after price differs between official and FinMind`
      )
      continue
    }
    const discriminator = assertion.detailUrl
      ? sha256Hex(assertion.detailUrl).slice(0, 12)
      : assertion.archiveKey
        ? sha256Hex(assertion.archiveKey).slice(0, 12)
        : sha256Hex(JSON.stringify(assertion.row)).slice(0, 12)
    events.push({
      eventId: `${market}:${code}:${assertion.family}:${assertion.effectiveDate}:${discriminator}`,
      code,
      market,
      family: assertion.family,
      effectiveDate: assertion.effectiveDate,
      numerator: factor.factor.numerator.toString(10),
      denominator: factor.factor.denominator.toString(10),
      // diagnostic only (never a status input): the FinMind par-denominated amount
      diagnostic:
        match.stockAmountPerShareParDenominated != null
          ? { finmindStockAmountPerShareParDenominated: match.stockAmountPerShareParDenominated }
          : undefined,
      officialAssertion: assertion,
      finmindAssertion: match,
    })
  }
  for (const orphan of finmindPool) {
    // a FinMind row under an ambiguous key is not an orphan — official events exist, they just cannot be paired (Codex R17)
    if (orphan.family && !ambiguous.has(`${orphan.family}@${orphan.effectiveDate}`))
      problems.push(
        `${orphan.family}@${orphan.effectiveDate}: FinMind event has no official counterpart`
      )
  }
  events.sort((a, b) =>
    a.effectiveDate !== b.effectiveDate
      ? a.effectiveDate < b.effectiveDate
        ? -1
        : 1
      : a.family !== b.family
        ? a.family < b.family
          ? -1
          : 1
        : a.eventId < b.eventId
          ? -1
          : 1
  )
  const ids = new Set()
  for (const event of events) {
    if (ids.has(event.eventId)) problems.push(`${event.eventId}: eventId collision`)
    ids.add(event.eventId)
  }
  return { events, problems }
}

// ---------------------------------------------------------------------------------------
// orchestration: fetch → raw objects → assertions → reconcile → manifests → certificate
// ---------------------------------------------------------------------------------------

function isTimeoutError(error) {
  return (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    error?.code === 'ETIMEDOUT' ||
    error?.code === 'ABORT_ERR'
  )
}

function isRateLimitError(error) {
  return (
    error?.status === 429 ||
    error?.statusCode === 429 ||
    error?.response?.status === 429 ||
    error?.code === 429
  )
}

export async function fetchTwseSummary(endpoint, window, fetchImpl, timeoutMs) {
  const { url } = buildTwseSummaryUrl(endpoint, window)
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'portfolio-dashboard/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const rawText = await response.text()
    if (!response.ok)
      return {
        status: 'failed',
        sourceUnavailable: true,
        failureKind: 'http',
        statusCode: response.status,
        endpoint,
        url,
        rawText,
        why: `HTTP ${response.status}`,
      }
    let payload
    try {
      payload = JSON.parse(rawText)
    } catch {
      return {
        status: 'failed',
        sourceUnavailable: true,
        failureKind: 'non_json',
        statusCode: response.status,
        endpoint,
        url,
        rawText,
        why: 'response is not JSON',
      }
    }
    return { ...parseTwseSummary(endpoint, payload, window), url, rawText }
  } catch (error) {
    return {
      status: 'failed',
      sourceUnavailable: true,
      failureKind: isTimeoutError(error) ? 'timeout' : 'network',
      statusCode: null,
      endpoint,
      url,
      rawText: null,
      why: String(error?.message || error),
    }
  }
}

export async function fetchJsonText(url, fetchImpl, timeoutMs) {
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'portfolio-dashboard/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const rawText = await response.text()
    if (!response.ok)
      return {
        ok: false,
        sourceUnavailable: true,
        failureKind: 'http',
        statusCode: response.status,
        why: `HTTP ${response.status}`,
      }
    try {
      return { ok: true, rawText, payload: JSON.parse(rawText) }
    } catch {
      return {
        ok: false,
        sourceUnavailable: true,
        failureKind: 'non_json',
        statusCode: response.status,
        why: 'response is not JSON',
      }
    }
  } catch (error) {
    return {
      ok: false,
      sourceUnavailable: true,
      failureKind: isTimeoutError(error) ? 'timeout' : 'network',
      statusCode: null,
      why: String(error?.message || error),
    }
  }
}

/**
 * Build (and publish) the certificate for one instrument and window.
 * @param {{
 *   code: string, market: 'twse' | 'tpex', instrumentType: 'equity' | 'etf', periodStart: string, periodEnd: string,
 *   fetchImpl?: typeof fetch, timeoutMs?: number, failFastOnUnavailable?: boolean,
 *   queryFinMindDatasetImpl: (datasetKey: string, options?: any) => Promise<{ data?: any[] } | any[]>,
 *   archiveRatioFor?: (event: { code: string, family: string, effectiveDate: string }) => Promise<{ oldPar?: string, newPar?: string, exchangeRatio?: string, ratio?: string, objectKey: string } | null>,
 *   store?: { putRawObject?: typeof putRawObject, publishManifest?: typeof publishManifest, readManifestHead?: typeof readManifestHead },
 *     — a TRUSTED / test-only seam (Codex R17): the builder's own replay proves self-consistency of the bytes
 *     it holds; durability of what a store persisted is proven by the default store's readback replay at
 *     publish time and by later trusted readback of the pinned manifests. An injected store that returns
 *     valid-looking pins without persisting is not detected by this function, by design of the seam.
 *   storeOptions?: any,
 * }} input
 */
export async function buildQuantityActionCertificate(input) {
  const {
    code,
    market,
    instrumentType,
    periodStart,
    periodEnd,
    fetchImpl = fetch,
    timeoutMs = 15000,
    failFastOnUnavailable = false,
    queryFinMindDatasetImpl,
    archiveRatioFor = null,
  } = input
  const replayImpl =
    typeof input.replayCoverageBytesImpl === 'function'
      ? input.replayCoverageBytesImpl
      : replayCoverageBytes
  /** the bytes each coverage was built from — the builder's own replay runs over these, whatever store publishes them */
  const bytesOf = new Map()
  const store = { putRawObject, publishManifest, readManifestHead, ...(input.store || {}) }
  const storeOptions = input.storeOptions || {}
  const matrix = applicabilityOf(instrumentType, market)
  if (!matrix)
    return {
      status: 'incomplete',
      reason: CORPORATE_ACTION_UNCERTIFIED,
      why: `no applicability for ${instrumentType}/${market}`,
      unavailableSources: [],
    }
  const window = { startDate: periodStart, endDate: periodEnd }
  const problems = []
  const unavailableSources = []
  const pendingOfficial = []
  const pendingFinmind = []
  const officialAssertions = []
  const officialCoverages = []
  const finmindAssertions = []
  const finmindCoverages = []
  const rawFor = async (text, contentType) => {
    const raw = buildRawObject(text, { contentType })
    await store.putRawObject(raw, storeOptions)
    return getRawObjectKey(raw.sha256)
  }
  const unavailableResult = () => ({
    status: 'unavailable',
    reason: 'source_unavailable',
    certificate: null,
    corporateActions: [],
    problems,
    diagnostics: [],
    unavailableSources,
  })
  // ---- official coverages (buffer in memory before any store write) ----
  for (const { family, endpoint } of matrix.official) {
    let coverageText = null
    let echoedRange = null
    let requestRange = { start: periodStart, end: periodEnd }
    let assertions = []
    let ok = false
    if (market === 'tpex') {
      const result = await fetchTpexBulletin(endpoint, {
        startDate: periodStart,
        endDate: periodEnd,
        fetchImpl,
        timeoutMs,
      })
      coverageText = result.rawText
      if (result.status === 'ok') {
        ok = true
        echoedRange = { start: iso(result.echo.start), end: iso(result.echo.end) }
        assertions = extractTpexQuantityAssertions(result, { code })
      } else {
        if (result.sourceUnavailable) {
          unavailableSources.push({
            source: 'official',
            family,
            endpointOrDataset: endpoint,
            kind: result.failureKind,
            statusCode: result.statusCode ?? null,
            why: result.why,
          })
        }
        problems.push(`${family}/${endpoint}: ${result.status} (${result.why})`)
      }
    } else if (instrumentType === 'etf') {
      const result = await fetchTwseEtfSplitTable('TWTCAU', {
        startDate: periodStart,
        endDate: periodEnd,
        fetchImpl,
        timeoutMs,
      })
      coverageText = result.rawText
      if (result.status === 'ok') {
        ok = true
        echoedRange = { start: iso(result.echo.start), end: iso(result.echo.end) }
        for (const row of extractTwseEtfSplitAssertions(result, { code })) {
          if (row.family !== family) continue
          const verdict = validateArchiveResult(
            archiveRatioFor
              ? await archiveRatioFor({ code, family, effectiveDate: row.effectiveDate })
              : null,
            { code, family, effectiveDate: row.effectiveDate }
          )
          const archived = verdict.ok ? verdict.archived : null
          assertions.push({
            ...row,
            ratio: archived?.ratio ?? null,
            archiveKey: archived?.objectKey ?? null,
            malformed: !verdict.ok
              ? verdict.why
              : archived
                ? null
                : 'no preannouncement archive ratio (TWTCAU carries none)',
          })
        }
      } else {
        if (result.sourceUnavailable) {
          unavailableSources.push({
            source: 'official',
            family,
            endpointOrDataset: endpoint,
            kind: result.failureKind,
            statusCode: result.statusCode ?? null,
            why: result.why,
          })
        }
        problems.push(`${family}/${endpoint}: ${result.status} (${result.why})`)
      }
    } else {
      const result = await fetchTwseSummary(endpoint, window, fetchImpl, timeoutMs)
      coverageText = result.rawText
      if (result.status === 'ok') {
        ok = true
        echoedRange = result.echo
          ? { start: iso(result.echo.start), end: iso(result.echo.end) }
          : null
        assertions = await extractTwseAssertions(endpoint, result, {
          code,
          loadDetail: async (url) => {
            const detail = await fetchJsonText(url, fetchImpl, timeoutMs)
            if (!detail.ok) {
              unavailableSources.push({
                source: 'official',
                family,
                endpointOrDataset: `${endpoint}:detail`,
                kind: detail.failureKind,
                statusCode: detail.statusCode ?? null,
                why: detail.why,
              })
              return null
            }
            return { rawText: detail.rawText, payload: detail.payload }
          },
          archiveRatioFor,
        })
      } else {
        if (result.sourceUnavailable) {
          unavailableSources.push({
            source: 'official',
            family,
            endpointOrDataset: endpoint,
            kind: result.failureKind,
            statusCode: result.statusCode ?? null,
            why: result.why,
          })
        }
        problems.push(`${family}/${endpoint}: ${result.status} (${result.why})`)
      }
    }
    if (failFastOnUnavailable && unavailableSources.length > 0) return unavailableResult()
    if (!coverageText || !ok) continue
    pendingOfficial.push({ family, endpoint, requestRange, echoedRange, coverageText, assertions })
  }
  // ---- finmind coverages (buffer in memory before any store write) ----
  for (const { family, dataset } of matrix.finmind) {
    // FinMind filters by its top-level `date`, which is NOT the effective date: a dividend row's
    // `date` lands after StockExDividendTradingDate (5543: 2025-01-01 vs 2024-12-26), so the
    // discovery request must reach past periodEnd or the row never arrives at the extractor.
    const discovery = finmindDiscoveryRange(periodStart, periodEnd)
    let payload
    try {
      payload = await queryFinMindDatasetImpl(datasetKeyFor(dataset), {
        code: dataset === 'TaiwanStockParValueChange' ? '' : code,
        startDate: discovery.start,
        endDate: discovery.end,
        fetchImpl,
        timeoutMs,
      })
    } catch (error) {
      // PD-8: a FinMind maintenance refusal is a DEFERRAL of the whole certificate, not evidence that the
      // source is incomplete — an `incomplete` certificate would seal a `corporate_action_uncertified`
      // rejection and advance the head. Propagate it to the runner, which stops before any write.
      if (isFinMindMaintenanceError(error)) throw error
      const rateLimited = isRateLimitError(error)
      unavailableSources.push({
        source: 'finmind',
        family,
        endpointOrDataset: dataset,
        kind: rateLimited
          ? 'finmind_rate_limit'
          : isTimeoutError(error)
            ? 'timeout'
            : 'finmind_error',
        statusCode: rateLimited
          ? 429
          : typeof error?.status === 'number'
            ? error.status
            : typeof error?.statusCode === 'number'
              ? error.statusCode
              : null,
        why: String(error?.message || error),
      })
      problems.push(`${family}/${dataset}: fetch failed (${String(error?.message || error)})`)
      if (failFastOnUnavailable) return unavailableResult()
      continue
    }
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : null
    if (!rows) {
      problems.push(`${family}/${dataset}: response carries no rows`)
      continue
    }
    const text = JSON.stringify(rows)
    const assertions = extractFinMindAssertions(dataset, rows, {
      code,
      periodStart,
      periodEnd,
    }).filter((row) => row.family === family)
    pendingFinmind.push({ family, dataset, discovery, text, assertions })
  }
  if (failFastOnUnavailable && unavailableSources.length > 0) return unavailableResult()
  // ---- persist buffered coverages ----
  for (const {
    family,
    endpoint,
    requestRange,
    echoedRange,
    coverageText,
    assertions,
  } of pendingOfficial) {
    const coverageObjectKey = await rawFor(coverageText, 'json')
    const rawObjectKeys = []
    const orderedRowHashes = []
    const bundleBytes = []
    for (const assertion of assertions) {
      // the event's evidence pair: the raw object IS the JCS bytes of the row bundle, so
      // `sourceRecordHash = sha256(bytes) = hashRecord(bundle)` and `sourceKey` is that object's key
      const stored = await storeRowBundle(rawFor, officialRowBundle(assertion))
      rawObjectKeys.push(stored.rawObjectKey)
      orderedRowHashes.push(stored.sourceRecordHash)
      bundleBytes.push(stored.bytes)
      officialAssertions.push({
        ...assertion,
        rawObjectKey: stored.rawObjectKey,
        sourceRecordHash: stored.sourceRecordHash,
      })
    }
    const officialCoverage = {
      family,
      endpointOrDataset: endpoint,
      requestRange,
      echoedRange,
      schemaFingerprint: `${endpoint}`,
      // an EXECUTABLE filter (see `selectCoverageRows`): the replay re-derives the matched rows from the coverage bytes with it
      filterRule: JSON.stringify({
        source: 'official',
        endpointOrDataset: endpoint,
        market,
        instrumentType,
        code,
        family,
        periodStart,
        periodEnd,
        requestRange,
      }),
      coverageObjectKey,
      rawObjectKeys,
      orderedRowHashes,
      zeroEventAssertion: rawObjectKeys.length === 0,
    }
    officialCoverages.push(officialCoverage)
    bytesOf.set(officialCoverage, { coverageBody: coverageText, bundles: bundleBytes })
  }
  for (const { family, dataset, discovery, text, assertions } of pendingFinmind) {
    const coverageObjectKey = await rawFor(text, 'json')
    const rawObjectKeys = []
    const orderedRowHashes = []
    const bundleBytes = []
    for (const assertion of assertions) {
      const stored = await storeRowBundle(rawFor, finmindRowBundle(assertion))
      rawObjectKeys.push(stored.rawObjectKey)
      orderedRowHashes.push(stored.sourceRecordHash)
      bundleBytes.push(stored.bytes)
      finmindAssertions.push({
        ...assertion,
        rawObjectKey: stored.rawObjectKey,
        sourceRecordHash: stored.sourceRecordHash,
      })
    }
    const finmindCoverage = {
      family,
      endpointOrDataset: dataset,
      // the range actually requested (the discovery window), never the target period
      requestRange: { start: discovery.start, end: discovery.end },
      echoedRange: null,
      schemaFingerprint: dataset,
      filterRule: JSON.stringify({
        source: 'finmind',
        endpointOrDataset: dataset,
        market,
        instrumentType,
        code,
        family,
        periodStart,
        periodEnd,
        requestRange: { start: discovery.start, end: discovery.end },
      }),
      coverageObjectKey,
      rawObjectKeys,
      orderedRowHashes,
      zeroEventAssertion: rawObjectKeys.length === 0,
    }
    finmindCoverages.push(finmindCoverage)
    bytesOf.set(finmindCoverage, { coverageBody: text, bundles: bundleBytes })
  }
  // ---- replay postcondition (§2.4 v20): the BUILDER re-derives every coverage's rows from the bytes it
  // holds, before any store is asked to publish — a store override cannot hand back a `complete`
  // certificate that no replay backed (Codex R15 finding 2); the default store replays again on its
  // own readback at publish time
  for (const coverage of [...officialCoverages, ...finmindCoverages]) {
    const bytes = bytesOf.get(coverage)
    const verdict = replayImpl(coverage, bytes?.coverageBody, bytes?.bundles ?? [])
    if (!verdict || verdict.ok !== true)
      problems.push(
        `${coverage.family}/${coverage.endpointOrDataset}: builder replay ${verdict?.why ?? 'no verdict'}`
      )
  }
  // ---- reconcile ----
  const { events, problems: reconcileProblems } = reconcileQuantityEvents({
    code,
    market,
    periodStart,
    periodEnd,
    official: officialAssertions,
    finmind: finmindAssertions,
  })
  problems.push(...reconcileProblems)
  const requiredOfficial = matrix.official.length
  const requiredFinmind = matrix.finmind.length
  const coverageComplete =
    officialCoverages.length === requiredOfficial && finmindCoverages.length === requiredFinmind
  let status = coverageComplete && problems.length === 0 ? 'complete' : 'incomplete'
  // ---- manifests (the default store re-derives every coverage's rows from its own readback on publish) ----
  const sources = []
  for (const [source, coverages] of [
    ['official', officialCoverages],
    ['finmind', finmindCoverages],
  ]) {
    if (coverages.length === 0) continue
    const head = await store.readManifestHead(
      { market, code, periodStart, periodEnd, source },
      storeOptions
    )
    const manifest = {
      source,
      market,
      code,
      periodStart,
      periodEnd,
      manifestVersion: head ? head.head.version + 1 : 1,
      coverages: sortCoverages(coverages),
    }
    let published
    try {
      published = await store.publishManifest(manifest, {
        ...storeOptions,
        replayCoverage: replayCoverageBytes,
        reuseUnchanged: true,
      })
    } catch (error) {
      // the store re-runs the replay on its own readback; a disagreement is a problem, not a crash
      problems.push(`${source} manifest: ${String(error?.message || error)}`)
      continue
    }
    sources.push({ sourceKey: published.sourceKey, sourceRecordHash: published.sourceRecordHash })
  }
  sources.sort((a, b) => (a.sourceKey < b.sourceKey ? -1 : 1)) // canonical sourceKey order
  if (status === 'complete' && sources.length !== 2) status = 'incomplete' // a manifest that could not be published cannot back a complete certificate
  const certificate = {
    domain: QUANTITY_ACTION_DOMAIN,
    code,
    market,
    periodStart,
    periodEnd,
    status,
    sources,
  }
  const corporateActions = events.map((event) => ({
    eventId: event.eventId,
    code: event.code,
    market: event.market,
    family: event.family,
    effectiveDate: event.effectiveDate,
    numerator: event.numerator,
    denominator: event.denominator,
    // each source points at the immutable raw object the event was read from (§2.4 v17: the
    // event hash is the JCS hash of its own row bundle, never a whole-market response)
    sources: [event.officialAssertion, event.finmindAssertion]
      .map((assertion) => {
        if (
          !isRawKey(assertion.rawObjectKey) ||
          assertion.rawObjectKey !== getRawObjectKey(assertion.sourceRecordHash)
        )
          throw new Error(
            `[quantity-action] ${event.eventId}: an event assertion carries no stored raw object`
          )
        return { sourceKey: assertion.rawObjectKey, sourceRecordHash: assertion.sourceRecordHash }
      })
      .sort((a, b) => (a.sourceKey < b.sourceKey ? -1 : 1)),
  }))
  for (const row of corporateActions) assertCorporateActionEvent(row)
  if (status === 'complete') assertQuantityActionCertificate(certificate)
  return {
    status,
    reason: status === 'complete' ? null : CORPORATE_ACTION_UNCERTIFIED,
    certificate,
    corporateActions,
    problems,
    diagnostics: events.map((event) => event.diagnostic).filter(Boolean),
    unavailableSources,
  }
}

/**
 * Re-derive the rows a coverage's stored bytes select under its own executable filter
 * (`filterRule`), with the SAME selection the builder used: the code's rows of the parsed
 * table (family-filtered where the table mixes families; FinMind by effective date in the
 * period). `null` when the bytes do not parse as that table.
 * @returns {unknown[] | null}
 */
export function selectCoverageRows(filter, coverageBody) {
  let payload
  try {
    payload = JSON.parse(String(coverageBody ?? ''))
  } catch {
    return null
  }
  const window = { startDate: filter.requestRange?.start, endDate: filter.requestRange?.end }
  if (filter.source === 'finmind') {
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : null
    if (!rows) return null
    return extractFinMindAssertions(filter.endpointOrDataset, rows, filter)
      .filter((assertion) => assertion.family === filter.family)
      .map((assertion) => assertion.row)
  }
  if (filter.market === 'tpex') {
    const parsed = parseTpexBulletin(filter.endpointOrDataset, payload, window)
    return parsed.status === 'ok'
      ? extractTpexQuantityAssertions(parsed, { code: filter.code }).map(
          (assertion) => assertion.row
        )
      : null
  }
  if (filter.instrumentType === 'etf') {
    const parsed = parseTwseEtfSplitTable(filter.endpointOrDataset, payload, window)
    return parsed.status === 'ok'
      ? extractTwseEtfSplitAssertions(parsed, { code: filter.code })
          .filter((row) => row.family === filter.family)
          .map((row) => row.row)
      : null
  }
  const parsed = parseTwseSummary(filter.endpointOrDataset, payload, window)
  return parsed.status === 'ok'
    ? parsed.rows
        .filter((row) => cell(row, parsed.fields, '股票代號') === filter.code)
        .map((row) => [...row])
    : null
}

/**
 * The replay gate (pure): the coverage's stored bytes, filtered by its own `filterRule`, must
 * select exactly the rows whose bundles the manifest lists, in order — a coverage whose
 * bytes carry a target row cannot claim `zeroEventAssertion`, and a listed bundle must be a
 * row those bytes actually contain.
 * @param {{ filterRule: string, orderedRowHashes: string[] }} coverage
 * @param {string | undefined} coverageBody
 * @param {Array<string | undefined>} rawBodies
 * @returns {{ ok: true } | { ok: false, why: string }}
 */
export function replayCoverageBytes(coverage, coverageBody, rawBodies) {
  let filter
  try {
    filter = JSON.parse(coverage.filterRule)
  } catch {
    return { ok: false, why: 'filterRule is not an executable JSON filter' }
  }
  if (
    !filter ||
    typeof filter !== 'object' ||
    !filter.source ||
    !filter.endpointOrDataset ||
    !filter.code ||
    !filter.family
  )
    return { ok: false, why: 'filterRule lacks source / endpointOrDataset / code / family' }
  if (typeof coverageBody !== 'string') return { ok: false, why: 'coverage bytes are not stored' }
  const selected = selectCoverageRows(filter, coverageBody)
  if (!selected) return { ok: false, why: 'coverage bytes do not parse as the declared table' }
  if (!Array.isArray(rawBodies) || rawBodies.length !== coverage.orderedRowHashes.length)
    return { ok: false, why: 'raw bundles do not pair with orderedRowHashes' }
  if (selected.length !== rawBodies.length)
    return {
      ok: false,
      why: `coverage bytes select ${selected.length} row(s) for the filter, the manifest lists ${rawBodies.length}`,
    }
  for (let index = 0; index < selected.length; index += 1) {
    let bundle
    try {
      bundle = JSON.parse(String(rawBodies[index] ?? ''))
    } catch {
      return { ok: false, why: `raw bundle ${index} is not JSON` }
    }
    if (sha256Hex(String(rawBodies[index])) !== coverage.orderedRowHashes[index])
      return {
        ok: false,
        why: `raw bundle ${index} bytes do not hash to orderedRowHashes[${index}]`,
      }
    if (
      !bundle ||
      typeof bundle !== 'object' ||
      !('row' in bundle) ||
      hashRecord(bundle.row) !== hashRecord(selected[index])
    )
      return {
        ok: false,
        why: `raw bundle ${index} is not the ${index + 1}th row the coverage bytes select`,
      }
  }
  return { ok: true }
}

/** the official evidence bundle of one assertion: its summary row + the detail bytes it was read with */
export function officialRowBundle(assertion) {
  return { row: assertion.row, detail: assertion.detailRawText ?? assertion.detailHtml ?? null }
}
/** the FinMind evidence bundle of one assertion: the matched raw row */
export function finmindRowBundle(assertion) {
  return { row: assertion.row }
}
/** store a bundle as JCS bytes; the returned pair verifies as `sha256(readback body) === sourceRecordHash` */
async function storeRowBundle(rawFor, bundle) {
  const bytes = jcsStringify(bundle)
  const rawObjectKey = await rawFor(bytes, 'json')
  const sourceRecordHash = sha256Hex(bytes)
  if (rawObjectKey !== getRawObjectKey(sourceRecordHash) || sourceRecordHash !== hashRecord(bundle))
    throw new Error('[quantity-action] stored bundle key / hash disagree')
  return { rawObjectKey, sourceRecordHash, bytes }
}

function iso(compact) {
  const text = String(compact ?? '')
  return /^\d{8}$/u.test(text)
    ? `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`
    : text
}

/**
 * FinMind discovery window: ±400 days around the target period (top-level `date` ≠ effective date on
 * either side). Evidence boundary (Codex R15): in the retained 16-row corpus the largest |date − effective|
 * is 8 days (1773, 5314); 400 is a generous pad over that observation, NOT a proven universal bound —
 * the extractor's `inWindow` is what keeps a neighbouring-year event out.
 */
export const FINMIND_DISCOVERY_PAD_DAYS = 400
export function finmindDiscoveryRange(periodStart, periodEnd) {
  return {
    start: shiftDays(periodStart, -FINMIND_DISCOVERY_PAD_DAYS),
    end: shiftDays(periodEnd, FINMIND_DISCOVERY_PAD_DAYS),
  }
}

function shiftDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const FINMIND_DATASET_KEYS = Object.freeze({
  TaiwanStockDividend: 'dividend',
  TaiwanStockCapitalReductionReferencePrice: 'capitalReductionReferencePrice',
  TaiwanStockSplitPrice: 'split',
  TaiwanStockParValueChange: 'parValueChange',
})

/**
 * Registry key for a FinMind dataset name (governor keys are registry keys, not dataset names).
 * An unmapped name throws: passing the raw name through is exactly what made the security master
 * fail every run with `Unsupported FinMind dataset: TaiwanStockInfo`. The caller's try/catch turns
 * the throw into a coverage problem, never a successful coverage.
 */
export function datasetKeyFor(dataset) {
  const key = Object.hasOwn(FINMIND_DATASET_KEYS, dataset) ? FINMIND_DATASET_KEYS[dataset] : null
  if (!key) throw new Error(`[quantity-action] no FinMind registry key for dataset ${dataset}`)
  return key
}

const CODE_RE = /^[0-9]{4,6}[A-Z]?[0-9]?$/u
const SHA256_RE = /^[0-9a-f]{64}$/u
const EVENT_ID_RE = /^(twse|tpex):([0-9A-Z]+):([A-Za-z]+):(\d{4}-\d{2}-\d{2}):([0-9a-f]{12})$/u
const INTEGER_RE = /^[1-9][0-9]*$/u

function exactKeys(row, expected, label) {
  if (!row || typeof row !== 'object' || Array.isArray(row))
    throw new Error(`[quantity-action] ${label} must be an object`)
  const keys = Object.keys(row).sort()
  const want = [...expected].sort()
  if (keys.length !== want.length || keys.some((key, index) => key !== want[index]))
    throw new Error(`[quantity-action] ${label} keys must be exactly [${want.join(', ')}]`)
}

/** `sources[]`: exact pair rows, sha256 hashes, unique, canonically sorted by sourceKey */
function assertSourcePairs(sources, label, keyRule) {
  if (!Array.isArray(sources)) throw new Error(`[quantity-action] ${label} must be an array`)
  sources.forEach((source, index) => {
    exactKeys(source, ['sourceKey', 'sourceRecordHash'], `${label}[${index}]`)
    if (!SHA256_RE.test(String(source.sourceRecordHash)))
      throw new Error(`[quantity-action] ${label}[${index}].sourceRecordHash must be sha256 hex`)
    keyRule(source, `${label}[${index}]`)
    if (index > 0 && !(sources[index - 1].sourceKey < source.sourceKey))
      throw new Error(`[quantity-action] ${label} must be unique and sorted by sourceKey`)
  })
}

/**
 * The exact §2.4 certificate row grammar: every source is an immutable manifest version key
 * naming THIS certificate's (market, code, period), one per source kind, sorted; `complete`
 * pins both the official and the finmind manifest.
 */
export function assertQuantityActionCertificate(row) {
  exactKeys(
    row,
    ['code', 'domain', 'market', 'periodEnd', 'periodStart', 'sources', 'status'],
    'certificate'
  )
  if (row.domain !== QUANTITY_ACTION_DOMAIN)
    throw new Error('[quantity-action] certificate domain must be quantity-actions')
  if (row.market !== 'twse' && row.market !== 'tpex')
    throw new Error('[quantity-action] certificate market must be twse | tpex')
  if (!CODE_RE.test(String(row.code)))
    throw new Error(
      `[quantity-action] certificate code ${JSON.stringify(row.code)} is not a security code`
    )
  if (
    !isCalendarDate(row.periodStart) ||
    !isCalendarDate(row.periodEnd) ||
    !(row.periodStart <= row.periodEnd)
  )
    throw new Error(
      '[quantity-action] certificate period must be real calendar dates with periodStart ≤ periodEnd'
    )
  if (row.status !== 'complete' && row.status !== 'incomplete')
    throw new Error('[quantity-action] certificate status must be complete | incomplete')
  const kinds = new Set()
  assertSourcePairs(row.sources, 'certificate sources', (source, label) => {
    const locator = parseManifestVersionKey(source.sourceKey)
    if (!locator)
      throw new Error(
        `[quantity-action] ${label}.sourceKey must be an immutable manifest version key`
      )
    if (
      locator.market !== row.market ||
      locator.code !== row.code ||
      locator.periodStart !== row.periodStart ||
      locator.periodEnd !== row.periodEnd
    )
      throw new Error(`[quantity-action] ${label}.sourceKey names another (market, code, period)`)
    if (!isCalendarDate(locator.periodStart) || !isCalendarDate(locator.periodEnd))
      throw new Error(`[quantity-action] ${label}.sourceKey period is not real calendar dates`)
    if (kinds.has(locator.source))
      throw new Error(`[quantity-action] ${label}: a second ${locator.source} manifest`)
    kinds.add(locator.source)
  })
  if (
    row.status === 'complete' &&
    (row.sources.length !== 2 || !kinds.has('official') || !kinds.has('finmind'))
  )
    throw new Error(
      '[quantity-action] a complete certificate pins exactly the official and the finmind manifest'
    )
  return row
}

/**
 * The exact §2.4 corporateActions row grammar: the eventId spells the row's own fields, the
 * factor is a positive integer rational, and each source is the immutable RAW OBJECT the
 * event was read from (`sourceKey` is the key of `sourceRecordHash`), sorted and unique.
 */
export function assertCorporateActionEvent(row) {
  exactKeys(
    row,
    ['eventId', 'code', 'market', 'family', 'effectiveDate', 'numerator', 'denominator', 'sources'],
    'corporate action'
  )
  if (row.market !== 'twse' && row.market !== 'tpex')
    throw new Error('[quantity-action] event market must be twse | tpex')
  if (!CODE_RE.test(String(row.code)))
    throw new Error(
      `[quantity-action] event code ${JSON.stringify(row.code)} is not a security code`
    )
  if (!QUANTITY_ACTION_FAMILIES.includes(row.family))
    throw new Error(
      `[quantity-action] event family must be one of ${QUANTITY_ACTION_FAMILIES.join(' | ')}`
    )
  if (!isCalendarDate(row.effectiveDate))
    throw new Error('[quantity-action] event effectiveDate must be a real calendar date')
  if (!INTEGER_RE.test(String(row.numerator)) || !INTEGER_RE.test(String(row.denominator)))
    throw new Error(
      '[quantity-action] event numerator / denominator must be positive decimal integer strings'
    )
  // §1 v20: the factor is the gcd-reduced BigInt rational — one canonical byte form per value
  if (gcd(BigInt(row.numerator), BigInt(row.denominator)) !== 1n)
    throw new Error(
      `[quantity-action] event factor ${row.numerator}/${row.denominator} is not gcd-reduced`
    )
  // an identity factor is "no quantity change": that is the ABSENCE of an event (A = 0 rows are skipped upstream), never an event row
  if (row.numerator === row.denominator)
    throw new Error('[quantity-action] an event factor of 1/1 is not an event')
  const match = EVENT_ID_RE.exec(String(row.eventId))
  if (
    !match ||
    match[1] !== row.market ||
    match[2] !== row.code ||
    match[3] !== row.family ||
    match[4] !== row.effectiveDate
  )
    throw new Error(
      `[quantity-action] eventId ${JSON.stringify(row.eventId)} does not spell the row's market:code:family:effectiveDate`
    )
  assertSourcePairs(row.sources, 'event sources', (source, label) => {
    if (source.sourceKey !== getRawObjectKey(source.sourceRecordHash))
      throw new Error(
        `[quantity-action] ${label}.sourceKey must be the raw object key of its sourceRecordHash`
      )
  })
  if (row.sources.length !== 2)
    throw new Error('[quantity-action] an event pins exactly its official and FinMind raw objects')
  return row
}

/** `a_{i,t}` = Π numerator/denominator over the events of one code in `(prevDate, observationDate]`, in `(effectiveDate, family, eventId)` order; no event = 1/1 */
export function quantityFactorFor(corporateActions, { code, prevDate, observationDate }) {
  let factor = ONE
  const events = corporateActions.filter(
    (event) =>
      event.code === code &&
      event.effectiveDate > prevDate &&
      event.effectiveDate <= observationDate
  )
  events.sort((a, b) =>
    a.effectiveDate !== b.effectiveDate
      ? a.effectiveDate < b.effectiveDate
        ? -1
        : 1
      : a.family !== b.family
        ? a.family < b.family
          ? -1
          : 1
        : a.eventId < b.eventId
          ? -1
          : 1
  )
  for (const event of events)
    factor = multiply(factor, {
      numerator: BigInt(event.numerator),
      denominator: BigInt(event.denominator),
    })
  return {
    numerator: factor.numerator.toString(10),
    denominator: factor.denominator.toString(10),
    events: events.map((event) => event.eventId),
  }
}
