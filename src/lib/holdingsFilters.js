import { resolveOperationalTarget } from './targetConsensus.js'
import companyProfiles from '../data/companyProfiles.json' with { type: 'json' }
import { STOCK_META } from '../seedData.js'
import { getEventStockCodes, isClosedEvent, parseFlexibleDate } from './eventUtils.js'
import { getTaipeiClock } from './datetime.js'
import { hasDayQuote } from './dayValuation.js'
import { resolveHoldingPrice } from './holdings.js'
import {
  HOLDINGS_GLANCE_METRIC_MODES,
  resolveHoldingGlanceMetric,
} from './holdingsGlanceMetrics.js'
import {
  countDistinctHoldingCodes,
  getHoldingDisplayMetric,
  isMissingPriceLike,
} from './holdingDisplayMetrics.js'
import { getInstrumentTypeLabel } from './instrumentTypes.js'
import { getRelevantCases } from './knowledgeBase.js'
import { inferRowKind } from './dailyReportContract.js'
import { parseFormattedNumber, toNullableNumber } from './numericUtils.js'
import {
  normalizeStockSignalRow,
  readStockSignalConvictionGateState,
} from './stockSignalContract.js'

export const HOLDINGS_FILTER_STORAGE_VERSION = 2

export const HOLDINGS_FILTER_PRIMARY_ORDER = ['attention', 'stable', 'action', 'all']
export const HOLDINGS_FILTER_STOCK_TYPE_KEYS = ['growth', 'event', 'cyclical', 'value', 'other']
// 2026-06-09 v2 HOLDINGS-PAGE-SPEC §3.3 alignment: the spec mandates a
// clean 6-tab filter row (全部 / 個股 / 權證 / ETF / 賺 / 賠). Production
// had drifted to 11 chips with debug/AI quality filters (aiBullish /
// aiBearish / highConviction / dataPending / needsReview) cluttering
// the row beyond the spec's editorial intent. Those filter dimensions
// are still routable via URL params (the meta entries below) and the
// underlying `filterModel` selectors still expose them — they are now
// hidden from the chip rail so the dogfood-facing surface matches the
// design canvas. Restoring them as visible chips would mean
// reintroducing the user-reported "差很多" pattern.
export const HOLDINGS_FILTER_QUICK_ORDER = [
  'all',
  'stock',
  'warrant',
  'etf',
  'positive',
  'negative',
]

// v3 UI-UX-SPEC §5.2 explicitly bans emoji from product copy
// (`不用 emoji、表情符號`) and §3.2 tightens the holdings filter chip
// vocabulary towards spec tone words. Emoji prefixes removed; the
// short Chinese labels stay because the canonical 全部/順風/逆風 trio
// is a more invasive primary-chip restructure deferred to a follow-up
// PR (see v3 realignment audit `.tmp/v3-ui-ux-spec-realign/`).
export const HOLDINGS_FILTER_PRIMARY_META = Object.freeze({
  attention: { label: '需關注', shortLabel: '需關注' },
  stable: { label: '穩的', shortLabel: '穩的' },
  action: { label: '要處理', shortLabel: '要處理' },
  all: { label: '全部', shortLabel: '全部' },
})

export const HOLDINGS_FILTER_GROUP_ORDER = [
  'sector',
  'type',
  'eventWindow',
  'pnl',
  'risk',
  'aiSignal',
  'conviction',
  'dataStatus',
  'review',
]

export const HOLDINGS_FILTER_GROUP_META = Object.freeze({
  sector: { label: '產業' },
  type: { label: '類型' },
  eventWindow: { label: '事件窗' },
  pnl: { label: '盈虧' },
  risk: { label: '風險' },
  aiSignal: { label: 'AI signal' },
  conviction: { label: 'conviction' },
  dataStatus: { label: '資料狀態' },
  review: { label: '復盤' },
})

export const HOLDINGS_FILTER_PILLAR_META = Object.freeze({
  intact: { label: '成立' },
  weakened: { label: '動搖' },
  broken: { label: '失效' },
})

export const HOLDINGS_FILTER_EVENT_META = Object.freeze({
  upcoming: { label: 'upcoming' },
  watch: { label: 'watch' },
  done: { label: 'done' },
})

export const HOLDINGS_FILTER_TYPE_META = Object.freeze({
  growth: { label: '成長股', legacyPrimaryKey: 'growth' },
  event: { label: '事件驅動', legacyPrimaryKey: 'event' },
  etf: { label: 'ETF', legacyPrimaryKey: 'etf' },
  warrant: { label: '權證', legacyPrimaryKey: 'warrant' },
  cyclical: { label: '景氣循環', legacyPrimaryKey: null },
  value: { label: '價值股', legacyPrimaryKey: null },
  other: { label: '其他', legacyPrimaryKey: 'other' },
})

export const HOLDINGS_FILTER_EVENT_WINDOW_META = Object.freeze({
  weekEvent: { label: '本週法說' },
  monthDividend: { label: '本月除權息' },
  news3d: { label: '近 3 日新聞' },
})

export const HOLDINGS_FILTER_PNL_META = Object.freeze({
  positive: { label: '正' },
  negative: { label: '負' },
  flat: { label: '持平' },
})

export const HOLDINGS_FILTER_RISK_META = Object.freeze({
  singleOver20: { label: '單股>20%' },
  sectorOver40: { label: '單產業>40%' },
  nearStopLoss: { label: '近停損' },
  stale: { label: 'stale' },
})

export const HOLDINGS_FILTER_AI_SIGNAL_META = Object.freeze({
  bullish: { label: 'AI 看多' },
  bearish: { label: 'AI 看空' },
})

export const HOLDINGS_FILTER_CONVICTION_META = Object.freeze({
  high: { label: '高 conviction' },
})

export const HOLDINGS_FILTER_DATA_STATUS_META = Object.freeze({
  fallback: { label: '補資料中' },
})

export const HOLDINGS_FILTER_REVIEW_META = Object.freeze({
  needsReview: { label: '需復盤' },
})

export const HOLDINGS_FILTER_QUICK_META = Object.freeze({
  all: { label: '全部' },
  stock: { label: '個股' },
  warrant: { label: '權證' },
  etf: { label: 'ETF' },
  positive: { label: '賺' },
  negative: { label: '賠' },
  aiBullish: { label: 'AI 看多' },
  aiBearish: { label: 'AI 看空' },
  highConviction: { label: '高 conviction' },
  dataPending: { label: '補資料中' },
  needsReview: { label: '需復盤' },
})

export const HOLDINGS_FILTER_URL_PARAM_KEYS = Object.freeze({
  portfolio: 'holdingsPid',
  intent: 'intent',
  sector: 'sector',
  type: 'type',
  eventWindow: 'event',
  pnl: 'pnl',
  risk: 'risk',
  aiSignal: 'ai',
  conviction: 'conviction',
  dataStatus: 'data',
  review: 'review',
  query: 'q',
})

const DEFAULT_FILTER_GROUPS = Object.freeze({
  sector: [],
  type: [],
  eventWindow: [],
  pnl: [],
  risk: [],
  aiSignal: [],
  conviction: [],
  dataStatus: [],
  review: [],
})

const GROUP_VALUE_KEYS = Object.freeze({
  type: Object.keys(HOLDINGS_FILTER_TYPE_META),
  eventWindow: Object.keys(HOLDINGS_FILTER_EVENT_WINDOW_META),
  pnl: Object.keys(HOLDINGS_FILTER_PNL_META),
  risk: Object.keys(HOLDINGS_FILTER_RISK_META),
  aiSignal: Object.keys(HOLDINGS_FILTER_AI_SIGNAL_META),
  conviction: Object.keys(HOLDINGS_FILTER_CONVICTION_META),
  dataStatus: Object.keys(HOLDINGS_FILTER_DATA_STATUS_META),
  review: Object.keys(HOLDINGS_FILTER_REVIEW_META),
})

const QUICK_FILTER_GROUP_KEYS = Object.freeze([
  'type',
  'pnl',
  'aiSignal',
  'conviction',
  'dataStatus',
  'review',
])

const HISTORY_REFERENCE_TAGS = new Set(['趨勢追蹤', '底部佈局', '反向操作', '景氣循環'])

