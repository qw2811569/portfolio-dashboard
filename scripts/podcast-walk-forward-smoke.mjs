#!/usr/bin/env node
// @ts-check
/**
 * podcast-walk-forward-smoke.mjs
 *
 * R3.2 smoke walk-forward (per Codex 5.5 R3 push-back #5):
 * Validates that podcast-scoring.mjs is not garbage-in-garbage-out by:
 *   1. Score all 10 stocks AS-OF a past date (default T-30 trading days back)
 *   2. Fetch today's price for forward return computation
 *   3. Sort by total score
 *   4. Report rank dispersion + top-3 avg forward return vs bottom-3 avg
 *
 * Not a full backtest — just a directional smoke check.
 *
 * Usage:
 *   node scripts/podcast-walk-forward-smoke.mjs                # default 30 days back
 *   AS_OF_DAYS_BACK=60 node scripts/podcast-walk-forward-smoke.mjs
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 * Per memory feedback_number_null_zero_trap: Number.isFinite guards.
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchStockSnapshot } from './lib/podcast-finmind-fetcher.mjs'
import { buildAdjustedRiskInput, scoreStock } from './lib/podcast-scoring.mjs'
import { createResearchQuery } from './lib/finmind-research-cli.mjs'
import { parseUniverse } from './podcast-cron.mjs'

const queryFinMindDataset = createResearchQuery(import.meta.url)

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '..')
const UNIVERSE_PATH = path.join(ROOT, 'docs/podcast/tracking-universe.md')

// R2 fix S-B: auto-load .env.local for CLI runs (systemd context already has env).
async function loadDotEnvIfNeeded() {
  if (process.env.PODCAST_SKIP_DOTENV === '1') return
  const envPath = path.join(ROOT, '.env.local')
  if (!existsSync(envPath)) return
  const raw = await readFile(envPath, 'utf8')
  for (const line of raw.split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    if (process.env[m[1]] != null) continue
    let value = m[2].trim()
    if (
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('"') && value.endsWith('"'))
    ) {
      value = value.slice(1, -1)
    }
    process.env[m[1]] = value
  }
}

export async function loadWalkForwardUniverse(universePath = UNIVERSE_PATH) {
  const raw = await readFile(universePath, 'utf8')
  const parsed = parseUniverse(raw)
  return {
    stocks: parsed.stocks,
    version: parsed.frontmatter?.universe_version || null,
    source: universePath,
  }
}

export function selectTopBottomCohorts(rows = []) {
  const eligible = (Array.isArray(rows) ? rows : [])
    .filter((row) => Number.isFinite(row?.forwardReturn))
    .sort((left, right) => Number(right.total) - Number(left.total))
  if (eligible.length < 6) {
    return { status: 'insufficient', top3: [], bottom3: [], eligibleCount: eligible.length }
  }
  const top3 = eligible.slice(0, 3)
  const bottom3 = eligible.slice(-3)
  return { status: 'ok', top3, bottom3, eligibleCount: eligible.length }
}

function buildScore(snap) {
  const { dimensions } = scoreStock({
    value: {
      latest: snap.fields.per,
      history3y: snap.series.perHistory3y || snap.series.perHistory60d || [],
    },
    growth: {
      latestYoY: snap.fields.rev_yoy_pct,
      history12mYoY: snap.series.revYoYHistory12m || [],
    },
    flow: {
      recent5d: snap.series.foreignRecent5d || [],
      history60d: snap.series.foreignHistory60d || [],
      // Mirror podcast-cron composite 籌碼 (外資+投信+大戶) so walk-forward
      // validation scores against the SAME model production uses (Codex P2).
      trustRecent5d: snap.series.investmentRecent5d || [],
      trustHistory60d: snap.series.investmentHistory60d || [],
      largeHolderDeltaPct: snap.series.largeHolderPctPointChange ?? null,
    },
    risk: buildAdjustedRiskInput(snap),
  })
  // Total = same weights as podcast-cron (30/30/30/10).
  const total = Math.round(
    dimensions.value * 0.3 + dimensions.growth * 0.3 + dimensions.flow * 0.3 + dimensions.risk * 0.1
  )
  return { dimensions, total }
}

async function fetchLatestClose(code, today) {
  try {
    const startDate = new Date(today)
    startDate.setUTCDate(startDate.getUTCDate() - 10)
    const rows = await queryFinMindDataset('price', {
      code,
      startDate: startDate.toISOString().slice(0, 10),
      endDate: today.toISOString().slice(0, 10),
    })
    const closes = (Array.isArray(rows) ? rows : [])
      .map((r) => Number(r?.close))
      .filter((v) => Number.isFinite(v))
    return closes.length ? closes[closes.length - 1] : null
  } catch (error) {
    if (error?.code === 'RESEARCH_FINMIND_BLOCKED') throw error
    return null
  }
}

async function main() {
  await loadDotEnvIfNeeded()
  const trackedUniverse = await loadWalkForwardUniverse()

  const today = new Date()
  const daysBack = Number(process.env.AS_OF_DAYS_BACK) || 30
  const asOf = new Date(today)
  asOf.setUTCDate(asOf.getUTCDate() - daysBack)

  process.stdout.write(
    `[walk-forward] universe ${trackedUniverse.version || 'unknown'} (${trackedUniverse.stocks.length} stocks) · as-of ${asOf.toISOString().slice(0, 10)} → today ${today
      .toISOString()
      .slice(0, 10)} (${daysBack} days)\n\n`
  )

  const results = []
  for (const stock of trackedUniverse.stocks) {
    const code = stock.code
    const snap = await fetchStockSnapshot(code, { now: asOf, queryFinMindDataset })
    if (snap.fields.price == null) {
      process.stdout.write(`  ${code} skipped (no price as-of)\n`)
      continue
    }
    const score = buildScore(snap)
    const priceAsOf = snap.fields.price
    const priceNow = await fetchLatestClose(code, today)
    if (priceNow == null) {
      results.push({
        code,
        total: score.total,
        dimensions: score.dimensions,
        priceAsOf,
        priceNow: null,
        forwardReturn: null,
      })
      continue
    }
    const forwardReturn = ((priceNow - priceAsOf) / priceAsOf) * 100
    results.push({
      code,
      total: score.total,
      dimensions: score.dimensions,
      priceAsOf,
      priceNow,
      forwardReturn,
    })
  }

  // Sort by total score descending.
  const sorted = [...results].sort((a, b) => b.total - a.total)

  process.stdout.write('Rank by score (T-' + daysBack + ' as-of):\n')
  for (const r of sorted) {
    const fr = r.forwardReturn != null ? r.forwardReturn.toFixed(2) + '%' : 'n/a'
    process.stdout.write(
      `  ${r.code}  total=${r.total}  dims=${JSON.stringify(r.dimensions)}  fwd_return=${fr}  (price ${r.priceAsOf} → ${r.priceNow})\n`
    )
  }

  // Rank dispersion check.
  const totals = sorted.map((r) => r.total)
  const minTotal = Math.min(...totals)
  const maxTotal = Math.max(...totals)
  const stdDev = Math.sqrt(
    totals.reduce((s, v) => s + (v - totals.reduce((a, b) => a + b, 0) / totals.length) ** 2, 0) /
      totals.length
  )
  process.stdout.write(
    `\nRank dispersion: min=${minTotal} max=${maxTotal} spread=${maxTotal - minTotal} std=${stdDev.toFixed(2)}\n`
  )

  // Top 3 vs bottom 3 forward return.
  const cohorts = selectTopBottomCohorts(sorted)
  if (cohorts.status !== 'ok') {
    process.stdout.write(
      `Insufficient disjoint forward-return data for top/bottom comparison (need 6, got ${cohorts.eligibleCount}).\n`
    )
  } else {
    const { top3, bottom3 } = cohorts
    const topAvg = top3.reduce((s, r) => s + r.forwardReturn, 0) / top3.length
    const botAvg = bottom3.reduce((s, r) => s + r.forwardReturn, 0) / bottom3.length
    process.stdout.write(
      `\nTop-3 avg forward return: ${topAvg.toFixed(2)}%\n` +
        `Bottom-3 avg forward return: ${botAvg.toFixed(2)}%\n` +
        `Spread (top - bottom): ${(topAvg - botAvg).toFixed(2)}%\n`
    )
    if (topAvg > botAvg) {
      process.stdout.write(
        `\n✅ Top-by-score outperformed bottom-by-score (positive direction over ${daysBack} days).\n`
      )
    } else {
      process.stdout.write(
        `\n⚠️ Top-by-score UNDERPERFORMED bottom-by-score over ${daysBack} days. Scoring may need iteration.\n`
      )
    }
  }
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] || '')) {
  main().catch((err) => {
    process.stderr.write(`[walk-forward] ${err?.stack || err}\n`)
    process.exit(1)
  })
}
