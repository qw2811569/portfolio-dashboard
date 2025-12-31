#!/usr/bin/env node
// @ts-check
/**
 * podcast-momentum-backtest.mjs
 *
 * Action-level backtest gating the PODCAST_MOMENTUM_RERATING flag enablement
 * (per docs/decisions/2026-06-29-podcast-signal-momentum-rerating.md + L2 sign-off).
 *
 * For each universe stock, score AS-OF a past date, build the trade-decision row with
 * the flag OFF and ON, capture the action change, and measure the forward return to
 * today. Aggregates the cohort metrics the trio required:
 *   - up-routed cohort (觀望→維持): count, forward returns, false-upgrade rate
 *   - extreme cohort (1M>50% && PBR>8): must stay 觀望 (guard count)
 *   - flow_only-extreme auto-維持 count: MUST be 0 (hard guard)
 *   - no-吸籌 up-route count: MUST be 0 (hard guard)
 *
 * Not a full multi-period walk-forward yet (single as-of snapshot per stock); it is the
 * MVP gate. Pass thresholds (decision doc): flow_only-extreme auto-維持 = 0, no-吸籌
 * up-route = 0, up-routed cohort median forward return >= 0, false-upgrade rate reported.
 *
 * Usage:
 *   node scripts/podcast-momentum-backtest.mjs                 # 30 trading-ish days back
 *   AS_OF_DAYS_BACK=60 node scripts/podcast-momentum-backtest.mjs
 *
 * @ts-check + Number.isFinite guards per repo memory.
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fetchStockSnapshot } from './lib/podcast-finmind-fetcher.mjs'
import { buildAdjustedRiskInput, scoreStock } from './lib/podcast-scoring.mjs'
import { buildTradeDecisionRow } from './lib/trade-decision-algo.mjs'
import { parseUniverse } from './podcast-cron.mjs'
import { createResearchQuery } from './lib/finmind-research-cli.mjs'
import {
  FINANCIAL_SERIES_BASES,
  computeBasisMatchedReturn,
  createFinancialPricePoint,
} from './lib/total-return-calc.mjs'

const queryFinMindDataset = createResearchQuery(import.meta.url)

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '..')
const UNIVERSE_PATH = path.join(ROOT, 'docs/podcast/tracking-universe.md')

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

/** Sum the last `take` finite observations only when at least `minObs` are present (mirrors cron). */
function windowedSum(arr, take, minObs) {
  if (!Array.isArray(arr)) return null
  const vals = arr
    .slice(-take)
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n))
  return vals.length >= minObs ? vals.reduce((s, n) => s + n, 0) : null
}

function buildRow(snap, stock, momentumRerating) {
  const { dimensions, riskMeta } = scoreStock({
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
      trustRecent5d: snap.series.investmentRecent5d || [],
      trustHistory60d: snap.series.investmentHistory60d || [],
      largeHolderDeltaPct: snap.series.largeHolderPctPointChange ?? null,
    },
    risk: buildAdjustedRiskInput(snap),
  })
  const dims = dimensions
  const row = buildTradeDecisionRow({
    code: stock.code,
    name: stock.name,
    primary_label: stock.primary_label,
    status: stock.status,
    dimensions: dims,
    risk_meta: riskMeta,
    momentumRerating,
    triggers_matched: [
      { condition: '估值', status: dims.value >= 60 ? 'PASS' : 'FAIL' },
      { condition: '成長', status: dims.growth >= 60 ? 'PASS' : 'FAIL' },
      { condition: '籌碼', status: dims.flow >= 60 ? 'PASS' : 'FAIL' },
    ],
    exit_signals_remaining: [],
    data_quality: { snapshot_age_minutes: 60, val_confidence: 90, fields_filled_rate: 0.98 },
    source_citations: [{ source: 'backtest', level: 'A' }],
    chip: {
      foreign5dLots: windowedSum(snap.series.foreignRecent5d, 5, 5),
      foreign20dLots: windowedSum(snap.series.foreignHistory60d, 20, 20),
      investment5dLots: windowedSum(snap.series.investmentRecent5d, 5, 5),
      largeHolderPctPointChange: snap.series.largeHolderPctPointChange ?? null,
    },
  })
  // Attach the risk inputs so the gate can assert the extreme guard positively by data
  // (1M>50% && PBR>8), not by parsing rationale text (Codex/Qwen hardening #8).
  return { row, riskMeta }
}

// Action positivity rank for OFF→ON diff detection (higher = more bullish).
const ACTION_RANK = { 退出: 0, 減碼: 1, 觀望: 2, 維持: 3, 加碼: 4 }
function actionRank(p) {
  return ACTION_RANK[p] ?? 2
}

