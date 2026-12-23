// @ts-check

/**
 * @typedef {{
 *   status?: number | null,
 *   code?: string | null,
 *   serverMessage?: string,
 * }} SafeErrorMeta
 */

/**
 * @typedef {{
 *   fallbackMessage?: string,
 *   authMessage?: string,
 *   timeoutMessage?: string,
 *   quotaMessage?: string,
 }} PublicErrorMessages
 */

export const AI_NOT_CONFIGURED_CODE = 'AI_NOT_CONFIGURED'
export const AI_NOT_CONFIGURED_MESSAGE = '目前未設定 AI 金鑰，無法執行手動 AI 分析。'

export const DEFAULT_PUBLIC_ERROR_MESSAGES = Object.freeze({
  fallbackMessage: '這個動作暫時沒有完成，請稍後再試。',
  authMessage: '需要重新登入後才能繼續。',
  timeoutMessage: '處理逾時，請稍後再試。',
  quotaMessage: '服務額度暫時卡住，晚一點再試。',
})

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAiNotConfiguredError(value) {
  if (!value) return false
  if (typeof value === 'object') {
    const rec =
      /** @type {{ code?: unknown, status?: unknown, serverMessage?: unknown, error?: unknown, message?: unknown }} */ (
        value
      )
    if (String(rec.code || '').trim() === AI_NOT_CONFIGURED_CODE) return true
    const text = String(rec.serverMessage || rec.error || rec.message || '').trim()
    return /AI_NOT_CONFIGURED|未設定\s*AI_API_KEY|未設定\s*AI\s*金鑰/i.test(text)
  }
  return /AI_NOT_CONFIGURED|未設定\s*AI_API_KEY|未設定\s*AI\s*金鑰/i.test(String(value))
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
export function readErrorStatus(value) {
  const target = /** @type {{ status?: unknown } | null | undefined} */ (value)
  const status = Number(target?.status)
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function readErrorCode(value = '') {
  return String(value || '').trim()
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function readServerErrorMessage(value = '') {
  if (value && typeof value === 'object') {
    const target =
      /** @type {{ serverMessage?: unknown, detail?: unknown, error?: unknown, message?: unknown }} */ (
        value
      )
    return String(
      target.serverMessage || target.detail || target.error || target.message || ''
    ).trim()
  }
  return String(value || '').trim()
}

/**
 * @param {string} text
 */
export function isTimeoutLikeErrorText(text = '') {
  return /timeout|timed out|abort|逾時/i.test(String(text || ''))
}

/**
 * @param {SafeErrorMeta} [meta]
 */
export function isAuthLikeError({ status = null, code = '', serverMessage = '' } = {}) {
  if (status === 401 || status === 403) return true
  if (/(missing_auth_claim|portfolio_forbidden)/i.test(String(code || ''))) return true
  // SWEEP-21 (#48): word-boundary the 401/403 status codes. The old bare `401|403` matched the digits
  // ANYWHERE in serverMessage, so an unrelated message ("code 1401", "order 40100 failed", "40340")
  // was misclassified as an auth error and the user got the wrong (auth) copy. \b matches "401" only as
  // a standalone token (no boundary between adjacent digits, so "1401"/"40100" no longer match).
  return /unauthorized|forbidden|\b401\b|\b403\b|auth\s*claim|missing or invalid auth claim/i.test(
    String(serverMessage || '')
  )
}

/**
 * @param {SafeErrorMeta} [meta]
 */
export function isQuotaLikeError({ status = null, serverMessage = '' } = {}) {
  if (status === 429) return true
  return /quota|rate limit|resource exhausted|too many requests|額度|超過上限|請求次數/i.test(
    String(serverMessage || '')
  )
}

/**
 * @param {SafeErrorMeta} [meta]
 * @param {PublicErrorMessages} [messages]
 */
export function resolvePublicErrorMessage(
  { status = null, code = '', serverMessage = '' } = {},
  messages = {}
) {
  const copy = { ...DEFAULT_PUBLIC_ERROR_MESSAGES, ...messages }
  if (isAiNotConfiguredError({ status, code, serverMessage })) return AI_NOT_CONFIGURED_MESSAGE
  if (isAuthLikeError({ status, code, serverMessage })) return copy.authMessage
  if (isTimeoutLikeErrorText(serverMessage) || status === 504) return copy.timeoutMessage
  if (isQuotaLikeError({ status, serverMessage })) return copy.quotaMessage
  return copy.fallbackMessage
}

/**
 * @param {unknown} error
 * @param {PublicErrorMessages} [messages]
 * @returns {{ message: string, status: number | null, code: string | null }}
 */
export function normalizePublicError(error, messages = {}) {
  const target = /** @type {{ code?: unknown, publicMessage?: unknown } | null | undefined} */ (
    error
  )
  const trustedPublicMessage = String(target?.publicMessage || '').trim()
  if (trustedPublicMessage) {
    return {
      message: trustedPublicMessage,
      status: readErrorStatus(error),
      code: readErrorCode(target?.code) || null,
    }
  }
  const status = readErrorStatus(error)
  const code = readErrorCode(target?.code)
  const serverMessage = readServerErrorMessage(error)
  return {
    message: resolvePublicErrorMessage({ status, code, serverMessage }, messages),
    status,
    code: code || null,
  }
}

/**
 * @param {unknown} error
 * @param {string | PublicErrorMessages} [messages]
 */
export function publicErrorMessage(error, messages = {}) {
  const options = typeof messages === 'string' ? { fallbackMessage: messages } : messages
  return normalizePublicError(error, options).message
}

/**
 * @param {SafeErrorMeta & PublicErrorMessages} [meta]
 * @returns {Error & SafeErrorMeta}
 */
export function createPublicError(meta = {}) {
  const { status = null, code = '', serverMessage = '', ...messages } = meta
  const publicMessage = resolvePublicErrorMessage({ status, code, serverMessage }, messages)
  return Object.assign(new Error(publicMessage), {
    status,
    code: code || null,
    serverMessage,
  })
}

/**
 * Use only for local, curated Chinese validation copy that is already safe for UI.
 * @param {string} message
 */
export function createTrustedPublicError(message) {
  return Object.assign(new Error(message), {
    publicMessage: String(message || '').trim(),
  })
}
