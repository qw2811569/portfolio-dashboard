// @ts-check

const STOCK_SIGNALS_KEY_RE = /"?STOCK_SIGNALS"?\s*:/i
const MAX_ERROR_LENGTH = 160

function normalizeText(value) {
  return String(value || '').trim()
}

function truncateError(value) {
  const text = normalizeText(value)
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text
}

function uniqueStrings(values) {
  const seen = new Set()
  return values
    .map((value) => normalizeText(value))
    .filter(Boolean)
    .filter((value) => {
      if (seen.has(value)) return false
      seen.add(value)
      return true
    })
}

export function stripMarkdownCodeFence(value = '') {
  const text = normalizeText(value)
  const wholeFence = text.match(/^```(?:json)?\s*([\s\S]*?)```$/i)
  return wholeFence?.[1] ? wholeFence[1].trim() : text
}

// Full-width punctuation the LLM sometimes wraps JSON *syntax* in. Mapped back to ASCII so JSON.parse
// succeeds — but ONLY outside string literals (see normalizeChineseJsonPunctuation): inside a value
// (reason/verdict/summary prose) these are the user's content and must survive verbatim.
const FULLWIDTH_JSON_PUNCT = {
  '“': '"',
  '”': '"',
  '‘': "'",
  '’': "'",
  '，': ',',
  '：': ':',
  '；': ';',
  '｛': '{',
  '｝': '}',
  '［': '[',
  '］': ']',
  '（': '(',
  '）': ')',
}

// JSON-encode a single character of RAW string content (used when transcoding a full-width-delimited
// value into an ASCII "" string): a literal " or \ inside that value would otherwise become an
// unescaped delimiter/escape and break JSON.parse (Codex R2).
function encodeJsonStringChar(char) {
  if (char === '"') return '\\"'
  if (char === '\\') return '\\\\'
  const code = char.charCodeAt(0)
  if (code < 0x20) {
    const named = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r' }
    return named[code] || `\\u${code.toString(16).padStart(4, '0')}`
  }
  return char
}

export function normalizeChineseJsonPunctuation(value = '') {
  // BOM strip is content-safe everywhere. Structural full-width punctuation is normalized ONLY outside
  // string literals so full-width punctuation inside reason/verdict/summary values (user- and AI-facing)
  // survives verbatim — the old global replace mangled that prose (#52). Both ASCII " and full-width “ ”
  // act as string delimiters (mapped to ASCII " so JSON.parse succeeds): this covers the shape where the
  // WHOLE object is written full-width. A full-width-delimited value is transcoded into an ASCII "" string,
  // so its raw content is JSON-encoded (a literal " / \ inside it is escaped) — an ASCII-delimited value
  // is already valid JSON syntax and is preserved verbatim, escapes and all.
  const text = String(value || '').replace(/\uFEFF/g, '')
  let out = ''
  let inString = false
  let closer = '' // '"' for an ASCII-opened string, '”' for a full-width-opened one
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    // Full-width-delimited string: content is raw text → JSON-encode it (and DON'T honor \\ as an escape,
    // a lone backslash here is literal content).
    if (inString && closer === '”') {
      // A backslash-escaped full-width closer (\”) is literal ” content, NOT the end of the string —
      // without this it would close early and strand the rest of the value outside JSON (Codex R3).
      if (char === '\\' && text[index + 1] === '”') {
        out += '”'
        index += 1
        continue
      }
      if (char === '”') {
        // Inherent ambiguity: when the LLM uses full-width “ ” as BOTH delimiters AND unescaped prose
        // quotes, a content ” is indistinguishable from the closer (the ASCII analogue `"he said "hi""`
        // is equally invalid JSON). We close here; the affected row then degrades via partial-parse
        // (dropped, sibling rows still parse) rather than being silently mangled — honest, not corrupt.
        inString = false
        closer = ''
        out += '"'
        continue
      }
      out += encodeJsonStringChar(char)
      continue
    }
    if (escaped) {
      out += char
      escaped = false
      continue
    }
    if (char === '\\') {
      out += char
      escaped = true
      continue
    }
    if (inString) {
      // ASCII-delimited string (closer === '"') → preserve JSON content verbatim.
      if (char === '"') {
        inString = false
        closer = ''
        out += '"'
        continue
      }
      out += char
      continue
    }
    if (char === '"') {
      inString = true
      closer = '"'
      out += '"'
      continue
    }
    if (char === '“') {
      inString = true
      closer = '”'
      out += '"'
      continue
    }
    out += Object.prototype.hasOwnProperty.call(FULLWIDTH_JSON_PUNCT, char)
      ? FULLWIDTH_JSON_PUNCT[char]
      : char
  }
  return out
}

