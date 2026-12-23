// @ts-check
import { API_ENDPOINTS } from './apiEndpoints.js'
import {
  createPublicError,
  createTrustedPublicError,
  isAiNotConfiguredError,
  isTimeoutLikeErrorText,
  normalizePublicError,
  readErrorCode,
  readErrorStatus,
  readServerErrorMessage,
} from './safeErrorMessage.js'

/**
 * @typedef {{
 *   detail?: string,
 *   error?: string,
 *   code?: string,
 *   content?: Array<{ text?: string | null }>,
 * }} AnalyzeJsonPayload
 */

/**
 * @typedef {{
 *   ok?: boolean,
 *   status?: number,
 *   body?: unknown,
 *   headers?: { get?: ((name: string) => string | null | undefined) | undefined } | null,
 *   clone?: (() => { text: () => Promise<string> }) | null,
 *   text?: (() => Promise<string>) | null,
 *   json: () => Promise<AnalyzeJsonPayload>,
 * }} AnalyzeResponseLike
 */

/**
 * @typedef {{
 *   requestBody: unknown,
 *   fetchImpl?: (input: string, init?: RequestInit) => Promise<AnalyzeResponseLike>,
 *   streamUrl?: string,
 *   fallbackUrl?: string,
 *   timeoutMs?: number,
 *   consumeStream: (
 *     response: AnalyzeResponseLike,
 *     handlers: {
 *       onMeta: (meta: unknown) => void,
 *       onDelta: (delta: unknown) => void,
 *     }
 *   ) => Promise<string>,
 *   onMeta?: (meta: unknown) => void,
 *   onDelta?: (delta: unknown) => void,
 *   onFallback?: (error: unknown) => void,
 *   localRuntime?: boolean,
 *   signal?: AbortSignal | null,
 * }} RequestAnalyzeWithFallbackOptions
 */

/**
 * @typedef {{
 *   status?: number | null,
 *   code?: string | null,
 *   serverMessage?: string,
 * }} AnalyzeErrorMeta
 */

/**
 * @typedef {Error & AnalyzeErrorMeta} AnalyzeHttpError
 */

export const ANALYZE_REQUEST_TIMEOUT_MS = 120_000

const ANALYZE_PUBLIC_ERROR_MESSAGES = Object.freeze({
  fallbackMessage: 'AI 分析暫時沒有完成，請稍後再試。',
  authMessage: '需要重新登入後才能開始 AI 分析。',
  timeoutMessage: 'AI 分析逾時，請稍後再試。',
  quotaMessage: '模型額度暫時卡住，晚一點再試。',
})

export const ANALYZE_EMPTY_STREAM_MESSAGE = 'AI 串流分析沒有產出文字內容'
export const ANALYZE_EMPTY_TEXT_MESSAGE = 'AI 有回應，但沒有產出可顯示的文字內容'

function createAbortError(reason = 'Analyze request aborted') {
  if (typeof DOMException === 'function') {
    return new DOMException(reason, 'AbortError')
  }
  const error = new Error(reason)
  error.name = 'AbortError'
  return error
}

/**
 * @param {AbortSignal | null | undefined} signal
 */
function throwIfAborted(signal) {
  if (!signal?.aborted) return
  throw signal.reason || createAbortError()
}

/**
 * @param {number} [timeoutMs]
 * @param {AbortSignal | null} [externalSignal]
 */
export function createAnalyzeTimeoutSignal(
  timeoutMs = ANALYZE_REQUEST_TIMEOUT_MS,
  externalSignal = null
) {
  if (
    !externalSignal &&
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
  ) {
    return { signal: AbortSignal.timeout(timeoutMs), cancel: () => {} }
  }

  const controller = new AbortController()
  const abortFromExternal = () => {
    controller.abort(externalSignal?.reason || createAbortError())
  }
  if (externalSignal?.aborted) {
    abortFromExternal()
  } else {
    externalSignal?.addEventListener?.('abort', abortFromExternal, { once: true })
  }
  const timer = setTimeout(
    () => controller.abort(createAbortError('Analyze request timed out')),
    timeoutMs
  )
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer)
      externalSignal?.removeEventListener?.('abort', abortFromExternal)
    },
  }
}

/**
 * @param {unknown} error
 * @returns {{ message: string, status: number | null, code: string | null }}
 */
export function normalizeAnalyzeError(error) {
  return normalizePublicError(error, ANALYZE_PUBLIC_ERROR_MESSAGES)
}

/**
 * @param {{ response: AnalyzeResponseLike, payload?: AnalyzeJsonPayload | null, text?: string }} args
 * @returns {AnalyzeHttpError}
 */
