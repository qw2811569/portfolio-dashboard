/**
 * Morning Note Builder — 每日交易備忘組裝器
 * 從現有資料源組裝結構化的每日備忘
 */

import { matchesTaipeiCalendarDay, todaySlashDate } from './datetime.js'
import { resolveLastTradingDayKey, isMarketDateFallback } from './market.js'
import { formatSignedPct } from './dailyReportHelpers.js'
import { isFixedMarketNote, renderFixedMarketNotePlainText } from './fixedMarketNote.js'
import { pickActiveThesisForStock } from './portfolioListsMerge.js'
import { isMissingPriceLike } from './holdingDisplayMetrics.js'
import { parseFormattedNumber } from './numericUtils.js'
import {
  formatWatchlistReferenceSegment,
  WATCHLIST_REFERENCE_UNAVAILABLE,
} from './watchlistReference.js'
import { normalizeWatchlist } from './watchlistUtils.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const SLASH_DATE_PATTERN = /^\d{4}\/\d{2}\/\d{2}$/

function normalizeResolvedTradingDay(value) {
  const normalized = String(value || '').trim()
  if (ISO_DATE_PATTERN.test(normalized)) return normalized
  if (SLASH_DATE_PATTERN.test(normalized)) return normalized.replace(/\//g, '-')
  return ''
}

function formatShortSlashDate(value) {
  const iso = normalizeResolvedTradingDay(value)
  if (!iso) return ''
  const [, month, day] = iso.split('-')
  return `${Number(month)}/${Number(day)}`
}

export function stripMorningNoteMarkdown(value) {
  return String(value ?? '')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, ' '))
    .replace(/`([^`]*)`/g, '$1')
    .replace(/`/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^>\s?/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/\*\*/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*-{3,}\s*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildMorningNoteDateLabel(note) {
  if (!note || typeof note !== 'object') return '每日交易備忘'

  const resolvedLabel = formatShortSlashDate(note.resolvedTradingDay)
  if (resolvedLabel) {
    if (note.isFallback === true) {
      const dataLabel = isFixedMarketNote(note) ? formatShortSlashDate(note.dataDate) : ''
      return `每日交易備忘 — 截至 ${dataLabel || resolvedLabel}`
    }
    return `每日交易備忘 — ${resolvedLabel}`
  }

  return note.date ? `每日交易備忘 — ${note.date}` : '每日交易備忘'
}

/**
 * Filter and format today's events with thesis pillar links
 */
export function buildTodayEvents(events, theses, today) {
  if (!Array.isArray(events)) return []

  return (
    events
      // SWEEP-11 (#17): byte-exact `e.date === today` silently dropped today's events on any format
      // mismatch (ISO 2026-05-14 stored vs slash 2026/05/14 today). Use the canonical timezone/format
      // tolerant comparator + the same stored-event field fallback the rest of the codebase uses.
      .filter((e) => matchesTaipeiCalendarDay(e.eventDate || e.date || e.trackingStart, today))
      .map((e) => {
        const stockCodes = (e.stocks || [])
          .map((s) => {
            const match = String(s).match(/\d{4,6}/)
            return match ? match[0] : null
          })
          .filter(Boolean)

        const relatedPillars = (theses || [])
          .filter((t) => stockCodes.includes(t.stockId))
          .flatMap((t) => (t.pillars || []).map((p) => ({ stockId: t.stockId, pillar: p })))

        const impactLabel = (e.impact || '').toUpperCase() || null

        return {
          title: e.title,
          date: e.date,
          catalystType: e.catalystType || null,
          impactLabel,
          stocks: stockCodes,
          relatedPillars,
        }
      })
  )
}

/**
 * Format holding status with thesis scorecard summary
 */