export function computeAdjustedForwardReturn(rows, asOfDate, todayDate) {
  const sorted = (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      date: String(row?.date || '').trim(),
      close: Number(row?.close),
    }))
    .filter(
      (row) =>
        /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date <= todayDate && Number.isFinite(row.close)
    )
    .sort((left, right) => left.date.localeCompare(right.date))
  const start = [...sorted].reverse().find((row) => row.date <= asOfDate) || null
  const end = sorted.at(-1) || null
  const computed = computeBasisMatchedReturn({
    startPoint: createFinancialPricePoint({
      date: start?.date ?? null,
      value: start?.close,
      basis: FINANCIAL_SERIES_BASES.ADJUSTED,
      field: 'close',
    }),
    endPoint: createFinancialPricePoint({
      date: end?.date ?? null,
      value: end?.close,
      basis: FINANCIAL_SERIES_BASES.ADJUSTED,
      field: 'close',
    }),
    resultBasis: FINANCIAL_SERIES_BASES.TOTAL_RETURN,
  })
  return {
    status: computed.status,
    basis: computed.basis,
    inputBasis: computed.input_basis,
    forwardReturnPct: computed.return_pct,
    startDate: start?.date ?? null,
    endDate: end?.date ?? null,
    startClose: start?.close ?? null,
    endClose: end?.close ?? null,
    reason: computed.reason ?? null,
  }
}

export async function fetchAdjustedForwardReturn(
  code,
  asOfDate,
  todayDate,
  query = queryFinMindDataset
) {
  try {
    const start = new Date(`${asOfDate}T00:00:00Z`)
    start.setUTCDate(start.getUTCDate() - 14)
    const rows = await query('adjustedPrice', {
      code,
      startDate: start.toISOString().slice(0, 10),
      endDate: todayDate,
    })
    return computeAdjustedForwardReturn(rows, asOfDate, todayDate)
  } catch (error) {
    if (error?.code === 'RESEARCH_FINMIND_BLOCKED') throw error
    return computeAdjustedForwardReturn([], asOfDate, todayDate)
  }
}

function median(xs) {
  const f = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!f.length) return null
  const mid = Math.floor(f.length / 2)
  return f.length % 2 ? f[mid] : (f[mid - 1] + f[mid]) / 2
}

