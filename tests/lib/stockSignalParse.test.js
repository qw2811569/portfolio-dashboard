// @ts-check
import { describe, expect, it } from 'vitest'
import {
  extractFirstValidStockSignalsJsonBlock,
  normalizeChineseJsonPunctuation,
  parseStockSignalsPayload,
  repairJsonClosers,
  stripMarkdownCodeFence,
} from '../../src/lib/stockSignalParse.js'

describe('lib/stockSignalParse', () => {
  it('strips markdown code fence', () => {
    const text = `\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","signal":"穩 · 按計畫檢查"}]}
\`\`\``

    expect(stripMarkdownCodeFence(text)).toContain('"STOCK_SIGNALS"')
    expect(parseStockSignalsPayload(text).rows[0]).toMatchObject({
      code: '2330',
      signal: '穩 · 按計畫檢查',
    })
  })

  it('normalizes 中文標點', () => {
    const text =
      '以下是分析結果：｛"schemaVersion"：1，"STOCK_SIGNALS"：［｛"code"："2454"，"signal"："逆風 · 留意停損"｝］｝'

    expect(normalizeChineseJsonPunctuation(text)).toContain('"schemaVersion":1')
    expect(parseStockSignalsPayload(text).rows[0]).toMatchObject({
      code: '2454',
      signal: '逆風 · 留意停損',
    })
  })

  // SWEEP-30 (#52): full-width punctuation INSIDE a string value is user-facing prose (reason / verdict
  // / summary) and must survive the repair path — only STRUCTURAL full-width punctuation converts.
  it('preserves full-width punctuation inside values while normalizing structural punctuation', () => {
    // Structural full-width braces/colon (outside strings) must convert; the value's ：（）；，must not.
    const text = '｛"STOCK_SIGNALS"：［｛"code"："2330"，"verdict"："買進：留意（外資）；動能，強"｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.rows[0]).toMatchObject({ code: '2330' })
    expect(result.rows[0].verdict).toBe('買進：留意（外資）；動能，強') // full-width punctuation intact
  })

  it('normalizeChineseJsonPunctuation leaves punctuation inside a quoted value untouched', () => {
    const out = normalizeChineseJsonPunctuation('｛"a"："x，：；（）y"｝')
    expect(out).toBe('{"a":"x，：；（）y"}') // braces/colon converted, in-string full-width kept
  })

  // SWEEP-30 (#51): a comma inside a string value that happens to be followed by } or ] must NOT be
  // stripped as a "trailing comma"; only a genuine structural trailing comma is removed.
  it('removes a real trailing comma but keeps an in-string comma before a bracket', () => {
    const text =
      '{"STOCK_SIGNALS":[{"code":"2454","verdict":"買進, 但留意","reason":"看好，], 明天"},]}'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({
      code: '2454',
      verdict: '買進, 但留意', // in-string comma survives
      reason: '看好，], 明天', // in-string 「，], 」survives verbatim
    })
  })

  // SWEEP-30 R2 (Codex R1): when the LLM writes the WHOLE object with full-width quotes AS delimiters,
  // those are mapped to ASCII so JSON.parse succeeds, but the value between them is still preserved —
  // inString tracks full-width “ ” pairs too, not only ASCII ".
  it('preserves value punctuation even when full-width quotes are the string delimiters', () => {
    const text =
      '｛“STOCK_SIGNALS”：［｛“code”：“2454”，“verdict”：“值內（會被轉）：逗號，分號；引號‘內部’”｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({ code: '2454' })
    expect(result.rows[0].verdict).toBe('值內（會被轉）：逗號，分號；引號‘內部’')
  })

  it('normalize maps full-width delimiters to ASCII while keeping the value intact', () => {
    expect(normalizeChineseJsonPunctuation('｛“a”：“x，：；（）y”｝')).toBe('{"a":"x，：；（）y"}')
  })

  it('keeps full-width quotes that appear as CONTENT inside an ASCII-delimited value', () => {
    // The “ ” here are prose inside an ASCII string, not delimiters → must be preserved.
    expect(normalizeChineseJsonPunctuation('{"a":"他說“你好”，好"}')).toBe('{"a":"他說“你好”，好"}')
  })

  it('handles escaped quotes/backslashes inside a value without miscounting string state', () => {
    const text = '{"STOCK_SIGNALS":[{"code":"2330","verdict":"目標\\"1200\\"，續抱","reason":"斜線\\\\與，號"}]}'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({
      code: '2330',
      verdict: '目標"1200"，續抱',
      reason: '斜線\\與，號',
    })
  })

  // SWEEP-30 R3 (Codex R2): a full-width-delimited value is transcoded into an ASCII "" string, so a
  // literal " or \ inside it must be JSON-encoded — otherwise the mapped quote breaks JSON.parse and the
  // row is lost. The value round-trips back to its original text after parse.
  it('JSON-encodes a literal ASCII quote inside a full-width-delimited value (no lost row)', () => {
    const text = '｛“STOCK_SIGNALS”：［｛“code”：“2330”，“verdict”：“他說"買"了，續抱”｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({ code: '2330', verdict: '他說"買"了，續抱' })
  })

  it('JSON-encodes a literal backslash inside a full-width-delimited value', () => {
    const text = '｛“STOCK_SIGNALS”：［｛“code”：“2330”，“reason”：“路徑C:\\x，好”｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({ code: '2330', reason: '路徑C:\\x，好' })
  })

  // SWEEP-30 R4 (Codex R3): a backslash-escaped full-width closer inside a full-width-delimited value
  // must be treated as a literal ” (string stays open until the real closer), not close early and
  // strand the rest of the value → lost row.
  it('treats a backslash-escaped full-width closer as literal content, not the end of the string', () => {
    const text = '｛“STOCK_SIGNALS”：［｛“code”：“2330”，“verdict”：“他說\\”了，續抱”｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.parseError).toBeNull()
    expect(result.rows[0]).toMatchObject({ code: '2330', verdict: '他說”了，續抱' })
  })

  // SWEEP-30 R5 (Qwen R3): when the LLM uses full-width “ ” as BOTH delimiters AND unescaped prose
  // quotes, a content ” is indistinguishable from the closer (the ASCII analogue "he said "hi"" is
  // equally invalid JSON — no correct parse exists). The affected row must degrade gracefully: dropped
  // via partial-parse, NOT silently mangled, and a clean sibling row in the same batch must survive.
  it('degrades an ambiguous full-width-quote-in-content row gracefully without losing sibling rows', () => {
    const text =
      '｛“STOCK_SIGNALS”：［｛“code”：“2330”，“verdict”：“他說”嗨”，好”｝，｛“code”：“2454”，“verdict”：“穩健”｝］｝'
    const result = parseStockSignalsPayload(text)
    expect(result.partial).toBe(true) // the ambiguous row could not be parsed
    // the clean sibling row still parses, intact — no batch loss, no corruption
    expect(result.rows).toEqual([{ code: '2454', verdict: '穩健' }])
  })

  it('extracts first-valid-JSON-block', () => {
    const text = `以下是分析結果：
不是 JSON
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2308","signal":"順風 · 加碼有理"}]}
補充說明：完成。`

    const block = extractFirstValidStockSignalsJsonBlock(text)
    expect(block).toContain('"STOCK_SIGNALS"')
    expect(parseStockSignalsPayload(text).rows[0]).toMatchObject({
      code: '2308',
      signal: '順風 · 加碼有理',
    })
  })

  it('partial parse preserves usable rows', () => {
    const text = `{"schemaVersion":1,"STOCK_SIGNALS":[
{"code":"2330","signal":"穩 · 按計畫檢查","verdict":"可用"},
{"code":"BAD","signal": }
]}`

    const result = parseStockSignalsPayload(text)
    expect(result.partial).toBe(true)
    expect(result.parseError).toBeTruthy()
    expect(result.rows).toEqual([
      expect.objectContaining({ code: '2330', signal: '穩 · 按計畫檢查' }),
    ])
  })

  it('handles trailing comma', () => {
    const text = `{
  "schemaVersion": 1,
  "STOCK_SIGNALS": [
    {"code":"3017","signal":"熱 · 不建議追價",}
  ],
}`

    const result = parseStockSignalsPayload(text)
    expect(result.repairs).toContain('trailing-comma')
    expect(result.rows[0]).toMatchObject({
      code: '3017',
      signal: '熱 · 不建議追價',
    })
  })

  it('repairs missing object and array closers', () => {
    const text = '{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2891","signal":"穩 · 按計畫檢查"}'

    expect(repairJsonClosers(text).endsWith(']}')).toBe(true)
    expect(parseStockSignalsPayload(text).rows[0]).toMatchObject({
      code: '2891',
      signal: '穩 · 按計畫檢查',
    })
  })
})
