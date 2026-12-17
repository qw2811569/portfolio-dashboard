// @ts-check

/**
 * FinMind dataset registry · Wave 6.0 cadence contract.
 *
 * Each dataset declares:
 *   - Existing fields (preserved for backward compatibility):
 *     - finmindDataset · requestKind · defaultWindowDays · defaultRequest
 *     - dossierRequest · includeInDossier · officialOnly
 *
 *   - Wave 6.0 additions (declarative metadata for temporal warmers):
 *     - cadence — how often this dataset publishes new data
 *     - publishWindowTPE — when (Asia/Taipei) the new data is expected
 *     - canonicalCacheRange — canonical date range for single-source-of-truth
 *       cache stitching (consumed by Wave 6.1 server cache)
 *     - statusTtlMs — how long a dataset's "ready" status remains valid
 *     - dependsOn — datasets that must be fresh before this one is computed
 *     - uiLabel — localized name for status / progress display
 *     - applicability — declarative rules for "is this dataset relevant now"
 *
 * Wave 6.0 is intentionally a configuration-only change. Wave 6.2 wires the
 * temporal warmers to consume these fields; Wave 6.3 surfaces them in the UI.
 *
 * Cadence vocabulary:
 *   - 'daily-trading'    — published every trading day, soon after market close
 *   - 'daily-continuous' — updates throughout the day (news / risk warnings)
 *   - 'weekly'           — once per week (e.g. shareholding)
 *   - 'monthly'          — once per month, fixed publish window (revenue day 10–15)
 *   - 'quarterly'        — once per quarter, on TWSE-mandated announcement dates
 *   - 'annual'           — once per year (dividend, dividend-result)
 *   - 'event-driven'     — triggered by external events (capital reduction, etc.)
 */

/**
 * @typedef {{ hour?: number, minute?: number, monthDays?: number[] }} PublishWindowTPE
 */

/**
 * @typedef {{ days?: number, months?: number, snapshot?: true }} CanonicalCacheRange
 */

/**
 * @typedef {{ tradingDayOnly?: boolean, monthDays?: number[], months?: number[] }} Applicability
 */

/**
 * @typedef {{ 'zh-TW': string, en: string }} UiLabelMap
 */

import { storageDateDaysAgo } from '../datetime.js'

const ONE_DAY_MS = 24 * 60 * 60 * 1000
const ONE_WEEK_MS = 7 * ONE_DAY_MS
const ONE_MONTH_MS = 31 * ONE_DAY_MS
// Quarterly TTL deliberately set under half-a-quarter so freshness expires
// before the next filing window opens (TWSE quarterly filings are due ~45
// days after the period end).
const HALF_QUARTER_MS = 45 * ONE_DAY_MS
const ONE_YEAR_MS = 366 * ONE_DAY_MS

