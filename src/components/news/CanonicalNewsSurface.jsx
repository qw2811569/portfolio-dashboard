// @ts-check
import { useMemo, useState } from 'react'
import { InformationTimelineSection } from './InformationTimelineSection.jsx'
import { InformationSegmentedControl, TimelineWindowPills } from './NewsTimelineControls.jsx'
import { TOKENS, alpha } from '../../theme.js'
import { getDailyPromptNewsKey } from '../../lib/dailyPromptEventSelector.js'
import {
  buildTimelineEvents,
  DEFAULT_TIMELINE_WINDOW,
  formatTimelineTime,
  isPublicMarketEvent,
  isGenericSystemEvent,
  normalizeTimelineHoldingCode,
  normalizeTimelineHoldingCodeSet,
  normalizeTimelineStockCodes,
} from '../../lib/newsTimelineHelpers.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { Button } from '../common'
import { AsOfLabel, formatAsOfMonthDay } from '../common/AsOfLabel.jsx'
import { classifyNewsPriority, inferImpact } from '../../lib/newsPanelHelpers.js'
import { sanitizeHref } from '../../lib/safeHref.js'
import { booleanSortKey, roundForSignedDisplay, toNullableNumber } from '../../lib/numericUtils.js'
import {
  NEWS_ITEM_TYPE,
  getNewsItemType,
  isCountableNewsItem,
  normalizeNewsDedupeLink,
} from '../../lib/newsItemContract.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'

const INFO_CTA_BANNER_STORAGE_KEY = 'info-cta-banner-dismissed'
const INFO_CTA_BANNER_COPY = 'ℹ️ 「查看收盤分析」會帶你到收盤分析頁面，並自動聚焦個股。'