function removeTrailingCommas(value = '') {
  // Drop a comma only when it sits OUTSIDE a string literal and the next non-whitespace char is a
  // closing } or ] — a genuine trailing comma. The old string-blind regex also deleted a comma that
  // legitimately appears inside a value followed by } or ] (e.g. "買進, }"), mangling the prose (#51).
  const text = String(value || '')
  let out = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (escaped) {
      out += char
      escaped = false
      continue
    }
    if (char === '\\') {
      out += char
      escaped = true
      continue
    }
    if (char === '"') {
      out += char
      inString = !inString
      continue
    }
    if (!inString && char === ',') {
      let next = index + 1
      while (next < text.length && /\s/.test(text[next])) next += 1
      if (next < text.length && (text[next] === '}' || text[next] === ']')) {
        continue // structural trailing comma → drop it
      }
    }
    out += char
  }
  return out
}

export function repairJsonClosers(value = '') {
  const text = String(value || '').trim()
  if (!text) return text

  const stack = []
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (char === '\\') {
      escaped = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) continue

    if (char === '{' || char === '[') {
      stack.push(char)
      continue
    }

    if (char === '}' || char === ']') {
      const open = stack.pop()
      if (!open) return text
      const matches = (open === '{' && char === '}') || (open === '[' && char === ']')
      if (!matches) return text
    }
  }

  if (inString || stack.length === 0) return text
  return `${text}${stack
    .reverse()
    .map((open) => (open === '{' ? '}' : ']'))
    .join('')}`
}

function scanBalancedJson(value = '') {
  const text = String(value || '')
  const stack = []
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]

    if (escaped) {
      escaped = false
      continue
    }

    if (char === '\\') {
      escaped = true
      continue
    }

    if (char === '"') {
      inString = !inString
      continue
    }

    if (inString) continue

    if (char === '{' || char === '[') {
      stack.push(char)
      continue
    }

    if (char === '}' || char === ']') {
      const open = stack.pop()
      if (!open) return null
      const matches = (open === '{' && char === '}') || (open === '[' && char === ']')
      if (!matches) return null
      if (stack.length === 0) return text.slice(0, index + 1)
    }
  }

  return null
}

function extractFenceBodies(value = '') {
  const text = String(value || '')
  const bodies = []
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match
  while ((match = fenceRegex.exec(text)) !== null) {
    if (match[1]) bodies.push(match[1].trim())
  }
  return bodies
}

function collectJsonCandidates(value = '') {
  const source = String(value || '')
  const variants = uniqueStrings([
    ...extractFenceBodies(source).sort((left, right) => {
      const leftHasKey = STOCK_SIGNALS_KEY_RE.test(left) ? 1 : 0
      const rightHasKey = STOCK_SIGNALS_KEY_RE.test(right) ? 1 : 0
      return rightHasKey - leftHasKey
    }),
    stripMarkdownCodeFence(source),
    source,
    normalizeChineseJsonPunctuation(source),
  ])
  const candidates = []

  variants.forEach((variant) => {
    candidates.push(variant)
    for (let index = 0; index < variant.length; index += 1) {
      const char = variant[index]
      if (char !== '{' && char !== '[') continue
      const tail = variant.slice(index)
      const balanced = scanBalancedJson(tail)
      if (balanced) {
        candidates.push(balanced)
      } else {
        candidates.push(tail)
      }
    }
  })

  return uniqueStrings(candidates).sort((left, right) => right.length - left.length)
}

function buildRepairVariants(candidate = '') {
  const stripped = stripMarkdownCodeFence(candidate)
  const normalized = normalizeChineseJsonPunctuation(stripped)
  const noTrailingComma = removeTrailingCommas(normalized)
  const closed = repairJsonClosers(noTrailingComma)

  return [
    { text: stripped, repairs: [] },
    { text: normalized, repairs: ['normalize-punctuation'] },
    { text: noTrailingComma, repairs: ['normalize-punctuation', 'trailing-comma'] },
    {
      text: closed,
      repairs: ['normalize-punctuation', 'trailing-comma', 'close-json'],
    },
  ]
}

function tryParseJsonCandidate(candidate = '') {
  let lastError = ''
  for (const variant of buildRepairVariants(candidate)) {
    if (!variant.text) continue
    try {
      return {
        ok: true,
        value: JSON.parse(variant.text),
        repairs: variant.repairs,
        candidate: variant.text,
      }
    } catch (error) {
      // Internal retry-loop diagnostic; truncated by `truncateError(lastError)`
      // before being returned in the parse result for upstream diagnostic-only
      // consumption.
      // safe-error-render: retry-loop diagnostic, truncated before return
      lastError = error?.message || String(error)
    }
  }
  return {
    ok: false,
    error: truncateError(lastError || 'invalid-json'),
  }
}

