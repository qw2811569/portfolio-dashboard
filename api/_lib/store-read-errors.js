import { DataError } from '../../src/lib/errorTypes.js'

// Shared read-side failure typing (#1080 / #1107). Per #1107 Round 2's null
// contract, a store whose write grammar rejects JSON `null` treats a present
// null body as unusable content, not a missing object, just like invalid JSON.
// A keyspace whose write grammar accepts null keeps it as a legal value.
// For stores that reject null, both content failures surface as a typed error so
// consumers can tell "source unavailable" (transport) from "source answered
// with garbage" (content) instead of reading a bare SyntaxError or a clean miss.
// Typed subclasses (docs/decisions/2026-05-03-error-handling.md Pattern A): ES2022
// `cause` chain plus `context` metadata; `backend` is the field #1080 names
// (no alias — Codex R12: a second field for the same fact is a fork waiting
// for a consumer to pick the wrong one). StoredNullPayloadError stays internal:
// consumers branch on the outer REMOTE_CORRUPT / LOCAL_CORRUPT code and read
// the cause's `code` when they need the reason.
class StoredNullPayloadError extends DataError {
  constructor(key, loggerPrefix = 'singleton-store') {
    // Pattern A (docs/decisions/2026-05-03-error-handling.md): a typed DataError
    // subclass; this one is the semantic root cause, so it carries no `cause`.
    super(`[${loggerPrefix}] stored body is JSON null for ${key}`)
    this.name = 'StoredNullPayloadError'
    this.code = 'STORED_NULL_PAYLOAD'
    this.key = key
    this.context = { key }
  }
}

export class RemoteCorruptError extends DataError {
  constructor(storeName, key, cause, loggerPrefix = 'singleton-store') {
    // Pattern A: typed DataError subclass (`kind: 'data'`) chaining the parse failure as `cause`.
    super(
      `[${loggerPrefix}] remote body is corrupt for ${key} (${storeName}): ${cause?.message || cause}`,
      { cause }
    )
    this.name = 'RemoteCorruptError'
    this.code = 'REMOTE_CORRUPT'
    this.backend = storeName
    this.key = key
    this.context = { backend: storeName, key }
  }
}

export function createStoredNullPayloadError(key, loggerPrefix) {
  return new StoredNullPayloadError(key, loggerPrefix)
}

export function createRemoteCorruptError(storeName, key, cause, loggerPrefix) {
  return new RemoteCorruptError(storeName, key, cause, loggerPrefix)
}

// Content failures are recognized by provenance, never by a string name:
// - a code in the content allowlist below is a parse failure;
// - a machine-readable transport `code` — a non-empty string or a finite number
//   (ECONNRESET, ETIMEDOUT, UND_ERR_SOCKET, DOMException 23, …) — keeps the
//   error's identity. The transport namespace is open, so it is never
//   enumerated (Codex R6/R8 on #1108: an error merely NAMED 'SyntaxError', or a
//   real SyntaxError tagged with a transport code, is transport). A `code` of
//   any other type (object, symbol, boolean, '') carries no provenance and does
//   not override the constructor check (Codex R10);
// - otherwise a native SyntaxError, including one raised in another realm
//   (vm / worker), where `instanceof` fails but the constructor name holds.
const REMOTE_PARSE_FAILURE_CODES = new Set(['STORED_NULL_PAYLOAD'])

function hasTransportCode(code) {
  if (typeof code === 'string') return code !== ''
  if (typeof code === 'number') return Number.isFinite(code)
  return false
}

export function isRemoteParseFailure(error) {
  const code = error?.code
  if (REMOTE_PARSE_FAILURE_CODES.has(code)) return true
  if (hasTransportCode(code)) return false
  return error instanceof SyntaxError || error?.constructor?.name === 'SyntaxError'
}
