export const TRADE_DISCLAIMER_STORAGE_KEY = 'trade-disclaimer-v1-ack-at'
export const TRADE_DISCLAIMER_REPROMPT_DAYS = 90
export const TRADE_DISCLAIMER_REPROMPT_MS = TRADE_DISCLAIMER_REPROMPT_DAYS * 24 * 60 * 60 * 1000
export const TRADE_DISCLAIMER_DOC_HREF =
  '/docs/release/internal-beta-signoff.md#legal-%E5%8B%BE%E9%81%B8'

export const TRADE_DISCLAIMER_POINTS = Object.freeze([
  '所有 AI 觀察都是基於你提供的成交紀錄做回顧。',
  '內含的買 / 賣建議僅供參考，最終決策請自行判斷。',
  '不保證準確度，過去命中率不代表未來表現。',
  '本聲明每季簽一次（90 天），到期會再請你確認。',
])

export const TRADE_DISCLAIMER_LEGAL_SUMMARY =
  '這套系統是復盤工具，不是投資建議；是否下單仍由你自行判斷並自行承擔。'

function toDateValue(value) {
  if (value instanceof Date) return value
  const parsed = new Date(value || '')
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function getDefaultStorage(storage) {
  if (storage) return storage
  if (typeof globalThis === 'undefined') return null
  return globalThis.localStorage || null
}

export function normalizeTradeDisclaimerAckAt(value) {
  const parsed = toDateValue(value)
  return parsed ? parsed.toISOString() : ''
}

export function readTradeDisclaimerAckAt(storage) {
  try {
    const raw = getDefaultStorage(storage)?.getItem?.(TRADE_DISCLAIMER_STORAGE_KEY)
    return normalizeTradeDisclaimerAckAt(raw)
  } catch {
    return ''
  }
}

export function writeTradeDisclaimerAckAt(storage, now = new Date()) {
  const isoValue = normalizeTradeDisclaimerAckAt(now) || new Date().toISOString()
  try {
    // getDefaultStorage reads globalThis.localStorage, whose getter itself throws a SecurityError in
    // sandboxed / privacy-mode / embedded browsers. Keep it INSIDE the try (as readTradeDisclaimerAckAt
    // already does) so a storage failure degrades to "ack not persisted" instead of throwing and
    // blocking the disclaimer acknowledgement flow (#55).
    getDefaultStorage(storage)?.setItem?.(TRADE_DISCLAIMER_STORAGE_KEY, isoValue)
  } catch {
    /* localStorage can fail in private mode or embedded browsers */
  }
  return isoValue
}

export function shouldPromptTradeDisclaimer(ackAt, { now = new Date() } = {}) {
  const acknowledgedAt = toDateValue(ackAt)
  const nowDate = toDateValue(now) || new Date()
  if (!acknowledgedAt) return true
  return nowDate.getTime() - acknowledgedAt.getTime() >= TRADE_DISCLAIMER_REPROMPT_MS
}
