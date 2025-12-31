// @ts-check
/**
 * SWEEP-25 (#54) · lived-experience gate for formatTrackedStocksSyncTime.
 *
 * The bug: `new Intl.DateTimeFormat('zh-TW', { month, day, hour, minute })` with NO `timeZone`
 * renders an absolute epoch in the *viewer's* local zone. On this Asia/Taipei post-close surface a
 * reader in Tokyo/New York saw the sync clock off by hours (or a day). The fix pins
 * `timeZone: 'Asia/Taipei'` so the label is the Taipei market clock for every reader.
 *
 * This test forces a non-Taipei process zone, so it FAILS on the pre-fix (device-tz) code and PASSES
 * once the formatter is pinned. Assertions compare against REFERENCE Intl formatters built with the
 * same option set (not hard-coded strings), so they survive ICU/CLDR version drift (Qwen/Codex R1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { formatTrackedStocksSyncTime } from '../../src/lib/trackedStocksSync.js'

// 2026-07-03T01:30:00Z → Taipei (UTC+8) 07/03 09:30 · New York (EDT UTC-4) 07/02 21:30.
// Day AND hour differ between the two zones, so a device-tz render is unmistakable.
// (toMillis runs Date.parse on the value, so the input is the ISO instant that lastSyncedAt carries.)
const SYNCED_AT_ISO = '2026-07-03T01:30:00.000Z'

// Reference rendering composed the SAME way as the canonical formatTaipeiMonthDayClock (padDate:true):
// Taipei M/D from one Intl call + normalized HH:MM (h24 "24:"→"00:") joined by an ASCII space. Kept
// as a reference (not a hard-coded string) so it survives ICU/CLDR drift while matching the helper.
const renderIn = (timeZone) => {
  const at = new Date(Date.parse(SYNCED_AT_ISO))
  const md = new Intl.DateTimeFormat('zh-TW', {
    timeZone,
    month: '2-digit',
    day: '2-digit',
  }).format(at)
  const hhmm = new Intl.DateTimeFormat('zh-TW', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(at)
    .replace(/^24:/, '00:')
  return `${md} ${hhmm}`
}

describe('SWEEP-25 · formatTrackedStocksSyncTime pins Asia/Taipei', () => {
  // Flip the process zone with vi.stubEnv (NOT a manual process.env.TZ = …, which restores an unset TZ
  // to the literal string "undefined" and leaks into other TZ-sensitive tests pooled in the same forks
  // worker — repo convention, tests/components/holdingDetailPane.tz.test.jsx). unstubAllEnvs restores
  // the true prior state (unset stays unset). (Codex R2)
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('renders the Taipei wall clock even when the process runs in a non-Taipei zone', () => {
    // Self-check: if the runtime ignored the TZ mutation (older Node), fail loudly rather than pass
    // vacuously — the whole test is meaningless unless the process default zone is actually non-Taipei.
    expect(new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone).toBe('America/New_York')

    const taipei = renderIn('Asia/Taipei') // e.g. "07/03 09:30"
    const newYork = renderIn('America/New_York') // e.g. "07/02 21:30"
    expect(taipei).not.toBe(newYork) // guards the fixture: the two zones must actually differ

    const label = formatTrackedStocksSyncTime(SYNCED_AT_ISO)
    expect(label).toBe(taipei) // Taipei market clock…
    expect(label).not.toBe(newYork) // …not the viewer's (device) zone
  })

  it('still returns empty string for falsy / invalid input (unchanged contract)', () => {
    expect(formatTrackedStocksSyncTime(0)).toBe('')
    expect(formatTrackedStocksSyncTime(null)).toBe('')
    expect(formatTrackedStocksSyncTime(undefined)).toBe('')
    expect(formatTrackedStocksSyncTime('not-a-date')).toBe('')
  })
})
