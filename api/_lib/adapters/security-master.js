// @ts-check
/**
 * Security master for instrument identity (PR-HPI-2, decision §2.4 v20 `identity source`).
 *
 * `instrumentType ∈ {equity, etf, warrant, index, bond}` and `market ∈ {twse, tpex}` are
 * decided per CLASS from these sources, never from what a code looks like:
 *
 * | class          | source(s)                                                        |
 * |----------------|------------------------------------------------------------------|
 * | equity / twse  | FinMind `TaiwanStockInfo` (type=twse) × TWSE listed catalog      |
 * | equity / tpex  | FinMind `TaiwanStockInfo` (type=tpex) — single-source authority   |
 * | etf            | FinMind `TaiwanStockInfo` (industry_category ∈ ETF classes) — single-source |
 * | index          | FinMind `TaiwanStockInfo` (industry_category ∈ index classes) — single      |
 * | warrant        | FinMind `TaiwanStockInfoWithWarrant` — single-source authority    |
 * | bond           | no source → always `instrument_identity_uncertified`             |
 *
 * `equity/twse` five-row matrix: both agree → certified; type conflict / market conflict /
 * FinMind-only / TWSE-only → `instrument_identity_uncertified` (one-side-missing is the same
 * reason). A source that could not be FETCHED is `identity_source_unavailable` for the whole
 * batch — never "missing" for a code.
 *
 * A code's rows are its HISTORY: FinMind keeps one row per (date, category), so a company that
 * moved from emerging to TPEx to TWSE carries rows of every market it ever had. Identity is
 * decided on the LATEST CLASSIFICATION only — the rows of the id's latest valid `date` (Codex
 * R15 on PR-HPI-2: 163 of 3148 ids in the 2026-09-10 capture have more than one market in
 * their history; 6438 tpex→twse, 6914 emerging→twse, 6423 emerging→twse→tpex, 6589 tpex→twse).
 * Index rows carry no date (`"None"`): an id with no dated row at all keeps all its rows.
 *
 * "Latest classification" is NOT "current membership" (Codex R17, decision v22): for
 * `equity/twse` membership is proven by the TWSE listed catalog intersection; for
 * `equity/tpex` v20 names FinMind as the single source and there is no TPEx member catalog in
 * scope, so a code whose latest rows are years old (6238: 2020-06-13) is still certified
 * `equity/tpex` — the accepted stale-member risk, pinned by test, not hidden.
 * The class of a code is decided by an EXPLICIT map over the source's own category strings
 * (`FINMIND_CATEGORY_CLASSES`, live 2026-09-10 — the TPEx ETF rows say `上櫃指數股票型基金(ETF)` /
 * `上櫃ETF`, the two market indices say `大盤`, sector indices say `Index`); a category outside
 * the map is an equity sector. The id grammar is class-specific: securities carry a numeric
 * code, indices carry the source's own token (`TAIEX`, `TPEx`). A historical `stock_name`
 * change is NOT an identity conflict (the identity row carries no name); a code whose rows
 * fall in two different CLASSES is. ETN / 受益證券 / 存託憑證 are real classes with no
 * applicability matrix in v20, so they are `instrument_identity_uncertified` by name.
 *
 * Pure: the resolver takes already-fetched rows; `loadSecurityMaster` is the only I/O and
 * takes its fetchers by injection.
 *
 * #15 (decision 2026-10-03): "could not be fetched" means a RECOGNISABLE transient failure
 * (`classifySourceFailure`). A permanent one — an unsupported dataset key, a bare TypeError, a
 * schema / shape failure, an HTTP 4xx — throws `SecurityMasterContractError` (the runner's bug,
 * class 1, not retried) instead of reading as a source outage.
 */
import { isFinMindContractError, isFinMindQuotaError } from '../finmind-errors.js'
import { TRANSIENT_NETWORK_CODES, isAbortShape, isTransientIoShape } from '../io-transient.js'
import { hashRecord } from '../jcs.js'

