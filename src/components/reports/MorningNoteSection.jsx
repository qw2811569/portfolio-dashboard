// @ts-check
import { createElement as h, useId } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import {
  collectPortfolioStockIdentities,
  redactMorningNoteForAggregateOnly,
} from '../../lib/aggregateOnlyView.js'
import { filterAggregateOnlyEvents } from '../../lib/eventUtils.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { formatSignedPct, summarizeHoldingStatus } from '../../lib/dailyReportHelpers.js'
import { DAILY_REPORT_USABLE_TIER, getReportUsableTier } from '../../lib/dailyReportContract.js'
import { formatAsOfMonthDay } from '../../lib/asOfPresentation.js'
import { normalizeTradingDayKey } from '../../lib/datetime.js'
import { isFixedMarketNote } from '../../lib/fixedMarketNote.js'
import { resolveLastTradingDayKey } from '../../lib/market.js'
import {
  buildMorningNoteDateLabel,
  stripMorningNoteMarkdown,
} from '../../lib/morningNoteBuilder.js'
import { toNullableNumber } from '../../lib/numericUtils.js'
import {
  formatWatchlistReferenceSegment,
  WATCHLIST_REFERENCE_UNAVAILABLE,
} from '../../lib/watchlistReference.js'
import { AggregateDailySummary } from './AggregateDailySummary.jsx'
import { FixedMarketNoteBlocks } from './FixedMarketNoteBlocks.jsx'

const dateStatusStyle = {
  fontSize: 12,
  color: C.textSec,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 0,
}

// Quiet-day card typography is extracted so the same explicit style object is
// shared without spreading typography inside a JSX style prop.
const quietDayTitleStyle = {
  marginBottom: 4,
  fontSize: 14,
  fontWeight: 600,
  color: C.text,
}
const quietDayBodyStyle = {
  fontSize: 13,
  color: C.text,
  lineHeight: 1.45,
}

// P5 #1 (Codex R1 8-scenario list, 2026-05-25): `sections.todayEvents`
// could be a non-array (`'bad'` string or `{ length: 1 }`) under drifted
// remote payloads. `?.length` succeeds on both, but `.map` then crashes.
// `safeArr` is the single guard used before any iteration.
const safeArr = (value) => (Array.isArray(value) ? value : [])

/**
 * Morning Note Section — auto-assembled daily trading memo.
 *
 * `onHandoff` (P5 #1, SA §6.12): optional. When provided, today-event
 * and holding rows render as `<button>` and a Daily action surfaces at
 * the bottom (gated on `dailyReport` readiness per R2 hostile-UX #3).
 * When omitted (e.g. legacy `DailyReportPanel` mount), everything stays
 * display-only.
 *
 * @param {{
 *   morningNote?: any,
 *   viewMode?: string,
 *   dailyReport?: any,
 *   holdings?: any[],
 *   onHandoff?: ((args: { target: 'events' | 'holdings' | 'daily', code?: string }) => void) | null,
 * }} props
 */
