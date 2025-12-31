// @ts-check
/**
 * DatasetTimelineStrip · Wave 6.3b.
 *
 * Compact horizontal timeline that shows the day's day-cache-eligible
 * datasets in publish-window order, each as a colored dot + label.
 *
 *   [●  收盤價 15:30]──[●  三大法人 16:30]──[●  融資券 21:00]──[○  收盤分析 21:30]
 *
 *   ● filled (orange C.up)  = warmer succeeded today
 *   ◐ half-filled (amber)   = scheduled / in window but not yet succeeded
 *   ○ outlined (mute)        = not applicable today / future date
 *
 * Renders inside DailyReportPanel to replace the "資料補齊中" generic
 * spinner with a concrete "公布時段 17:45" label.
 *
 * Driven entirely by `useDatasetStatus` — no hardcoded copy.
 */
import { useMemo } from 'react'
import { C, alpha } from '../../theme.js'

const DEFAULT_DATASET_ORDER = ['price', 'institutional', 'shareholding', 'margin', 'valuation']

function pickState(status, nowMs) {
  if (!status) return 'unavailable'
  if (status.markerReadError) return 'unknown'
  // B-RETRO-222 (full-sweep 2026-05-25): producer at
  // `api/status-datasets.js:254` emits `degraded: true` when the
  // cron tried recently but upstream returned no data. The strip
  // must surface that state distinctly from `stale` (legitimately
  // old) and `pending` (waiting for first warmer success), so the
  // user can tell the difference between "old but real" and
  // "warmer is unhappy".
  if (status.degraded === true) return 'degraded'
  if (status.lastWarmerSuccessAt) {
    const succeededAt = Date.parse(status.lastWarmerSuccessAt)
    if (Number.isFinite(succeededAt)) {
      // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
      const ttl = Number(status.statusTtlMs) || 0
      if (ttl > 0 && nowMs - succeededAt <= ttl) return 'ready'
      return 'stale'
    }
  }
  if (!status.applicableToday) return 'not-applicable'
  return 'pending'
}

function colorForState(state) {
  if (state === 'ready') return C.up
  if (state === 'stale') return C.amber
  if (state === 'pending') return C.amber
  // B-RETRO-222: `degraded` is the "warmer tried recently but no
  // data flowed" state — visually distinct from stale (legitimately
  // old) by using the negative tone so users see something is wrong.
  if (state === 'degraded') return C.negative
  if (state === 'unknown') return C.textMute
  return C.textMute
}

function glyphForState(state) {
  if (state === 'ready') return '●'
  if (state === 'stale') return '◐'
  if (state === 'pending') return '○'
  // B-RETRO-222: dedicated glyph so the timeline strip
  // distinguishes degraded from stale/pending at a glance.
  if (state === 'degraded') return '⚠'
  if (state === 'unknown') return '?'
  return '·'
}

/**
 * @param {{
 *   datasetStatus: {
 *     byDataset: Map<string, any>,
 *     getNextBatchLabel: (dataset: string, locale?: 'zh-TW' | 'en') => string,
 *   },
 *   order?: string[],
 *   locale?: 'zh-TW' | 'en',
 *   nowImpl?: () => Date,
 * }} props
 */
export function DatasetTimelineStrip({
  datasetStatus,
  order = DEFAULT_DATASET_ORDER,
  locale = 'zh-TW',
  nowImpl,
}) {
  const items = useMemo(() => {
    const now = typeof nowImpl === 'function' ? nowImpl() : new Date()
    const nowMs = now.getTime()
    // ROOT-H: when the status feed itself is erroring, byDataset still holds the
    // last-good payload (the hook keeps it via ...prev), so pickState would read a
    // cached lastWarmerSuccessAt and render a fresh-looking `ready`/`stale` even though
    // we can no longer confirm freshness — and on a sustained outage that frozen age
    // silently overstates. Surface `unknown` (狀態暫不可知) for every dataset instead.
    const feedErrored = datasetStatus?.status === 'error'
    return order
      .map((key) => {
        const status = datasetStatus?.byDataset?.get(key)
        // Skip datasets the status endpoint doesn't know about — render only
        // what we have real data for.
        if (!status) return null
        const state = feedErrored ? 'unknown' : pickState(status, nowMs)
        const labelMap = status.uiLabel
        const label = labelMap?.[locale] || labelMap?.['zh-TW'] || labelMap?.en || key
        const publish = status.publishWindowTPE
        const timeText =
          typeof publish?.hour === 'number'
            ? `${String(publish.hour).padStart(2, '0')}:${String(publish.minute || 0).padStart(2, '0')}`
            : ''
        return {
          key,
          state,
          label,
          timeText,
          nextBatchLabel: datasetStatus?.getNextBatchLabel?.(key, locale) || '',
        }
      })
      .filter(Boolean)
  }, [datasetStatus, order, locale, nowImpl])

  if (items.length === 0) return null

  return (
    <div
      data-testid="dataset-timeline-strip"
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        padding: '6px 0',
        // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=wave-6.3b reason=compact-strip-font-size-class-tbd-phase-a5
        fontSize: 13,
        color: C.textSec,
      }}
    >
      {items.map((item, index) => {
        const color = colorForState(item.state)
        const stateLabelMap = {
          ready: '已就緒',
          stale: '資料偏舊',
          pending: '沒有更新紀錄',
          // B-RETRO-222 R2 (Codex R1 finding): pickState added the
          // `degraded` state in the same file, but the accessible
          // label map wasn't extended — so AT users would hear the
          // raw enum token `degraded` instead of a translated label.
          // Mirrors the `卡住` copy used by useDatasetStatus.
          degraded: '資料源卡住',
          'not-applicable': '今日不適用',
          unknown: '狀態暫不可知',
          unavailable: '無資料',
        }
        const ariaLabel = `${item.label} ${stateLabelMap[item.state] || item.state}${item.nextBatchLabel ? ' · ' + item.nextBatchLabel : ''}`
        return (
          <span
            key={item.key}
            data-dataset={item.key}
            data-state={item.state}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=wave-6.3b reason=chip-pill-radius-class-tbd-phase-a5
              borderRadius: 999,
              border: `1px solid ${alpha(C.ink, '14')}`,
              background: alpha(color, item.state === 'ready' ? '1f' : '12'),
              color:
                item.state === 'unavailable' || item.state === 'not-applicable'
                  ? C.textMute
                  : color,
            }}
            title={item.nextBatchLabel}
            aria-label={ariaLabel}
            role="status"
          >
            <span aria-hidden="true">{glyphForState(item.state)}</span>
            <span>{item.label}</span>
            {item.timeText && (
              <span style={{ opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>
                {item.timeText}
              </span>
            )}
            {index < items.length - 1 && (
              <span aria-hidden="true" style={{ color: alpha(C.ink, '2b'), marginLeft: 6 }}>
                ─
              </span>
            )}
          </span>
        )
      })}
    </div>
  )
}

export default DatasetTimelineStrip
