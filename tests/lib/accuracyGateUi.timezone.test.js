// @ts-check
/**
 * SWEEP-25 (R2) · lived-experience gate for accuracyGateUi.formatRetryAt.
 *
 * formatRetryAt is module-private; it surfaces through buildAccuracyGateBlockModel → buildDailyStaleBody
 * as the "…X 之後再看會比較完整" retry copy (stale-data / daily gate). It had the identical tz-less
 * `new Intl.DateTimeFormat(...)` bug as formatTrackedStocksSyncTime — an absolute retry instant rendered
 * in the viewer's local zone. Codex/Qwen R1 flagged the missing runtime assertion as the biggest gap.
 *
 * Forces a non-Taipei process zone; FAILS on the pre-fix code, PASSES once timeZone: 'Asia/Taipei' is
 * pinned. Reference-formatter comparison keeps it ICU-version-robust.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildAccuracyGateBlockModel } from '../../src/lib/accuracyGateUi.js'

const RETRY_AT_ISO = '2026-07-03T01:30:00.000Z' // Taipei 7/3 09:30 · New York 7/2 21:30
const RETRY_AT_MS = Date.parse(RETRY_AT_ISO)

// Reference rendering composed the SAME way as the canonical formatTaipeiMonthDayClock (padDate:false):
// Taipei M/D from one Intl call + normalized HH:MM (h24 "24:"→"00:") joined by an ASCII space. Kept
// as a reference (not a hard-coded string) so it survives ICU/CLDR drift while matching the helper.
const renderIn = (timeZone) => {
  const at = new Date(RETRY_AT_MS)
  const md = new Intl.DateTimeFormat('zh-TW', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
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

const buildRetryBody = () =>
  buildAccuracyGateBlockModel({
    reason: 'stale-data',
    resource: 'daily',
    context: { retryCoolingDown: true, nextRetryAt: RETRY_AT_MS },
  }).body

describe('SWEEP-25 R2 · accuracy-gate retry copy renders the Taipei clock', () => {
  // vi.stubEnv (not manual process.env.TZ = …) so an unset TZ is truly restored, not left as the string
  // "undefined" leaking into other pooled tests — repo convention (holdingDetailPane.tz.test.jsx). (Codex R2)
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('embeds the Taipei retry time, not the viewer-zone time', () => {
    expect(new Intl.DateTimeFormat('en-US').resolvedOptions().timeZone).toBe('America/New_York')

    const taipei = renderIn('Asia/Taipei') // "7/3 09:30"
    const newYork = renderIn('America/New_York') // "7/2 21:30"
    expect(taipei).not.toBe(newYork)

    const body = buildRetryBody()
    expect(body).toContain(taipei) // Taipei market clock in the retry sentence
    expect(body).not.toContain(newYork) // never the device zone
  })
})