export function MorningNoteSection({
  morningNote,
  viewMode = 'retail',
  dailyReport = null,
  holdings = [],
  watchlist = [],
  tradeLog = [],
  onHandoff = null,
}) {
  // B-024 (full-sweep 2026-05-25): `useId` MUST run before any early
  // return so React's hook-call order stays stable across renders.
  // The actual description string is composed below (after sections
  // are validated); only the id is reserved here.
  const dailyHandoffDescriptionId = useId()
  if (!morningNote) return null
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const effectiveNote = showHoldingsRows
    ? morningNote
    : redactMorningNoteForAggregateOnly(morningNote)
  // Phase 4C F8 (Codex design — harden against malformed remote
  // morning-note responses). Pre-F8 `const { sections } = morningNote`
  // then read `sections.todayEvents?.length` — if `sections` itself
  // was missing/undefined (malformed remote payload), the `sections.x`
  // read threw `TypeError: Cannot read properties of undefined`.
  const sections = effectiveNote.sections || {}
  const showPerStockDiff = showHoldingsRows && isViewModeEnabled('showPerStockDiff', viewMode)
  const handoffEnabled = typeof onHandoff === 'function'
  const loadIsTemporarilyUnavailable = effectiveNote.loadAvailability === 'temporarily-unavailable'
  // A degraded cold start has no trustworthy as-of date. Do not let the
  // fallback note's requested date masquerade as a generated morning-note date.
  const dateLabel =
    loadIsTemporarilyUnavailable && !effectiveNote.resolvedTradingDay
      ? '每日交易備忘'
      : buildMorningNoteDateLabel(effectiveNote)
  const dateStatusLabel = h(
    'div',
    { style: dateStatusStyle },
    dateLabel,
    loadIsTemporarilyUnavailable
      ? h(
          'span',
          {
            className: 'morning-note__load-unavailable',
            style: { opacity: 0.72 },
          },
          `${dateLabel ? ' · ' : ''}暫時無法載入`
        )
      : null
  )

  // R2-R3 (Codex eng #3 + R2 eng #2): `safeArr` validates array-ness;
  // `isObjectRow` validates the row is a plain object. R3 adds per-
  // section field validators that drop rows missing the fields the
  // template substitutes — pre-R3 `{ nested: { invalid: true } }`
  // passed `typeof === 'object'` and rendered `undefined(undefined)`.
  const isObjectRow = (row) => row != null && typeof row === 'object'
  const hasAny = (row, ...keys) => {
    for (const key of keys) {
      const value = row?.[key]
      if (typeof value === 'string' ? value.trim() : value != null && value !== '') {
        return true
      }
    }
    return false
  }
  const hasText = (value) => typeof value === 'string' && value.trim() !== ''
  const hasHoldingStatusContent = (row) =>
    hasText(row?.conviction) ||
    hasText(row?.pillarSummary) ||
    toNullableNumber(row?.stopLossDistance) != null
  const portfolioStockIdentities = collectPortfolioStockIdentities({
    holdings,
    watchlist,
    tradeLog,
    extra: [...safeArr(sections.holdingStatus), ...safeArr(sections.watchlistAlerts)],
  })
  const rawTodayEvents = safeArr(sections.todayEvents)
    .filter(isObjectRow)
    .filter((row) => hasAny(row, 'title', 'name'))
  const todayEvents = showPerStockDiff
    ? rawTodayEvents
    : filterAggregateOnlyEvents(rawTodayEvents, portfolioStockIdentities)
  const holdingStatusRows = safeArr(sections.holdingStatus)
    .filter(isObjectRow)
    .filter((row) => hasAny(row, 'code', 'name'))
    .filter(hasHoldingStatusContent)
  const watchlistAlerts = showPerStockDiff
    ? safeArr(sections.watchlistAlerts)
        .filter(isObjectRow)
        .filter((row) => hasAny(row, 'code', 'name'))
    : []
  const announcements = showPerStockDiff
    ? safeArr(sections.announcements)
        .filter(isObjectRow)
        .filter((row) => hasAny(row, 'code', 'name', 'title'))
    : []
  const formatWatchlistAlert = (row) => {
    const referencePrice = formatWatchlistReferenceSegment(row)
    if (referencePrice === WATCHLIST_REFERENCE_UNAVAILABLE) {
      return `${row.name}(${row.code}) 進場價 ${row.entryPrice}（${referencePrice}）`
    }

    const distance = formatSignedPct(row.distance, 1, '')
    const distanceLabel = distance ? `距離 ${distance} · ` : ''
    return `${row.name}(${row.code}) 接近進場價 ${row.entryPrice}（${distanceLabel}${referencePrice}）`
  }
  // A quiet-day note = a REAL available note (headline/summary/lead) that simply has no
  // event rows. A missing/failed snapshot carries ONLY a fallbackMessage with an empty
  // headline (buildMorningNoteFallbackNote, api/_lib/morning-note.js:195,201) and must NOT
  // render as a quiet-day card — the parent (e.g. DashboardPanel v3 homepage) intentionally
  // suppresses that retired fallback copy. So exclude unavailable states and do NOT count
  // fallbackMessage as quiet-day content (Qwen PR #484 D-1/E-1 BLOCKER).
  const noteIsUnavailable =
    effectiveNote.staleStatus === 'missing' || effectiveNote.staleStatus === 'failed'
  const isFixedFormat = !noteIsUnavailable && isFixedMarketNote(effectiveNote)
  const legacyHeadline =
    noteIsUnavailable || !showHoldingsRows ? '' : stripMorningNoteMarkdown(effectiveNote.headline)
  const legacySummary =
    noteIsUnavailable || !showHoldingsRows
      ? ''
      : stripMorningNoteMarkdown(effectiveNote.summary || effectiveNote.lead)
  const legacyFocusPoints =
    noteIsUnavailable || !showHoldingsRows
      ? []
      : safeArr(effectiveNote.focusPoints)
          .map((item) =>
            stripMorningNoteMarkdown(
              typeof item === 'string' ? item : item?.text || item?.title || ''
            )
          )
          .filter(Boolean)
  const hasLegacyText = Boolean(legacyHeadline || legacySummary || legacyFocusPoints.length > 0)

  // R3 (Codex eng R2 #1 + hostile-UX R2 UX-2 + UX-3): Daily CTA must
  // gate on the canonical report usability tier, not bare object
  // truthiness. `dailyReport = {}` resolves to UNUSABLE per
  // `getReportUsableTier`, so the CTA must NOT fire. Tier also drives
  // the copy: FULL → 完整收盤分析; SUMMARY → 目前的收盤分析 (honest about
  // partial AI); DATA_ONLY / UNUSABLE → hidden.
  // Keep a single `h('button', ...)` site inside `MorningNoteSection` so
  // `check-global-tap-target-inventory` matches the existing button identity.
  const dailyUsableTier = getReportUsableTier(dailyReport)
  const dailyHandoffReady =
    dailyUsableTier === DAILY_REPORT_USABLE_TIER.FULL ||
    dailyUsableTier === DAILY_REPORT_USABLE_TIER.SUMMARY
  const dailyHandoffLabel =
    dailyUsableTier === DAILY_REPORT_USABLE_TIER.FULL ? '看完整收盤分析' : '看目前的收盤分析'
  const dailyHandoffButton =
    handoffEnabled && dailyHandoffReady
      ? h(
          'button',
          {
            type: 'button',
            'data-testid': 'morning-note-daily-handoff',
            'aria-label': dailyHandoffLabel,
            // B-024: only the legacy branch mounts the visually-hidden
            // description target below; omit aria-describedby on fixed notes.
            ...(!isFixedFormat ? { 'aria-describedby': dailyHandoffDescriptionId } : {}),
            onClick: () => onHandoff({ target: 'daily' }),
            style: {
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: C.textSec,
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=p5-morning-note reason=cta-affordance
              fontSize: 13,
              // R3 (hostile-UX UX-3): mobile-grade tap target — ≥44px.
              minHeight: 44,
              padding: '12px 4px',
              textDecoration: 'underline',
              textAlign: 'left',
            },
          },
          `${dailyHandoffLabel} →`
        )
      : null

  if (isFixedFormat) {
    const resolvedDay =
      normalizeTradingDayKey(morningNote.resolvedTradingDay || morningNote.marketDate) || ''
    const requestedDay = normalizeTradingDayKey(morningNote.requestedTradingDay) || ''
    const expectedNoteDay = requestedDay ? resolveLastTradingDayKey(requestedDay) : ''
    const showOutdatedNotice = Boolean(
      !loadIsTemporarilyUnavailable &&
      expectedNoteDay &&
      resolvedDay &&
      resolvedDay < expectedNoteDay
    )
    const resolvedMd = formatAsOfMonthDay(resolvedDay)
    const expectedMd = formatAsOfMonthDay(expectedNoteDay)
    const dataMd = formatAsOfMonthDay(morningNote.dataDate)

    return h(
      Card,
      {
        style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 8,
          },
        },
        dateStatusLabel
      ),
      showOutdatedNotice &&
        resolvedMd &&
        expectedMd &&
        h(
          'div',
          {
            'data-testid': 'morning-note-outdated-notice',
            role: 'note',
            className: 'fixed-note-callout',
            style: {
              marginBottom: 10,
              borderLeftColor: C.ctaSoft,
              background: C.amberBg || alpha(C.ctaSoft, '14'),
              color: C.text,
            },
          },
          `這份是 ${resolvedMd} 的晨報${dataMd ? `（資料日 ${dataMd}）` : ''}，${expectedMd} 的還沒產生。`
        ),
      h(FixedMarketNoteBlocks, {
        note: morningNote,
        viewMode,
      }),
      dailyHandoffButton &&
        h(
          'div',
          { style: { marginTop: 8, paddingTop: 8, borderTop: `1px solid ${alpha(C.ink, '12')}` } },
          dailyHandoffButton
        )
    )
  }

  const hasContent =
    todayEvents.length > 0 ||
    holdingStatusRows.length > 0 ||
    watchlistAlerts.length > 0 ||
    announcements.length > 0

  if (!hasContent && !hasLegacyText && !loadIsTemporarilyUnavailable) return null

  if (!hasContent && !hasLegacyText) {
    return h(
      Card,
      {
        style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` },
      },
      dateStatusLabel
    )
  }

  const eventsStatus =
    typeof morningNote.eventsStatus === 'string'
      ? morningNote.eventsStatus.trim().toLowerCase()
      : ''
  const eventsVerifiedEmpty =
    Array.isArray(sections.todayEvents) &&
    todayEvents.length === 0 &&
    (morningNote.eventsChecked === true ||
      eventsStatus === 'available' ||
      eventsStatus === 'checked' ||
      eventsStatus === 'ok' ||
      (hasText(morningNote.eventsGeneratedDate) &&
        !['missing', 'stale', 'unavailable', 'error', 'failed'].includes(eventsStatus)))
  const showVerifiedNoEventsLine =
    !hasContent && !legacySummary && legacyFocusPoints.length === 0 && eventsVerifiedEmpty
  const quietDayMessage = '今天沒有需要特別留意的事件，先看持倉與觀察清單即可。'

  // SA §6.12 handoff resolver — today events.
  // R2 (Codex eng #4): derive a DISTINCT candidate set from `stocks`
  // first then `relatedPillars[].stockId`. Route to holdings only if
  // exactly one distinct non-empty code exists; otherwise route to
  // events (multiple distinct → ambiguous; zero → no detail to open).
  const resolveEventHandoff = (event) => {
    const candidates = new Set()
    for (const raw of safeArr(event?.stocks)) {
      const code = String(raw || '').trim()
      if (code) candidates.add(code)
    }
    if (candidates.size === 0) {
      for (const pillar of safeArr(event?.relatedPillars)) {
        const code = String(pillar?.stockId || '').trim()
        if (code) candidates.add(code)
      }
    }
    if (candidates.size === 1) {
      const [only] = candidates
      return { target: 'holdings', code: only }
    }
    return { target: 'events' }
  }

  // B-024 (full-sweep 2026-05-25): description text for the CTA's
  // `aria-describedby` target. The id is reserved at the top of the
  // component (hook-call discipline); this just composes the summary
  // string from the validated section row counts + handoff tier.
  const dailyHandoffParts = []
  if (todayEvents.length > 0) dailyHandoffParts.push(`${todayEvents.length} 條事件`)
  if (holdingStatusRows.length > 0) dailyHandoffParts.push(`${holdingStatusRows.length} 檔持倉狀態`)
  if (watchlistAlerts.length > 0) dailyHandoffParts.push(`${watchlistAlerts.length} 條觀察清單動態`)
  const dailyHandoffTierLabel =
    dailyUsableTier === DAILY_REPORT_USABLE_TIER.FULL ? '完整收盤分析' : '目前已有的收盤分析'
  const dailyHandoffDescription = dailyHandoffParts.length
    ? `備忘整理了 ${dailyHandoffParts.join('、')}，可一鍵帶入${dailyHandoffTierLabel}。`
    : `一鍵帶入${dailyHandoffTierLabel}。`

  // R2 (Codex hostile-UX #2): accessible label MUST match the resolved
  // target. Pre-R2 button always said `前往事件：{title}` but single-stock
  // events resolved to holdings — screen-reader contract violation.
  const eventAriaLabel = (event) => {
    const handoff = resolveEventHandoff(event)
    const title = String(event?.title || '').trim()
    if (handoff.target === 'holdings') {
      return `查看 ${handoff.code} 持倉相關事件${title ? `：${title}` : ''}`
    }
    return `前往事件${title ? `：${title}` : ''}`
  }

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 8,
        },
      },
      dateStatusLabel
    ),

    hasLegacyText &&
      h(
        'div',
        { style: { marginBottom: hasContent ? 8 : 0 } },
        legacyHeadline &&
          h(
            'div',
            { 'data-testid': 'morning-note-headline', style: quietDayTitleStyle },
            legacyHeadline
          ),
        legacySummary &&
          h(
            'div',
            { 'data-testid': 'morning-note-summary', style: quietDayBodyStyle },
            legacySummary
          ),
        legacyFocusPoints.length > 0 &&
          h(
            'div',
            {
              'data-testid': 'morning-note-focus-points',
              style: { marginTop: legacyHeadline || legacySummary ? 6 : 0 },
            },
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
              '重點'
            ),
            h(
              'ul',
              { className: 'fixed-note-list', style: { color: C.text } },
              legacyFocusPoints.map((point, idx) => h('li', { key: idx }, point))
            )
          ),
        showVerifiedNoEventsLine && h('div', { style: quietDayBodyStyle }, quietDayMessage)
      ),

    // Today events — clickable when onHandoff is provided.
    todayEvents.length > 0 &&
      h(
        'div',
        { style: { marginBottom: 8 } },
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
          '今日事件'
        ),
        todayEvents.map((e, i) => {
          const eventBody = [
            e.impactLabel &&
              h(
                'span',
                {
                  key: 'impact',
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 11,
                    padding: '4px 8px',
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    borderRadius: 3,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontWeight: 600,
                    background:
                      e.impactLabel === 'HIGH'
                        ? alpha(C.down, '22')
                        : e.impactLabel === 'MEDIUM'
                          ? C.amberBg
                          : alpha(C.textMute, '15'),
                    color:
                      e.impactLabel === 'HIGH'
                        ? C.down
                        : e.impactLabel === 'MEDIUM'
                          ? C.amber
                          : C.textMute,
                  },
                },
                e.impactLabel
              ),
            h('span', { key: 'title' }, e.title),
            safeArr(e.relatedPillars).length > 0 &&
              h(
                'span',
                {
                  key: 'pillar',
                  style: {
                    // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=p5-morning-note reason=existing-section-typography-legacy
                    fontSize: 11,
                    color: C.textSec,
                  },
                },
                '投資主軸觀察點'
              ),
          ]
          const rowStyle = {
            fontSize: 11,
            color: C.text,
            padding: '4px 0',
            display: 'flex',
            gap: 4,
            alignItems: 'center',
          }
          if (handoffEnabled) {
            const buttonStyle = {
              fontSize: 11,
              color: C.text,
              display: 'flex',
              gap: 4,
              alignItems: 'center',
              // R3 (hostile-UX UX-3): mobile-grade tap target ≥44px.
              // Pre-R3 the row was ~34px (4px pad + 11px font).
              minHeight: 44,
              padding: '12px 0',
              background: 'transparent',
              border: 'none',
              textAlign: 'left',
              cursor: 'pointer',
              width: '100%',
            }
            return h(
              'button',
              {
                key: i,
                type: 'button',
                'data-testid': 'morning-note-event-row',
                'aria-label': eventAriaLabel(e),
                onClick: () => onHandoff(resolveEventHandoff(e)),
                style: buttonStyle,
              },
              ...eventBody
            )
          }
          return h('div', { key: i, style: rowStyle }, ...eventBody)
        })
      ),

    // Holding status with thesis scorecard
    holdingStatusRows.length > 0 &&
      h(
        'div',
        { style: { marginBottom: 8 } },
        // R2 (hostile-UX #6): pre-R2 rendered `持倉概況` here AND again
        // inside AggregateDailySummary's title. Outer label is only
        // shown in the expanded per-stock branch.
        showPerStockDiff &&
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
            '持倉概況'
          ),
        // Compressed view mode: AggregateDailySummary is portfolio-level
        // only, so it does NOT expose per-stock click targets even when
        // onHandoff is provided (Codex R1 #6).
        showPerStockDiff
          ? holdingStatusRows.map((s) => {
              const code = String(s?.code || '').trim()
              const testId = code ? `morning-note-holding-${code}` : 'morning-note-holding-row'
              const rowStyle = {
                fontSize: 11,
                color: C.text,
                padding: '4px 0',
                display: 'flex',
                justifyContent: 'space-between',
              }
              // R4 (Codex hostile-UX R3 UX-4): when a holdingStatus row has
              // a `code` but no `name`, fall back to the code so the visible
              // cell is never empty. Pre-R4 the row rendered `X 距停損 +5%`
              // with no stock identity but routed to that stock on click.
              const displayName = String(s.name || code).trim()
              const stopLossDistance = toNullableNumber(s.stopLossDistance)
              const rowBody = [
                h(
                  'span',
                  { key: 'name' },
                  `${displayName} `,
                  s.conviction &&
                    h(
                      'span',
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      { style: { fontSize: 11, color: C.textSec, fontWeight: 600 } },
                      String(s.conviction).toUpperCase()
                    )
                ),
                h(
                  'span',
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  { key: 'meta', style: { fontSize: 12, color: C.textMute } },
                  s.pillarSummary || '',
                  // ROOT-D: sign-aware — a breached stop (negative) was rendering
                  // 「距停損 +-5.9%」. Use the canonical formatSignedPct (already imported).
                  stopLossDistance != null && ` 距停損 ${formatSignedPct(stopLossDistance, 1)}`
                ),
              ]
              // Clickable only when handoff enabled AND row has a code.
              // Code-less rows render display-only (Codex R1 #4).
              if (handoffEnabled && code) {
                const buttonStyle = {
                  fontSize: 11,
                  color: C.text,
                  display: 'flex',
                  justifyContent: 'space-between',
                  // R3 (hostile-UX UX-3): mobile-grade tap target ≥44px.
                  minHeight: 44,
                  padding: '12px 0',
                  background: 'transparent',
                  border: 'none',
                  textAlign: 'left',
                  cursor: 'pointer',
                  width: '100%',
                }
                return h(
                  'button',
                  {
                    key: code,
                    type: 'button',
                    'data-testid': testId,
                    'aria-label': `查看 ${displayName} 持倉`,
                    onClick: () => onHandoff({ target: 'holdings', code }),
                    style: buttonStyle,
                  },
                  ...rowBody
                )
              }
              return h(
                'div',
                { key: code || `row-${s.name || ''}`, 'data-testid': testId, style: rowStyle },
                ...rowBody
              )
            })
          : h(AggregateDailySummary, {
              compact: true,
              title: '持倉概況',
              // R2 (hostile-UX #6): user-voice subtitle. Pre-R2 said
              // `合規壓縮模式下只保留組合層級狀態。` which is internal
              // compliance language.
              subtitle: '這裡只看組合，不拆個股。',
              ...summarizeHoldingStatus(holdingStatusRows),
            })
      ),

    // Watchlist alerts
    watchlistAlerts.length > 0 &&
      h(
        'div',
        { style: { marginBottom: 8 } },
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
          '觀察股提示'
        ),
        watchlistAlerts.map((w) =>
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { key: w.code, style: { fontSize: 11, color: C.text, padding: '4px 0' } },
            formatWatchlistAlert(w)
          )
        )
      ),

    // Announcements
    announcements.length > 0 &&
      h(
        'div',
        null,
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 12, color: C.textSec, fontWeight: 600, marginBottom: 4 } },
          '重大訊息'
        ),
        announcements.map((a, i) =>
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { key: i, style: { fontSize: 11, color: C.text, padding: '4px 0' } },
            `${a.code} ${a.name}：${a.title}`
          )
        )
      ),

    // Daily handoff action — surfaces only when onHandoff is provided
    // AND a real dailyReport exists. R2 (hostile-UX #3): pre-R2 the CTA
    // fired whenever onHandoff was a function, taking users to a likely
    // waiting/empty Daily page despite the soft `等資料補齊` voice
    // elsewhere. Gate on `dailyHandoffReady` so we only invite the
    // handoff when there's actually a report to land on.
    dailyHandoffButton &&
      h(
        'div',
        { style: { marginTop: 4, paddingTop: 8, borderTop: `1px solid ${alpha(C.ink, '12')}` } },
        dailyHandoffButton,
        // B-024 hidden description target. Style follows the standard
        // visually-hidden sr-only pattern (1×1 inset clip) so sighted
        // users see only the CTA label while AT users get the summary.
        h(
          'span',
          {
            id: dailyHandoffDescriptionId,
            'data-testid': 'morning-note-daily-handoff-description',
            style: {
              position: 'absolute',
              width: 1,
              height: 1,
              padding: 0,
              margin: -1,
              overflow: 'hidden',
              clip: 'rect(0,0,0,0)',
              whiteSpace: 'nowrap',
              border: 0,
            },
          },
          dailyHandoffDescription
        )
      )
  )
}
