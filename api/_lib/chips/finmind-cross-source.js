// @ts-check

/**
 * Phase 2 cross-source reconcile — shared FinMind row transforms + chip-metric
 * derivation, used by BOTH the `/api/finmind` route (`api/finmind.js`) and the
 * chips correctness cron (`scripts/chips-correctness-cron.mjs`).
 *
 * The transforms were extracted verbatim from `api/finmind.js` so there is ONE
 * implementation of the institutional bucketing (foreign / investment / dealer)
 * and the margin-balance mapping. A divergence here would make the cron's
 * cross-source check compare against a DIFFERENT aggregation than the live
 * endpoint and produce systematic false mismatches — keeping a single source of
 * truth eliminates that class of bug (Codex Round 2 review, decision recorded in
 * .tmp/chips-correctness/reconcile-design.md).
 *
 * The output wide rows (`{ date, foreign, investment, dealer }` for institutional,
 * `{ date, marginBalance, ... }` for margin) are exactly the shapes the chip
 * aggregators in `./aggregate.js` read, so `deriveFinmindChipMetrics` can reuse
 * `aggregateInstitutionalNet` / `aggregateMarginChangePct` unchanged — guaranteeing
 * the FinMind-derived inst/margin use the IDENTICAL 5-trading-day window + 股→張
 * conversion as the TWSE-derived values stored in the snapshot.
 */

import {
  aggregateInstitutionalNet,
  aggregateMarginChangePct,
  institutionalWindowDates,
  latestRowDate,
  marginWindowDates,
} from './aggregate.js'
// ROOT-A: balance fields must distinguish "0 餘額" from "FinMind didn't publish it".
// Use the canonical nullable parser (rejects ''/'-'/'N/A'/boolean/array/Date — a
// weaker local copies let Number('')===0 keep fabricating the −100% collapse).
import { toNullableNumber } from '../../../src/lib/numericUtils.js'

function sortByDateDesc(rows = []) {
  return [...rows].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
}

function normalizeInstitutionalName(name = '') {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
}

/**
 * Map a FinMind institutional participant `name` to one of three buckets.
 * IMPORTANT: foreign is checked BEFORE dealer so `Foreign_Dealer_*` rows land in
 * `foreign` (TWSE's 外資 net already includes foreign dealers). `Dealer_self` +
 * `Dealer_Hedging` both contain "dealer" → both sum into `dealer`, matching
 * TWSE T86's combined dealer-net column.
 *
 * @param {string} [name]
 * @returns {'foreign' | 'investment' | 'dealer' | null}
 */
export function getInstitutionalBucket(name = '') {
  const normalized = normalizeInstitutionalName(name)
  if (
    name.includes('外資') ||
    name.includes('陸資') ||
    normalized.includes('foreign') ||
    normalized.includes('overseas') ||
    normalized.includes('foreign_dealer')
  ) {
    return 'foreign'
  }
  if (name.includes('投信') || normalized.includes('investment_trust')) return 'investment'
  if (name.includes('自營') || normalized.includes('dealer')) {
    return 'dealer'
  }
  return null
}

/**
 * Pivot FinMind `TaiwanStockInstitutionalInvestorsBuySell` long rows
 * (`{ date, name, buy, sell }`, one per actor per date) into per-date wide rows
 * with net (`buy - sell`) summed into foreign / investment / dealer buckets.
 *
 * @param {Array<{ date?: string, name?: string, buy?: number|string, sell?: number|string }>} [rows]
 * @returns {Array<{ date: string, foreign: number, investment: number, dealer: number }>} newest→oldest
 */
export function transformInstitutionalRows(rows = []) {
  const byDate = {}
  for (const row of rows) {
    if (!row?.date) continue
    if (!byDate[row.date]) {
      byDate[row.date] = { date: row.date, foreign: 0, investment: 0, dealer: 0 }
    }
    const net = (toNullableNumber(row.buy) ?? 0) - (toNullableNumber(row.sell) ?? 0)
    const name = String(row.name || '')
    const bucket = getInstitutionalBucket(name)
    if (bucket) byDate[row.date][bucket] += net
  }
  return sortByDateDesc(Object.values(byDate))
}

/**
 * Normalize FinMind `TaiwanStockMarginPurchaseShortSale` rows into the shape the
 * chip aggregator reads. `marginBalance` ← `MarginPurchaseTodayBalance` (融資餘額,
 * NOT yesterday's balance, NOT short-sale balance).
 *
 * @param {Array<Record<string, any>>} [rows]
 * @returns {Array<{ date: string, marginBuy: number, marginSell: number, marginBalance: number | null, marginPrevBalance: number | null, shortBuy: number, shortSell: number, shortBalance: number | null, shortPrevBalance: number | null }>} newest→oldest
 */
export function transformMarginRows(rows = []) {
  return sortByDateDesc(
    rows.map((row) => ({
      date: row.date,
      // buy/sell: a present row with an untraded side is genuinely 0.
      marginBuy: toNullableNumber(row.MarginPurchaseBuy) ?? 0,
      marginSell: toNullableNumber(row.MarginPurchaseSell) ?? 0,
      // balances: missing = unknown (null), NOT 0 — see toNullableNumber above.
      marginBalance: toNullableNumber(row.MarginPurchaseTodayBalance),
      marginPrevBalance: toNullableNumber(row.MarginPurchaseYesterdayBalance),
      shortBuy: toNullableNumber(row.ShortSaleBuy) ?? 0,
      shortSell: toNullableNumber(row.ShortSaleSell) ?? 0,
      shortBalance: toNullableNumber(row.ShortSaleTodayBalance),
      shortPrevBalance: toNullableNumber(row.ShortSaleYesterdayBalance),
    }))
  )
}

/**
 * Derive the FinMind-side `inst` (法人 5 日累計, 張) + `margin` (融資 5 日變動, %)
 * for one stock from RAW FinMind rows, reusing the EXACT same aggregators the
 * snapshot's TWSE-derived record used. Also returns each metric's `asOf` (the
 * latest dated row it drew from) AND `asOfWindow` (the exact trading dates the
 * aggregation used) so the caller can require BOTH the latest date AND the full
 * window membership to equal the snapshot record's before treating the
 * cross-source delta as meaningful — a window with the same latest date but a
 * missing interior day is a coverage gap, not a data error.
 *
 * Pure: all I/O (the FinMind fetch + quota governor) lives in the cron.
 *
 * @param {Array<any>} institutionalRaw raw FinMind institutional rows
 * @param {Array<any>} marginRaw raw FinMind margin rows
 * @returns {{ inst: number|null, margin: number|null, asOf: { inst: string|null, margin: string|null }, asOfWindow: { inst: string[], margin: string[] } }}
 */
export function deriveFinmindChipMetrics(institutionalRaw, marginRaw) {
  const instRows = transformInstitutionalRows(
    Array.isArray(institutionalRaw) ? institutionalRaw : []
  )
  const marginRows = transformMarginRows(Array.isArray(marginRaw) ? marginRaw : [])
  return {
    inst: aggregateInstitutionalNet(instRows),
    margin: aggregateMarginChangePct(marginRows),
    asOf: {
      inst: latestRowDate(instRows),
      margin: latestRowDate(marginRows),
    },
    asOfWindow: {
      inst: institutionalWindowDates(instRows),
      margin: marginWindowDates(marginRows),
    },
  }
}