export const FINMIND_DATASET_REGISTRY = Object.freeze({
  price: Object.freeze({
    key: 'price',
    finmindDataset: 'TaiwanStockPrice',
    requestKind: 'days',
    defaultWindowDays: 90,
    defaultRequest: Object.freeze({ days: 30 }),
    dossierRequest: Object.freeze({ days: 30 }),
    includeInDossier: false,
    cadence: 'daily-trading',
    publishWindowTPE: Object.freeze({ hour: 15, minute: 30 }),
    canonicalCacheRange: Object.freeze({ days: 20 }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '收盤價', en: 'Closing Price' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  adjustedPrice: Object.freeze({
    key: 'adjustedPrice',
    finmindDataset: 'TaiwanStockPriceAdj',
    requestKind: 'days',
    defaultWindowDays: 90,
    defaultRequest: Object.freeze({ days: 30 }),
    includeInDossier: false,
    cadence: 'daily-trading',
    publishWindowTPE: Object.freeze({ hour: 17, minute: 30 }),
    canonicalCacheRange: Object.freeze({ days: 90 }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '還原收盤價', en: 'Adjusted Closing Price' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  stockInfo: Object.freeze({
    key: 'stockInfo',
    finmindDataset: 'TaiwanStockInfo',
    requestKind: 'snapshot',
    defaultWindowDays: 0,
    defaultRequest: Object.freeze({ days: 1 }),
    // PR-3b-3: cron-only B2 catalog-identity input — the current security registry
    // snapshot (code/market/type/name) that certifies official corporate-action
    // coverage. Not a route/dossier source, so acquisitionOnly keeps generic
    // route/method consumers from advertising or selecting it (Codex N5 class).
    acquisitionOnly: true,
    includeInDossier: false,
    cadence: 'event-driven',
    // The registry snapshot is refreshed by FinMind daily pre-open; no strict window.
    publishWindowTPE: Object.freeze({ hour: 8, minute: 0 }),
    canonicalCacheRange: Object.freeze({ snapshot: true }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '證券基本資料', en: 'Security Registry' }),
    applicability: Object.freeze({}),
  }),
  stockInfoWithWarrant: Object.freeze({
    key: 'stockInfoWithWarrant',
    finmindDataset: 'TaiwanStockInfoWithWarrant',
    requestKind: 'snapshot',
    defaultWindowDays: 0,
    defaultRequest: Object.freeze({ days: 1 }),
    // PR-HPI-2 (decision §2.4 v20 identity source): the warrant class of the security
    // master — a warrant code is certified ONLY from this dataset, never from its code
    // shape. Server-side acquisition only (governor), like `stockInfo`; accepts `data_id`.
    acquisitionOnly: true,
    includeInDossier: false,
    cadence: 'event-driven',
    publishWindowTPE: Object.freeze({ hour: 8, minute: 0 }),
    canonicalCacheRange: Object.freeze({ snapshot: true }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '證券主檔（含權證）', en: 'Security Master (with warrants)' }),
    applicability: Object.freeze({}),
  }),
  // Price warmer only. Warrant summary's data_id selects the underlying,
  // so acquire the snapshot once and match the issue locally by stock_id.
  warrantSummary: Object.freeze({
    key: 'warrantSummary',
    finmindDataset: 'TaiwanStockInfoWithWarrantSummary',
    requestKind: 'snapshot',
    defaultWindowDays: 0,
    defaultRequest: Object.freeze({ days: 1 }),
    acquisitionOnly: true,
    includeInDossier: false,
    cadence: 'event-driven',
    publishWindowTPE: Object.freeze({ hour: 1, minute: 30 }),
    canonicalCacheRange: Object.freeze({ snapshot: true }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '權證標的對照表', en: 'Warrant Summary' }),
    applicability: Object.freeze({}),
  }),
  stockDelisting: Object.freeze({
    key: 'stockDelisting',
    finmindDataset: 'TaiwanStockDelisting',
    requestKind: 'snapshot',
    defaultWindowDays: 0,
    defaultRequest: Object.freeze({ days: 1 }),
    acquisitionOnly: true,
    includeInDossier: false,
    cadence: 'event-driven',
    publishWindowTPE: Object.freeze({ hour: 23, minute: 30 }),
    canonicalCacheRange: Object.freeze({ snapshot: true }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '股票下市櫃表', en: 'Stock Delistings' }),
    applicability: Object.freeze({}),
  }),
  institutional: Object.freeze({
    key: 'institutional',
    finmindDataset: 'TaiwanStockInstitutionalInvestorsBuySell',
    requestKind: 'days',
    defaultWindowDays: 90,
    defaultRequest: Object.freeze({ days: 30 }),
    dossierRequest: Object.freeze({ days: 20 }),
    cadence: 'daily-trading',
    // TWSE T86 typically available 16:30 (matches PUBLISH_SCHEDULE_TPE in
    // finmindPromptRuntime.js · source of truth · block trades complete by 20:00).
    publishWindowTPE: Object.freeze({ hour: 16, minute: 30 }),
    canonicalCacheRange: Object.freeze({ days: 20 }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '三大法人', en: 'Institutional Flow' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  margin: Object.freeze({
    key: 'margin',
    finmindDataset: 'TaiwanStockMarginPurchaseShortSale',
    requestKind: 'days',
    defaultWindowDays: 90,
    defaultRequest: Object.freeze({ days: 30 }),
    dossierRequest: Object.freeze({ days: 20 }),
    cadence: 'daily-trading',
    // Wave 6.4a R2 (2026-05-18): Codex R2 live-probed TWSE MI_MARGN at
    // 19:50 CST and 2026-05-18 still had no rows. The 18:00 plan assumed
    // TWSE published by 17:00-18:00; live evidence disproved it. Reverted
    // to 21:00 until live readiness can be empirically proven; otherwise an
    // 18:00 warmer would write empty-day markers to day-cache before TWSE
    // had today's data, poisoning subsequent cache_ok=1 reads.
    publishWindowTPE: Object.freeze({ hour: 21, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 20 }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '融資融券', en: 'Margin / Short' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  valuation: Object.freeze({
    key: 'valuation',
    finmindDataset: 'TaiwanStockPER',
    requestKind: 'days',
    defaultWindowDays: 365,
    defaultRequest: Object.freeze({ days: 365 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    cadence: 'daily-trading',
    // TWSE BWIBBU (PER/PBR/yield) publishes ~18:00.
    publishWindowTPE: Object.freeze({ hour: 18, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_DAY_MS,
    // finmindValuationAdapter.js fetches financials + revenue + price; PER TTM
    // computation normalizes quarterly statements via monthly revenue before
    // dividing by price — so all three are upstream deps.
    dependsOn: Object.freeze(['price', 'financials', 'revenue']),
    uiLabel: Object.freeze({ 'zh-TW': '估值（PER/PBR/殖利率）', en: 'Valuation' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  financials: Object.freeze({
    key: 'financials',
    finmindDataset: 'TaiwanStockFinancialStatements',
    requestKind: 'startDate',
    defaultWindowDays: 730,
    defaultRequest: Object.freeze({}),
    dossierRequest: Object.freeze({}),
    cadence: 'quarterly',
    publishWindowTPE: Object.freeze({ hour: 20, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 730 }),
    statusTtlMs: HALF_QUARTER_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '季報', en: 'Financial Statements' }),
    applicability: Object.freeze({}),
  }),
  balanceSheet: Object.freeze({
    key: 'balanceSheet',
    finmindDataset: 'TaiwanStockBalanceSheet',
    requestKind: 'startDate',
    defaultWindowDays: 730,
    defaultRequest: Object.freeze({}),
    dossierRequest: Object.freeze({}),
    cadence: 'quarterly',
    publishWindowTPE: Object.freeze({ hour: 21, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 730 }),
    statusTtlMs: HALF_QUARTER_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '資產負債表', en: 'Balance Sheet' }),
    applicability: Object.freeze({}),
  }),
  cashFlow: Object.freeze({
    key: 'cashFlow',
    finmindDataset: 'TaiwanStockCashFlowsStatement',
    requestKind: 'startDate',
    defaultWindowDays: 730,
    defaultRequest: Object.freeze({}),
    dossierRequest: Object.freeze({}),
    cadence: 'quarterly',
    publishWindowTPE: Object.freeze({ hour: 22, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 730 }),
    statusTtlMs: HALF_QUARTER_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '現金流量表', en: 'Cash Flow' }),
    applicability: Object.freeze({}),
  }),
  dividend: Object.freeze({
    key: 'dividend',
    finmindDataset: 'TaiwanStockDividend',
    requestKind: 'days',
    defaultWindowDays: 1825,
    defaultRequest: Object.freeze({ days: 1825 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    cadence: 'annual',
    publishWindowTPE: Object.freeze({ hour: 20, minute: 45 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_YEAR_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '配息', en: 'Dividend' }),
    // Ex-dividend season runs May–September in Taiwan; declarations cluster
    // in Jun–Aug, but tail events occur in May (early decl.) and Sep (late).
    applicability: Object.freeze({ months: [5, 6, 7, 8, 9] }),
  }),
  dividendResult: Object.freeze({
    key: 'dividendResult',
    finmindDataset: 'TaiwanStockDividendResult',
    requestKind: 'days',
    defaultWindowDays: 1825,
    defaultRequest: Object.freeze({ days: 1825 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    cadence: 'annual',
    publishWindowTPE: Object.freeze({ hour: 21, minute: 15 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_YEAR_MS,
    dependsOn: Object.freeze(['dividend']),
    uiLabel: Object.freeze({ 'zh-TW': '除權息結果', en: 'Dividend Result' }),
    applicability: Object.freeze({ months: [6, 7, 8, 9, 10] }),
  }),
  capitalReductionReferencePrice: Object.freeze({
    key: 'capitalReductionReferencePrice',
    finmindDataset: 'TaiwanStockCapitalReductionReferencePrice',
    requestKind: 'days',
    defaultWindowDays: 1825,
    defaultRequest: Object.freeze({ days: 1825 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    includeInDossier: false,
    cadence: 'event-driven',
    publishWindowTPE: Object.freeze({ hour: 18, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_YEAR_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '減資參考價', en: 'Capital Reduction' }),
    applicability: Object.freeze({}),
  }),
  split: Object.freeze({
    key: 'split',
    finmindDataset: 'TaiwanStockSplitPrice',
    requestKind: 'days',
    defaultWindowDays: 1825,
    defaultRequest: Object.freeze({ days: 1825 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    includeInDossier: false,
    // Cron-only total-return oracle input: fetched directly via the governor
    // (queryFinMindDataset), NOT served through the public /api/finmind route or the
    // generic source/method adapter registries (no route transform exists). Marking it
    // acquisitionOnly keeps those generic consumers from advertising/selecting a source
    // they cannot serve (Codex N5).
    acquisitionOnly: true,
    // 股票分割／併股參考價 (event-driven). Accepts data_id (per-stock). Needed by
    // total-return-calc B1 factor chain so a split (e.g. 0050 2025-06-18, raw
    // 188.65→47.16) is never mis-read as a −75% crash. Per decision doc
    // 2026-07-22-podcast-total-return-basis §強制接縫①.
    cadence: 'event-driven',
    publishWindowTPE: Object.freeze({ hour: 18, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_YEAR_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '分割參考價', en: 'Split Reference Price' }),
    applicability: Object.freeze({}),
  }),
  parValueChange: Object.freeze({
    key: 'parValueChange',
    finmindDataset: 'TaiwanStockParValueChange',
    requestKind: 'days',
    defaultWindowDays: 1825,
    defaultRequest: Object.freeze({ days: 1825 }),
    dossierRequest: Object.freeze({ days: 1825 }),
    includeInDossier: false,
    // Cron-only + whole-market (rejects data_id) — fetched via the governor with an
    // empty code. Not route-serviceable through /api/finmind or the generic adapters
    // (Codex N5); see `split` above.
    acquisitionOnly: true,
    // 面額變更參考價 (event-driven, whole-market). The FinMind API REJECTS data_id
    // for this dataset (400 "data_id don't provide") — callers must fetch the whole
    // table (governor drops an empty code) and filter by stock_id. The table is tiny
    // (~13 rows / 5y market-wide) so one whole-table fetch per reconciliation run is
    // cheap. Fields: before_close → after_ref_close. Per decision doc §強制接縫①.
    cadence: 'event-driven',
    wholeMarket: true,
    publishWindowTPE: Object.freeze({ hour: 18, minute: 0 }),
    canonicalCacheRange: Object.freeze({ days: 1825 }),
    statusTtlMs: ONE_YEAR_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '面額變更參考價', en: 'Par Value Change' }),
    applicability: Object.freeze({}),
  }),
  revenue: Object.freeze({
    key: 'revenue',
    finmindDataset: 'TaiwanStockMonthRevenue',
    requestKind: 'months',
    defaultWindowDays: 760,
    defaultRequest: Object.freeze({ months: 24 }),
    dossierRequest: Object.freeze({ months: 24 }),
    cadence: 'monthly',
    publishWindowTPE: Object.freeze({ hour: 19, minute: 30, monthDays: [10, 11, 12, 13, 14, 15] }),
    canonicalCacheRange: Object.freeze({ months: 24 }),
    statusTtlMs: ONE_MONTH_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '月營收', en: 'Monthly Revenue' }),
    applicability: Object.freeze({ monthDays: [10, 11, 12, 13, 14, 15] }),
  }),
  shareholding: Object.freeze({
    key: 'shareholding',
    finmindDataset: 'TaiwanStockShareholding',
    requestKind: 'days',
    defaultWindowDays: 120,
    defaultRequest: Object.freeze({ days: 120 }),
    dossierRequest: Object.freeze({ days: 90 }),
    // TaiwanStockShareholding is the daily 外資投資持股統計 (foreign
    // investment shareholding stat), published every trading day ~16:30
    // (matches PUBLISH_SCHEDULE_TPE source of truth · per twseShareholdingAdapter
    // line 323 "Fetch daily foreign shareholding").
    cadence: 'daily-trading',
    publishWindowTPE: Object.freeze({ hour: 16, minute: 30 }),
    canonicalCacheRange: Object.freeze({ days: 90 }),
    statusTtlMs: ONE_DAY_MS,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '外資持股', en: 'Foreign Shareholding' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
  holdingDistribution: Object.freeze({
    key: 'holdingDistribution',
    finmindDataset: 'TaiwanStockHoldingSharesPer',
    requestKind: 'days',
    // 集保股權分散 (TDCC weekly distribution). Published weekly (~Fri); a 45d window
    // guarantees ≥2 weekly points so we can compute a week-over-week 千張大戶 delta.
    defaultWindowDays: 45,
    defaultRequest: Object.freeze({ days: 45 }),
    dossierRequest: Object.freeze({ days: 45 }),
    cadence: 'weekly',
    // ~Fri evening publish; only hour/minute is modeled (registry has no weekday
    // field and we are NOT wiring a weekday status SLA this round — see design).
    publishWindowTPE: Object.freeze({ hour: 18, minute: 0 }),
    // statusTtlMs > 7d (NOT exactly a week) so a normal Friday-published week plus a
    // holiday / late-publish lag is not falsely flagged stale (1-c-ii design).
    statusTtlMs: 9 * ONE_DAY_MS,
    canonicalCacheRange: Object.freeze({ days: 45 }),
    // NOT in the dossier auto-include set, and intentionally NOT wired into the
    // status warmer / weekday-applicability SLA this round (podcast-cron only).
    includeInDossier: false,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '集保千張大戶分佈', en: 'Large-holder Distribution' }),
    applicability: Object.freeze({}),
  }),
  news: Object.freeze({
    key: 'news',
    finmindDataset: 'TaiwanStockNews',
    requestKind: 'days',
    defaultWindowDays: 21,
    defaultRequest: Object.freeze({ days: 21 }),
    dossierRequest: Object.freeze({ days: 14 }),
    cadence: 'daily-continuous',
    publishWindowTPE: Object.freeze({ hour: 9, minute: 0 }),
    // 90 days covers api/event-calendar.js worst-case `rangeDays`
    // (`Math.min(parseInt(range) || 30, 90)`) so the canonical news cache is a
    // true superset of all UI/API news consumers.
    canonicalCacheRange: Object.freeze({ days: 90 }),
    statusTtlMs: 30 * 60 * 1000,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '新聞', en: 'News' }),
    applicability: Object.freeze({}),
  }),
  risk: Object.freeze({
    key: 'risk',
    finmindDataset: null,
    requestKind: 'snapshot',
    defaultWindowDays: 0,
    defaultRequest: Object.freeze({ days: 1 }),
    dossierRequest: Object.freeze({ days: 1 }),
    officialOnly: true,
    cadence: 'daily-continuous',
    publishWindowTPE: Object.freeze({ hour: 9, minute: 5 }),
    canonicalCacheRange: Object.freeze({ snapshot: true }),
    statusTtlMs: 4 * 60 * 60 * 1000,
    dependsOn: Object.freeze([]),
    uiLabel: Object.freeze({ 'zh-TW': '警示名單', en: 'Risk Watch' }),
    applicability: Object.freeze({ tradingDayOnly: true }),
  }),
})

export const FINMIND_DATASET_KEYS = Object.freeze(Object.keys(FINMIND_DATASET_REGISTRY))

/**
 * Registry keys that generic route/method/source consumers may serve. Excludes
 * `acquisitionOnly` datasets (cron-only total-return oracle inputs fetched directly
 * via the governor) so those consumers never advertise or select a source they
 * cannot fulfil (Codex N5).
 */
export const FINMIND_ROUTE_DATASET_KEYS = Object.freeze(
  FINMIND_DATASET_KEYS.filter(
    (datasetKey) => !FINMIND_DATASET_REGISTRY[datasetKey]?.acquisitionOnly
  )
)

export const FINMIND_DOSSIER_DATASET_PLAN = Object.freeze(
  FINMIND_DATASET_KEYS.filter(
    (datasetKey) => FINMIND_DATASET_REGISTRY[datasetKey]?.includeInDossier !== false
  ).map((datasetKey) =>
    Object.freeze({
      datasetKey,
      request: Object.freeze({
        ...(FINMIND_DATASET_REGISTRY[datasetKey]?.dossierRequest || {}),
      }),
    })
  )
)

/**
 * Cadence enum (exported for type-safe consumers in Wave 6.2/6.3).
 */
export const DATASET_CADENCE = Object.freeze({
  DAILY_TRADING: 'daily-trading',
  DAILY_CONTINUOUS: 'daily-continuous',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  QUARTERLY: 'quarterly',
  ANNUAL: 'annual',
  EVENT_DRIVEN: 'event-driven',
})

// ROOT-C: Taipei-anchored (was the `new Date(now); setDate; toISOString().slice`
// UTC-drift trap that shifted FinMind query start_dates a day in the 00:00-08:00 window).
export function daysAgo(days, now = new Date()) {
  return storageDateDaysAgo(days, now)
}

function normalizeOptionalText(value = '') {
  const text = String(value || '').trim()
  return text || ''
}

export function getFinMindDatasetConfig(datasetKey) {
  return FINMIND_DATASET_REGISTRY[String(datasetKey || '').trim()] || null
}

export function resolveFinMindDatasetRequest(datasetKey, request = {}, now = new Date()) {
  const config = getFinMindDatasetConfig(datasetKey)
  if (!config) {
    throw new Error(`Unsupported FinMind dataset: ${datasetKey}`)
  }

  const mergedRequest = {
    ...(config.defaultRequest || {}),
    ...(request && typeof request === 'object' ? request : {}),
  }

  const endDate = normalizeOptionalText(mergedRequest.endDate)
  const explicitStartDate = normalizeOptionalText(mergedRequest.startDate)
  const windowDays = Number(mergedRequest.days ?? mergedRequest.windowDays)
  const windowMonths = Number(mergedRequest.months ?? mergedRequest.windowMonths)

  let startDate = explicitStartDate
  if (!startDate) {
    if (config.requestKind === 'snapshot') {
      startDate = ''
    } else if (
      config.requestKind === 'months' &&
      Number.isFinite(windowMonths) &&
      windowMonths > 0
    ) {
      startDate = daysAgo(windowMonths * 31, now)
    } else if (Number.isFinite(windowDays) && windowDays > 0) {
      startDate = daysAgo(windowDays, now)
    } else {
      startDate = daysAgo(config.defaultWindowDays, now)
    }
  }

  return {
    datasetKey: config.key,
    finmindDataset: config.finmindDataset,
    startDate,
    endDate,
  }
}

export function createFinMindMethodRegistry(fetchDataset) {
  const registry = {}

  // Route-capable keys only — an acquisition-only dataset (cron total-return oracle
  // input) has no route transform and would 400 through this generic method (Codex N5).
  for (const datasetKey of FINMIND_ROUTE_DATASET_KEYS) {
    registry[datasetKey] = async (code, request = {}, options = {}) =>
      fetchDataset(datasetKey, code, request, options)
  }

  return Object.freeze(registry)
}

// ────────────────────────────────────────────────────────────────────────
// Wave 6.0 cadence accessors
// ────────────────────────────────────────────────────────────────────────

/**
 * @param {string} datasetKey
 * @returns {string}
 */
export function getDatasetCadence(datasetKey) {
  const config = getFinMindDatasetConfig(datasetKey)
  return config?.cadence || DATASET_CADENCE.DAILY_TRADING
}

/**
 * @param {string} datasetKey
 * @returns {PublishWindowTPE}
 */
export function getDatasetPublishWindow(datasetKey) {
  const config = getFinMindDatasetConfig(datasetKey)
  return config?.publishWindowTPE || Object.freeze({})
}

/**
 * @param {string} datasetKey
 * @returns {readonly string[]}
 */
export function getDatasetDependencies(datasetKey) {
  const config = getFinMindDatasetConfig(datasetKey)
  return config?.dependsOn || Object.freeze([])
}

/**
 * @param {string} datasetKey
 * @returns {CanonicalCacheRange}
 */
export function getCanonicalCacheRange(datasetKey) {
  const config = getFinMindDatasetConfig(datasetKey)
  return config?.canonicalCacheRange || Object.freeze({ days: 30 })
}

/**
 * @param {string} datasetKey
 * @returns {number}
 */
export function getDatasetStatusTtlMs(datasetKey) {
  const config = getFinMindDatasetConfig(datasetKey)
  return config?.statusTtlMs || ONE_DAY_MS
}

/**
 * @param {string} datasetKey
 * @param {'zh-TW' | 'en'} [locale]
 * @returns {string}
 */
export function getDatasetUiLabel(datasetKey, locale = 'zh-TW') {
  const config = getFinMindDatasetConfig(datasetKey)
  const labels = config?.uiLabel
  if (!labels) return String(datasetKey)
  return labels[locale] || labels['zh-TW'] || labels.en || String(datasetKey)
}

/**
 * Returns the calendar parts of `date` in Asia/Taipei. Used by
 * `isDatasetApplicableNow` so day-of-week / month-day / month checks are
 * always relative to TWSE market timezone, not the caller's local/UTC clock.
 *
 * @param {Date} date
 * @returns {{ year: number, month: number, day: number, dayOfWeek: number }}
 */
function getTaipeiDateParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(date)
  const lookup = (type) => parts.find((p) => p.type === type)?.value
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return {
    year: Number(lookup('year')),
    month: Number(lookup('month')),
    day: Number(lookup('day')),
    dayOfWeek: weekdayMap[lookup('weekday')] ?? 0,
  }
}

/**
 * Returns true when the dataset's applicability rules permit fetching now.
 * All calendar comparisons happen in Asia/Taipei (TWSE market timezone),
 * regardless of the caller's local clock.
 *
 * @param {string} datasetKey
 * @param {{ now?: Date, isTradingDay?: (date: Date) => boolean }} [opts]
 * @returns {boolean}
 */
export function isDatasetApplicableNow(datasetKey, opts = {}) {
  const config = getFinMindDatasetConfig(datasetKey)
  if (!config) return false
  const rules = config.applicability || {}
  const now = opts.now || new Date()
  const tpe = getTaipeiDateParts(now)

  if (rules.tradingDayOnly) {
    const tradingDay =
      typeof opts.isTradingDay === 'function'
        ? opts.isTradingDay(now)
        : tpe.dayOfWeek >= 1 && tpe.dayOfWeek <= 5
    if (!tradingDay) return false
  }

  if (Array.isArray(rules.monthDays) && rules.monthDays.length > 0) {
    if (!rules.monthDays.includes(tpe.day)) return false
  }

  if (Array.isArray(rules.months) && rules.months.length > 0) {
    if (!rules.months.includes(tpe.month)) return false
  }

  return true
}

/**
 * Topologically sort dataset keys by their `dependsOn` graph. Used by Wave 6.2
 * to order warmer cron jobs so dependencies are fresh before downstream
 * computations run (e.g. price before valuation).
 *
 * @param {readonly string[]} [datasetKeys]
 * @returns {string[]}
 */
export function topologicalDatasetOrder(datasetKeys = FINMIND_DATASET_KEYS) {
  const keys = Array.from(
    new Set(datasetKeys.filter((key) => Boolean(getFinMindDatasetConfig(key))))
  )
  const visited = new Set()
  const visiting = new Set()
  const result = []

  function visit(key) {
    if (visited.has(key)) return
    if (visiting.has(key)) {
      throw new Error(`Cyclic dataset dependency detected at "${key}"`)
    }
    visiting.add(key)
    const deps = getDatasetDependencies(key)
    for (const dep of deps) {
      if (keys.includes(dep)) visit(dep)
    }
    visiting.delete(key)
    visited.add(key)
    result.push(key)
  }

  for (const key of keys) {
    visit(key)
  }

  return result
}
