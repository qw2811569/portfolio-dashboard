// @ts-check
import { createElement as h, useMemo } from 'react'
import { Card, Chip, SoftStateMessage } from '../common'
import { C, alpha } from '../../theme.js'
import {
  applyTodayPriorityFixtureOverride,
  rankTodayPriority,
} from '../../lib/todayPriorityRanking.js'
import { getFixtureFlag } from '../../lib/fixtureFlags.js'

/**
 * B-014 implementation (Wave 4c, full-sweep 2026-05-25). Renders the
 * top-3 "今天該關注什麼" ranking computed by `rankTodayPriority`.
 * Per the Wave 4b design spec (`docs/specs/2026-05-25-b014-today-
 * priority-list.md`):
 *
 *   - Reads `?todayPriority=demo|empty|off` first; fixture override
 *     short-circuits the live ranking.
 *   - Insider-compressed view (`viewMode === 'insider-compressed'`)
 *     renders an aggregate-only line — no per-holding identity.
 *   - Empty state pulls copy from the B-020 split-A token registry.
 *   - Each priority row uses the shared `Chip` primitive (B-007) so
 *     touch targets clear 44px on mobile.
 *
 * The component itself is presentation only — all ranking lives in
 * `src/lib/todayPriorityRanking.js`, unit-tested in Wave 4b.
 */

// Wave 4c R2 (hostile-UX B2): `news-impact` is an actionable signal,
// not a passive FYI — promote tone from `neutral` to `positive` so it
// reads as "check this now" instead of "tag." `stale-data` keeps a
// `muted` tone (the row is a watchlist hint, not an alert).
const KIND_TONE = /** @type {const} */ (
  Object.freeze({
    'stop-loss': 'negative',
    'broken-thesis': 'negative',
    'daily-move': 'warning',
    'target-breach': 'warning',
    'news-impact': 'positive',
    'stale-data': 'muted',
  })
)

// Wave 4c R2 (hostile-UX C1): row chip labels now use retail-investor
// voice. Old labels read like internal research tooling.
const KIND_LABEL = Object.freeze({
  'stop-loss': '停損',
  'broken-thesis': '理由亮燈',
  'daily-move': '大漲大跌',
  'target-breach': '價格越界',
  'news-impact': '持股動態',
  'stale-data': '資料待補',
})

/**
 * @param {{
 *   holdings?: ReadonlyArray<*>,
 *   holdingDossiers?: ReadonlyArray<*>,
 *   newsEvents?: ReadonlyArray<*>,
 *   totalVal?: number | null,
 *   viewMode?: string | null,
 *   allQuotesStale?: boolean,
 *   onNavigate?: ((target: string, payload?: any) => void) | null,
 * }} props
 */
