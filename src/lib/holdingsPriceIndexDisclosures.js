// @ts-check
// HPI §1.1 disclosure tokens → fixed copy, shared by the Overview card, the Dashboard hero and the
// Daily print (OVERVIEW 契約 4 / DASHBOARD 契約 5 / DAILY 契約 7). The admission function does not
// look at disclosures, so every consumer gates on `resolveHoldingsPriceIndexDisclosures` itself.

export const HPI_DISCLOSURE_ORDER = Object.freeze([
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
])

const COPY = Object.freeze({
  price_return_only: () => '只看持股價格',
  excludes_dividends_cash_and_flows: () => '不含股息、現金與入出金',
  excludes_warrants: (warrantCount) => `權證 ${warrantCount} 檔不計入`,
  previous_close_rebalance: () => '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
})

/**
 * The four disclosure lines in token order, or null when the payload's tokens are not exactly the
 * four §1.1 tokens in order (missing, repeated, unknown, reordered) or the warrant count is not a
 * non-negative integer. The warrant count is read from `coverage.excludedWarrantCount` only — the
 * reader counts it from the record (HPI v32); no consumer counts it.
 * @param {any} payload `/api/holdings-price-index` payload
 * @returns {{ token: string, text: string }[] | null}
 */
export function resolveHoldingsPriceIndexDisclosures(payload) {
  const tokens = payload?.disclosures
  if (!Array.isArray(tokens) || tokens.length !== HPI_DISCLOSURE_ORDER.length) return null
  if (tokens.some((token, index) => token !== HPI_DISCLOSURE_ORDER[index])) return null
  const warrantCount = payload?.coverage?.excludedWarrantCount
  if (!Number.isInteger(warrantCount) || warrantCount < 0) return null
  return HPI_DISCLOSURE_ORDER.map((token) => ({ token, text: COPY[token](warrantCount) }))
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u

/** A real `YYYY-MM-DD` calendar date (2026-02-30 is not); every HPI date shown to a user passes this. */
export function isHpiCalendarDate(value) {
  const match = typeof value === 'string' ? ISO_DATE.exec(value) : null
  if (!match) return false
  const [, y, m, d] = match.map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}