function readInfoCtaBannerDismissed() {
  if (typeof window === 'undefined') return false
  try {
    return window.sessionStorage?.getItem(INFO_CTA_BANNER_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function dismissInfoCtaBanner() {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage?.setItem(INFO_CTA_BANNER_STORAGE_KEY, '1')
  } catch {
    // Session storage can be unavailable in private contexts.
  }
}

function getReasonedEmptyCopy(emptyCopy) {
  // `emptyCopy` is the authority's sentence, computed at the boundary adapter — no raw
  // reason ever reaches this file (Codex R16 on #1112). Only the no-reason fallback is
  // this surface's own.
  if (emptyCopy) return emptyCopy
  return '目前沒有持倉相關新聞。'
}

/**
 * @param {unknown} value
 */
function normalizeIndustryScope(value) {
  return String(value || '').trim()
}

/**
 * @param {string[]} candidates
 * @param {unknown} value
 */
function pushIndustryCandidate(candidates, value) {
  if (Array.isArray(value)) {
    value.forEach((item) => pushIndustryCandidate(candidates, item))
    return
  }
  const normalized = normalizeIndustryScope(value)
  if (normalized) candidates.push(normalized)
}

/**
 * @param {unknown} value
 * @param {string[]} candidates
 */
function collectIndustryCandidatesFromObject(value, candidates) {
  if (!value || typeof value !== 'object') return
  const item =
    /** @type {{ industry?: unknown, industryLabel?: unknown, sector?: unknown, meta?: { industry?: unknown }, stockMeta?: { industry?: unknown }, profile?: { industry?: unknown } }} */ (
      value
    )
  pushIndustryCandidate(candidates, item.industry)
  pushIndustryCandidate(candidates, item.industryLabel)
  pushIndustryCandidate(candidates, item.sector)
  pushIndustryCandidate(candidates, item.meta?.industry)
  pushIndustryCandidate(candidates, item.stockMeta?.industry)
  pushIndustryCandidate(candidates, item.profile?.industry)
}

/**
 * @param {any} event
 */
function collectEventIndustryCandidates(event) {
  const candidates = []
  collectIndustryCandidatesFromObject(event, candidates)
  ;['stockCodes', 'stocks', 'relatedStocks'].forEach((key) => {
    const rows = event?.[key]
    if (!Array.isArray(rows)) return
    rows.forEach((row) => collectIndustryCandidatesFromObject(row, candidates))
  })
  return candidates
}

/**
 * @param {unknown} candidate
 * @param {unknown} activeIndustry
 */
function industryCandidateMatches(candidate, activeIndustry) {
  const normalizedCandidate = normalizeIndustryScope(candidate)
  const normalizedScope = normalizeIndustryScope(activeIndustry)
  if (!normalizedCandidate || !normalizedScope) return false
  if (normalizedCandidate === normalizedScope) return true
  return normalizedCandidate
    .split(/[／/、,，|｜]+/)
    .map((part) => part.trim())
    .includes(normalizedScope)
}

/**
 * @param {unknown[] | Set<unknown>} [holdingCodes]
 * @returns {Map<string, string>}
 */
function buildHoldingIndustryMap(holdingCodes = []) {
  const map = new Map()
  const rows = holdingCodes instanceof Set ? Array.from(holdingCodes) : holdingCodes
  if (!Array.isArray(rows)) return map

  rows.forEach((row) => {
    const code = normalizeTimelineHoldingCode(row)
    if (!code) return
    const candidates = []
    collectIndustryCandidatesFromObject(row, candidates)
    const industry = candidates.find(Boolean)
    if (industry) map.set(code, industry)
  })
  return map
}

/**
 * @param {any} event
 * @param {string} activeIndustry
 * @param {Map<string, string>} holdingIndustryByCode
 */
function eventMatchesIndustryScope(event, activeIndustry, holdingIndustryByCode) {
  const normalizedIndustry = normalizeIndustryScope(activeIndustry)
  if (!normalizedIndustry) return true

  const eventIndustryCandidates = collectEventIndustryCandidates(event)
  if (
    eventIndustryCandidates.some((candidate) =>
      industryCandidateMatches(candidate, normalizedIndustry)
    )
  ) {
    return true
  }

  let sawIndustryMetadata = eventIndustryCandidates.length > 0
  for (const code of normalizeTimelineStockCodes(event)) {
    const holdingIndustry = holdingIndustryByCode.get(normalizeTimelineHoldingCode(code))
    if (holdingIndustry) sawIndustryMetadata = true
    if (industryCandidateMatches(holdingIndustry, normalizedIndustry)) return true
  }

  return !sawIndustryMetadata
}

/**
 * @param {any[]} events
 * @param {string} activeIndustry
 * @param {Map<string, string>} holdingIndustryByCode
 */
function filterEventsByIndustryScope(events, activeIndustry, holdingIndustryByCode) {
  const rows = Array.isArray(events) ? events : []
  if (!normalizeIndustryScope(activeIndustry)) return rows
  return rows.filter((event) =>
    eventMatchesIndustryScope(event, activeIndustry, holdingIndustryByCode)
  )
}

/**
 * @param {{
 *   filteredEvents?: any[],
 *   newsEvents?: any[],
 *   holdingCodes?: unknown[],
 *   activeIndustry?: string,
 * }} args
 */
function buildIndustryScopedSources({
  filteredEvents = [],
  newsEvents = [],
  holdingCodes = [],
  activeIndustry = '',
}) {
  const hasFilteredEvents = Array.isArray(filteredEvents) && filteredEvents.length > 0
  const holdingIndustryByCode = buildHoldingIndustryMap(holdingCodes)

  return {
    filteredEvents: filterEventsByIndustryScope(
      hasFilteredEvents ? filteredEvents : [],
      activeIndustry,
      holdingIndustryByCode
    ),
    newsEvents: filterEventsByIndustryScope(
      hasFilteredEvents ? [] : newsEvents,
      activeIndustry,
      holdingIndustryByCode
    ),
  }
}

/**
 * Format a number as a signed pct string for the ticker chip.
 * `+3.20%` for positive, `-2.71%` for negative, `0.00%` for flat, empty
 * when the number is missing (the chip omits the pct cleanly).
 *
 * @param {unknown} pct
 * @returns {string}
 */
function formatTickerPct(pct) {
  const n = toNullableNumber(pct)
  if (n == null) return ''
  const rounded = roundForSignedDisplay(n, 2) ?? 0
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : ''
  return `${sign}${Math.abs(rounded).toFixed(2)}%`
}

/**
 * Derive the chip tone from the price-change sign per NEWS-PAGE-SPEC §2.2:
 *   up      → cta orange (positive or flat)
 *   warn    → grey-negative (down; 紅線「不能用紅」)
 *   neutral → iron grey when price change is absent (never guess from headline)
 *
 * @param {unknown} pct
 * @returns {'up' | 'warn' | 'neutral'}
 */
function deriveTickerTone(pct) {
  const n = toNullableNumber(pct)
  if (n == null) return 'neutral'
  return n < 0 ? 'warn' : 'up'
}

/**
 * Without a numeric price change, ticker chips stay neutral instead of guessing
 * direction from headline keywords or event impact.
 *
 * @returns {'neutral'}
 */
function deriveFallbackTone() {
  return 'neutral'
}

/**
 * @param {any} event
 * @param {Record<string, number>} [priceChangePctByCode] — today's pct map
 *   keyed by stock code (e.g. { '2330': 3.20, '2454': -2.71 }). When
 *   supplied the chip renders `<code> +3.20%` and the tone is derived
 *   from the sign per NEWS-PAGE-DESIGN-LOCK §「契約 4」. Absent ⇒ pct
 *   string is empty and tone stays `neutral` (never guessed from headline text).
 */
function timelineEventToStreamItem(event, priceChangePctByCode = {}) {
  const codes = Array.from(normalizeTimelineHoldingCodeSet(event?.stockCodes || []))
  const marketContext = isPublicMarketEvent(event)
  if (codes.length === 0 && !marketContext) return null
  const hasPctMap = priceChangePctByCode && typeof priceChangePctByCode === 'object'
  const fallbackTone = deriveFallbackTone()
  const raw = event?.raw || event
  const tickerForCode = (code) => {
    const pct = hasPctMap ? priceChangePctByCode[code] : undefined
    const hasPct = toNullableNumber(pct) != null
    return {
      code,
      pct: hasPct ? formatTickerPct(pct) : '',
      tone: hasPct ? deriveTickerTone(pct) : fallbackTone,
    }
  }
  const tickers =
    marketContext && codes.length === 0
      ? [{ code: '市場', pct: '', tone: fallbackTone }]
      : codes.map(tickerForCode)
  const genericSystemEvent = event.genericSystemEvent === true || isGenericSystemEvent(event)
  const day =
    event?.date instanceof Date ? `${event.date.getMonth() + 1}/${event.date.getDate()}` : ''
  const clock = Number.isFinite(event?.time) ? formatTimelineTime(event.time) : ''
  return {
    ...(raw && typeof raw === 'object' ? raw : {}),
    raw,
    stockCodes: codes,
    tickers,
    dayOffset: event.dayOffset,
    clockTime: event.time,
    time: [[day, clock].filter(Boolean).join(' '), event.source || '事件資料']
      .filter(Boolean)
      .join(' · '),
    headline: event?.title || '未命名事件',
    body: event?.detail || '',
    marketContext,
    genericSystemEvent,
    itemType: getNewsItemType({ ...raw, genericSystemEvent }),
  }
}

function mergeStreamStockRefs(left = [], right = []) {
  const merged = []
  const seen = new Set()
  for (const stock of [...left, ...right]) {
    const code = normalizeTimelineHoldingCode(stock)
    if (!code || seen.has(code)) continue
    seen.add(code)
    merged.push(stock && typeof stock === 'object' ? { ...stock } : stock)
  }
  return merged
}

function mergeStreamItems(existing, next) {
  const tickers = []
  const seenTickers = new Set()
  for (const ticker of [...(existing.tickers || []), ...(next.tickers || [])]) {
    const code = normalizeTimelineHoldingCode(ticker)
    if (!code || seenTickers.has(code)) continue
    seenTickers.add(code)
    tickers.push({ ...ticker })
  }

  const relatedStocks = mergeStreamStockRefs(
    existing.raw?.relatedStocks || existing.relatedStocks || [],
    next.raw?.relatedStocks || next.relatedStocks || []
  )
  const stockCodes = mergeStreamStockRefs(existing.stockCodes || [], next.stockCodes || [])

  return {
    ...existing,
    stockCodes,
    tickers,
    relatedStocks,
    raw: {
      ...(existing.raw && typeof existing.raw === 'object' ? existing.raw : {}),
      relatedStocks,
      stockCodes,
    },
  }
}

function dedupeStreamItemsByNormalizedLink(items = []) {
  const output = []
  const indexByLink = new Map()

  for (const item of items) {
    const link = item?.normalizedLink || item?.link || item?.raw?.normalizedLink || item?.raw?.link
    const normalizedLink =
      getNewsItemType(item) === NEWS_ITEM_TYPE.NEWS ? normalizeNewsDedupeLink(link) : ''
    if (!normalizedLink) {
      output.push(item)
      continue
    }

    const existingIndex = indexByLink.get(normalizedLink)
    if (existingIndex != null) {
      output[existingIndex] = mergeStreamItems(output[existingIndex], item)
      continue
    }

    indexByLink.set(normalizedLink, output.length)
    output.push({ ...item, normalizedLink })
  }

  return output
}

// Older items stay reachable in a folded group.
const RECENT_DAYS = 3

/**
 * Stream order: what already happened, newest first; then upcoming events, nearest first; then system
 * reminders. The timeline view keeps its own ascending order.
 */
function compareStreamItems(left, right) {
  const reminder =
    booleanSortKey(left.genericSystemEvent) - booleanSortKey(right.genericSystemEvent)
  if (reminder !== 0) return reminder
  const upcoming = booleanSortKey(left.dayOffset > 0) - booleanSortKey(right.dayOffset > 0)
  if (upcoming !== 0) return upcoming
  const direction = left.dayOffset > 0 ? 1 : -1
  if (left.dayOffset !== right.dayOffset) return (left.dayOffset - right.dayOffset) * direction
  // Items of the same day without a known time go after the timed ones.
  const leftTimed = Number.isFinite(left.clockTime)
  const rightTimed = Number.isFinite(right.clockTime)
  if (leftTimed && rightTimed) return (left.clockTime - right.clockTime) * direction
  return booleanSortKey(rightTimed) - booleanSortKey(leftTimed)
}

/**
 * @param {{
 *   filteredEvents?: any[],
 *   newsEvents?: any[],
 *   holdingCodes?: unknown[],
 *   activeHoldingCode?: string,
 * }} args
 */
function buildStreamItems({
  filteredEvents = [],
  newsEvents = [],
  holdingCodes = [],
  activeHoldingCode = '',
  priceChangePctByCode = {},
}) {
  const hasHoldingScope =
    Boolean(String(activeHoldingCode || '').trim()) ||
    normalizeTimelineHoldingCodeSet(holdingCodes).size > 0
  if (!hasHoldingScope) return []

  const eventItems = buildTimelineEvents({
    filteredEvents,
    newsEvents,
    holdingCodes,
    activeHoldingCode,
  })
    .map((event) => timelineEventToStreamItem(event, priceChangePctByCode))
    .filter(Boolean)
    .sort(compareStreamItems)

  return dedupeStreamItemsByNormalizedLink(eventItems)
}

/**
 * @param {{
 *   informationView: 'stream' | 'timeline',
 *   onInformationViewChange: (value: string) => void,
 *   timelineLane: string,
 *   setTimelineLane: (value: string) => void,
 *   timelineWindow: string,
 *   setTimelineWindow: (value: string) => void,
 *   filteredEvents?: any[],
 *   newsEvents?: any[],
 *   emptyCopyByCode?: Record<string, string | null>,
 *   onOpenEvent?: (event: any, trigger?: HTMLElement) => void,
 *   holdingCodes?: unknown[],
 *   activeHoldingCode?: string,
 *   activeIndustry?: string,
 *   onClearIndustryScope?: () => void,
 *   onNavigateDaily?: (item: any) => void,
 *   reportedNewsKeys?: Set<string>,
 *   resolvedTradingDay?: string | null,
 *   asOfIsFallback?: boolean,
 *   asOfUpdateAvailability?: 'available' | 'temporarily-unavailable',
 *   viewMode?: string,
 * }} props
 */
// Exported for unit testing the LOCK §「契約 4」 ticker pct + tone helpers.
// Keep this internal — surface consumers should not reach in.
export const __internal = {
  formatTickerPct,
  deriveTickerTone,
  deriveFallbackTone,
  timelineEventToStreamItem,
}

export function CanonicalNewsSurface({
  informationView,
  onInformationViewChange,
  timelineLane,
  setTimelineLane,
  timelineWindow = DEFAULT_TIMELINE_WINDOW,
  setTimelineWindow = () => {},
  filteredEvents = [],
  newsEvents = [],
  emptyCopyByCode = {},
  onOpenEvent = () => {},
  holdingCodes = [],
  activeHoldingCode = '',
  activeIndustry = '',
  onClearIndustryScope = () => {},
  onNavigateDaily = () => {},
  // Items a saved closing analysis really used (see collectReportedNewsKeys).
  reportedNewsKeys = new Set(),
  resolvedTradingDay = null,
  asOfIsFallback = false,
  asOfUpdateAvailability = 'available',
  // Per NEWS-PAGE-DESIGN-LOCK §「契約 4」 ticker chips render
  // `<code> <pct>` (e.g. `2330 +3.20%`) AND derive tone from the pct sign,
  // not event.impact severity or headline keywords. Caller supplies a
  // `{ [code]: number }` map; absent entries fall back to empty pct + neutral tone.
  priceChangePctByCode = {},
  viewMode = 'retail',
}) {
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const [ctaBannerDismissed, setCtaBannerDismissed] = useState(readInfoCtaBannerDismissed)
  const hasKickerAsOf =
    formatAsOfMonthDay(resolvedTradingDay) != null ||
    asOfUpdateAvailability === 'temporarily-unavailable'
  const industryScope = normalizeIndustryScope(activeIndustry)
  const scopedSources = useMemo(
    () => buildIndustryScopedSources({ filteredEvents, newsEvents, holdingCodes, activeIndustry }),
    [activeIndustry, filteredEvents, holdingCodes, newsEvents]
  )
  // Pass priceChangePctByCode down so the ticker chip pct + tone derive
  // from the actual price-change sign per LOCK §「契約 4」. Default {}
  // means no pct → tone stays neutral (never guessed from headline text).
  const safePriceChangePctByCode =
    priceChangePctByCode && typeof priceChangePctByCode === 'object' ? priceChangePctByCode : {}
  const streamItems = buildStreamItems({
    filteredEvents: scopedSources.filteredEvents,
    newsEvents: scopedSources.newsEvents,
    holdingCodes,
    activeHoldingCode,
    priceChangePctByCode: safePriceChangePctByCode,
  })
  const streamHoldingCodes = Array.from(normalizeTimelineHoldingCodeSet(holdingCodes))
  const emptyCopyCode =
    normalizeTimelineHoldingCode(activeHoldingCode) || streamHoldingCodes[0] || ''
  const streamEmptyCopy = emptyCopyCode ? emptyCopyByCode?.[emptyCopyCode] || null : null
  const handleDismissCtaBanner = () => {
    dismissInfoCtaBanner()
    setCtaBannerDismissed(true)
  }

  return (
    <section className="news-canonical-page">
      <div className="news-canonical-shell">
        <div className="news-canonical-kicker">
          {hasKickerAsOf ? (
            <AsOfLabel
              resolvedTradingDay={resolvedTradingDay}
              isFallback={asOfIsFallback}
              label="情報脈絡 ·"
              updateAvailability={asOfUpdateAvailability}
            />
          ) : (
            '情報脈絡'
          )}
        </div>
        <h1 className="news-canonical-title" data-testid="news-canonical-title">
          只挑跟你持倉有關的。
        </h1>

        {showHoldingsRows ? (
          <>
            <InformationSegmentedControl
              value={informationView}
              onChange={onInformationViewChange}
            />
            {informationView === 'timeline' ? (
              <TimelineWindowPills value={timelineWindow} onChange={setTimelineWindow} />
            ) : null}
            {!ctaBannerDismissed ? (
              <div className="info-cta-banner" data-testid="info-cta-banner">
                <span>{INFO_CTA_BANNER_COPY}</span>
                <button type="button" className="ui-btn" onClick={handleDismissCtaBanner}>
                  × 知道了
                </button>
              </div>
            ) : null}

            {industryScope ? (
              <div className="news-canonical-scope-row" data-testid="news-industry-scope">
                <span className="news-canonical-ticker">篩選：{industryScope}</span>
                <button
                  type="button"
                  className="news-canonical-scope-clear"
                  onClick={onClearIndustryScope}
                >
                  清除
                </button>
              </div>
            ) : null}

            {informationView === 'stream' ? (
              <CanonicalNewsStream
                items={streamItems}
                holdingCodes={streamHoldingCodes}
                priceChangePctByCode={safePriceChangePctByCode}
                emptyCopy={streamEmptyCopy}
                reportedNewsKeys={reportedNewsKeys}
                ctaBannerDismissed={ctaBannerDismissed}
                onNavigateDaily={onNavigateDaily}
              />
            ) : (
              <InformationTimelineSection
                filteredEvents={scopedSources.filteredEvents}
                newsEvents={scopedSources.newsEvents}
                activeLane={timelineLane}
                setActiveLane={setTimelineLane}
                timelineWindow={timelineWindow}
                reportedNewsKeys={reportedNewsKeys}
                onOpenEvent={onOpenEvent}
                holdingCodes={holdingCodes}
                activeHoldingCode={activeHoldingCode}
              />
            )}
          </>
        ) : (
          <div
            className="news-canonical-timeline-empty"
            data-testid="news-aggregate-only-notice"
            role="status"
          >
            <div className="news-canonical-timeline-empty-kicker">情報脈絡</div>
            <div className="news-canonical-timeline-empty-title">
              這個組合只看合計，不列個股新聞與持股相關情報。
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

/**
 * @param {{
 *   items: any[],
 *   holdingCodes?: string[],
 *   priceChangePctByCode?: Record<string, number>,
 *   emptyCopy?: string | null,
 *   reportedNewsKeys?: Set<string>,
 *   ctaBannerDismissed?: boolean,
 *   onNavigateDaily?: (item: any) => void,
 * }} props
 */
function CanonicalNewsStream({
  items,
  holdingCodes = [],
  priceChangePctByCode = {},
  emptyCopy = null,
  reportedNewsKeys = new Set(),
  ctaBannerDismissed = false,
  onNavigateDaily = () => {},
}) {
  const isMobile = useIsMobile()
  const [tooltipKey, setTooltipKey] = useState('')
  const countableItemCount = items.filter(isCountableNewsItem).length
  const emptyTickerTone = (code) => {
    const rawPct = priceChangePctByCode?.[code]
    return toNullableNumber(rawPct) != null ? deriveTickerTone(rawPct) : 'neutral'
  }
  const articles = items.map((item, index) => {
    const itemKey = item.id || item.headline || `${item.time}-${index}`
    // B-015 R2 (Codex R1 P1): apply the priority tier on the
    // PRODUCTION canonical stream (not just the legacy
    // `NewsFeedCard`). Compute per-item from the raw event
    // payload + current holdingCodes scope.
    const itemForClassifier = item.raw || item
    const itemImpact = inferImpact(itemForClassifier)
    const priorityTier = classifyNewsPriority(itemForClassifier, itemImpact, holdingCodes)
    // The link is an untrusted feed value: only a script-safe scheme becomes an anchor.
    const safeLink = sanitizeHref(item.link || item.raw?.link)
    const isReported = reportedNewsKeys.has(getDailyPromptNewsKey(item.raw || item))
    return (
      <article
        className="news-canonical-stream-item news-stream-fade-up"
        data-delay={index}
        data-priority-tier={priorityTier}
        key={`${item.time}-${item.headline}-${index}`}
        style={{
          '--fade-delay': `${index * 80}ms`,
          // B-015 R2: tier-driven visual weight inline so the
          // production stream gets the same visual contract as
          // the legacy card path.
          borderLeft:
            priorityTier === 'holding' ? `4px solid ${TOKENS.cta}` : '4px solid transparent',
          paddingLeft: 12,
          opacity: priorityTier === 'noise' ? 0.65 : 1,
        }}
      >
        <div className="news-canonical-stream-meta">
          {item.tickers.map(({ code, pct, tone }) => (
            <span className={`num news-canonical-ticker is-${tone}`} key={code}>
              {[code, pct].filter(Boolean).join(' ')}
            </span>
          ))}
          {isReported ? <span className="news-canonical-auto-label">✓ 已納入收盤分析</span> : null}
          <span className="news-canonical-time">{item.time}</span>
        </div>
        <h2 className="news-canonical-stream-title">
          {item.genericSystemEvent ? <span className="generic-chip">系統提醒</span> : null}
          {safeLink ? (
            <a href={safeLink} target="_blank" rel="noopener noreferrer">
              {item.headline}
            </a>
          ) : (
            item.headline
          )}
        </h2>
        {item.body ? (
          <p
            className={`news-canonical-stream-body${item.genericSystemEvent ? ' is-generic' : ''}`}
          >
            {item.body}
          </p>
        ) : null}
        <div className="news-canonical-stream-actions">
          <Button
            onClick={() => onNavigateDaily(item)}
            style={{
              marginTop: 18,
              background: TOKENS.cta,
              border: `1px solid ${alpha(TOKENS.cta, '40')}`,
              color: TOKENS.bone,
              textTransform: 'none',
            }}
          >
            {isReported ? '查看收盤分析中的影響' : '查看收盤分析'}
          </Button>
          {isMobile && ctaBannerDismissed ? (
            <span className="info-cta-tooltip-wrap">
              <button
                type="button"
                className="ui-btn info-cta-help"
                aria-label="查看說明"
                onClick={() => setTooltipKey((current) => (current === itemKey ? '' : itemKey))}
              >
                ?
              </button>
              {tooltipKey === itemKey ? (
                <span className="info-cta-tooltip">{INFO_CTA_BANNER_COPY}</span>
              ) : null}
            </span>
          ) : null}
        </div>
      </article>
    )
  })
  const isOlder = (_article, index) => items[index].dayOffset < -RECENT_DAYS
  const older = articles.filter(isOlder)
  const recent = articles.filter((article, index) => !isOlder(article, index))
  return (
    <div className="news-canonical-stream" data-testid="news-layout">
      <div className="news-canonical-count-badge">共 {countableItemCount} 則情報</div>
      {items.length === 0 && (
        <div className="news-canonical-timeline-empty">
          <div className="news-canonical-timeline-empty-kicker">持倉新聞</div>
          <div className="news-canonical-timeline-empty-title">
            {getReasonedEmptyCopy(emptyCopy)}
          </div>
          {holdingCodes.length > 0 && (
            <div className="news-canonical-stream-meta" data-testid="news-holding-scope">
              {holdingCodes.map((code) => (
                <span
                  className={`num news-canonical-ticker is-${emptyTickerTone(code)}`}
                  key={code}
                >
                  {code}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      {items.length > 0 && recent.length === 0 ? (
        <p className="news-canonical-stream-body">最近三天沒有持倉相關新聞。</p>
      ) : null}
      {recent}
      {older.length > 0 ? (
        <details className="news-canonical-older" data-testid="news-older-group">
          <summary>較早 {older.length} 則</summary>
          {older}
        </details>
      ) : null}
    </div>
  )
}