export function TodayPriorityList({
  holdings = [],
  holdingDossiers = [],
  newsEvents = [],
  totalVal = null,
  viewMode = null,
  allQuotesStale = false,
  onNavigate = null,
}) {
  // R1 P3 risk (locked by Wave 4b R2 test): fixture override drains
  // first so screenshot tooling and QA deep-links never race against
  // a slow live ranking. R2 (Codex Wave 4c R1 P2): when the flag is
  // `off`, the memo MUST short-circuit to `null` BEFORE calling
  // `rankTodayPriority` — otherwise the DOM is hidden but the
  // ranking still runs for every Dashboard re-render.
  const fixtureFlag = getFixtureFlag('todayPriority')
  const snapshot = useMemo(() => {
    if (fixtureFlag === 'off') return null
    const fixture = applyTodayPriorityFixtureOverride(fixtureFlag)
    if (fixture) return fixture
    return rankTodayPriority({
      holdings,
      holdingDossiers,
      newsEvents,
      totalVal,
      viewMode,
      allQuotesStale,
    })
  }, [allQuotesStale, fixtureFlag, holdings, holdingDossiers, newsEvents, totalVal, viewMode])

  // ?todayPriority=off suppresses the entire mount (memo above
  // returned `null` without invoking `rankTodayPriority`).
  if (snapshot == null) return null

  if (snapshot.insiderCompressed) {
    const counts = snapshot.aggregateCounts || {}
    // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
    const totalSignals = Object.values(counts).reduce((sum, count) => sum + (Number(count) || 0), 0)
    if (totalSignals <= 0) return null
    // Wave 4c R2 (hostile-UX C4): break out the aggregate by severity
    // so a single broken-thesis isn't lumped with multiple stale-data
    // rows under flat "需要注意". Severity copy mirrors the per-kind
    // labels but stays aggregate-only — no identity leak.
    const severityParts = []
    if (counts['stop-loss']) severityParts.push(`${counts['stop-loss']} 檔從買進跌 12% 以上`)
    if (counts['broken-thesis']) severityParts.push(`${counts['broken-thesis']} 檔投資理由亮燈`)
    if (counts['daily-move']) severityParts.push(`${counts['daily-move']} 檔大漲大跌`)
    if (counts['target-breach']) severityParts.push(`${counts['target-breach']} 檔價格越界`)
    if (counts['news-impact']) severityParts.push(`${counts['news-impact']} 檔有新消息`)
    if (counts['stale-data']) severityParts.push(`${counts['stale-data']} 檔目標價還沒補齊`)
    const summaryText = severityParts.length
      ? severityParts.join(' · ')
      : `${totalSignals} 檔需要關注`
    return h(TodayPrioritySection, {
      testId: 'today-priority-insider',
      allQuotesStale,
      children: h(
        'div',
        {
          'data-testid': 'today-priority-insider-summary',
          // Wave 4c R2 (hostile-UX D4): the aggregate summary holds
          // the only privacy-safe alert content for insiders — give
          // assistive tech a way to pick up post-load changes.
          role: 'status',
          'aria-live': 'polite',
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            color: C.text,
            flexWrap: 'wrap',
          },
        },
        h('span', null, summaryText),
        onNavigate
          ? h(
              Chip,
              {
                tone: 'neutral',
                onClick: () => onNavigate('holdings'),
                testId: 'today-priority-insider-cta',
                'aria-label': '前往持倉頁查看細節',
              },
              '看持倉'
            )
          : null
      ),
    })
  }

  const staleSummary = snapshot.staleDataSummary || null
  const missingDailyMoveCount = snapshot.missingDailyMoveCount || 0
  if (snapshot.items.length === 0 && !staleSummary?.count) {
    return h(TodayPrioritySection, {
      testId: 'today-priority-empty',
      allQuotesStale,
      children:
        missingDailyMoveCount > 0
          ? h(
              'div',
              { style: { display: 'grid', gap: 6 } },
              h(SoftStateMessage, {
                surface: 'overview',
                state: 'empty',
                testId: 'today-priority-empty-message',
              }),
              h(
                'div',
                {
                  'data-testid': 'today-priority-missing-change-note',
                  className: 'text-xs',
                  style: { color: C.textMute },
                },
                `另有 ${missingDailyMoveCount} 檔缺漲跌資料，沒有列入`
              )
            )
          : h(SoftStateMessage, {
              surface: 'overview',
              state: 'empty',
              testId: 'today-priority-empty-message',
            }),
    })
  }

  const overflowSummary = snapshot.overflowSummary || null
  const overflowParts = overflowSummary
    ? [
        overflowSummary.stopLossCount > 0 ? `停損 ${overflowSummary.stopLossCount} 檔` : null,
        overflowSummary.dailyMoveCount > 0 ? `大漲大跌 ${overflowSummary.dailyMoveCount} 檔` : null,
      ].filter(Boolean)
    : []
  const overflowLineText = overflowParts.length > 0 ? `另外還有${overflowParts.join('、')}` : ''

  const staleNames = Array.isArray(staleSummary?.names) ? staleSummary.names.filter(Boolean) : []
  const staleLineText = staleSummary?.count
    ? `目標價還沒補齊：${staleSummary.count} 檔${
        staleNames.length > 0
          ? `（${staleNames.slice(0, 3).join('、')}${staleSummary.count > 3 ? ' 等' : ''}）`
          : ''
      }`
    : ''

  return h(TodayPrioritySection, {
    testId: 'today-priority-list',
    allQuotesStale,
    children: h(
      'div',
      { style: { display: 'grid', gap: 12 }, 'data-testid': 'today-priority-rows' },
      snapshot.items.map((item, index) =>
        h(PriorityRow, {
          key: `${item.code}-${item.kind}`,
          item,
          index,
          onNavigate,
        })
      ),
      overflowLineText &&
        h(
          'div',
          {
            'data-testid': 'today-priority-overflow',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              padding: '8px 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=PD-76 reason=compact overflow summary for undisplayed stop-loss and daily-move rows
              fontSize: 13,
              color: C.textSec,
              borderTop: `1px solid ${alpha(C.ink, '10')}`,
            },
          },
          h('span', null, overflowLineText),
          onNavigate
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn ghost',
                  'data-testid': 'today-priority-overflow-action',
                  onClick: () => onNavigate('holdings'),
                  style: { minHeight: 44, padding: '10px 14px' },
                },
                '看持倉'
              )
            : null
        ),
      staleSummary?.count > 0 &&
        h(
          'div',
          {
            'data-testid': 'today-priority-stale-summary',
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
              padding: '8px 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=PD-76 reason=compact single-line summary for missing targets
              fontSize: 13,
              color: C.textSec,
              borderTop: snapshot.items.length > 0 ? `1px solid ${alpha(C.ink, '10')}` : 'none',
            },
          },
          h('span', null, staleLineText),
          onNavigate
            ? h(
                Chip,
                {
                  tone: 'neutral',
                  onClick: () => onNavigate('holdings'),
                  testId: 'today-priority-stale-action',
                  'aria-label': '前往持倉補目標價',
                },
                '看持倉'
              )
            : null
        )
    ),
  })
}