export function buildHoldingStatus(holdings, theses) {
  if (!Array.isArray(holdings)) return []

  return holdings.map((h) => {
    const thesis = pickActiveThesisForStock(theses, h.code)
    const conviction = thesis?.conviction || null
    const stopLoss = parseFormattedNumber(thesis?.stopLoss)
    const pillars = thesis?.pillars || []

    let pillarSummary = ''
    if (pillars.length > 0) {
      const counts = {}
      pillars.forEach((p) => {
        const s = p.status || 'on_track'
        counts[s] = (counts[s] || 0) + 1
      })
      pillarSummary = Object.entries(counts)
        .map(([status, count]) => `${count}/${pillars.length} ${status}`)
        .join(', ')
    }

    const parsedPrice = parseFormattedNumber(h.price)
    const stopLossDistance =
      stopLoss != null && stopLoss > 0 && parsedPrice != null && parsedPrice > 0
        ? ((parsedPrice - stopLoss) / parsedPrice) * 100
        : null

    // ROOT (missing-price boundary · root #2): an unpriced holding must not print 昨收 0.
    const missingPrice = isMissingPriceLike(h)
    return {
      code: h.code,
      name: h.name,
      price: missingPrice ? null : h.price,
      missingPrice,
      conviction,
      pillarSummary,
      stopLoss,
      stopLossDistance,
    }
  })
}

/**
 * Format institutional flow data
 */
export function buildInstitutionalSummary(institutional) {
  if (!institutional) return null
  return {
    foreign: institutional.foreign || null,
    investment: institutional.investment || null,
    dealer: institutional.dealer || null,
  }
}

/**
 * Find watchlist stocks near entry price (within 5%)
 */
export function buildWatchlistAlerts(watchlist, threshold = 5) {
  return normalizeWatchlist(watchlist)
    .filter((w) => {
      if (!w.entryPrice || !w.currentPrice) return false
      const distance = ((w.currentPrice - w.entryPrice) / w.entryPrice) * 100
      return distance >= -threshold && distance <= threshold
    })
    .map((w) => ({
      code: w.code,
      name: w.name,
      entryPrice: w.entryPrice,
      currentPrice: w.currentPrice,
      asOf: w.asOf,
      distance: ((w.currentPrice - w.entryPrice) / w.entryPrice) * 100,
      nearEntry: true,
    }))
}

/**
 * Assemble complete morning note from all data sources
 */
export function buildMorningNote({
  holdings = [],
  theses = [],
  events = [],
  watchlist = [],
  institutional = null,
  announcements = [],
  today = null,
}) {
  const dateStr = today || todaySlashDate()
  // SCAN-R4: walk device/server-today back to the last COMPLETE trading day, so opening the dashboard on a
  // weekend/holiday (or before this local fallback's data was refreshed) dates the note with the real close
  // day (e.g. Friday), not a non-trading day like "截至 3/29" on a Sunday. isFallback is the honest
  // trading-day freshness — true only for a genuine rollback behind a *trading* server day — which is what
  // gates the 「截至」 marker in buildMorningNoteDateLabel (freshness R3), instead of a hardcoded false.
  const resolvedTradingDay =
    resolveLastTradingDayKey(dateStr) || normalizeResolvedTradingDay(dateStr)
  const isFallback = isMarketDateFallback(resolvedTradingDay, dateStr)

  return {
    date: dateStr,
    resolvedTradingDay,
    isFallback,
    sections: {
      todayEvents: buildTodayEvents(events, theses, dateStr),
      holdingStatus: buildHoldingStatus(holdings, theses),
      institutional: buildInstitutionalSummary(institutional),
      watchlistAlerts: buildWatchlistAlerts(watchlist),
      announcements: announcements || [],
    },
  }
}

