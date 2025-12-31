// @ts-check
import { createElement as h } from 'react'
import { C } from '../../theme.js'
import { Chip } from '../common'
import {
  PEER_RANKING_MARKET_BENCHMARK,
  formatDeltaLabel,
  getPeerRankingForHolding,
  resolveSectorBenchmarkDescriptor,
} from '../../lib/peerRanking.js'
import { useBenchmarkPct } from '../../hooks/useBenchmarkPct.js'
import { todayStorageDate } from '../../lib/datetime.js'

// R2 (Codex R1 P1 temporal mismatch · Codex hostile-UX P1 #1): when
// the benchmark `latestDate` is older than today TPE, render a date
// suffix in the chip so users see the comparison's actual basis
// instead of a confident "today" claim mixing intraday with
// close-to-close.
function formatBenchmarkDateSuffix(latestDate) {
  if (!latestDate) return ''
  const today = todayStorageDate()
  if (latestDate === today) return ''
  const m = String(latestDate).match(/^\d{4}-(\d{1,2})-(\d{1,2})$/)
  if (!m) return ''
  return ` · ${Number(m[1])}/${Number(m[2])}收`
}

// B-007 R1 ext-1 (full-sweep 2026-05-25): peer-ranking chips moved
// from inline-style 4px-pad spans to the shared `<Chip visualOnly>`
// primitive. The leader/neutral/laggard ranks map to Chip's tone
// vocabulary; the colored dot prefix is preserved as a child span.
const rankToChipTone = {
  leader: 'positive',
  neutral: 'muted',
  laggard: 'negative',
}
const rankDotColors = {
  leader: C.up,
  laggard: C.down,
}

function formatDelta(value, label, latestDate) {
  // SWEEP-22 (#44): delegate to the shared lib formatter so the badge's verb agrees with the displayed
  // magnitude (no more self-contradictory "領先 0.0%"). Previously this duplicated the verb logic with a
  // raw-value comparison — the exact bug. The only badge-specific piece is the benchmark date suffix.
  return formatDeltaLabel(value, label, formatBenchmarkDateSuffix(latestDate) || '')
}

/**
 * P5 #4 (Codex R0 design): hook-based fetch + hide on load/error +
 * pure helper at the boundary. Pre-PR this rendered hardcoded `0.5%` /
 * `0.8%` stub benchmarks.
 */
export function PeerRankingBadge({ holding }) {
  const market = useBenchmarkPct(PEER_RANKING_MARKET_BENCHMARK.code)
  const sector = resolveSectorBenchmarkDescriptor(holding || {})
  // Always call the hook (React rule); pass null when no sector matcher
  // applies — the hook returns the EMPTY_STATE for empty codes.
  const industry = useBenchmarkPct(sector?.code || null)

  const ranking = getPeerRankingForHolding(holding || {}, {
    market:
      market.status === 'ready' && market.pct != null
        ? {
            pct: market.pct,
            latestDate: market.latestDate,
            label: PEER_RANKING_MARKET_BENCHMARK.label,
            code: PEER_RANKING_MARKET_BENCHMARK.code,
          }
        : null,
    industry:
      sector && industry.status === 'ready' && industry.pct != null
        ? {
            pct: industry.pct,
            latestDate: industry.latestDate,
            label: sector.label,
            code: sector.code,
          }
        : null,
  })

  if (ranking.stockChangePct == null) return null

  const chips = [
    formatDelta(ranking.vsIndustry, ranking.industryLabel, ranking.industryLatestDate),
    formatDelta(ranking.vsMarket, ranking.marketLabel, ranking.marketLatestDate),
  ].filter(Boolean)

  // P5 #4: hide while loading; suppress when no real benchmark
  // comparison is available.
  // R2 (Codex hostile-UX P2 #3): render an empty placeholder div of
  // the same min-height so the row doesn't reflow `+27.2px` when the
  // benchmark finishes loading. CLS-safe.
  if (chips.length === 0) {
    return h('div', {
      'data-testid': 'peer-ranking-badge-placeholder',
      'aria-hidden': 'true',
      style: { minHeight: 24, marginTop: 4 },
    })
  }

  const chipTone = rankToChipTone[ranking.rank] || 'muted'
  const dotColor = rankDotColors[ranking.rank]

  return h(
    'div',
    {
      'data-testid': 'peer-ranking-badge',
      title: `${ranking.label} · benchmark: ${ranking.benchmarkSource || 'pending'}`,
      style: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 4,
        marginTop: 4,
      },
    },
    chips.map((chip) =>
      h(
        Chip,
        {
          key: chip,
          visualOnly: true,
          tone: chipTone,
          testId: 'peer-ranking-chip',
        },
        dotColor &&
          h('span', {
            'aria-hidden': 'true',
            style: {
              width: 8,
              height: 8,
              // eslint-disable-next-line codebase-rules/no-style-typography -- ticket=B-007 reason=ranking dot indicator inline
              borderRadius: '50%',
              background: dotColor,
              flexShrink: 0,
            },
          }),
        chip
      )
    )
  )
}