export const INSTRUMENT_TYPES = Object.freeze(['equity', 'etf', 'warrant', 'index', 'bond'])
export const MARKETS = Object.freeze(['twse', 'tpex'])
export const IDENTITY_UNCERTIFIED = 'instrument_identity_uncertified'
export const IDENTITY_SOURCE_UNAVAILABLE = 'identity_source_unavailable'
export const FINMIND_STOCK_INFO = 'finmind:TaiwanStockInfo'
export const FINMIND_STOCK_INFO_WITH_WARRANT = 'finmind:TaiwanStockInfoWithWarrant'
/** registry keys for `queryFinMindDataset` (TaiwanStockInfo / TaiwanStockInfoWithWarrant) */
export const SECURITY_MASTER_DATASET_KEYS = Object.freeze({
  stockInfo: 'stockInfo',
  warrants: 'stockInfoWithWarrant',
})
export const TWSE_LISTED_CATALOG = 'twse:t187ap03_L'

const CODE_RE = /^[0-9]{4,6}[A-Z]?[0-9]?$/u
const INDEX_ID_RE = /^[A-Za-z0-9]{2,32}$/u

/** exact FinMind `industry_category` strings per class (anything else is an equity sector) */
export const FINMIND_CATEGORY_CLASSES = Object.freeze({
  etf: Object.freeze(['ETF', '上櫃ETF', '上櫃指數股票型基金(ETF)']),
  etn: Object.freeze(['ETN', '指數投資證券(ETN)']),
  index: Object.freeze(['Index', '大盤']),
  beneficiaryCertificate: Object.freeze(['受益證券']),
  depositaryReceipt: Object.freeze(['存託憑證']),
})
/** a category that classes nothing (a catch-all row in the source) */
const CATEGORY_NO_CLASS = Object.freeze(['所有證券', ''])

function scalar(value) {
  return typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : ''
}

/** a numeric security code (equity / etf / warrant / …), uppercased; '' when not one */
export function normalizeSecurityCode(value) {
  const text = scalar(value).toUpperCase()
  return CODE_RE.test(text) ? text : ''
}

/**
 * Any instrument id the master can name: a security code (normalized) or an index token
 * kept verbatim (`TAIEX`, `TPEx` — the source's own casing IS the id). '' when neither.
 */
export function normalizeInstrumentId(value) {
  const code = normalizeSecurityCode(value)
  if (code) return code
  const text = scalar(value)
  return INDEX_ID_RE.test(text) ? text : ''
}