export function buildMorningNoteDeepLinks(note) {
  if (!note || typeof note !== 'object') return []

  const sections = note.sections || {}
  const links = []

  if (Array.isArray(sections.todayEvents) && sections.todayEvents.length > 0) {
    links.push({
      key: 'events',
      target: 'events',
      label: '前往事件',
      summary: `今日 ${sections.todayEvents.length} 則事件`,
    })
  }

  if (Array.isArray(sections.holdingStatus) && sections.holdingStatus.length > 0) {
    links.push({
      key: 'holdings',
      target: 'holdings',
      label: '查看持倉',
      summary: `追蹤 ${sections.holdingStatus.length} 檔持股`,
    })
  }

  links.push({
    key: 'daily',
    target: 'daily',
    label: '盤後接續',
    summary: '收盤後接續 Close Analysis',
  })

  return links
}

/**
 * Render morning note as plain text (for AI prompt or export)
 */
export function renderMorningNotePlainText(note) {
  if (!note) return ''
  if (isFixedMarketNote(note)) {
    return renderFixedMarketNotePlainText(note, { title: buildMorningNoteDateLabel(note) })
  }
  const { date, sections } = note
  const lines = [`每日交易備忘 — ${date}`, '']

  if (sections.todayEvents?.length > 0) {
    lines.push('── 今日事件 ──')
    sections.todayEvents.forEach((e) => {
      const impact = e.impactLabel ? `[${e.impactLabel}]` : ''
      const pillarNote = e.relatedPillars?.length > 0 ? '（thesis pillar 驗證點）' : ''
      lines.push(`${impact} ${e.title}${pillarNote}`)
    })
    lines.push('')
  }

  if (sections.holdingStatus?.length > 0) {
    lines.push('── 持倉狀態 ──')
    sections.holdingStatus.forEach((h) => {
      const conv = h.conviction ? `conviction:${h.conviction.toUpperCase()}` : ''
      // ROOT-D: sign-aware (was 「距停損 +-5.9%」for a breached/negative distance).
      const stop =
        h.stopLossDistance != null ? `距停損 ${formatSignedPct(h.stopLossDistance, 1)}` : ''
      const pillars = h.pillarSummary || ''
      const close = h.missingPrice || h.price == null ? '昨收 無收盤價' : `昨收 ${h.price}`
      lines.push(`${h.name}  ${conv}  ${close}  ${stop}  ${pillars}`.trim())
    })
    lines.push('')
  }

  if (sections.institutional) {
    lines.push('── 法人動態 ──')
    const inst = sections.institutional
    // Label by sign: a negative net is a 淨賣超, not a 淨買超 — printing
    //「淨買超 -50,000」reads as buying when it is selling (deep-scan R4).
    // Explicit null guard before Number() so missing data → 持平, not a fake 0.
    const netFlowLabel = (net) => {
      if (net == null || net === '' || !Number.isFinite(Number(net))) return '持平'
      const v = Number(net)
      if (v === 0) return '持平'
      return `${v > 0 ? '淨買超' : '淨賣超'} ${Math.abs(v).toLocaleString()}`
    }
    if (inst.foreign) lines.push(`外資 ${netFlowLabel(inst.foreign.net)}`)
    if (inst.investment) lines.push(`投信 ${netFlowLabel(inst.investment.net)}`)
    if (inst.dealer) lines.push(`自營 ${netFlowLabel(inst.dealer.net)}`)
    lines.push('')
  }

  if (sections.watchlistAlerts?.length > 0) {
    lines.push('── 觀察股提示 ──')
    sections.watchlistAlerts.forEach((w) => {
      const referencePrice = formatWatchlistReferenceSegment(w)
      lines.push(
        referencePrice === WATCHLIST_REFERENCE_UNAVAILABLE
          ? `${w.name}(${w.code}) ${referencePrice}`
          : `${w.name}(${w.code}) 接近進場價 ${w.entryPrice}，${referencePrice}`
      )
    })
    lines.push('')
  }

  if (sections.announcements?.length > 0) {
    lines.push('── 重大訊息 ──')
    sections.announcements.forEach((a) => {
      lines.push(`${a.code} ${a.name}：${a.title}`)
    })
    lines.push('')
  }

  return lines.join('\n')
}
