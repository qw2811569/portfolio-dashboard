export const THROTTLE_TERMS = Object.freeze([
  '查詢過於頻繁',
  '交易過於頻繁',
  '請稍後',
  '請稍候',
  '系統忙碌',
  '伺服器忙碌',
  '資料庫忙碌',
  'too many requests',
  'rate limit',
  'throttle',
])

export function detectMopsHtmlThrottle(htmlBody) {
  if (!htmlBody) return false
  const lower = String(htmlBody).toLowerCase()
  return THROTTLE_TERMS.some((term) => lower.includes(term.toLowerCase()))
}
