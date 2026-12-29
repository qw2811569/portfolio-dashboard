#!/usr/bin/env node
// @ts-check
import { isMainModule } from './lib/is-main-module.mjs'
import { OWNER_PORTFOLIO_ID } from '../src/constants.js'
import { todayTaipeiIso } from '../api/_lib/chips/build-record.js'
import { collectExRights, resolvePortfolioStartDates } from '../api/_lib/ex-rights-collector.js'
import { readExRightsSnapshot } from '../api/_lib/ex-rights-store.js'
import { shiftCalendarDay } from '../api/_lib/fixed-market-note-data.js'

const JOB = 'collect-ex-rights'
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])

function formatDateWithWeekday(isoDate) {
  if (!ISO_DATE_RE.test(String(isoDate || ''))) return 'none'
  const [y, m, d] = String(isoDate).split('-')
  const day = new Date(Date.UTC(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10))).getUTCDay()
  return `${isoDate}(${WEEKDAYS[day]})`
}

function parseCliArgs(argv) {
  let from = null
  let to = null
  let dryRun = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--from') {
      from = String(argv[i + 1] ?? '').trim()
      i += 1
    } else if (arg === '--to') {
      to = String(argv[i + 1] ?? '').trim()
      i += 1
    }
  }
  return { from, to, dryRun }
}

/**
 * CLI entry runner (also directly testable without spawning). Never prints stock codes.
 */
export async function runCollectExRightsCli(argv = [], deps = {}) {
  const { from: fromArg, to: toArg, dryRun } = parseCliArgs(argv)
  const now = deps.now ?? new Date()
  const logger = deps.logger ?? console
  const readSnapshot = deps.readSnapshot ?? (() => readExRightsSnapshot())
  const endDate = toArg || todayTaipeiIso(now)
  let startDate = fromArg
  let missingStartDate = false

  if (!startDate) {
    const existing = await readSnapshot()
    const resolved = await resolvePortfolioStartDates({
      prev: existing,
      ...(deps.loadPortfolioHoldings ? { loadPortfolioHoldings: deps.loadPortfolioHoldings } : {}),
      ...(deps.resolveStartDate ? { resolveStartDate: deps.resolveStartDate } : {}),
    })
    const ownerStart = resolved.startDateByPortfolio[OWNER_PORTFOLIO_ID]
    if (ISO_DATE_RE.test(String(ownerStart || ''))) {
      startDate = shiftCalendarDay(String(ownerStart), 1)
    } else {
      missingStartDate = true
      startDate = shiftCalendarDay(endDate, -10)
      logger.log(`[${JOB}] 不知道起算日，只抓最近 10 天，請補 --from`)
    }
    if (startDate > endDate) {
      logger.log(`[${JOB}] 起算日是今天，沒有要補的區間`)
      return {
        skipped: true,
        wrote: false,
        exitCode: 0,
        counts: { twse: 0, tpex: 0 },
        sources: { twse: { ok: true }, tpex: { ok: true } },
      }
    }
  }

  const result = await collectExRights({
    startDate,
    endDate,
    dryRun,
    now,
    readSnapshot,
    ...(deps.writeSnapshot ? { writeSnapshot: deps.writeSnapshot } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.loadPortfolioHoldings ? { loadPortfolioHoldings: deps.loadPortfolioHoldings } : {}),
    ...(deps.resolveStartDate ? { resolveStartDate: deps.resolveStartDate } : {}),
    ...(deps.detailDelayMs !== undefined ? { detailDelayMs: deps.detailDelayMs } : {}),
  })

  logger.log(
    `[${JOB}] window=${formatDateWithWeekday(startDate)}..${formatDateWithWeekday(endDate)} dryRun=${dryRun} wrote=${result.wrote}`
  )
  logger.log(
    `[${JOB}] twse ok=${result.sources.twse.ok} count=${result.counts.twse} through=${formatDateWithWeekday(result.sources.twse.through)}`
  )
  logger.log(
    `[${JOB}] tpex ok=${result.sources.tpex.ok} count=${result.counts.tpex} through=${formatDateWithWeekday(result.sources.tpex.through)}`
  )
  const exitCode = !(result.sources.twse.ok && result.sources.tpex.ok)
    ? 1
    : missingStartDate
      ? 3
      : 0
  return { ...result, exitCode }
}

if (isMainModule(import.meta.url)) {
  runCollectExRightsCli(process.argv.slice(2))
    .then((result) => {
      process.exit(result.exitCode)
    })
    .catch((error) => {
      console.error(`[${JOB}] fatal:`, String(error?.message || error))
      process.exit(1)
    })
}
