#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { BEGIN, END, renderEvidenceRegion, validDate } from './lib/market-calendar-source.mjs'
import {
  EMERGENCY_MARKET_CLOSURES,
  MARKET_CALENDAR_RECORDS,
  HOLIDAY_CALENDAR_COVERED_THROUGH,
} from '../src/lib/twse-holidays.js'
import { checkEmergencyEvidence, checkPrivateDateLists } from './lib/emergency-market-calendar.mjs'

export const TESTS = [
  'tests/lib/historical-market-calendar.test.js',
  'tests/lib/emergency-market-calendar.test.js',
  'tests/lib/historical-trading-days.test.js',
  'tests/lib/twse-holidays.test.js',
  'tests/lib/market.test.js',
  'tests/lib/dashboardWeeklyHitRate.test.js',
  'tests/api/morning-note.test.js',
  'tests/api/cron/collect-chips-trading-window.test.js',
  'tests/api/cron/generate-daily-analysis.test.js',
  'tests/api/_lib/hpi-runner/runner.test.js',
  'tests/scripts/emergency-calendar-hpi-history.test.js',
  'tests/scripts/verify-chain-wiring.test.js',
]

/** Offline raw replay must reproduce the exact runtime region. */
export async function checkCalendarEvidence(root = process.cwd()) {
  const source = readFileSync(join(root, 'src/lib/twse-holidays.js'), 'utf8')
  const start = source.indexOf(BEGIN)
  const end = source.indexOf(END)
  if (
    start < 0 ||
    end < start ||
    source.indexOf(BEGIN, start + 1) >= 0 ||
    source.indexOf(END, end + 1) >= 0
  )
    throw new Error('invalid calendar generation region')
  if (source.slice(start, end + END.length) !== (await renderEvidenceRegion(root)))
    throw new Error(
      'calendar runtime differs from offline raw replay; run npm run calendar:generate'
    )
  await checkEmergencyEvidence({
    root,
    records: MARKET_CALENDAR_RECORDS,
    closures: EMERGENCY_MARKET_CLOSURES,
  })
}

/** Inclusive30-day warning gate, in Asia/Taipei. Next year must be fully sourced. */
export function checkCalendarRollover(
  referenceDateKey,
  through = HOLIDAY_CALENDAR_COVERED_THROUGH
) {
  if (!validDate(referenceDateKey) || !validDate(through))
    throw new Error('invalid calendar gate reference/coverage')
  const remaining =
    (Date.parse(`${through}T00:00:00Z`) - Date.parse(`${referenceDateKey}T00:00:00Z`)) / 86400000
  if (remaining <= 30)
    throw new Error(
      `annual stock calendar expires within30 days; source next year (coverage ends ${through})`
    )
}

export function taipeiDay(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    // Deliberately no CLI/env time override in the production gate.
    await checkCalendarEvidence()
    checkPrivateDateLists(process.cwd())
    checkCalendarRollover(taipeiDay())
    const result = spawnSync(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', ...TESTS],
      { stdio: 'inherit' }
    )
    if (result.error) console.error(result.error.message)
    process.exitCode = result.error ? 1 : (result.status ?? 1)
  } catch (error) {
    console.error(`[historical-market-calendar] ${error.message}`)
    process.exitCode = 1
  }
}