const INTENT_LABEL_TO_KEY = Object.freeze({
  需關注: 'attention',
  attention: 'attention',
  alert: 'attention',
  穩的: 'stable',
  stable: 'stable',
  要處理: 'action',
  action: 'action',
  actionable: 'action',
  全部: 'all',
  all: 'all',
})

const TYPE_LABEL_TO_KEY = Object.freeze(
  Object.fromEntries(
    Object.entries(HOLDINGS_FILTER_TYPE_META).flatMap(([key, meta]) => [
      [key, key],
      [meta.label, key],
    ])
  )
)

const EVENT_WINDOW_LABEL_TO_KEY = Object.freeze({
  weekevent: 'weekEvent',
  'week-event': 'weekEvent',
  本週法說: 'weekEvent',
  thisweek: 'weekEvent',
  monthdividend: 'monthDividend',
  'month-dividend': 'monthDividend',
  本月除權息: 'monthDividend',
  dividend: 'monthDividend',
  news3d: 'news3d',
  'news-3d': 'news3d',
  recentnews: 'news3d',
  'recent-news': 'news3d',
  近3日新聞: 'news3d',
  '近 3 日新聞': 'news3d',
})

const PNL_LABEL_TO_KEY = Object.freeze({
  positive: 'positive',
  正: 'positive',
  negative: 'negative',
  負: 'negative',
  flat: 'flat',
  持平: 'flat',
})

const RISK_LABEL_TO_KEY = Object.freeze({
  singleover20: 'singleOver20',
  'single-over-20': 'singleOver20',
  '單股>20%': 'singleOver20',
  concentration: 'singleOver20',
  sectorover40: 'sectorOver40',
  'sector-over-40': 'sectorOver40',
  '單產業>40%': 'sectorOver40',
  'sector-concentration': 'sectorOver40',
  nearstoploss: 'nearStopLoss',
  'near-stop-loss': 'nearStopLoss',
  'near-stop': 'nearStopLoss',
  近停損: 'nearStopLoss',
  stale: 'stale',
})

const AI_SIGNAL_LABEL_TO_KEY = Object.freeze({
  bullish: 'bullish',
  bull: 'bullish',
  tailwind: 'bullish',
  順風: 'bullish',
  ai看多: 'bullish',
  'AI 看多': 'bullish',
  bearish: 'bearish',
  bear: 'bearish',
  headwind: 'bearish',
  逆風: 'bearish',
  危險: 'bearish',
  ai看空: 'bearish',
  'AI 看空': 'bearish',
})

const CONVICTION_LABEL_TO_KEY = Object.freeze({
  high: 'high',
  高: 'high',
  高信心: 'high',
  高conviction: 'high',
  '高 conviction': 'high',
})

const DATA_STATUS_LABEL_TO_KEY = Object.freeze({
  fallback: 'fallback',
  pending: 'fallback',
  dataPending: 'fallback',
  datapending: 'fallback',
  補資料中: 'fallback',
})

const REVIEW_LABEL_TO_KEY = Object.freeze({
  needsreview: 'needsReview',
  'needs-review': 'needsReview',
  review: 'needsReview',
  需復盤: 'needsReview',
})

const BULLISH_AI_SIGNAL_LABELS = new Set(['順風 · 加碼有理'])
const BEARISH_AI_SIGNAL_LABELS = new Set(['逆風 · 留意停損', '危險 · 建議停損'])
const BLOCKED_AI_SIGNAL_STATUSES = new Set([
  'ai-batch-failed',
  'disabled-by-flag',
  'invalid-ai-label',
  'legacy-missing-ai',
  'missing-ai-row',
  'missing-ai-signal',
  'no-signal-for-this-stock',
])

const LEGACY_PRIMARY_TO_TYPE = Object.freeze({
  growth: 'growth',
  event: 'event',
  etf: 'etf',
  warrant: 'warrant',
  other: 'other',
})

const LEGACY_EVENT_TO_WINDOW = Object.freeze({
  upcoming: 'weekEvent',
  watch: 'news3d',
})

const LEGACY_PILLAR_TO_INTENT = Object.freeze({
  broken: 'attention',
  weakened: 'action',
  intact: 'stable',
})

function normalizeLookupKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

function uniqueStrings(values = []) {
  return Array.from(
    new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
    )
  )
}

function uniqueNormalizedStrings(values = []) {
  return uniqueStrings(values).map((value) => value.replace(/\s+/g, ' '))
}

function sortByCountThenLabel(rows = []) {
  return [...rows].sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label, 'zh-Hant')
  )
}

function startOfDay(value = new Date()) {
  const date = value instanceof Date ? new Date(value) : parseFlexibleDate(value)
  if (!date) return null
  date.setHours(0, 0, 0, 0)
  return date
}

// The Asia/Taipei MARKET calendar day as a local-midnight Date for the calendar-day math below.
// 持倉看板 is a post-close tool: "today" for the 本週法說 / 本月除權息 event chips must anchor to
// Taipei, not the device clock — a viewer in a non-Taipei timezone at the day boundary would
// otherwise tag events a day west of Taipei (e.g. drop a Taipei-this-month 除權息, or mislabel a
// Taipei-yesterday event as upcoming). Mirrors the sibling eventCountdown.js / eventWindows.js,
// which route through getTaipeiClock(...).marketDate. parseFlexibleDate anchors the 'YYYY-MM-DD'
// market date to local midnight, matching how the event dates it is compared against are parsed.
function taipeiTodayStart() {
  return startOfDay(getTaipeiClock(new Date()).marketDate) || startOfDay(new Date())
}

function diffInCalendarDays(left, right) {
  const safeLeft = startOfDay(left)
  const safeRight = startOfDay(right)
  if (!safeLeft || !safeRight) return null
  return Math.round((safeLeft.getTime() - safeRight.getTime()) / (24 * 60 * 60 * 1000))
}

function isSameCalendarMonth(left, right) {
  const safeLeft = startOfDay(left)
  const safeRight = startOfDay(right)
  if (!safeLeft || !safeRight) return false
  return (
    safeLeft.getFullYear() === safeRight.getFullYear() &&
    safeLeft.getMonth() === safeRight.getMonth()
  )
}

function normalizeGroupValue(groupKey, value) {
  const rawValue = String(value || '').trim()
  if (!rawValue) return ''

  if (groupKey === 'sector') return rawValue

  const normalized = normalizeLookupKey(rawValue)

  if (groupKey === 'type') return TYPE_LABEL_TO_KEY[rawValue] || TYPE_LABEL_TO_KEY[normalized] || ''
  if (groupKey === 'eventWindow') {
    return EVENT_WINDOW_LABEL_TO_KEY[rawValue] || EVENT_WINDOW_LABEL_TO_KEY[normalized] || ''
  }
  if (groupKey === 'pnl') return PNL_LABEL_TO_KEY[rawValue] || PNL_LABEL_TO_KEY[normalized] || ''
  if (groupKey === 'risk') return RISK_LABEL_TO_KEY[rawValue] || RISK_LABEL_TO_KEY[normalized] || ''
  if (groupKey === 'aiSignal') {
    return AI_SIGNAL_LABEL_TO_KEY[rawValue] || AI_SIGNAL_LABEL_TO_KEY[normalized] || ''
  }
  if (groupKey === 'conviction') {
    return CONVICTION_LABEL_TO_KEY[rawValue] || CONVICTION_LABEL_TO_KEY[normalized] || ''
  }
  if (groupKey === 'dataStatus') {
    return DATA_STATUS_LABEL_TO_KEY[rawValue] || DATA_STATUS_LABEL_TO_KEY[normalized] || ''
  }
  if (groupKey === 'review') {
    return REVIEW_LABEL_TO_KEY[rawValue] || REVIEW_LABEL_TO_KEY[normalized] || ''
  }
  return ''
}

function normalizeIntentKey(value) {
  const rawValue = String(value || '').trim()
  if (!rawValue) return 'all'
  return INTENT_LABEL_TO_KEY[rawValue] || INTENT_LABEL_TO_KEY[normalizeLookupKey(rawValue)] || 'all'
}