function createAnalyzeHttpError({ response, payload = null, text = '' }) {
  const status = readErrorStatus(response)
  const code = readErrorCode(payload?.code)
  const serverMessage = readServerErrorMessage(payload) || String(text || '').trim()
  return createPublicError({
    status,
    code,
    serverMessage,
    ...ANALYZE_PUBLIC_ERROR_MESSAGES,
  })
}

/**
 * @param {AnalyzeResponseLike | null | undefined} response
 */
export function isAnalyzeStreamResponse(response) {
  return Boolean(
    response?.ok &&
    response?.body &&
    response?.headers?.get?.('content-type')?.includes('text/event-stream')
  )
}

/**
 * @param {AnalyzeResponseLike | null | undefined} response
 */
async function readResponseText(response) {
  const clone = response?.clone?.()
  if (clone) {
    return clone.text().catch(() => '')
  }
  return response?.text?.().catch(() => '') || ''
}

/**
 * @param {AnalyzeResponseLike} response
 */
export async function buildAnalyzeHttpError(response) {
  const responseTextPromise = readResponseText(response)
  /** @type {AnalyzeJsonPayload | null} */
  let payload = null

  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  const text = payload ? '' : await responseTextPromise
  return createAnalyzeHttpError({ response, payload, text })
}

/**
 * @param {AnalyzeResponseLike} response
 */
export async function parseAnalyzeJsonResponse(response) {
  const responseTextPromise = readResponseText(response)

  try {
    return await response.json()
  } catch {
    const text = await responseTextPromise
    throw new Error(
      isTimeoutLikeErrorText(text)
        ? 'AI 分析逾時，請稍後再試（Vercel function timeout）'
        : `AI 回應格式錯誤：${text.slice(0, 80)}`
    )
  }
}

// localhost / vercel dev 不支援 SSE streaming，直接走非 streaming
function isLocalDev() {
  try {
    const host = globalThis.location?.hostname || ''
    return host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.')
  } catch {
    return false
  }
}

/**
 * @param {RequestAnalyzeWithFallbackOptions} options
 */
export async function requestAnalyzeWithFallback({
  requestBody,
  fetchImpl = globalThis.fetch,
  streamUrl = API_ENDPOINTS.ANALYZE_STREAM,
  fallbackUrl = API_ENDPOINTS.ANALYZE,
  timeoutMs = ANALYZE_REQUEST_TIMEOUT_MS,
  consumeStream,
  onMeta = () => {},
  onDelta = () => {},
  onFallback = () => {},
  localRuntime = isLocalDev(),
  signal = null,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Analyze fetch implementation unavailable')
  }
  if (typeof consumeStream !== 'function') {
    throw new Error('Analyze stream consumer unavailable')
  }

  /**
   * @param {AbortSignal} signal
   * @returns {RequestInit}
   */
  const requestInit = (signal) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
    signal,
  })

  const local = Boolean(localRuntime)
  throwIfAborted(signal)

  // 本地開發跳過 streaming（vercel dev 不支援 SSE）
  if (!local) {
    /** @type {unknown | null} */
    let streamError = null
    const streamAttempt = createAnalyzeTimeoutSignal(timeoutMs, signal)
    try {
      throwIfAborted(signal)
      const response = await fetchImpl(streamUrl, requestInit(streamAttempt.signal))
      if (!response.ok) {
        throw await buildAnalyzeHttpError(response)
      }
      if (!isAnalyzeStreamResponse(response)) {
        throw new Error('AI 串流回應不可用')
      }

      const rawText = await consumeStream(response, { onMeta, onDelta })
      if (!String(rawText || '').trim()) {
        throw createTrustedPublicError(ANALYZE_EMPTY_STREAM_MESSAGE)
      }

      return { rawText, mode: 'stream', streamError: null }
    } catch (error) {
      if (signal?.aborted || isAiNotConfiguredError(error)) {
        throw signal?.reason || error || createAbortError()
      }
      streamError = error
    } finally {
      streamAttempt.cancel()
    }

    onFallback(streamError)
  }

  // 非 streaming 模式（本地開發的主要路徑，production 的 fallback）
  throwIfAborted(signal)
  const fallbackAttempt = createAnalyzeTimeoutSignal(timeoutMs, signal)
  try {
    throwIfAborted(signal)
    const response = await fetchImpl(fallbackUrl, requestInit(fallbackAttempt.signal))
    if (!response.ok) {
      throw await buildAnalyzeHttpError(response)
    }

    const data = await parseAnalyzeJsonResponse(response)
    const rawText = data?.content?.[0]?.text || null
    if (!rawText) {
      throw createTrustedPublicError(ANALYZE_EMPTY_TEXT_MESSAGE)
    }

    return { rawText, mode: local ? 'local' : 'fallback', streamError: null }
  } finally {
    fallbackAttempt.cancel()
  }
}
