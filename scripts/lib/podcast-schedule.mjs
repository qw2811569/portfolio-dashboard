// @ts-check
/**
 * Canonical podcast-cron run schedule — extracted from podcast-cron.mjs so the
 * dashboard renderer can enumerate PAST expected slots (missed-run timeline
 * rows) without importing the cron entrypoint (which imports the renderer —
 * a module cycle). podcast-cron.mjs re-exports computeNextExpectedRun from
 * here, so its callers and tests are unchanged.
 */

const ASIA_TAIPEI_OFFSET_MIN = 8 * 60

/**
 * Next expected run strictly after `now`, in Taipei wall-clock terms.
 *
 * Must stay in lock-step with deploy/systemd/jcv-podcast-snapshot.timer — the
 * dashboard's missed-run detection compares against these slots, so a timer
 * that fires on a day not listed here would look like an unexpected run (and
 * vice versa).
 *
 * Taipei wall-clock view (`now + 8h`, read via getUTC*). This is fully
 * independent of the host machine's timezone — important because the cron may
 * run on a VM (jcv-dev) or a dev Mac in any TZ.
 *
 * @param {Date} now
 * @returns {string | null} ISO UTC of next run, or null if none in 7 days (never with this schedule)
 */
export function computeNextExpectedRun(now) {
  const offsetMs = ASIA_TAIPEI_OFFSET_MIN * 60_000
  const SLOTS = [
    { dow: 1, h: 16, m: 40 }, // Mon 16:40
    { dow: 2, h: 16, m: 0 }, // Tue 16:00
    { dow: 3, h: 16, m: 0 }, // Wed 16:00
    { dow: 4, h: 16, m: 0 }, // Thu 16:00
    { dow: 5, h: 16, m: 0 }, // Fri 16:00
  ]
  const nowMs = now.getTime()
  const tp = new Date(nowMs + offsetMs) // Taipei wall-clock view
  const baseY = tp.getUTCFullYear()
  const baseMo = tp.getUTCMonth()
  const baseD = tp.getUTCDate()
  for (let addDays = 0; addDays <= 7; addDays++) {
    const dow = new Date(Date.UTC(baseY, baseMo, baseD + addDays)).getUTCDay()
    const slot = SLOTS.find((s) => s.dow === dow)
    if (!slot) continue
    // Real UTC epoch of that Taipei wall-clock slot.
    const slotRealMs = Date.UTC(baseY, baseMo, baseD + addDays, slot.h, slot.m, 0) - offsetMs
    if (slotRealMs > nowMs) return new Date(slotRealMs).toISOString()
  }
  return null
}