function buildLegacyMirrorFromRetailState(baseState) {
  const typeSelections = baseState.filterGroups.type
    .map((key) => HOLDINGS_FILTER_TYPE_META[key]?.legacyPrimaryKey || '')
    .filter(Boolean)

  const legacyAll =
    baseState.intentKey === 'attention'
      ? ['broken']
      : baseState.intentKey === 'action'
        ? ['weakened']
        : baseState.intentKey === 'stable'
          ? ['intact']
          : []

  const legacyEvent = baseState.filterGroups.eventWindow
    .map((key) => (key === 'weekEvent' ? 'upcoming' : key === 'news3d' ? 'watch' : ''))
    .filter(Boolean)

  return {
    focusedPrimaryKey: typeSelections[typeSelections.length - 1] || 'all',
    selectedPrimaryKeys: uniqueStrings(typeSelections),
    secondaryFilters: {
      all: legacyAll,
      growth: uniqueStrings(baseState.filterGroups.sector),
      event: uniqueStrings(legacyEvent),
    },
  }
}

function buildBaseRetailState(overrides = {}) {
  const nextGroups = {
    ...DEFAULT_FILTER_GROUPS,
    ...(overrides.filterGroups || {}),
  }

  return {
    version: HOLDINGS_FILTER_STORAGE_VERSION,
    intentKey: normalizeIntentKey(overrides.intentKey),
    filterGroups: {
      sector: uniqueNormalizedStrings(nextGroups.sector),
      type: uniqueStrings(nextGroups.type).filter((key) => GROUP_VALUE_KEYS.type.includes(key)),
      eventWindow: uniqueStrings(nextGroups.eventWindow).filter((key) =>
        GROUP_VALUE_KEYS.eventWindow.includes(key)
      ),
      pnl: uniqueStrings(nextGroups.pnl).filter((key) => GROUP_VALUE_KEYS.pnl.includes(key)),
      risk: uniqueStrings(nextGroups.risk).filter((key) => GROUP_VALUE_KEYS.risk.includes(key)),
      aiSignal: uniqueStrings(nextGroups.aiSignal).filter((key) =>
        GROUP_VALUE_KEYS.aiSignal.includes(key)
      ),
      conviction: uniqueStrings(nextGroups.conviction).filter((key) =>
        GROUP_VALUE_KEYS.conviction.includes(key)
      ),
      dataStatus: uniqueStrings(nextGroups.dataStatus).filter((key) =>
        GROUP_VALUE_KEYS.dataStatus.includes(key)
      ),
      review: uniqueStrings(nextGroups.review).filter((key) =>
        GROUP_VALUE_KEYS.review.includes(key)
      ),
    },
  }
}

function resolveLegacyIntentSelection(values = []) {
  const selectedPillars = uniqueStrings(values).filter((key) => HOLDINGS_FILTER_PILLAR_META[key])
  if (selectedPillars.length !== 1) return 'all'
  return LEGACY_PILLAR_TO_INTENT[selectedPillars[0]] || 'all'
}

function migrateLegacyHoldingsFilterState(raw) {
  const selectedPrimaryKeys = uniqueStrings(raw?.selectedPrimaryKeys)
    .map((value) => LEGACY_PRIMARY_TO_TYPE[value] || '')
    .filter(Boolean)

  const nextIntent = resolveLegacyIntentSelection(raw?.secondaryFilters?.all)

  return buildBaseRetailState({
    intentKey: nextIntent,
    filterGroups: {
      sector: uniqueStrings(raw?.secondaryFilters?.growth),
      type: selectedPrimaryKeys,
      eventWindow: uniqueStrings(raw?.secondaryFilters?.event)
        .map((value) => LEGACY_EVENT_TO_WINDOW[value] || '')
        .filter(Boolean),
    },
  })
}

function withLegacyMirror(baseState) {
  return {
    ...buildLegacyMirrorFromRetailState(baseState),
    ...baseState,
  }
}

function normalizeExplicitRetailState(raw) {
  const groups = raw?.filterGroups || {}
  return buildBaseRetailState({
    intentKey: raw?.intentKey,
    filterGroups: {
      sector: uniqueStrings(groups.sector),
      type: uniqueStrings(groups.type).map((value) => normalizeGroupValue('type', value)),
      eventWindow: uniqueStrings(groups.eventWindow).map((value) =>
        normalizeGroupValue('eventWindow', value)
      ),
      pnl: uniqueStrings(groups.pnl).map((value) => normalizeGroupValue('pnl', value)),
      risk: uniqueStrings(groups.risk).map((value) => normalizeGroupValue('risk', value)),
      aiSignal: uniqueStrings(groups.aiSignal).map((value) =>
        normalizeGroupValue('aiSignal', value)
      ),
      conviction: uniqueStrings(groups.conviction).map((value) =>
        normalizeGroupValue('conviction', value)
      ),
      dataStatus: uniqueStrings(groups.dataStatus).map((value) =>
        normalizeGroupValue('dataStatus', value)
      ),
      review: uniqueStrings(groups.review).map((value) => normalizeGroupValue('review', value)),
    },
  })
}

export function createDefaultHoldingsFilterState() {
  return withLegacyMirror(buildBaseRetailState({ intentKey: 'all' }))
}

export function normalizeHoldingsFilterState(raw) {
  if (!raw || typeof raw !== 'object') return createDefaultHoldingsFilterState()

  const normalized =
    raw?.version === HOLDINGS_FILTER_STORAGE_VERSION || raw?.filterGroups || raw?.intentKey
      ? normalizeExplicitRetailState(raw)
      : migrateLegacyHoldingsFilterState(raw)

  return withLegacyMirror(normalized)
}

export function countActiveHoldingsFilters(state) {
  const safeState = normalizeHoldingsFilterState(state)
  const intentCount = safeState.intentKey === 'all' ? 0 : 1
  const groupCount = Object.values(safeState.filterGroups).reduce(
    (sum, values) => sum + uniqueStrings(values).length,
    0
  )
  return intentCount + groupCount
}

export function normalizePillarStatus(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()

  if (['broken', 'invalidated'].includes(normalized)) return 'broken'
  if (['watch', 'behind', 'weakened', 'wobbly'].includes(normalized)) return 'weakened'
  if (['stable', 'on_track', 'intact', 'healthy'].includes(normalized)) return 'intact'
  return ''
}

function resolveHoldingStockMeta(holding = {}, dossier = null) {
  const code = String(holding?.code || dossier?.code || '').trim()
  return (
    dossier?.stockMeta ||
    holding?.stockMeta ||
    STOCK_META?.[code] ||
    companyProfiles?.[code] ||
    null
  )
}

function resolveHoldingTypeKey(holding = {}, dossier = null) {
  const stockMeta = resolveHoldingStockMeta(holding, dossier) || {}
  const strategy = String(stockMeta?.strategy || '').trim()
  const instrumentType = getInstrumentTypeLabel(holding)

  if (instrumentType === '權證' || strategy === '權證') return 'warrant'
  if (instrumentType === 'ETF' || instrumentType === '指數' || /ETF|指數/i.test(strategy))
    return 'etf'
  if (strategy === '成長股') return 'growth'
  if (strategy === '事件驅動') return 'event'
  if (strategy === '景氣循環') return 'cyclical'
  if (strategy === '價值股' || strategy === '價值投資') return 'value'
  return 'other'
}

function resolveHoldingLegacyPrimaryKey(holding = {}, dossier = null) {
  const typeKey = resolveHoldingTypeKey(holding, dossier)
  return HOLDINGS_FILTER_TYPE_META[typeKey]?.legacyPrimaryKey || 'other'
}

function resolveHoldingSectorLabel(holding = {}, dossier = null) {
  const code = String(holding?.code || dossier?.code || '').trim()
  const stockMeta = resolveHoldingStockMeta(holding, dossier) || {}
  const companyProfile = companyProfiles?.[code] || {}

  const candidates = [
    holding?.industry,
    holding?.sector,
    stockMeta?.industry,
    stockMeta?.sector,
    companyProfile?.sector,
    companyProfile?.industry,
    stockMeta?.type,
  ]

  const label = candidates.map((value) => String(value || '').trim()).find(Boolean)
  return label || '其他'
}

