/* eslint-disable codebase-rules/no-style-typography -- ticket=ui-industry-news-card reason=compact-row-typography-class-tbd-phase-a5 */
// @ts-check
/**
 * IndustryNewsCard · UI #2 (Wave 6 follow-up).
 *
 * Compact 3-row news card with impact lanes, day labels, source text,
 * and an expand button when more events exist than the default limit.
 *
 * Visual:
 *   產業新聞 · {N} 則相關
 *   ●  今天  15:00      台達電 Q1 法說會（盤後）
 *                       公開資訊觀測站
 *   ◎  +3d   09:00      台達電除息日（每股 7.5 元）
 *                       公開資訊觀測站
 *   ○  -2d   --         技術分析: 主力換手
 *                       Cnyes
 *   [顯示全部 N 則 →]   (when total > defaultLimit)
 *
 * Empty state:
 *   Composer sentence when available; otherwise 這一版沒有 {stockName} 的產業新聞。
 *
 * Data wiring: caller passes `items` (already filtered + normalized by
 * `buildIndustryNewsItems` in src/lib/holdingIndustryNews.js). The
 * component itself does no fetching, no filtering, no event-array
 * traversal. Pure presentation.
 */
import { useEffect, useRef, useState } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'
import { dayLabel } from '../../lib/holdingIndustryNews.js'
import { formatAsOfMonthDay } from '../../lib/asOfPresentation.js'
import { sanitizeHref } from '../../lib/safeHref.js'

const DEFAULT_LIMIT = 3
const CHIP_TOOLTIP_STORAGE_KEY = 'industry-news-chip-tooltip-seen'

function formatNewsDateLabel(item) {
  if (item?.dayDelta === 0) return '今天'
  if (item?.dayDelta === -1) return '昨日'
  if (item?.dayDelta === 1) return '明天'
  return formatAsOfMonthDay(item?.date) || dayLabel(item?.dayDelta)
}

function impactGlyph(level) {
  if (level === 'high') return '●'
  if (level === 'med') return '◎'
  return '○'
}

function impactColor(level) {
  if (level === 'high') return C.up
  if (level === 'med') return alpha(C.ink, '60')
  return alpha(C.ink, '30')
}

function hasStorageSeenChipTooltip() {
  return globalThis.sessionStorage?.getItem(CHIP_TOOLTIP_STORAGE_KEY) === '1'
}

function markChipTooltipSeen() {
  globalThis.sessionStorage?.setItem(CHIP_TOOLTIP_STORAGE_KEY, '1')
}

function isOpinionTag(tag) {
  return String(tag || '').trim() === '觀點'
}

function getEmptyStateCopy(stockName) {
  const name = stockName || '本檔'
  // Without a supplied composer sentence, say only what this version holds.
  return `這一版沒有 ${name} 的產業新聞。`
}

function positionOpinionChipTooltip(chip, tooltip) {
  if (!chip || !tooltip) return

  const chipRect = chip.getBoundingClientRect()
  const tooltipRect = tooltip.getBoundingClientRect()
  const shouldFlipAbove = chipRect.bottom + 4 + tooltipRect.height > window.innerHeight

  tooltip.style.top = shouldFlipAbove ? 'auto' : 'calc(100% + 4px)'
  tooltip.style.bottom = shouldFlipAbove ? 'calc(100% + 4px)' : 'auto'
  tooltip.dataset.placement = shouldFlipAbove ? 'above' : 'below'
}

/**
 * @param {{
 *   items: Array<{ id: string, date: string, time: string, title: string, source: string, link?: string | null, impactLevel: 'high' | 'med' | 'low', dayDelta: number, tags?: string[] }>,
 *   stockName?: string,
 *   emptyCopy?: unknown,
 *   defaultLimit?: number,
 *   qualityPolicyMode?: string,
 *   droppedCount?: number,
 * }} props
 */
