// @ts-check
/**
 * The §1 v20 raw quantity token grammar (docs/decisions/2026-09-09-holdings-price-index.md
 * §1.2), in ONE place: `^\+?(0|[1-9][0-9]{0,2}(,[0-9]{3})*|[1-9][0-9]*)(\.[0-9]+)?$`.
 * No whitespace anywhere (outer included), digit groups only as `1,000`, no leading zeros,
 * no bare `.5` / `1.`. A cell that is not exactly a token is `null` — never trimmed,
 * never laundered (Codex R4 on PR-HPI-2b: the helper was exact while the parsers still
 * trimmed).
 */
export const RAW_QUANTITY_TOKEN_RE = /^\+?(0|[1-9][0-9]{0,2}(,[0-9]{3})*|[1-9][0-9]*)(\.[0-9]+)?$/u

/** the value itself when it IS a raw token, else null */
export function exactQuantityToken(value) {
  return typeof value === 'string' && RAW_QUANTITY_TOKEN_RE.test(value) ? value : null
}

/** canonical `^[0-9]+(\.[0-9]+)?$` form of an exact token (sign and digit groups removed); null when not a token */
export function canonicalQuantityToken(value) {
  const token = exactQuantityToken(value)
  return token === null ? null : token.replace(/^\+/u, '').replace(/,/gu, '')
}

/**
 * The NUMERIC identity of an exact token: the canonical form with insignificant fraction zeros
 * removed (`5`, `5.0`, `+5.000`, `1,000.50` → `5`, `5`, `5`, `1000.5`). Two tokens with the same
 * numeric identity are the same quantity — the certificate turns them into the same gcd-reduced
 * rational — so a formatting change between captures is not a quantity change (Codex R12 P2-A).
 * The raw bytes are still what the archive stores and the grammar admits; null when not a token.
 */
export function numericQuantityIdentity(value) {
  const canonical = canonicalQuantityToken(value)
  if (canonical === null) return null
  const [whole, fraction = ''] = canonical.split('.')
  const trimmed = fraction.replace(/0+$/u, '')
  return trimmed ? `${whole}.${trimmed}` : whole
}