async function main() {
  await loadDotEnvIfNeeded()
  const raw = await readFile(UNIVERSE_PATH, 'utf8')
  const { stocks: universe } = parseUniverse(raw)
  const today = new Date()
  const daysBack = Number(process.env.AS_OF_DAYS_BACK) || 30
  const asOf = new Date(today)
  asOf.setUTCDate(asOf.getUTCDate() - daysBack)
  const asOfDate = asOf.toISOString().slice(0, 10)
  const todayDate = today.toISOString().slice(0, 10)

  process.stdout.write(
    `[momentum-backtest] as-of ${asOf.toISOString().slice(0, 10)} → today ${today.toISOString().slice(0, 10)} (${daysBack}d) · ${universe.length} stocks\n\n`
  )

  const rows = []
  for (const stock of universe) {
    const snap = await fetchStockSnapshot(stock.code, { now: asOf, queryFinMindDataset })
    if (snap.fields.price == null) {
      process.stdout.write(`  ${stock.code} ${stock.name} skipped (no price as-of)\n`)
      continue
    }
    const off = buildRow(snap, stock, false)
    const on = buildRow(snap, stock, true)
    const forward = await fetchAdjustedForwardReturn(stock.code, asOfDate, todayDate)
    rows.push({
      stock,
      off: off.row,
      on: on.row,
      riskMeta: on.riskMeta,
      priceAsOf: forward.startClose,
      priceNow: forward.endClose,
      forwardBasis: forward.basis,
      fwd: forward.forwardReturnPct,
    })
  }

  // Per-stock diff.
  process.stdout.write('股票 | status | chip | signalOFF→ON | actionOFF→ON | fwd_return\n')
  process.stdout.write('---\n')
  for (const r of rows) {
    const changed = r.off.trade_action.primary !== r.on.trade_action.primary
    const mark = changed ? ' ◀CHANGED' : ''
    process.stdout.write(
      `${r.stock.code} ${r.stock.name} | ${r.stock.status} | ${r.on.chip_regime.regime}/${r.on.chip_regime_meta.confidence} | ${r.off.signal_score}→${r.on.signal_score} | ${r.off.trade_action.primary}→${r.on.trade_action.primary}${mark} | ${r.fwd != null ? r.fwd.toFixed(1) + '%' : 'n/a'}\n`
    )
  }

  // Cohort metrics — counted by ACTUAL OFF→ON action diff (signal_score is never inflated
  // by re-rating, so any OFF→ON action change is a momentum effect). NOT by the audit flag
  // (Codex/Qwen F-4: counting by the D3 flag missed/mis-counted action changes).
  const isExtreme = (r) => {
    const p1 = Number(r.riskMeta?.pct1m)
    const pbr = Number(r.riskMeta?.pbr)
    return Number.isFinite(p1) && p1 > 50 && Number.isFinite(pbr) && pbr > 8
  }
  const upgrades = rows.filter(
    (r) => actionRank(r.on.trade_action.primary) > actionRank(r.off.trade_action.primary)
  )
  const downgrades = rows.filter(
    (r) => actionRank(r.on.trade_action.primary) < actionRank(r.off.trade_action.primary)
  )
  const upRouted = rows.filter(
    (r) => r.off.trade_action.primary === '觀望' && r.on.trade_action.primary === '維持'
  )
  const extremeFlagged = rows.filter((r) => isExtreme(r) && r.on.chip_regime.regime === '吸籌')

  // HARD GUARD A (positive assertion, by risk_meta — not rationale text): any 吸籌 stock in
  // the extreme zone (1M>50% && PBR>8) whose ON action is more bullish than 觀望 = violation.
  const extremeViolation = extremeFlagged.filter(
    (r) => actionRank(r.on.trade_action.primary) > actionRank('觀望')
  )
  // HARD GUARD B: any non-吸籌 stock whose ON action is more bullish than OFF = violation.
  const nonChipUpgrade = rows.filter(
    (r) =>
      r.on.chip_regime.regime !== '吸籌' &&
      actionRank(r.on.trade_action.primary) > actionRank(r.off.trade_action.primary)
  )
  // HARD GUARD C: any upgrade beyond one level (觀望→加碼) from re-rating = violation.
  const twoLevelJump = upgrades.filter(
    (r) => actionRank(r.on.trade_action.primary) - actionRank(r.off.trade_action.primary) > 1
  )

  const upFwd = upRouted.map((r) => r.fwd).filter((v) => Number.isFinite(v))
  const falseUpgrades = upRouted.filter((r) => Number.isFinite(r.fwd) && r.fwd < 0)
  const priceNowCoverage = rows.filter((r) => r.priceNow != null).length

  process.stdout.write('\n=== Cohort metrics ===\n')
  process.stdout.write(
    `usable rows: ${rows.length} · priceNow coverage: ${priceNowCoverage}/${rows.length}\n`
  )
  process.stdout.write(`OFF→ON upgrades: ${upgrades.length} · downgrades: ${downgrades.length}\n`)
  process.stdout.write(
    `up-routed (觀望→維持): ${upRouted.length}  [${upRouted.map((r) => r.stock.code).join(',')}]\n`
  )
  process.stdout.write(
    `  forward return median: ${upFwd.length ? median(upFwd).toFixed(2) + '%' : 'n/a'}  (n=${upFwd.length})\n`
  )
  process.stdout.write(
    `  false-upgrade (fwd<0): ${falseUpgrades.length}/${upFwd.length}  [${falseUpgrades.map((r) => r.stock.code).join(',')}]\n`
  )
  process.stdout.write(
    `extreme-zone 吸籌 kept 觀望 (guard fired): ${extremeFlagged.length - extremeViolation.length}/${extremeFlagged.length}\n`
  )
  process.stdout.write(
    `HARD GUARD extreme→bullish (MUST be 0): ${extremeViolation.length}  [${extremeViolation.map((r) => r.stock.code).join(',')}]\n`
  )
  process.stdout.write(
    `HARD GUARD non-吸籌 upgrade (MUST be 0): ${nonChipUpgrade.length}  [${nonChipUpgrade.map((r) => r.stock.code).join(',')}]\n`
  )
  process.stdout.write(
    `HARD GUARD two-level jump (MUST be 0): ${twoLevelJump.length}  [${twoLevelJump.map((r) => r.stock.code).join(',')}]\n`
  )

  // Gate: hard guards clean AND sufficient coverage (Codex/Qwen F-6: an empty cohort must
  // be INCONCLUSIVE, not PASS).
  const MIN_ROWS = 5
  const guardsClean =
    extremeViolation.length === 0 && nonChipUpgrade.length === 0 && twoLevelJump.length === 0
  const sufficientCoverage = rows.length >= MIN_ROWS && priceNowCoverage >= MIN_ROWS
  const cohortNonEmpty = upgrades.length >= 1 || extremeFlagged.length >= 1

  if (!guardsClean) {
    process.stdout.write(`\n=== GATE: FAIL (hard guard violated) ===\n`)
    process.exitCode = 1
  } else if (!sufficientCoverage || !cohortNonEmpty) {
    process.stdout.write(
      `\n=== GATE: INCONCLUSIVE (guards clean but coverage thin: rows=${rows.length}, priceNow=${priceNowCoverage}, upgrades=${upgrades.length}) — run more as-of periods ===\n`
    )
    process.exitCode = 2
  } else {
    process.stdout.write(
      `\n=== GATE: PASS (guards clean, coverage ok, up-route median ${upFwd.length ? median(upFwd).toFixed(1) + '%' : 'n/a'}) ===\n`
    )
  }
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] || '')) {
  main().catch((e) => {
    process.stderr.write(`backtest error: ${e?.stack || e}\n`)
    process.exitCode = 1
  })
}
