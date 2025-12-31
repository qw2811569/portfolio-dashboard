// @ts-check
// PD-8: the news page's FinMind-maintenance notice, fed by the REAL response that carries FinMind news into
// that page: `/api/event-calendar` (useAutoEventCalendar → newsEvents). The API stamps
// `finmindMaintenance: { reason: 'finmind-maintenance', resumeAt }` when FinMind refused inside its Sunday
// 00:00–07:00 (Asia/Taipei) window. Nothing here derives maintenance from a clock: only an API response
// can raise it, a later response without it clears it, and it is never shown at or after its `resumeAt`.
// `/api/news-feed` (Google News RSS, `coverage.byStock`) has no FinMind source and is not touched.

const MAINTENANCE_REASON = 'finmind-maintenance'
/** Exact visible copy (LOCK: NEWS 契約 6). */
export const FINMIND_MAINTENANCE_NEWS_NOTICE =
  'FinMind 維護中（每週日 00:00–07:00）。FinMind 個股新聞事件本輪未更新，以下保留先前已取得的內容。'

/** @type {{ resumeAt: string } | null} */
let current = null
/** @type {Set<() => void>} */
const listeners = new Set()

function emit() {
  for (const listener of [...listeners]) listener()
}

/**
 * Record what one event-calendar response said. `null` / missing field = the response was not refused.
 * @param {unknown} payload the parsed JSON body
 */
export function recordEventCalendarMaintenance(payload) {
  const meta = /** @type {any} */ (payload)?.finmindMaintenance
  const resumeAt =
    meta && meta.reason === MAINTENANCE_REASON && typeof meta.resumeAt === 'string'
      ? meta.resumeAt
      : null
  const next = resumeAt && Number.isFinite(Date.parse(resumeAt)) ? { resumeAt } : null
  if (current?.resumeAt === next?.resumeAt) return
  current = next
  emit()
}

/** @param {number} [now] */
export function readActiveFinMindMaintenance(now = Date.now()) {
  if (!current) return null
  return now < Date.parse(current.resumeAt) ? current : null
}

/** @param {() => void} listener */
export function subscribeFinMindMaintenance(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function __resetFinMindMaintenanceNoticeForTests() {
  current = null
  emit()
}