function resolveHoldingPillarKey(dossier = null) {
  const pillars = Array.isArray(dossier?.thesis?.pillars) ? dossier.thesis.pillars : []
  if (pillars.length === 0) return ''

  const statuses = pillars.map((pillar) => normalizePillarStatus(pillar?.status)).filter(Boolean)
  if (statuses.includes('broken')) return 'broken'
  if (statuses.includes('weakened')) return 'weakened'
  if (statuses.includes('intact')) return 'intact'
  return ''
}

function resolveLegacyEventStatusKey(event = {}, today = null) {
  const rawStatus = String(event?.status || '')
    .trim()
    .toLowerCase()

  if (['tracking', 'watch'].includes(rawStatus)) return 'watch'
  if (rawStatus === 'pending' || rawStatus === 'upcoming') return 'upcoming'
  if (
    rawStatus === 'closed' ||
    rawStatus === 'done' ||
    rawStatus === 'past' ||
    isClosedEvent(event)
  ) {
    return 'done'
  }

  const eventDate = parseFlexibleDate(
    event?.eventDate || event?.date || event?.trackingStart || event?.startDate
  )
  if (!eventDate) return ''

  // `today` is passed in by the per-event loop (already computed once) so we don't re-run
  // getTaipeiClock's Intl.DateTimeFormat for every event; falls back to the Taipei day if omitted.
  const referenceToday = today || taipeiTodayStart()
  return eventDate >= referenceToday ? 'upcoming' : 'done'
}

function normalizeEventKind(event = {}) {
  const rawKind = String(
    event?.eventType ||
      event?.eventSubType ||
      event?.catalystType ||
      event?.type ||
      event?.recordType ||
      ''
  )
    .trim()
    .toLowerCase()
  const title = String(event?.title || '')

  if (
    ['earnings', 'conference'].includes(rawKind) ||
    /法說|財報|季報|說明會|earnings|conference/i.test(title)
  ) {
    return 'earnings'
  }

  if (
    ['dividend', 'ex-dividend'].includes(rawKind) ||
    /除權|除息|股息|配息|dividend/i.test(title)
  ) {
    return 'dividend'
  }

  if (
    rawKind === 'news' ||
    String(event?.source || '')
      .trim()
      .toLowerCase()
      .includes('news')
  ) {
    return 'news'
  }

  return 'other'
}

function resolveEventReferenceDate(event = {}) {
  return (
    parseFlexibleDate(
      event?.publishedAt ||
        event?.sourceUpdatedAt ||
        event?.updatedAt ||
        event?.eventDate ||
        event?.date ||
        event?.trackingStart ||
        event?.startDate
    ) || null
  )
}

function resolveEventOccurrenceDate(event = {}) {
  return (
    parseFlexibleDate(
      event?.eventDate || event?.date || event?.trackingStart || event?.startDate
    ) || null
  )
}

function createEmptyEventContext() {
  return {
    allEvents: [],
    legacyStatusKeys: [],
    hasUpcomingWeekEvent: false,
    hasNearbyEvent: false,
    hasMonthDividend: false,
    hasRecentNews3d: false,
  }
}

function buildHoldingEventContextMap(newsEvents = [], now = null) {
  // now defaults to the Taipei market day (not the device clock); an explicit `now` (tests) still wins.
  const safeNow = startOfDay(now) || taipeiTodayStart()
  const contextByCode = new Map()

  for (const event of Array.isArray(newsEvents) ? newsEvents : []) {
    const codes = getEventStockCodes(event)
    if (codes.length === 0) continue

    const referenceDate = resolveEventReferenceDate(event)
    const referenceDayDiff = referenceDate ? diffInCalendarDays(referenceDate, safeNow) : null
    const occurrenceDate = resolveEventOccurrenceDate(event)
    const occurrenceDayDiff = occurrenceDate ? diffInCalendarDays(occurrenceDate, safeNow) : null
    const eventKind = normalizeEventKind(event)
    const legacyStatusKey = resolveLegacyEventStatusKey(event, safeNow)
    const hasUpcomingWeekEvent =
      eventKind === 'earnings' &&
      occurrenceDayDiff != null &&
      occurrenceDayDiff >= 0 &&
      occurrenceDayDiff <= 7
    const hasNearbyEvent =
      Boolean(
        String(event?.status || '')
          .trim()
          .toLowerCase() === 'tracking'
      ) ||
      (occurrenceDayDiff != null && Math.abs(occurrenceDayDiff) <= 7)
    const hasMonthDividend =
      eventKind === 'dividend' && isSameCalendarMonth(occurrenceDate, safeNow)
    const hasRecentNews3d =
      eventKind === 'news' && referenceDayDiff != null && Math.abs(referenceDayDiff) <= 3

    for (const rawCode of codes) {
      const code = String(rawCode || '').trim()
      if (!code) continue

      const bucket = contextByCode.get(code) || createEmptyEventContext()
      bucket.allEvents.push(event)
      if (legacyStatusKey) {
        bucket.legacyStatusKeys = uniqueStrings([...bucket.legacyStatusKeys, legacyStatusKey])
      }
      bucket.hasUpcomingWeekEvent = bucket.hasUpcomingWeekEvent || hasUpcomingWeekEvent
      bucket.hasNearbyEvent = bucket.hasNearbyEvent || hasNearbyEvent
      bucket.hasMonthDividend = bucket.hasMonthDividend || hasMonthDividend
      bucket.hasRecentNews3d = bucket.hasRecentNews3d || hasRecentNews3d
      contextByCode.set(code, bucket)
    }
  }

  return contextByCode
}

function buildRetailPortfolioContext({
  holdings = [],
  holdingDossiers = [],
  newsEvents = [],
} = {}) {
  const safeHoldings = Array.isArray(holdings) ? holdings : []
  const safeHoldingDossiers = Array.isArray(holdingDossiers) ? holdingDossiers : []
  const dossierByCode = new Map(
    safeHoldingDossiers.map((dossier) => [String(dossier?.code || '').trim(), dossier])
  )
  const displayMetricByHolding = new Map()
  let totalValue = 0
  const coveredRows = []
  const excludedRows = []
  const invalidQtyRows = []
  const missingPriceRows = []
  const otherExcludedRows = []

  for (const holding of safeHoldings) {
    const code = String(holding?.code || '').trim()
    if (!code) continue
    const metric = getHoldingDisplayMetric(holding)
    displayMetricByHolding.set(holding, metric)
    if (Number.isFinite(metric.value)) {
      totalValue += Math.max(0, metric.value)
      coveredRows.push(holding)
    } else {
      excludedRows.push(holding)
      if (metric.hasInvalidQty) invalidQtyRows.push(holding)
      else if (metric.hasMissingPrice) missingPriceRows.push(holding)
      else otherExcludedRows.push(holding)
    }
  }

  const coveredCount = countDistinctHoldingCodes(coveredRows)
  const excludedCount = countDistinctHoldingCodes(excludedRows)
  const invalidQtyCount = countDistinctHoldingCodes(invalidQtyRows)
  const missingPriceCount = countDistinctHoldingCodes(missingPriceRows)
  const otherExcluded = countDistinctHoldingCodes(otherExcludedRows)

  const weightsByHolding = new Map()
  const weightsByCode = new Map()
  const sectorWeights = new Map()

  for (const holding of safeHoldings) {
    const code = String(holding?.code || '').trim()
    if (!code) continue
    const dossier = dossierByCode.get(code) || null
    const metric = displayMetricByHolding.get(holding) || getHoldingDisplayMetric(holding)
    const value = Number.isFinite(metric.value) ? Math.max(0, metric.value) : null
    const weight = totalValue > 0 && value != null ? value / totalValue : null
    const sectorLabel = resolveHoldingSectorLabel(holding, dossier)

    weightsByHolding.set(holding, weight)
    if (weight != null) {
      const prevCodeWeight = weightsByCode.get(code)
      weightsByCode.set(code, prevCodeWeight != null ? prevCodeWeight + weight : weight)
      sectorWeights.set(sectorLabel, (sectorWeights.get(sectorLabel) || 0) + weight)
    } else if (!weightsByCode.has(code)) {
      weightsByCode.set(code, null)
    }
  }

  const coverageParts = []
  if (invalidQtyCount > 0) coverageParts.push(`${invalidQtyCount} 檔股數讀不到`)
  if (missingPriceCount > 0) coverageParts.push(`${missingPriceCount} 檔缺收盤價`)
  if (otherExcluded > 0) coverageParts.push(`${otherExcluded} 檔缺市值`)

  return {
    now: taipeiTodayStart() || new Date(),
    totalValue,
    weightsByHolding,
    weightsByCode,
    sectorWeights,
    concentrationCoverage: {
      coveredCount,
      excludedCount,
      invalidQtyCount,
      missingPriceCount,
      note:
        excludedCount > 0 ? `集中度少算 ${excludedCount} 檔（${coverageParts.join('、')}）` : '',
    },
    dossierByCode,
    eventContextByCode: buildHoldingEventContextMap(newsEvents),
  }
}