export function readStockSignalRowsFromPayload(payload) {
  if (Array.isArray(payload)) return payload
  if (!payload || typeof payload !== 'object') return []
  if (Array.isArray(payload.STOCK_SIGNALS)) return payload.STOCK_SIGNALS
  if (Array.isArray(payload.stockSignals)) return payload.stockSignals
  if (Array.isArray(payload.rows)) return payload.rows
  return []
}

function hasStockSignalsKey(payload) {
  return Boolean(
    payload && typeof payload === 'object' && !Array.isArray(payload) && 'STOCK_SIGNALS' in payload
  )
}

function looksLikeStockSignalRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  const code = normalizeText(row.code || row.stockCode || row.symbol || row.ticker)
  if (!code) return false
  return Boolean(
    row.signal ||
    row.aiSignal ||
    row.toneSignal ||
    row.signalLabel ||
    row.coverageStatus ||
    row.verdict ||
    row.summary ||
    row.reason ||
    row.missingData
  )
}

export function parsePartialStockSignalRows(value = '') {
  const candidates = collectJsonCandidates(value)
    .filter((candidate) => normalizeText(candidate).startsWith('{'))
    .sort((left, right) => left.length - right.length)
  const rows = []
  const seen = new Set()

  candidates.forEach((candidate) => {
    const parsed = tryParseJsonCandidate(candidate)
    if (!parsed.ok || !looksLikeStockSignalRow(parsed.value)) return
    const code = normalizeText(
      parsed.value.code || parsed.value.stockCode || parsed.value.symbol || parsed.value.ticker
    )
    const fingerprint = `${code}:${JSON.stringify(parsed.value)}`
    if (seen.has(fingerprint)) return
    seen.add(fingerprint)
    rows.push(parsed.value)
  })

  return rows
}

/**
 * Extract a STOCK_SIGNALS JSON payload from AI text with strict, bounded repairs.
 *
 * @param {string} value
 * @param {{ allowBareRows?: boolean, requireStockSignalsKey?: boolean }} [options]
 * @returns {{
 *   payload: any,
 *   rows: Array<any>,
 *   parseError: string | null,
 *   repairs: Array<string>,
 *   attempted: boolean,
 *   partial: boolean,
 *   candidateLength: number,
 * }}
 */
export function parseStockSignalsPayload(value = '', options = {}) {
  const source = String(value || '')
  const allowBareRows = options.allowBareRows !== false
  const requireStockSignalsKey = Boolean(options.requireStockSignalsKey)
  const candidates = collectJsonCandidates(source)
  let firstError = ''

  for (const candidate of candidates) {
    const parsed = tryParseJsonCandidate(candidate)
    if (!parsed.ok) {
      if (!firstError) firstError = parsed.error
      continue
    }
    const rows = readStockSignalRowsFromPayload(parsed.value)
    const keyedPayload = hasStockSignalsKey(parsed.value)
    const bareRows = Array.isArray(parsed.value) && allowBareRows
    if (requireStockSignalsKey && !keyedPayload && !bareRows) continue
    if (!keyedPayload && !bareRows && rows.length === 0) continue
    return {
      payload: parsed.value,
      rows,
      parseError: null,
      repairs: parsed.repairs,
      attempted: true,
      partial: false,
      candidateLength: parsed.candidate.length,
    }
  }

  const partialRows =
    !requireStockSignalsKey || STOCK_SIGNALS_KEY_RE.test(normalizeChineseJsonPunctuation(source))
      ? parsePartialStockSignalRows(source)
      : []
  if (partialRows.length > 0) {
    return {
      payload: { schemaVersion: 1, STOCK_SIGNALS: partialRows },
      rows: partialRows,
      parseError: truncateError(firstError || 'partial-parse-used'),
      repairs: ['partial-rows'],
      attempted: true,
      partial: true,
      candidateLength: source.length,
    }
  }

  return {
    payload: null,
    rows: [],
    parseError: truncateError(
      firstError || (candidates.length > 0 ? 'invalid-json' : 'no-json-candidate')
    ),
    repairs: [],
    attempted: candidates.length > 0,
    partial: false,
    candidateLength: 0,
  }
}

export function extractFirstValidStockSignalsJsonBlock(value = '', options = {}) {
  const candidates = collectJsonCandidates(value)
  for (const candidate of candidates) {
    const parsed = tryParseJsonCandidate(candidate)
    if (!parsed.ok) continue
    const rows = readStockSignalRowsFromPayload(parsed.value)
    if (
      hasStockSignalsKey(parsed.value) ||
      rows.length > 0 ||
      (options.allowBareRows && Array.isArray(parsed.value))
    ) {
      return parsed.candidate
    }
  }
  return null
}
