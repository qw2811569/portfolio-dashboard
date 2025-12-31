// @ts-check
/**
 * Single authority for `emptyReason → user-facing sentence` on the news
 * surfaces (Codex R6 on #1112): `IndustryNewsCard` and `CanonicalNewsSurface`
 * used to carry two hand-rolled copies of this table, and every new reason
 * (`cap-truncated`, `coverage-inconsistent`, …) had to be added twice — or was
 * added once and fell into the other surface's "no stock-specific news"
 * fallback, which asserts an absence the producer knows is false.
 *
 * `check:news-empty-reason-copy` fails any module under `src/` other than this one
 * that NAMES a news reason (identifier / member / key / string / JSX prop) or carries
 * one of these sentences inline, and pins this module's named-export surface (Codex
 * R16 / R18 on #1112). That is the whole guarantee: a name-based gate. It does not
 * prove a raw value cannot leave this module by another road (a global, a shared
 * mutable object, a callback — Codex R20), and the raw-bearing coverage payload still
 * passes through `NewsPanel` before the adapter below sees it; reflection is the
 * stated residual.
 *
 * Contract (Codex R8 on #1112): a KNOWN reason returns its sentence; an UNKNOWN
 * non-empty reason returns the fail-closed sentence below (the producer stamped
 * a reason this build does not know yet, so nothing about presence or absence
 * of news can be claimed); only a null / empty reason returns `null`, and that
 * is the one case a surface answers with its own no-reason fallback.
 */

import { getRelatedStockCode } from './newsItemContract.js'

/** @type {Readonly<Record<string, (name: string) => string>>} */
export const NEWS_EMPTY_REASON_COPY = Object.freeze({
  'no-google-results': (name) => `Google 新聞沒有找到 ${name} 的近期內容。`,
  'all-hard-filtered': () => '找到的內容都是論壇貼文，已自動過濾。',
  'window-filtered-out': (name) =>
    `系統找到 ${name} 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。`,
  'no-finmind-news': (name) => `FinMind 沒有 ${name} 的近期新聞。`,
  'instrument-excluded': (name) => `${name} 是 ETF / 權證 / 指數，目前不在新聞蒐集名單。`,
  // #1084 / #1111: the producer's counters contradict each other (or two raw rows for
  // one canonical code disagree); say so instead of vouching for an absence nobody
  // can confirm.
  'coverage-inconsistent': (name) => `${name} 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。`,
  // #1081: the producer fetched rows for this stock and the global cap cut every
  // one of them; the generic fallback would assert an absence.
  'cap-truncated': (name) =>
    `系統有抓到 ${name} 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。`,
})

export const NEWS_EMPTY_REASONS = Object.freeze(Object.keys(NEWS_EMPTY_REASON_COPY))

/**
 * Fail-closed sentence for a reason this build does not know: it must not
 * claim there is no news, nor that there are only reminders.
 * @param {string} name
 */
export const renderNewsEmptyReasonUnknownCopy = (name) =>
  `新聞蒐集狀態未知，暫時無法確認 ${name} 是否有相關新聞。`

/**
 * @param {unknown} emptyReason
 * @param {unknown} stockName
 * @returns {string | null} the sentence for a known reason, the fail-closed
 *   sentence for an unknown non-empty reason, `null` only for no reason at all
 */
export function getNewsEmptyReasonCopy(emptyReason, stockName) {
  const reason = String(emptyReason || '').trim()
  if (!reason) return null
  const render = Object.prototype.hasOwnProperty.call(NEWS_EMPTY_REASON_COPY, reason)
    ? NEWS_EMPTY_REASON_COPY[reason]
    : renderNewsEmptyReasonUnknownCopy
  return render(String(stockName || '').trim() || '本檔')
}

/**
 * BOUNDARY ADAPTER (Codex R16 / R20 on #1112, 鐵律 16 D3): the one place a news
 * reason reaches the UI — the news-feed coverage payload `NewsPanel` fetches — is
 * mapped to SENTENCES here, in the authority module, and the components receive
 * `emptyCopyByCode` / `emptyCopy`. The invariant is NAME-BASED: no module under
 * `src/` other than this one names a news reason (`check:news-empty-reason-copy`);
 * the raw-bearing payload itself still passes through `NewsPanel` on its way here.
 * The holdings drawer has NO news coverage in production (its dossier carries no
 * reason), so it has no adapter: its empty copy is state-only — wiring is #1128.
 */

/**
 * The news-feed coverage (`metadata.coverage.byStock[code].emptyReason` as the
 * request cache hands it to the panel; the raw response's `coverage.byStock` is
 * accepted too) → the sentence per held code (the code is the name the sentence
 * carries, as the stream surface always did).
 * @param {unknown} payload
 * @param {string[]} holdingCodes
 * @returns {Record<string, string | null>}
 */
export function newsEmptyCopyByCodeFromCoverage(payload, holdingCodes = []) {
  const p = /** @type {any} */ (payload)
  const byStock = p?.metadata?.coverage?.byStock ?? p?.coverage?.byStock
  if (!byStock || typeof byStock !== 'object' || Array.isArray(byStock)) return {}
  return Object.fromEntries(
    (Array.isArray(holdingCodes) ? holdingCodes : [])
      .map((code) => [code, selectCoverageRowForCanonicalCode(byStock, code)])
      .filter(([, row]) => row !== undefined)
      .map(([code, row]) => [code, getNewsEmptyReasonCopy(row?.emptyReason, code)])
  )
}

/**
 * The API keeps duplicate raw rows for the same canonical code (each has its own
 * provenance); the projection is order-independent (Codex R12 on #1111, ported into
 * the authority by #1112 — the panel may not name a reason): the row whose raw key
 * already IS the canonical spelling wins; otherwise every non-exact candidate must
 * agree on its reason, and a disagreement projects `coverage-inconsistent` (fail
 * closed) rather than whichever row the producer happened to write first.
 * @param {Record<string, any>} byStock
 * @param {string} canonicalCode
 */
function selectCoverageRowForCanonicalCode(byStock, canonicalCode) {
  if (Object.prototype.hasOwnProperty.call(byStock, canonicalCode)) return byStock[canonicalCode]
  const candidates = Object.entries(byStock)
    .filter(([rawKey]) => getRelatedStockCode(rawKey) === canonicalCode)
    .map(([, row]) => row)
  if (candidates.length === 0) return undefined
  const reasons = new Set(candidates.map((row) => String(row?.emptyReason || '').trim()))
  if (reasons.size === 1) return candidates[0]
  return { emptyReason: 'coverage-inconsistent' }
}