function TodayPrioritySection({ testId, allQuotesStale = false, children }) {
  return h(
    'section',
    {
      className: 'editorial-shell',
      'data-testid': testId,
      style: { boxSizing: 'border-box', maxWidth: '100%' },
    },
    h(
      Card,
      {
        style: { padding: '20px 16px', display: 'grid', gap: 16 },
      },
      h(
        'header',
        {
          style: {
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 12,
          },
        },
        h(
          'h3',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=section-heading sized below body to anchor the priority card
              fontSize: 15,
              margin: 0,
              color: C.text,
            },
          },
          '今天該關注什麼'
        ),
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=meta caption pairs with the heading; 12px is the registry caption size
              fontSize: 12,
              color: C.textSec,
            },
          },
          // Wave 4c R2 (hostile-UX A2): caption is for retail users,
          // not engineers. The math under the hood doesn't belong on
          // the surface; just say what the order means.
          allQuotesStale
            ? '收盤價還沒更新，先不判停損'
            : '先看停損（賠多在前）與大漲大跌（影響金額大在前），再看越界與近 3 天消息'
        )
      ),
      children
    )
  )
}

function PriorityRow({ item, index, onNavigate }) {
  const tone = KIND_TONE[item.kind] || 'neutral'
  const kindLabel = KIND_LABEL[item.kind] || item.kind
  // Wave 4c R2 (hostile-UX B3): give each tone a distinct accent
  // colour so the row taxonomy reads at a glance. Pre-fix
  // `news-impact` and `stale-data` both fell through to `C.text`
  // and looked identical from a metre away. `positive` accents the
  // row with the project's positive-tone hue; `muted` uses the
  // textSec tone so stale-data feels lower-priority than alerts.
  const accent =
    tone === 'negative'
      ? C.negative
      : tone === 'warning'
        ? C.warning
        : tone === 'positive'
          ? C.positive
          : tone === 'muted'
            ? C.textSec
            : C.text
  // Wave 4c R2 (hostile-UX B4): use `code · name` instead of
  // `name(code)`. Codes anchor scanning in repeated rows and the
  // separator reads cleaner than parentheses in zh-TW.
  const rowTitle = `${item.code} · ${item.name}`
  // Wave 4c R2 (hostile-UX D3): summarise the row for assistive tech
  // so screen-reader users get the rank, holding, kind, and evidence
  // as one coherent label instead of a concatenated text blob.
  const rowAriaLabel = `第 ${index + 1} 名 · ${item.name} · ${kindLabel} · ${item.evidence}`
  return h(
    'div',
    {
      'data-testid': `today-priority-row-${index}`,
      'data-priority-kind': item.kind,
      'data-priority-code': item.code,
      role: 'article',
      'aria-label': rowAriaLabel,
      style: {
        display: 'grid',
        gap: 8,
        padding: '12px 12px',
        borderLeft: `3px solid ${accent}`,
        background: alpha(accent, '0c'),
        // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=row-card corner radius matches sibling alert tiles before token migration
        borderRadius: 8,
      },
    },
    h(
      // Wave 4c R2 (hostile-UX D2): the row header is a column of
      // [chip-cluster, action-chip] so the action never visually
      // orphans below the title on 320px viewports. Stacks
      // vertically on narrow screens (column-gap stays); the action
      // chip is full-width on stack so it remains a clear next step
      // rather than a floating button.
      'div',
      {
        style: {
          display: 'grid',
          gap: 8,
          gridTemplateColumns: 'minmax(0, 1fr) auto',
          alignItems: 'center',
        },
      },
      h(
        'div',
        {
          style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
        },
        h(Chip, { visualOnly: true, tone, testId: `today-priority-kind-${index}` }, kindLabel),
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=row title is the holding label and must stand out above the chip
              fontSize: 14,
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=holding label weight matches sibling alert rows
              fontWeight: 600,
              color: C.text,
            },
          },
          rowTitle
        )
      ),
      onNavigate
        ? h(
            Chip,
            {
              tone: 'neutral',
              onClick: () => onNavigate('holdings', { code: item.code }),
              testId: `today-priority-action-${index}`,
              'aria-label': `查看 ${item.name}`,
            },
            '看持倉'
          )
        : null
    ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-014 reason=evidence line is denser secondary text below the row title
          fontSize: 13,
          color: C.textSec,
        },
      },
      `${item.signal} · ${item.evidence}`
    )
  )
}

export default TodayPriorityList
