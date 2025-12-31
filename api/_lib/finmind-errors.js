// @ts-check
// FinMind error vocabulary (#15, decision 2026-10-03 §2). A leaf — no imports, no env — so a consumer that only
// needs to tell the governor's errors apart (the security master's source classifier, the `/api/finmind` retry
// policy) does not load the governor, whose silent-drop logger pulls in the hybrid store.

export class FinMindApiError extends Error {
  /**
   * `status: null` stays null — the default fills only `undefined` — so a contract failure carries no synthetic 500.
   * @param {string} message
   * @param {{ status?: number | null, code?: string, body?: string }} [options]
   */
  constructor(message, { status = 500, code = 'unknown', body = '' } = {}) {
    super(message)
    this.name = 'FinMindApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

/**
 * Contract failures with NO upstream status (thrown with `status: null`): a success payload whose `data` is present
 * but not an array, and an error payload without a usable status. Permanent: never retried, never a timeout.
 */
export const FINMIND_CONTRACT_ERROR_CODES = Object.freeze([
  'upstream_schema_error',
  'upstream_payload_malformed',
])

/**
 * The governor's quota / lock producers, each with the one status it throws: per-dataset upper limit (HTTP or
 * payload) 402, account-wide HTTP 429, the two cached locks, the burst bucket. Transient.
 */
export const FINMIND_QUOTA_ERRORS = Object.freeze([
  Object.freeze(['rate_limited', 402]),
  Object.freeze(['rate_limited', 429]),
  Object.freeze(['rate_limited_cached', 402]),
  Object.freeze(['rate_limited_cached', 429]),
  Object.freeze(['governor_blocked', 429]),
])

/** @param {unknown} error */
export function isFinMindContractError(error) {
  return error instanceof FinMindApiError && FINMIND_CONTRACT_ERROR_CODES.includes(error.code)
}

/** @param {unknown} error */
export function isFinMindQuotaError(error) {
  return (
    error instanceof FinMindApiError &&
    FINMIND_QUOTA_ERRORS.some(([code, status]) => error.code === code && error.status === status)
  )
}
