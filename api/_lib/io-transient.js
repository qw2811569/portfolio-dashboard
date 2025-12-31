// @ts-check
// The HPI decision §3.1 transient set (2026-09-09 §3.1; #15, decision 2026-10-03). A leaf with no imports, so the
// store's storage classifier and the security master's source classifier share one list without the security
// master importing the store (store → record → identity certificates → security master is already a chain; the
// reverse import would be a cycle).

export const TRANSIENT_NETWORK_CODES = Object.freeze([
  'ENOTFOUND',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
])

/**
 * An abort by its own fields: `AbortError` / `ABORT_ERR`.
 * @param {any} error
 */
export function isAbortShape(error) {
  return (
    !!error &&
    typeof error === 'object' &&
    (String(error.name ?? '') === 'AbortError' || String(error.code ?? '') === 'ABORT_ERR')
  )
}

/**
 * A recognisable transient by its OWN fields: one of the four network codes, an abort, or an HTTP 429 / 5xx
 * (`status`, `statusCode`, or an integer `code`). No message text, no `cause`.
 * @param {any} error
 */
export function isTransientIoShape(error) {
  if (!error || typeof error !== 'object') return false
  if (TRANSIENT_NETWORK_CODES.includes(String(error.code ?? ''))) return true
  if (isAbortShape(error)) return true
  const status = Number(
    error.status ?? error.statusCode ?? (Number.isInteger(error.code) ? error.code : NaN)
  )
  return Number.isInteger(status) && (status === 429 || (status >= 500 && status <= 599))
}
