// @ts-check
import { summarizeLastUpload } from '../../lib/tradeParseUtils.js'
import { formatTaipeiMonthDayClock } from '../../lib/datetime.js'

// loggedAt is a UTC ISO stamp; the user reads it in Taipei time. Route through the canonical
// Taipei formatter so the displayed moment is correct regardless of where the code runs (browser
// TZ vs CI/UTC), stays deterministic in tests, AND normalizes the CI/VM h24 midnight: a 00:07
// Taipei upload rendered "06/15 24:07" via the raw toLocaleString hour12:false here (SWEEP-45).
function formatUploadMoment(loggedAt) {
  if (!loggedAt) return ''
  return formatTaipeiMonthDayClock(loggedAt, { padDate: true })
}

// Calendar-day index in Asia/Taipei (en-CA → YYYY-MM-DD). Used so the gap is
// counted in *Taipei calendar days* — matching the displayed moment's TZ —
// rather than raw 24h periods. A 23:00 upload reads as "1 天前" the next
// morning, not "今天".
function taipeiDayIndex(date) {
  const ymd = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' })
  const parts = ymd.split('-').map(Number)
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000)
}

function daysSince(loggedAt, now) {
  if (!loggedAt) return null
  const then = new Date(loggedAt)
  if (Number.isNaN(then.getTime())) return null
  const thenIdx = taipeiDayIndex(then)
  const nowIdx = taipeiDayIndex(now)
  if (thenIdx == null || nowIdx == null) return null
  const diff = nowIdx - thenIdx
  // A future Taipei day (clock skew / corrupt stamp) can't yield a sensible
  // "N 天前" — return null so the badge is hidden rather than claiming "今天".
  // Minor same-day skew still gives diff === 0 → "今天" (correct).
  return diff < 0 ? null : diff
}

// Deduped "code name" labels in batch order. The most-recent upload can repeat
// a code (e.g. buy then sell 2330) — show each code once.
function buildCodeLabels(entries) {
  const seen = new Set()
  const labels = []
  for (const entry of entries) {
    const code = String(entry?.code || '').trim()
    if (!code || seen.has(code)) continue
    seen.add(code)
    const name = String(entry?.name || '').trim()
    labels.push(name ? `${code} ${name}` : code)
  }
  return labels
}

/**
 * "最近一次上傳是什麼時候，上傳了什麼" surface for the 上傳成交 page.
 * Read-only: derives everything from the persisted trade log so a long gap
 * since the last upload is visible at a glance. Shows an honest empty state
 * (and nudges toward screenshot upload) when nothing has been logged yet.
 */
export default function TradeLastUploadCard({
  tradeLog = [],
  now = new Date(),
  aggregateOnly = false,
}) {
  const summary = summarizeLastUpload(tradeLog)

  if (!summary.hasUpload) {
    return (
      <div className="trade-last-upload" data-testid="trade-last-upload" data-state="empty">
        <div className="caps trade-last-upload-kicker">最近一次上傳</div>
        <p className="trade-last-upload-empty" data-testid="trade-last-upload-empty">
          尚無上傳紀錄。上傳對帳單截圖最完整 — 會同時帶買進與賣出，也能一次補登多天。
        </p>
      </div>
    )
  }

  const moment = formatUploadMoment(summary.loggedAt)
  const ago = daysSince(summary.loggedAt, now)
  const labels = buildCodeLabels(summary.entries)
  const shown = labels.slice(0, 6)
  const extra = labels.length - shown.length

  return (
    <div className="trade-last-upload" data-testid="trade-last-upload" data-state="filled">
      <div className="caps trade-last-upload-kicker">最近一次上傳</div>
      <div className="trade-last-upload-when" data-testid="trade-last-upload-when">
        <span className="trade-last-upload-moment">{moment || summary.dateLabel}</span>
        {ago != null ? (
          <span
            className="trade-last-upload-ago"
            data-testid="trade-last-upload-ago"
            data-stale={ago >= 14 ? 'true' : 'false'}
          >
            {ago === 0 ? '今天' : `${ago} 天前`}
          </span>
        ) : null}
      </div>
      <div className="trade-last-upload-what" data-testid="trade-last-upload-what">
        共 {summary.tradeCount} 筆 · {summary.buyCount} 買 / {summary.sellCount} 賣
      </div>
      {!aggregateOnly && shown.length > 0 ? (
        <div className="trade-last-upload-codes" data-testid="trade-last-upload-codes">
          {shown.join('、')}
          {extra > 0 ? ` 等 ${labels.length} 檔` : ''}
        </div>
      ) : null}
    </div>
  )
}
