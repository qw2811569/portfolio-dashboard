// @ts-check
/**
 * JSON Canonicalization Scheme (RFC 8785) for the JSON subset the HPI stores
 * write — strings, finite numbers, booleans, null, arrays, objects — and the
 * content hash the decision names `sourceRecordHash = SHA-256(UTF-8(JCS(payload)))`
 * (docs/decisions/2026-09-09-holdings-price-index.md §2.1 / §2.2 / §3.2).
 * Keys sort by UTF-16 code units, numbers serialise as ES `Number#toString`, and a
 * lone surrogate anywhere terminates with an error (RFC 8785 §3.2.2.2).
 */
import { createHash } from 'node:crypto'

/** RFC 8785 §3.2.2.2: a string with an unpaired surrogate has no UTF-8 form — terminate. */
function assertWellFormed(text, where) {
  if (!text.isWellFormed()) throw new TypeError(`[jcs] lone surrogate in ${where}`)
}

export function jcsStringify(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') {
    assertWellFormed(value, 'string value')
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('[jcs] non-finite number')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(jcsStringify).join(',')}]`
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    for (const k of keys) assertWellFormed(k, 'object key')
    return `{${keys.map((k) => `${JSON.stringify(k)}:${jcsStringify(value[k])}`).join(',')}}`
  }
  throw new TypeError(`[jcs] unsupported JSON value: ${typeof value}`)
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** `SHA-256(UTF-8(JCS(payload)))` as lowercase hex. */
export function hashRecord(payload) {
  return sha256Hex(jcsStringify(payload))
}

/**
 * A real calendar day as `YYYY-MM-DD`: the shape AND a UTC round-trip (`2026-02-30` has the
 * shape and is not a day). Shared by every exact grammar that pins a date.
 * @param {unknown} value
 */
export function isCalendarDate(value) {
  const text = typeof value === 'string' ? value : ''
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) return false
  const parsed = new Date(`${text}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text
}