/** the id grammar of a class: indices carry a token, every other class a security code */
export function isCanonicalInstrumentCode(code, instrumentType) {
  if (typeof code !== 'string') return false
  if (instrumentType === 'index')
    return INDEX_ID_RE.test(code) && !CODE_RE.test(code) && normalizeInstrumentId(code) === code
  return normalizeSecurityCode(code) === code
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u

/** a FinMind `date` that is a real calendar day (UTC round-trip), else '' (`"None"` on index rows) */
function validRowDate(value) {
  const text = scalar(value)
  if (!ISO_DATE_RE.test(text)) return ''
  const parsed = new Date(`${text}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : ''
}

/** the FinMind `TaiwanStockInfo` row grammar (set-valued `industry_category` per id), ALL history */
function stockInfoRowsFor(rows, id) {
  return (Array.isArray(rows) ? rows : []).filter(
    (row) => row && normalizeInstrumentId(row.stock_id) === id
  )
}

/**
 * The LATEST CLASSIFICATION of an id: the rows dated on its latest valid `date`. Undated rows
 * are dropped whenever a dated row exists; an id with no dated row keeps every row. Says
 * nothing about whether the id is still listed today (see the module note).
 * @param {any[]} rows
 */
export function latestClassificationRows(rows) {
  const dated = rows
    .map((row) => ({ row, date: validRowDate(row?.date) }))
    .filter((entry) => entry.date)
  if (dated.length === 0) return rows
  const latest = dated.reduce((max, entry) => (entry.date > max ? entry.date : max), '')
  return dated.filter((entry) => entry.date === latest).map((entry) => entry.row)
}

/** the class a single category string names */
export function classOfFinMindCategory(category) {
  const text = scalar(category)
  if (CATEGORY_NO_CLASS.includes(text)) return null
  for (const [cls, names] of Object.entries(FINMIND_CATEGORY_CLASSES))
    if (names.includes(text)) return cls
  return 'equity'
}

function uniform(values) {
  const set = new Set(values)
  return set.size === 1 ? [...set][0] : null
}

/**
 * Classify one code from the FinMind rows only (no cross-check yet).
 * @returns {{ ok: true, market: string, instrumentType: string, rows: any[] } | { ok: false, why: string }}
 */
function classifyFromFinMind(id, { stockInfoRows, warrantRows }) {
  // history → latest classification: identity is judged (and hashed) on the latest dated rows only
  const matched = latestClassificationRows(stockInfoRowsFor(stockInfoRows, id))
  const warrants = latestClassificationRows(stockInfoRowsFor(warrantRows, id))
  if (matched.length === 0 && warrants.length === 0)
    return { ok: false, why: 'not in TaiwanStockInfo nor TaiwanStockInfoWithWarrant' }
  if (matched.length > 0) {
    const market = uniform(matched.map((row) => scalar(row.type).toLowerCase()))
    if (!market || !MARKETS.includes(market))
      return {
        ok: false,
        why: `TaiwanStockInfo type is not a single supported market (${[...new Set(matched.map((row) => scalar(row.type)))].join('|') || 'none'})`,
      }
    // a code's rows may sit in several sectors (2330: 半導體業 + 電子工業) and its name may have
    // changed over time (6763: 綠界科技 / 綠界科技*) — neither is an identity conflict; two different
    // CLASSES (an ETF row and a sector row for the same code) is
    const classes = [
      ...new Set(
        matched.map((row) => classOfFinMindCategory(row.industry_category)).filter(Boolean)
      ),
    ]
    if (classes.length === 0)
      return {
        ok: false,
        why: 'TaiwanStockInfo carries no classifiable industry_category for the code',
      }
    if (classes.length > 1)
      return {
        ok: false,
        why: `TaiwanStockInfo classes diverge across rows (${classes.join('|')}: ${[...new Set(matched.map((row) => scalar(row.industry_category)))].join('|')})`,
      }
    const [instrumentType] = classes
    if (!INSTRUMENT_TYPES.includes(instrumentType))
      return {
        ok: false,
        why: `${instrumentType} is a real class with no applicability matrix in v20 (${[...new Set(matched.map((row) => scalar(row.industry_category)))].join('|')})`,
      }
    if (!isCanonicalInstrumentCode(id, instrumentType))
      return { ok: false, why: `${JSON.stringify(id)} is not a canonical ${instrumentType} id` }
    return { ok: true, market, instrumentType, rows: matched }
  }
  // warrant-only: present in the WithWarrant dataset, absent from TaiwanStockInfo
  const market = uniform(warrants.map((row) => scalar(row.type).toLowerCase()))
  if (!market || !MARKETS.includes(market))
    return {
      ok: false,
      why: `TaiwanStockInfoWithWarrant type is not a single supported market (${[...new Set(warrants.map((row) => scalar(row.type)))].join('|') || 'none'})`,
    }
  return { ok: true, market, instrumentType: 'warrant', rows: warrants }
}

/**
 * Resolve ONE code against already-fetched sources.
 * @param {unknown} code
 * @param {{ stockInfoRows: any[], warrantRows: any[], twseCatalogRows: Array<{ code: string }> }} sources
 * @returns {{ status: 'certified', identity: { code: string, market: string, instrumentType: string, sourceKey: string, sourceRecordHash: string } } | { status: 'uncertified', reason: string, code: string, why: string }}
 */
export function resolveInstrumentIdentity(code, sources) {
  const normalized = normalizeInstrumentId(code)
  if (!normalized)
    return {
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
      code: scalar(code),
      why: 'not an instrument id (security code or index token)',
    }
  const finmind = classifyFromFinMind(normalized, sources)
  if (!finmind.ok)
    return {
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
      code: normalized,
      why: finmind.why,
    }
  const twseRows = (Array.isArray(sources.twseCatalogRows) ? sources.twseCatalogRows : []).filter(
    (row) => row && normalizeSecurityCode(row.code) === normalized
  )
  if (finmind.instrumentType === 'equity' && finmind.market === 'twse') {
    // cross-checked class: both sources must carry the code and agree
    if (twseRows.length === 0)
      return {
        status: 'uncertified',
        reason: IDENTITY_UNCERTIFIED,
        code: normalized,
        why: 'FinMind-only: not in the TWSE listed catalog',
      }
    return certified(normalized, finmind, `${FINMIND_STOCK_INFO}+${TWSE_LISTED_CATALOG}`, {
      finmind: finmind.rows,
      twse: twseRows,
    })
  }
  if (
    finmind.instrumentType !== 'equity' &&
    finmind.instrumentType !== 'warrant' &&
    twseRows.length > 0
  ) {
    // the TWSE LISTED-COMPANY catalog carries a code FinMind classes as etf / index: type conflict
    return {
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
      code: normalized,
      why: `type conflict: FinMind says ${finmind.instrumentType}, the TWSE listed-company catalog carries the code`,
    }
  }
  if (finmind.instrumentType === 'equity' && finmind.market === 'tpex' && twseRows.length > 0) {
    // a TPEx equity that the TWSE listed catalog ALSO carries is a market conflict
    return {
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
      code: normalized,
      why: 'market conflict: FinMind says tpex, the TWSE listed catalog carries the code',
    }
  }
  const sourceKey =
    finmind.instrumentType === 'warrant' ? FINMIND_STOCK_INFO_WITH_WARRANT : FINMIND_STOCK_INFO
  return certified(normalized, finmind, sourceKey, { finmind: finmind.rows })
}

function certified(code, finmind, sourceKey, bundle) {
  return {
    status: 'certified',
    identity: Object.freeze({
      code,
      market: finmind.market,
      instrumentType: finmind.instrumentType,
      sourceKey,
      sourceRecordHash: hashRecord(bundle),
    }),
  }
}

/**
 * A TWSE-only code (in the listed catalog, absent from FinMind) is ALSO uncertified; the
 * resolver above reports it through `classifyFromFinMind` ('not in TaiwanStockInfo …').
 * This helper exists so a caller can see the five-row matrix outcome by name.
 * @returns {'both-agree' | 'type-conflict' | 'market-conflict' | 'finmind-only' | 'twse-only' | 'neither'}
 */
export function classifyTwseEquityMatrix(code, sources) {
  const normalized = normalizeInstrumentId(code)
  const finmind = classifyFromFinMind(normalized, sources)
  const inTwse = (Array.isArray(sources.twseCatalogRows) ? sources.twseCatalogRows : []).some(
    (row) => row && normalizeSecurityCode(row.code) === normalized
  )
  if (!finmind.ok) return inTwse ? 'twse-only' : 'neither'
  if (finmind.instrumentType !== 'equity') return inTwse ? 'type-conflict' : 'finmind-only'
  if (finmind.market !== 'twse') return inTwse ? 'market-conflict' : 'finmind-only'
  return inTwse ? 'both-agree' : 'finmind-only'
}

/**
 * Resolve a batch. Every code gets a row; `uncertified` codes are listed by reason.
 * @param {unknown[]} codes
 * @param {{ stockInfoRows: any[], warrantRows: any[], twseCatalogRows: Array<{ code: string }> }} sources
 */
export function buildInstrumentIdentities(codes, sources) {
  const identities = []
  const uncertified = []
  for (const code of [
    ...new Set(
      (Array.isArray(codes) ? codes : []).map(
        (value) => normalizeInstrumentId(value) || scalar(value)
      )
    ),
  ].sort()) {
    const result = resolveInstrumentIdentity(code, sources)
    if (result.status === 'certified') identities.push(result.identity)
    else uncertified.push({ code: result.code, why: result.why })
  }
  return Object.freeze({
    identities: Object.freeze(identities),
    uncertified: Object.freeze(uncertified),
  })
}

/** how far a transport error's `cause` chain is followed (Node's fetch: TypeError('fetch failed') → cause) */
const CAUSE_DEPTH = 4
/**
 * Transport codes recognised INSIDE a fetch TypeError's cause chain — source-only (Codex R8 (c)): the §3.1 four,
 * plus undici's exact connect-refused / socket-closed / connect-timeout codes, which fetch reports as
 * `TypeError('fetch failed', { cause })`. The storage classifier's set (`io-transient.js`) is unchanged.
 */
const SOURCE_TRANSPORT_CAUSE_CODES = Object.freeze([
  ...TRANSIENT_NETWORK_CODES,
  'ECONNREFUSED',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** `DOMException.TIMEOUT_ERR`: the code `AbortSignal.timeout`'s reason carries */
const DOM_TIMEOUT_ERR = 23
/**
 * A source's own timeout tag: the FinMind request signal's TimeoutError (a DOMException, code 23),
 * the TWSE adapter's TimeoutError (`reason: 'timeout'`). By tag, not `instanceof DOMException`: the
 * runtime's internal DOMException need not be the global one (a test realm, a polyfill). The code 23
 * identifies the producer only — it is never read as a status. A message that merely says "timeout"
 * is not a tag.
 * @param {any} error
 */
function isSourceTimeout(error) {
  return (
    error?.name === 'TimeoutError' && (error.code === DOM_TIMEOUT_ERR || error.reason === 'timeout')
  )
}

/**
 * A bounded, cycle-safe walk of `error.cause` for a transport code (`SOURCE_TRANSPORT_CAUSE_CODES`), an
 * abort or a source timeout.
 * A status in the chain does not count — a wrapper's cause may carry an adapter's synthetic 500.
 * @param {any} error
 */
function causeIsTransport(error) {
  const seen = new Set([error])
  let current = error?.cause
  for (let depth = 0; depth < CAUSE_DEPTH; depth += 1) {
    if (!current || typeof current !== 'object' || seen.has(current)) return false
    seen.add(current)
    if (
      SOURCE_TRANSPORT_CAUSE_CODES.includes(String(current.code ?? '')) ||
      isAbortShape(current) ||
      isSourceTimeout(current)
    )
      return true
    current = current.cause
  }
  return false
}

/**
 * Classify one source failure (#15). `transient` (the batch is `identity_source_unavailable`,
 * class 2, retried) only when recognisable, in this order — producer-qualified, never message text:
 *   1. FinMind contract codes (`upstream_schema_error` / `upstream_payload_malformed`, status null)
 *      → permanent, before anything below could read them;
 *   2. FinMind quota / lock, code AND its status (`rate_limited` 402 / 429, `rate_limited_cached`
 *      402 / 429, `governor_blocked` 429 — `isFinMindRateLimitError` misses the last) → transient;
 *   3. a source timeout tag, then the decision §3.1 shape (network code, abort, HTTP 429 / 5xx);
 *   4. a `TypeError` (Node fetch's 'fetch failed') whose cause chain carries a transport code
 *      (the §3.1 four + ECONNREFUSED / UND_ERR_SOCKET / UND_ERR_CONNECT_TIMEOUT), an abort or a
 *      timeout → transient; a bare TypeError stays permanent.
 * Everything else is permanent. HTTP 408 / 425 are not added (decision §3.1 does not list them).
 * @param {unknown} error
 * @returns {'transient' | 'permanent'}
 */
export function classifySourceFailure(error) {
  if (!error || typeof error !== 'object') return 'permanent'
  if (isFinMindContractError(error)) return 'permanent'
  if (isFinMindQuotaError(error)) return 'transient'
  if (isSourceTimeout(error) || isTransientIoShape(error)) return 'transient'
  if (error instanceof TypeError && causeIsTransport(error)) return 'transient'
  return 'permanent'
}

/** @param {any} error */
const failureCode = (error) =>
  typeof error?.code === 'string' && error.code ? error.code : String(error?.name || 'Error')
/** @param {any} error */
const messageOf = (error) => String(error?.message ?? error)

/**
 * A permanent source failure (#15): thrown by `loadSecurityMaster`, never returned as
 * `unavailable`. It has no status / code of its own — nothing a transient classifier could read —
 * and its `cause` is the first failure in source order. The runner maps it to `runner_bug`
 * (class 1); `withDeadline` keeps it over its own timeout only where the caller opts in.
 */
export class SecurityMasterContractError extends Error {
  /** @param {Array<{ source: string, error: any }>} failures permanent failures, in source order */
  constructor(failures) {
    const described = failures.map(({ source, error }) => ({
      source,
      code: failureCode(error),
      message: messageOf(error),
    }))
    super(
      `security master: ${described.map((f) => `${f.source}: ${f.code}: ${f.message}`).join('; ')}`,
      { cause: failures[0]?.error }
    )
    this.name = 'SecurityMasterContractError'
    this.failures = Object.freeze(described)
  }
}

/**
 * @typedef {{ rows: any[] }} SourceRows
 * @typedef {{ kind: 'transient' | 'permanent', error: any }} SourceFailure
 */

/**
 * A settled source's rows, checked the moment it settles: no rows is a permanent shape failure.
 * @param {any} payload
 * @param {string} source
 * @returns {SourceRows | SourceFailure}
 */
function rowsOf(payload, source) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : null
  if (rows) return { rows }
  const error = Object.assign(new Error(`${source}: response carries no rows`), { code: 'no_rows' })
  return { kind: 'permanent', error }
}

/**
 * Wait for `settled`, or stop waiting as soon as `signal` aborts (aborted on entry included).
 * @param {Promise<unknown>} settled
 * @param {AbortSignal | null} signal
 * @returns {Promise<void>}
 */
function settledOrAborted(settled, signal) {
  if (!signal) return settled.then(() => undefined)
  return new Promise((resolve) => {
    const onAbort = () => resolve(undefined)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    settled.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(undefined)
    })
  })
}

/** @param {string} why */
const unavailable = (why) => ({
  ok: /** @type {false} */ (false),
  reason: IDENTITY_SOURCE_UNAVAILABLE,
  why,
})

/**
 * The only I/O: fetch the three sources (#15, decision 2026-10-03).
 *   - Each source is checked the moment it settles (a rejection is classified, a payload's rows
 *     checked), so a malformed payload is seen even when another source failed transiently.
 *   - Any observed PERMANENT failure throws `SecurityMasterContractError` — whatever the others did.
 *   - Otherwise a transient failure is `identity_source_unavailable` for the whole batch (not
 *     "missing" for a code).
 *   - The wait is cancellable: when `deps.signal` aborts, the batch is decided from what was observed
 *     so far (nothing permanent → unavailable), without waiting for a source that ignores the
 *     signal; the late settlements are still handled. Same-rank failures are reported in the fixed
 *     source order (stockInfo → warrants → catalog), never the settle order.
 * @param {{ queryFinMindDatasetImpl: (datasetKey: string, options?: any) => Promise<{ data?: any[] } | any[]>, fetchListedStocksCatalogImpl: (options?: any) => Promise<Array<{ code: string }>>, fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal | null }} deps
 * @returns {Promise<{ ok: true, sources: { stockInfoRows: any[], warrantRows: any[], twseCatalogRows: any[] } } | { ok: false, reason: string, why: string }>}
 */
export async function loadSecurityMaster(deps) {
  const {
    queryFinMindDatasetImpl,
    fetchListedStocksCatalogImpl,
    fetchImpl,
    timeoutMs,
    signal = null,
  } = deps
  if (signal?.aborted) return unavailable(`aborted before fetching: ${messageOf(signal.reason)}`)
  /** @type {Array<[string, () => Promise<any>]>} */
  const sources = [
    // governor registry keys (src/lib/dataAdapters/finmindDatasetRegistry.js), not FinMind names:
    // `TaiwanStockInfo` is not a key, so the governor rejected it as unsupported on every run
    [
      'TaiwanStockInfo',
      () =>
        queryFinMindDatasetImpl(SECURITY_MASTER_DATASET_KEYS.stockInfo, {
          fetchImpl,
          timeoutMs,
          signal,
        }),
    ],
    [
      'TaiwanStockInfoWithWarrant',
      () =>
        queryFinMindDatasetImpl(SECURITY_MASTER_DATASET_KEYS.warrants, {
          fetchImpl,
          timeoutMs,
          signal,
        }),
    ],
    ['twse listed catalog', () => fetchListedStocksCatalogImpl({ fetchImpl, timeoutMs, signal })],
  ]
  /** @type {Array<SourceRows | SourceFailure | null>} null = not settled yet */
  const observed = sources.map(() => null)
  const settled = Promise.all(
    sources.map(([source, fetchSource], index) =>
      Promise.resolve()
        .then(fetchSource)
        .then(
          (payload) => {
            observed[index] = rowsOf(payload, source)
          },
          (error) => {
            observed[index] = { kind: classifySourceFailure(error), error }
          }
        )
    )
  )
  await settledOrAborted(settled, signal)

  /** @type {Array<{ source: string, kind: 'transient' | 'permanent', error: any }>} */
  const failures = []
  observed.forEach((entry, index) => {
    if (entry && 'kind' in entry) failures.push({ source: sources[index][0], ...entry })
  })
  const permanent = failures.filter((failure) => failure.kind === 'permanent')
  if (permanent.length > 0) throw new SecurityMasterContractError(permanent)
  if (failures.length > 0)
    return unavailable(
      failures.map(({ source, error }) => `${source}: ${messageOf(error)}`).join('; ')
    )
  const [stockInfo, warrants, catalog] = observed
  if (
    !stockInfo ||
    !warrants ||
    !catalog ||
    !('rows' in stockInfo) ||
    !('rows' in warrants) ||
    !('rows' in catalog)
  )
    return unavailable(`aborted: ${messageOf(signal?.reason)}`)
  return {
    ok: true,
    sources: {
      stockInfoRows: stockInfo.rows,
      warrantRows: warrants.rows,
      twseCatalogRows: catalog.rows,
    },
  }
}