function pickFirstFinite(values = []) {
  for (const value of values) {
    const candidate = toNullableNumber(value)
    if (candidate != null) return candidate
  }
  return null
}

function hasFreshStatuses(freshness = {}) {
  const statuses = [freshness?.fundamentals, freshness?.targets]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  return statuses.length > 0 && statuses.every((status) => status === 'fresh')
}

function hasStaleStatuses(freshness = {}) {
  const statuses = [freshness?.fundamentals, freshness?.targets]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
  return statuses.some((status) => ['aging', 'stale', 'missing', 'failed'].includes(status))
}

function buildHistoricalReferenceTags(stockMeta = {}) {
  return uniqueStrings(
    getRelevantCases(stockMeta, { maxItems: 3 })
      .flatMap((item) => /** @type {any} */ (item)?.tags || [])
      .filter((tag) => HISTORY_REFERENCE_TAGS.has(tag))
  )
}

export function deriveRetailIntent(holding, portfolio, dossier = null) {
  const code = String(holding?.code || dossier?.code || '').trim()
  const stockMeta = resolveHoldingStockMeta(holding, dossier) || {}
  const eventContext = portfolio?.eventContextByCode?.get(code) || createEmptyEventContext()
  const sectorLabel = resolveHoldingSectorLabel(holding, dossier)
  const hasRowWeight = Boolean(portfolio?.weightsByHolding?.has(holding))
  const rowWeight = hasRowWeight ? portfolio.weightsByHolding.get(holding) : undefined
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const positionWeight = hasRowWeight ? rowWeight : Number(portfolio?.weightsByCode?.get(code)) || 0
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const sectorWeight = Number(portfolio?.sectorWeights?.get(sectorLabel)) || 0
  const price = resolveHoldingPrice(holding, dossier?.position?.price || null)
  const cost = parseFormattedNumber(holding?.cost) ?? parseFormattedNumber(dossier?.position?.cost)
  const explicitStopLoss =
    parseFormattedNumber(dossier?.thesis?.stopLoss) ?? parseFormattedNumber(holding?.stopLoss)
  const urgentStopPrice =
    explicitStopLoss != null && explicitStopLoss > 0
      ? explicitStopLoss
      : cost != null && cost > 0
        ? cost * 0.9
        : null
  const warningStopPrice =
    explicitStopLoss != null && explicitStopLoss > 0
      ? Math.max(explicitStopLoss, cost != null && cost > 0 ? cost * 0.95 : explicitStopLoss)
      : cost != null && cost > 0
        ? cost * 0.95
        : null
  // C1: a missing-price holding has price=0, which would read as "at/below the stop" and
  // fabricate a 近停損 risk flag + 需關注 intent. The price is unknown, not breached.
  const priceMissing = isMissingPriceLike(holding)
  const isAtOrBelowUrgentStop =
    !priceMissing &&
    Number.isFinite(price) &&
    Number.isFinite(urgentStopPrice) &&
    urgentStopPrice > 0 &&
    price <= urgentStopPrice
  const isNearStopLoss =
    !priceMissing &&
    Number.isFinite(price) &&
    Number.isFinite(warningStopPrice) &&
    warningStopPrice > 0 &&
    price <= warningStopPrice
  const pillarKey = resolveHoldingPillarKey(dossier)
  const pnlPct = getHoldingDisplayMetric(holding, {
    overridePrice: dossier?.position?.price || null,
  }).pct
  const recentVolatilityPct = Math.abs(
    pickFirstFinite([
      holding?.changePct3d,
      holding?.threeDayChangePct,
      holding?.volatility3dPct,
      holding?.changePct,
    ]) || 0
  )
  const alertValue = holding?.alert
  const hasUrgentAlert =
    Boolean(holding?.alertUrgent || alertValue?.urgent) ||
    (typeof alertValue === 'string' && alertValue.trim().length > 0)
  const freshness = dossier?.freshness || {}
  const staleData = hasStaleStatuses(freshness)
  const freshData = hasFreshStatuses(freshness)

  const riskFlags = []
  const tags = [
    stockMeta?.strategy,
    sectorLabel,
    ...(Array.isArray(stockMeta?.themes) ? stockMeta.themes : []),
    ...buildHistoricalReferenceTags(stockMeta),
  ]

  if (positionWeight != null && positionWeight > 0.2) {
    riskFlags.push('singleOver20')
    tags.push('集中度警示')
  }

  if (sectorWeight > 0.4) {
    riskFlags.push('sectorOver40')
    tags.push('產業集中')
  }

  if (isNearStopLoss) {
    riskFlags.push('nearStopLoss')
  }

  if (staleData) {
    riskFlags.push('stale')
  }

  let intent = '全部'
  if (
    hasUrgentAlert ||
    eventContext.hasUpcomingWeekEvent ||
    recentVolatilityPct >= 5 ||
    pillarKey === 'broken' ||
    isAtOrBelowUrgentStop
  ) {
    intent = '需關注'
  } else if (pillarKey === 'weakened' || staleData || isNearStopLoss) {
    intent = '要處理'
  } else if (pillarKey === 'intact' && !eventContext.hasNearbyEvent && pnlPct > 0 && freshData) {
    intent = '穩的'
  }

  return {
    intent,
    tags: uniqueStrings(tags),
    riskFlags: uniqueStrings(riskFlags),
  }
}