export function IndustryNewsCard({
  items = [],
  stockName = '',
  emptyCopy = null,
  defaultLimit = DEFAULT_LIMIT,
  qualityPolicyMode = 'off',
  droppedCount = 0,
}) {
  const [expanded, setExpanded] = useState(false)
  const [tooltipDismissed, setTooltipDismissed] = useState(() => hasStorageSeenChipTooltip())
  const opinionChipRef = useRef(null)
  const tooltipRef = useRef(null)
  const total = items.length
  const latestStaleDate = (() => {
    if (total === 0 || items.some((item) => item.dayDelta >= 0)) return null
    let newestIso = ''
    for (const item of items) {
      const candidate = String(item?.date || '').trim()
      if (candidate && candidate > newestIso) newestIso = candidate
    }
    return formatAsOfMonthDay(newestIso)
  })()
  // Audit Phase 3B (Qwen Phase 3 P1 R5) — pre-fix the chain
  // `Math.max(0, Number(droppedCount) || 0)` silently coerced
  // `NaN` (from a corrupt non-numeric `droppedCount`) into `0`,
  // masking real data-integrity issues. Now an explicit finite check
  // distinguishes "zero drops" from "corrupt input" — corrupt input
  // is treated as 0 (no source-collapse UI) but the helper structure
  // makes the boundary explicit.
  const rawDroppedCount = Number(droppedCount)
  const numericDroppedCount =
    Number.isFinite(rawDroppedCount) && rawDroppedCount > 0 ? Math.floor(rawDroppedCount) : 0
  const shouldShowSourceCollapse = qualityPolicyMode === 'enforce' && numericDroppedCount > 0

  const visible = expanded ? items : items.slice(0, defaultLimit)
  const hasVisibleOpinionChip = visible.some((item) =>
    (Array.isArray(item.tags) ? item.tags : []).some(isOpinionTag)
  )
  const firstOpinionChipKey = (() => {
    for (const item of visible) {
      const tags = Array.isArray(item.tags) ? item.tags : []
      const tagIndex = tags.findIndex(isOpinionTag)
      if (tagIndex >= 0) return `${item.id}:觀點:${tagIndex}`
    }
    return ''
  })()
  const tooltipVisible = hasVisibleOpinionChip && !tooltipDismissed

  useEffect(() => {
    if (!tooltipVisible) return undefined

    const updateTooltipPosition = () => {
      positionOpinionChipTooltip(opinionChipRef.current, tooltipRef.current)
    }
    const dismiss = (event) => {
      const target = event?.target
      if (
        target instanceof Node &&
        (opinionChipRef.current?.contains(target) || tooltipRef.current?.contains(target))
      ) {
        return
      }
      markChipTooltipSeen()
      setTooltipDismissed(true)
    }
    const timer = window.setTimeout(() => {
      markChipTooltipSeen()
      setTooltipDismissed(true)
    }, 4000)
    updateTooltipPosition()
    document.addEventListener('pointerdown', dismiss)
    window.addEventListener('resize', updateTooltipPosition)
    window.addEventListener('scroll', updateTooltipPosition, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('resize', updateTooltipPosition)
      window.removeEventListener('scroll', updateTooltipPosition, true)
    }
  }, [tooltipVisible])

  if (total === 0) {
    return (
      <div
        data-testid="industry-news-card"
        data-state="empty"
        style={{ color: C.textMute, fontSize: 13, padding: '8px 0' }}
      >
        <div>
          {typeof emptyCopy === 'string' && emptyCopy.trim()
            ? emptyCopy.trim()
            : getEmptyStateCopy(stockName)}
        </div>
        {shouldShowSourceCollapse && (
          <div style={{ marginTop: 4 }}>
            （本週已過濾 {numericDroppedCount} 則來源品質較低的內容。）
          </div>
        )}
      </div>
    )
  }

  const hasMore = total > defaultLimit && !expanded

  return (
    <div data-testid="industry-news-card" data-state="ready">
      <div
        style={{
          color: C.textMute,
          fontSize: 11,
          letterSpacing: 2,
          marginBottom: 12,
        }}
      >
        產業新聞 · {total} 則相關{latestStaleDate ? ` · 新聞更新到 ${latestStaleDate}` : ''}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {visible.map((item) => {
          const color = impactColor(item.impactLevel)
          const labelColor = item.impactLevel === 'high' || item.dayDelta > 0 ? color : C.textMute
          const impactLabel =
            item.impactLevel === 'high'
              ? '高度影響'
              : item.impactLevel === 'med'
                ? '中度影響'
                : '低度影響'
          const dateText = formatNewsDateLabel(item)
          const safeLink = sanitizeHref(item?.link)
          const ariaLabel = [
            impactLabel,
            dateText,
            item.time,
            ...(Array.isArray(item.tags) ? item.tags : []),
            item.title,
            item.source,
          ]
            .filter(Boolean)
            .join(' · ')
          const tags = Array.isArray(item.tags)
            ? item.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
            : []
          return (
            <div
              key={item.id}
              role="article"
              aria-label={ariaLabel}
              data-impact={item.impactLevel}
              data-day-delta={item.dayDelta}
              style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}
            >
              {/* Impact dot + day/time column */}
              <div
                style={{
                  width: 80,
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    color,
                    fontSize: 14,
                    lineHeight: '1.1',
                    flexShrink: 0,
                  }}
                >
                  {impactGlyph(item.impactLevel)}
                </span>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    color: labelColor,
                    fontSize: 13,
                    lineHeight: '1.3',
                  }}
                >
                  <span style={{ fontWeight: item.impactLevel === 'high' ? 600 : 400 }}>
                    {dateText}
                  </span>
                  {item.time && (
                    <span style={{ color: C.textMute, fontVariantNumeric: 'tabular-nums' }}>
                      {item.time}
                    </span>
                  )}
                </div>
              </div>

              {/* Title + source */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    color: C.ink,
                    fontSize: 14,
                    fontWeight: item.impactLevel === 'high' ? 600 : 400,
                    lineHeight: '1.4',
                    display: 'flex',
                    alignItems: 'baseline',
                    flexWrap: 'wrap',
                    position: 'relative',
                  }}
                >
                  {tags.map((tag, tagIndex) => {
                    const isOpinion = isOpinionTag(tag)
                    const chipKey = `${item.id}:${tag}:${tagIndex}`
                    const shouldAnchorTooltip = isOpinion && chipKey === firstOpinionChipKey
                    return (
                      <span
                        key={`${tag}-${tagIndex}`}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          flexShrink: 0,
                          position: 'relative',
                          marginRight: TOKENS.sp1,
                          marginBottom: 2,
                        }}
                      >
                        <span
                          ref={shouldAnchorTooltip ? opinionChipRef : null}
                          data-testid="industry-news-tag-chip"
                          data-tooltip-anchor={shouldAnchorTooltip ? 'opinion-chip' : undefined}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            padding: '5px 12px',
                            borderRadius: TOKENS.rPill,
                            background: TOKENS.ctaSoftBg,
                            color: TOKENS.cta,
                            fontFamily: TOKENS.fontMono,
                            fontSize: TOKENS.fsCaps,
                            fontWeight: 600,
                            lineHeight: 1,
                            letterSpacing: 0,
                            flexShrink: 0,
                          }}
                        >
                          {tag}
                        </span>
                        {tooltipVisible && shouldAnchorTooltip && (
                          <span
                            ref={tooltipRef}
                            role="tooltip"
                            data-testid="industry-news-chip-tooltip"
                            data-placement="below"
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 'calc(100% + 4px)',
                              zIndex: 2,
                              maxWidth: 260,
                              width: 'max-content',
                              padding: '8px 10px',
                              borderRadius: 8,
                              background: C.ink,
                              color: C.bone,
                              fontSize: 12,
                              fontWeight: 400,
                              lineHeight: 1.45,
                              boxShadow: TOKENS.shadow,
                            }}
                          >
                            「觀點」這篇是專欄或評論文章，提供不同於一般新聞的分析角度。
                          </span>
                        )}
                      </span>
                    )
                  })}
                  {safeLink ? (
                    <a
                      href={safeLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="industry-news-title"
                      style={{
                        color: 'inherit',
                        textDecoration: 'underline',
                        textUnderlineOffset: 3,
                      }}
                    >
                      {item.title}
                    </a>
                  ) : (
                    <span data-testid="industry-news-title">{item.title}</span>
                  )}
                </div>
                {item.source && (
                  <div
                    style={{
                      color: C.textMute,
                      fontSize: 12,
                      marginTop: 2,
                    }}
                  >
                    {item.source}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {hasMore && (
        <button
          type="button"
          data-testid="industry-news-expand"
          onClick={() => setExpanded(true)}
          style={{
            marginTop: 12,
            padding: '4px 0',
            background: 'transparent',
            border: 'none',
            color: C.textSec,
            fontSize: 12,
            cursor: 'pointer',
          }}
        >
          顯示全部 {total} 則 →
        </button>
      )}
    </div>
  )
}

export default IndustryNewsCard