function buildSearchText(row) {
  const thesis = row.dossier?.thesis || {}
  const pillars = Array.isArray(thesis?.pillars)
    ? thesis.pillars
        .map((pillar) => String(pillar?.label || pillar?.text || '').trim())
        .filter(Boolean)
    : []

  return [
    row.code,
    row.holding?.name,
    row.sectorLabel,
    row.typeLabel,
    thesis?.statement,
    thesis?.reason,
    thesis?.summary,
    thesis?.expectation,
    thesis?.invalidation,
    row.holding?.alert,
    ...pillars,
    ...(row.tags || []),
  ]
    .map((value) =>
      String(value || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)
    .join(' ')
}

function resolveHoldingPnlBucket(
  holding,
  _dossier = null,
  { metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE, dailyReport = null } = {}
) {
  // Match summarizeHoldingsGlance so headline wins/losses and filter chips never diverge:
  // unquoted / stale-price rows do not enter the cumulative 賺/賠 counts.
  const isToday = metricMode === 'today' || metricMode === 'daily'
  if (isMissingPriceLike(holding) || (!isToday && !hasDayQuote(holding))) return 'flat'
  const metric = resolveHoldingGlanceMetric(holding, dailyReport, metricMode)
  if (metric.pnl != null && metric.pnl > 0) return 'positive'
  if (metric.pnl != null && metric.pnl < 0) return 'negative'
  return 'flat'
}

function resolveHoldingEventWindowKeys(eventContext = null) {
  const keys = []
  if (eventContext?.hasUpcomingWeekEvent) keys.push('weekEvent')
  if (eventContext?.hasMonthDividend) keys.push('monthDividend')
  if (eventContext?.hasRecentNews3d) keys.push('news3d')
  return keys
}

function firstPositiveNumber(values = []) {
  for (const value of values.flat()) {
    const numberValue = toNullableNumber(value)
    if (numberValue != null && numberValue > 0) return numberValue
  }
  return null
}

function buildStockSignalContext(dailyReport = null) {
  const rows = Array.isArray(dailyReport?.stockBreakdownRows) ? dailyReport.stockBreakdownRows : []
  const rowByCode = new Map()

  for (const rawRow of rows) {
    const normalizedRow = normalizeStockSignalRow(rawRow)
    if (!normalizedRow?.code) continue
    rowByCode.set(normalizedRow.code, {
      ...normalizedRow,
      rowKind: inferRowKind(normalizedRow),
    })
  }

  return {
    rowByCode,
    convictionGate: readStockSignalConvictionGateState(dailyReport?.stockSignalMeta),
  }
}

function isAcceptedAiStockSignalRow(stockSignalRow = null) {
  if (!stockSignalRow || inferRowKind(stockSignalRow) !== 'ai') return false
  if (!stockSignalRow.signal) return false

  const statuses = [
    stockSignalRow.aiStatus,
    stockSignalRow.signalStatus,
    stockSignalRow.coverageStatus,
    stockSignalRow.status,
  ]
    .map((value) =>
      String(value || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean)

  return !statuses.some((status) => BLOCKED_AI_SIGNAL_STATUSES.has(status))
}

function resolveHoldingAiSignalKey(stockSignalRow = null) {
  if (!isAcceptedAiStockSignalRow(stockSignalRow)) return ''
  if (BULLISH_AI_SIGNAL_LABELS.has(stockSignalRow.signal)) return 'bullish'
  if (BEARISH_AI_SIGNAL_LABELS.has(stockSignalRow.signal)) return 'bearish'
  return ''
}

function resolveHoldingConvictionKey(stockSignalRow = null, convictionGate = null) {
  if (convictionGate?.state !== 'measured-ok') return ''
  if (!isAcceptedAiStockSignalRow(stockSignalRow)) return ''
  return stockSignalRow.convictionTier === 'high' ? 'high' : ''
}

function resolveHoldingDataStatusKeys(stockSignalRow = null) {
  return inferRowKind(stockSignalRow) === 'fallback' ? ['fallback'] : []
}

function hasActiveReversalCondition(value) {
  if (!value) return false
  if (typeof value !== 'object') return true
  return Object.values(value).some((item) => {
    if (Array.isArray(item)) return item.length > 0
    if (item && typeof item === 'object') return Object.keys(item).length > 0
    return Boolean(item)
  })
}

function resolveHoldingReviewFlags(holding = {}, dossier = null, reversalConditions = {}) {
  const code = String(holding?.code || dossier?.code || '').trim()
  if (code && hasActiveReversalCondition(reversalConditions?.[code])) return ['needsReview']

  const currentPrice = resolveHoldingPrice(holding, dossier?.position?.price || null)
  const targetPrice = resolveOperationalTarget(holding, dossier || {})?.upperBound ?? null

  return currentPrice != null && targetPrice != null && currentPrice >= targetPrice
    ? ['needsReview']
    : []
}

function rowMatchesSearch(row, searchQuery) {
  const normalizedQuery = String(searchQuery || '')
    .trim()
    .toLowerCase()
  if (!normalizedQuery) return true

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  return tokens.every((token) => row.searchText.includes(token))
}

function rowMatchesGroupSelection(row, groupKey, selectedValues = []) {
  if (selectedValues.length === 0) return true

  if (groupKey === 'sector') return selectedValues.includes(row.sectorLabel)
  if (groupKey === 'type') return selectedValues.includes(row.typeKey)
  if (groupKey === 'eventWindow')
    return row.eventWindowKeys.some((key) => selectedValues.includes(key))
  if (groupKey === 'pnl') return selectedValues.includes(row.pnlKey)
  if (groupKey === 'risk') return row.riskFlags.some((key) => selectedValues.includes(key))
  if (groupKey === 'aiSignal') return selectedValues.includes(row.aiSignalKey)
  if (groupKey === 'conviction') return selectedValues.includes(row.convictionKey)
  if (groupKey === 'dataStatus')
    return row.dataStatusKeys.some((key) => selectedValues.includes(key))
  if (groupKey === 'review') return row.reviewFlags.some((key) => selectedValues.includes(key))
  return true
}

function rowMatchesSpecificOption(row, groupKey, optionKey) {
  if (groupKey === 'sector') return row.sectorLabel === optionKey
  if (groupKey === 'type') return row.typeKey === optionKey
  if (groupKey === 'eventWindow') return row.eventWindowKeys.includes(optionKey)
  if (groupKey === 'pnl') return row.pnlKey === optionKey
  if (groupKey === 'risk') return row.riskFlags.includes(optionKey)
  if (groupKey === 'aiSignal') return row.aiSignalKey === optionKey
  if (groupKey === 'conviction') return row.convictionKey === optionKey
  if (groupKey === 'dataStatus') return row.dataStatusKeys.includes(optionKey)
  if (groupKey === 'review') return row.reviewFlags.includes(optionKey)
  return false
}

function rowMatchesState(
  row,
  state,
  searchQuery = '',
  { ignoreIntent = false, ignoreGroupKey = '', ignoreGroupKeys = [] } = {}
) {
  const safeState = normalizeHoldingsFilterState(state)
  const ignoredGroupKeys = new Set(
    [ignoreGroupKey, ...(Array.isArray(ignoreGroupKeys) ? ignoreGroupKeys : [])].filter(Boolean)
  )
  if (!rowMatchesSearch(row, searchQuery)) return false

  if (!ignoreIntent && safeState.intentKey !== 'all' && row.intentKey !== safeState.intentKey) {
    return false
  }

  for (const groupKey of HOLDINGS_FILTER_GROUP_ORDER) {
    if (ignoredGroupKeys.has(groupKey)) continue
    if (!rowMatchesGroupSelection(row, groupKey, safeState.filterGroups[groupKey] || []))
      return false
  }

  return true
}

function countRowsForIntent(rows, state, searchQuery, intentKey) {
  return rows.filter((row) => {
    if (!rowMatchesState(row, state, searchQuery, { ignoreIntent: true })) return false
    return intentKey === 'all' ? true : row.intentKey === intentKey
  }).length
}

function countRowsForOption(rows, state, searchQuery, groupKey, optionKey) {
  return rows.filter((row) => {
    if (!rowMatchesState(row, state, searchQuery, { ignoreGroupKey: groupKey })) return false
    return rowMatchesSpecificOption(row, groupKey, optionKey)
  }).length
}

function countRowsForTypeKeys(rows, state, searchQuery, typeKeys = []) {
  const selectedTypeKeys = uniqueStrings(typeKeys)
  return rows.filter((row) => {
    if (!rowMatchesState(row, state, searchQuery, { ignoreGroupKey: 'type' })) return false
    return selectedTypeKeys.includes(row.typeKey)
  }).length
}

function countRowsForQuickFilter(rows, state, searchQuery, quickKey) {
  if (quickKey === 'all') {
    return rows.filter((row) => {
      return rowMatchesState(row, state, searchQuery, { ignoreGroupKeys: QUICK_FILTER_GROUP_KEYS })
    }).length
  }

  if (quickKey === 'stock') {
    return countRowsForTypeKeys(rows, state, searchQuery, HOLDINGS_FILTER_STOCK_TYPE_KEYS)
  }
  if (quickKey === 'warrant') return countRowsForOption(rows, state, searchQuery, 'type', 'warrant')
  if (quickKey === 'etf') return countRowsForOption(rows, state, searchQuery, 'type', 'etf')
  if (quickKey === 'positive')
    return countRowsForOption(rows, state, searchQuery, 'pnl', 'positive')
  if (quickKey === 'negative')
    return countRowsForOption(rows, state, searchQuery, 'pnl', 'negative')
  if (quickKey === 'aiBullish')
    return countRowsForOption(rows, state, searchQuery, 'aiSignal', 'bullish')
  if (quickKey === 'aiBearish')
    return countRowsForOption(rows, state, searchQuery, 'aiSignal', 'bearish')
  if (quickKey === 'highConviction')
    return countRowsForOption(rows, state, searchQuery, 'conviction', 'high')
  if (quickKey === 'dataPending')
    return countRowsForOption(rows, state, searchQuery, 'dataStatus', 'fallback')
  if (quickKey === 'needsReview')
    return countRowsForOption(rows, state, searchQuery, 'review', 'needsReview')

  return 0
}

function quickFilterIsActive(state, quickKey) {
  const safeState = normalizeHoldingsFilterState(state)
  const selectedTypeKeys = safeState.filterGroups.type || []
  const selectedPnlKeys = safeState.filterGroups.pnl || []
  const selectedAiSignalKeys = safeState.filterGroups.aiSignal || []
  const selectedConvictionKeys = safeState.filterGroups.conviction || []
  const selectedDataStatusKeys = safeState.filterGroups.dataStatus || []
  const selectedReviewKeys = safeState.filterGroups.review || []

  if (quickKey === 'all') {
    return (
      selectedTypeKeys.length === 0 &&
      selectedPnlKeys.length === 0 &&
      selectedAiSignalKeys.length === 0 &&
      selectedConvictionKeys.length === 0 &&
      selectedDataStatusKeys.length === 0 &&
      selectedReviewKeys.length === 0
    )
  }
  if (quickKey === 'stock')
    return HOLDINGS_FILTER_STOCK_TYPE_KEYS.every((key) => selectedTypeKeys.includes(key))
  if (quickKey === 'warrant') return selectedTypeKeys.includes('warrant')
  if (quickKey === 'etf') return selectedTypeKeys.includes('etf')
  if (quickKey === 'positive') return selectedPnlKeys.includes('positive')
  if (quickKey === 'negative') return selectedPnlKeys.includes('negative')
  if (quickKey === 'aiBullish') return selectedAiSignalKeys.includes('bullish')
  if (quickKey === 'aiBearish') return selectedAiSignalKeys.includes('bearish')
  if (quickKey === 'highConviction') return selectedConvictionKeys.includes('high')
  if (quickKey === 'dataPending') return selectedDataStatusKeys.includes('fallback')
  if (quickKey === 'needsReview') return selectedReviewKeys.includes('needsReview')
  return false
}

function createGroupChip(key, label, count, active, extra = {}) {
  return {
    key,
    label,
    count,
    active,
    ...extra,
  }
}

function buildSectorChips(rows, state, searchQuery) {
  const safeState = normalizeHoldingsFilterState(state)
  const sectorOptions = uniqueStrings([
    ...rows.map((row) => row.sectorLabel),
    ...safeState.filterGroups.sector,
  ])

  return sortByCountThenLabel(
    sectorOptions.map((label) =>
      createGroupChip(
        label,
        label,
        countRowsForOption(rows, safeState, searchQuery, 'sector', label),
        safeState.filterGroups.sector.includes(label)
      )
    )
  ).filter((chip) => chip.count > 0 || chip.active)
}

export function buildHoldingsIndustryFilterChips(rows = [], state = null, searchQuery = '') {
  const safeState = normalizeHoldingsFilterState(state)
  return buildSectorChips(Array.isArray(rows) ? rows : [], safeState, searchQuery)
}

export function buildHoldingsQuickFilterChips(rows = [], state = null, searchQuery = '') {
  const safeRows = Array.isArray(rows) ? rows : []
  const safeState = normalizeHoldingsFilterState(state)
  const hasMeasuredConvictionGate = safeRows.some((row) => row.convictionGateMeasured)

  return HOLDINGS_FILTER_QUICK_ORDER.map((key) => {
    const active = quickFilterIsActive(safeState, key)
    const disabled = key === 'highConviction' && !active && !hasMeasuredConvictionGate
    return createGroupChip(
      key,
      HOLDINGS_FILTER_QUICK_META[key]?.label || key,
      countRowsForQuickFilter(safeRows, safeState, searchQuery, key),
      active,
      disabled
        ? {
            disabled: true,
            title: '高 conviction gate 尚未量測',
          }
        : {}
    )
  })
}

function collectPresentGroupKeys(rows, groupKey) {
  return new Set(
    rows.flatMap((row) => {
      if (groupKey === 'type') return row.typeKey ? [row.typeKey] : []
      if (groupKey === 'eventWindow') return row.eventWindowKeys || []
      if (groupKey === 'pnl') return row.pnlKey ? [row.pnlKey] : []
      if (groupKey === 'risk') return row.riskFlags || []
      if (groupKey === 'aiSignal') return row.aiSignalKey ? [row.aiSignalKey] : []
      if (groupKey === 'conviction') return row.convictionKey ? [row.convictionKey] : []
      if (groupKey === 'dataStatus') return row.dataStatusKeys || []
      if (groupKey === 'review') return row.reviewFlags || []
      return []
    })
  )
}

function buildTypedChips(metaMap, rows, state, searchQuery, groupKey, orderedKeys = null) {
  const safeState = normalizeHoldingsFilterState(state)
  const activeKeys = safeState.filterGroups[groupKey] || []
  const presentKeys = collectPresentGroupKeys(rows, groupKey)
  const optionKeys = orderedKeys || Object.keys(metaMap)

  return optionKeys
    .map((key) =>
      createGroupChip(
        key,
        metaMap[key]?.label || key,
        countRowsForOption(rows, safeState, searchQuery, groupKey, key),
        activeKeys.includes(key)
      )
    )
    .filter((chip) => chip.count > 0 || chip.active || presentKeys.has(chip.key))
}

export function buildHoldingsFilterModel({
  holdings = [],
  holdingDossiers = [],
  newsEvents = [],
  dailyReport = null,
  reversalConditions = {},
  state = null,
  searchQuery = '',
  metricMode = HOLDINGS_GLANCE_METRIC_MODES.CUMULATIVE,
} = {}) {
  const safeHoldings = Array.isArray(holdings) ? holdings : []
  const safeHoldingDossiers = Array.isArray(holdingDossiers) ? holdingDossiers : []
  const portfolioContext = buildRetailPortfolioContext({
    holdings: safeHoldings,
    holdingDossiers: safeHoldingDossiers,
    newsEvents,
  })
  const safeState = normalizeHoldingsFilterState(state)
  const stockSignalContext = buildStockSignalContext(dailyReport)

  const rows = safeHoldings.map((holding) => {
    const code = String(holding?.code || '').trim()
    const dossier = portfolioContext.dossierByCode.get(code) || null
    const retailIntent = deriveRetailIntent(holding, portfolioContext, dossier)
    const eventContext = portfolioContext.eventContextByCode.get(code) || createEmptyEventContext()
    const typeKey = resolveHoldingTypeKey(holding, dossier)
    const intentKey = normalizeIntentKey(retailIntent.intent)
    const stockSignalRow = stockSignalContext.rowByCode.get(code) || null
    const aiSignalKey = resolveHoldingAiSignalKey(stockSignalRow)
    const convictionKey = resolveHoldingConvictionKey(
      stockSignalRow,
      stockSignalContext.convictionGate
    )

    const row = {
      code,
      holding,
      dossier,
      intentKey,
      typeKey,
      typeLabel: HOLDINGS_FILTER_TYPE_META[typeKey]?.label || HOLDINGS_FILTER_TYPE_META.other.label,
      sectorLabel: resolveHoldingSectorLabel(holding, dossier),
      eventWindowKeys: resolveHoldingEventWindowKeys(eventContext),
      pnlKey: resolveHoldingPnlBucket(holding, dossier, { metricMode, dailyReport }),
      weight: portfolioContext.weightsByHolding.get(holding) ?? null,
      riskFlags: retailIntent.riskFlags,
      aiSignalKey,
      convictionKey,
      dataStatusKeys: resolveHoldingDataStatusKeys(stockSignalRow),
      reviewFlags: resolveHoldingReviewFlags(holding, dossier, reversalConditions),
      stockSignalRow,
      convictionGateMeasured: stockSignalContext.convictionGate?.state === 'measured-ok',
      tags: retailIntent.tags,
      legacyPrimaryKey: resolveHoldingLegacyPrimaryKey(holding, dossier),
      legacyPillarKey: resolveHoldingPillarKey(dossier),
      legacyEventStatusKeys: eventContext.legacyStatusKeys,
    }

    return {
      ...row,
      searchText: buildSearchText(row),
    }
  })

  return {
    rows,
    concentrationCoverage: portfolioContext.concentrationCoverage,
    primaryChips: HOLDINGS_FILTER_PRIMARY_ORDER.map((key) => ({
      key,
      label: HOLDINGS_FILTER_PRIMARY_META[key]?.label || HOLDINGS_FILTER_PRIMARY_META.all.label,
      count: countRowsForIntent(rows, safeState, searchQuery, key),
    })),
    filterGroups: [
      {
        key: 'sector',
        label: HOLDINGS_FILTER_GROUP_META.sector.label,
        chips: buildHoldingsIndustryFilterChips(rows, safeState, searchQuery),
      },
      {
        key: 'type',
        label: HOLDINGS_FILTER_GROUP_META.type.label,
        chips: buildTypedChips(HOLDINGS_FILTER_TYPE_META, rows, safeState, searchQuery, 'type', [
          'growth',
          'event',
          'etf',
          'warrant',
          'cyclical',
          'value',
          'other',
        ]),
      },
      {
        key: 'eventWindow',
        label: HOLDINGS_FILTER_GROUP_META.eventWindow.label,
        chips: buildTypedChips(
          HOLDINGS_FILTER_EVENT_WINDOW_META,
          rows,
          safeState,
          searchQuery,
          'eventWindow',
          ['weekEvent', 'monthDividend', 'news3d']
        ),
      },
      {
        key: 'pnl',
        label: HOLDINGS_FILTER_GROUP_META.pnl.label,
        chips: buildTypedChips(HOLDINGS_FILTER_PNL_META, rows, safeState, searchQuery, 'pnl', [
          'positive',
          'negative',
          'flat',
        ]),
      },
      {
        key: 'risk',
        label: HOLDINGS_FILTER_GROUP_META.risk.label,
        chips: buildTypedChips(HOLDINGS_FILTER_RISK_META, rows, safeState, searchQuery, 'risk', [
          'singleOver20',
          'sectorOver40',
          'nearStopLoss',
          'stale',
        ]),
      },
      {
        key: 'aiSignal',
        label: HOLDINGS_FILTER_GROUP_META.aiSignal.label,
        chips: buildTypedChips(
          HOLDINGS_FILTER_AI_SIGNAL_META,
          rows,
          safeState,
          searchQuery,
          'aiSignal',
          ['bullish', 'bearish']
        ),
      },
      {
        key: 'conviction',
        label: HOLDINGS_FILTER_GROUP_META.conviction.label,
        chips: buildTypedChips(
          HOLDINGS_FILTER_CONVICTION_META,
          rows,
          safeState,
          searchQuery,
          'conviction',
          ['high']
        ),
      },
      {
        key: 'dataStatus',
        label: HOLDINGS_FILTER_GROUP_META.dataStatus.label,
        chips: buildTypedChips(
          HOLDINGS_FILTER_DATA_STATUS_META,
          rows,
          safeState,
          searchQuery,
          'dataStatus',
          ['fallback']
        ),
      },
      {
        key: 'review',
        label: HOLDINGS_FILTER_GROUP_META.review.label,
        chips: buildTypedChips(
          HOLDINGS_FILTER_REVIEW_META,
          rows,
          safeState,
          searchQuery,
          'review',
          ['needsReview']
        ),
      },
    ],
  }
}

export function filterHoldingsByChipState(rows = [], state, searchQuery = '') {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => rowMatchesState(row, state, searchQuery))
    .map((row) => row.holding)
}

export function buildLegacyHoldingsFilterStateMirror(state) {
  const safeState = normalizeHoldingsFilterState(state)
  return buildLegacyMirrorFromRetailState({
    intentKey: safeState.intentKey,
    filterGroups: safeState.filterGroups,
  })
}

export function readHoldingsFilterStateFromSearch(search = '', { activePortfolioId = '' } = {}) {
  const params = new URLSearchParams(String(search || ''))
  const nextState = buildBaseRetailState()
  const requestedPortfolioId = String(activePortfolioId || '').trim()
  const scopedPortfolioId = String(
    params.get(HOLDINGS_FILTER_URL_PARAM_KEYS.portfolio) || ''
  ).trim()
  const searchQuery = String(params.get(HOLDINGS_FILTER_URL_PARAM_KEYS.query) || '').trim()
  let hasFilterParams = false

  if (requestedPortfolioId && scopedPortfolioId !== requestedPortfolioId) {
    return {
      hasFilterParams: false,
      filterState: withLegacyMirror(nextState),
      searchQuery: '',
    }
  }

  const intentParam = params.get(HOLDINGS_FILTER_URL_PARAM_KEYS.intent)
  if (intentParam) {
    nextState.intentKey = normalizeIntentKey(intentParam)
    hasFilterParams = true
  }

  for (const [groupKey, paramKey] of Object.entries({
    sector: HOLDINGS_FILTER_URL_PARAM_KEYS.sector,
    type: HOLDINGS_FILTER_URL_PARAM_KEYS.type,
    eventWindow: HOLDINGS_FILTER_URL_PARAM_KEYS.eventWindow,
    pnl: HOLDINGS_FILTER_URL_PARAM_KEYS.pnl,
    risk: HOLDINGS_FILTER_URL_PARAM_KEYS.risk,
    aiSignal: HOLDINGS_FILTER_URL_PARAM_KEYS.aiSignal,
    conviction: HOLDINGS_FILTER_URL_PARAM_KEYS.conviction,
    dataStatus: HOLDINGS_FILTER_URL_PARAM_KEYS.dataStatus,
    review: HOLDINGS_FILTER_URL_PARAM_KEYS.review,
  })) {
    const rawValue = String(params.get(paramKey) || '').trim()
    if (!rawValue) continue
    hasFilterParams = true
    nextState.filterGroups[groupKey] = uniqueStrings(
      rawValue
        .split(',')
        .map((value) => normalizeGroupValue(groupKey, value))
        .filter(Boolean)
    )
  }

  return {
    hasFilterParams: hasFilterParams || Boolean(searchQuery),
    filterState: withLegacyMirror(nextState),
    searchQuery,
  }
}

export function applyHoldingsFilterStateToSearchParams(
  params,
  state,
  searchQuery = '',
  { activePortfolioId = '' } = {}
) {
  const safeParams = params instanceof URLSearchParams ? params : new URLSearchParams(params)
  const safeState = normalizeHoldingsFilterState(state)
  const normalizedQuery = String(searchQuery || '').trim()
  const scopedPortfolioId = String(activePortfolioId || '').trim()
  const hasScopedState =
    safeState.intentKey !== 'all' ||
    Object.values(safeState.filterGroups).some((values) => uniqueStrings(values).length > 0) ||
    Boolean(normalizedQuery)

  for (const key of Object.values(HOLDINGS_FILTER_URL_PARAM_KEYS)) {
    safeParams.delete(key)
  }

  if (hasScopedState && scopedPortfolioId) {
    safeParams.set(HOLDINGS_FILTER_URL_PARAM_KEYS.portfolio, scopedPortfolioId)
  }

  if (safeState.intentKey !== 'all') {
    safeParams.set(HOLDINGS_FILTER_URL_PARAM_KEYS.intent, safeState.intentKey)
  }

  const groupParamEntries = [
    ['sector', HOLDINGS_FILTER_URL_PARAM_KEYS.sector],
    ['type', HOLDINGS_FILTER_URL_PARAM_KEYS.type],
    ['eventWindow', HOLDINGS_FILTER_URL_PARAM_KEYS.eventWindow],
    ['pnl', HOLDINGS_FILTER_URL_PARAM_KEYS.pnl],
    ['risk', HOLDINGS_FILTER_URL_PARAM_KEYS.risk],
    ['aiSignal', HOLDINGS_FILTER_URL_PARAM_KEYS.aiSignal],
    ['conviction', HOLDINGS_FILTER_URL_PARAM_KEYS.conviction],
    ['dataStatus', HOLDINGS_FILTER_URL_PARAM_KEYS.dataStatus],
    ['review', HOLDINGS_FILTER_URL_PARAM_KEYS.review],
  ]

  for (const [groupKey, paramKey] of groupParamEntries) {
    const values = uniqueStrings(safeState.filterGroups[groupKey] || [])
    if (values.length > 0) {
      safeParams.set(paramKey, values.join(','))
    }
  }

  if (normalizedQuery) {
    safeParams.set(HOLDINGS_FILTER_URL_PARAM_KEYS.query, normalizedQuery)
  }

  return safeParams
}
