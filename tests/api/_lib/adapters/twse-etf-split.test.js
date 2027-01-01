// @ts-check
/**
 * TWSE ETF split tables (PR-HPI-2, decision §1 來源 v20): TWTCAU is the historical
 * result / coverage table (echoed range, NO ratio); TWTC9U is current-only (exact ratio,
 * no echo, never coverage). Rows are the REAL responses captured 2026-09-10.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  buildTwseEtfSplitUrl,
  extractTwseEtfSplitAssertions,
  familyOf,
  fetchTwseEtfSplitTable,
  parseRocDate,
  parseTwseEtfSplitTable,
} from '../../../../api/_lib/adapters/twse-etf-split.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../../fixtures/corporate-actions/twse')
const readJson = (name) => JSON.parse(readFileSync(path.join(FIX, name), 'utf8'))
const readText = (name) => readFileSync(path.join(FIX, name), 'utf8')

describe('twse etf split · TWTCAU result table (coverage, no ratio)', () => {
  it('2025-02-01..2025-06-30: echo matches; 0050 split 2025-06-18 and 00676R reverse 2025-02-19 carry prices but ratio is NULL — never derived from 188.65 → 47.16', () => {
    const parsed = parseTwseEtfSplitTable('TWTCAU', readJson('twtcau-2025-05-06.json'), { startDate: '2025-02-01', endDate: '2025-06-30' })
    expect(parsed).toMatchObject({ status: 'ok', currentOnly: false, echo: { start: '20250201', end: '20250630' } })
    const rows = extractTwseEtfSplitAssertions(parsed)
    expect(rows.map((row) => `${row.code}/${row.family}/${row.effectiveDate}`)).toEqual(['00676R/reverseSplit/2025-02-19', '00663L/split/2025-06-11', '0050/split/2025-06-18'])
    const etf50 = rows.find((row) => row.code === '0050')
    expect(etf50).toMatchObject({ source: 'TWTCAU', beforeClose: '188.65', referencePrice: '47.16', ratio: null })
    expect(extractTwseEtfSplitAssertions(parsed, { code: '00676R' })[0]).toMatchObject({ family: 'reverseSplit', beforeClose: '2.04', referencePrice: '12.23', ratio: null })
  })

  it('a window the table did not echo is range-mismatch; a result table without a window is failed', () => {
    expect(parseTwseEtfSplitTable('TWTCAU', readJson('twtcau-2025-05-06.json'), { startDate: '2025-05-01', endDate: '2025-06-30' })).toMatchObject({ status: 'range-mismatch' })
    expect(parseTwseEtfSplitTable('TWTCAU', readJson('twtcau-2025-05-06.json'), {})).toMatchObject({ status: 'failed' })
  })

  it('builds the historical URL with compact dates and refuses an inverted window', () => {
    expect(buildTwseEtfSplitUrl('TWTCAU', { startDate: '2025-02-01', endDate: '2025-06-30' })).toBe('https://www.twse.com.tw/rwd/zh/split/TWTCAU?response=json&startDate=20250201&endDate=20250630')
    expect(() => buildTwseEtfSplitUrl('TWTCAU', { startDate: '2025-06-30', endDate: '2025-02-01' })).toThrow(/invalid window/u)
    expect(parseRocDate('114/06/18')).toBe('2025-06-18')
    expect(parseRocDate('115/02/30')).toBeNull()
  })
})

describe('twse etf split · TWTC9U preannouncement (exact ratio, current-only)', () => {
  it('carries the exact ratio 5.00000000 for 00662 (resume 2026-11-17) and is tagged currentOnly with no echo', () => {
    const parsed = parseTwseEtfSplitTable('TWTC9U', readJson('twtc9u-current.json'))
    expect(parsed).toMatchObject({ status: 'ok', currentOnly: true, echo: null })
    const rows = extractTwseEtfSplitAssertions(parsed)
    expect(rows).toEqual([expect.objectContaining({ source: 'TWTC9U', code: '00662', family: 'split', haltDate: '2026-11-11', effectiveDate: '2026-11-17', ratio: '5.00000000' })])
  })

  it('the range trap: the fixture was requested for 2025-05-01..2025-06-30 (0050) and still returned the 2026 row — the URL carries no window and the parse never claims coverage', () => {
    expect(buildTwseEtfSplitUrl('TWTC9U', { startDate: '2025-05-01', endDate: '2025-06-30' })).toBe('https://www.twse.com.tw/rwd/zh/split/TWTC9U?response=json')
    const parsed = parseTwseEtfSplitTable('TWTC9U', readJson('twtc9u-current.json'), { startDate: '2025-05-01', endDate: '2025-06-30' })
    expect(parsed.status).toBe('ok')
    if (parsed.status !== 'ok') return
    expect(parsed.currentOnly).toBe(true)
    expect(parsed.echo).toBeNull()
    expect(extractTwseEtfSplitAssertions(parsed, { code: '0050' })).toEqual([]) // 0050's 2025 ratio is NOT here
  })

  it('maps 分割 / 反分割 to the two SEPARATE families and nothing else', () => {
    expect(familyOf('分割')).toBe('split')
    expect(familyOf('反分割')).toBe('reverseSplit')
    expect(familyOf('分割(反分割)')).toBeNull()
  })

  it.each([
    ['a non-OK stat', (p) => ({ ...p, stat: '查無資料' }), 'failed'],
    ['a renamed ratio field', (p) => ({ ...p, fields: p.fields.map((f) => (f === '分割(反分割)比率' ? '比率' : f)) }), 'malformed'],
    ['a duplicate field', (p) => ({ ...p, fields: [...p.fields, 'ETF代號'] }), 'malformed'],
    ['non-array data', (p) => ({ ...p, data: null }), 'malformed'],
  ])('%s is %s', (_label, mutate, status) => {
    const parsed = parseTwseEtfSplitTable('TWTC9U', mutate(readJson('twtc9u-current.json')))
    expect(parsed.status).toBe(status)
    expect(extractTwseEtfSplitAssertions(parsed)).toEqual([])
  })
})

describe('twse etf split · fetch', () => {
  it('keeps the raw response text and parses TWTCAU against the requested window', async () => {
    const body = readText('twtcau-2025-05-06.json')
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }))
    const result = await fetchTwseEtfSplitTable('TWTCAU', { startDate: '2025-02-01', endDate: '2025-06-30', fetchImpl })
    expect(result).toMatchObject({ status: 'ok', rawText: body })
    expect(fetchImpl.mock.calls[0][0]).toContain('startDate=20250201')
  })

  it('an HTML page under the wrong controller is failed with the bytes kept', async () => {
    const result = await fetchTwseEtfSplitTable('TWTCAU', { startDate: '2025-02-01', endDate: '2025-06-30', fetchImpl: vi.fn(async () => new Response('<html>', { status: 200 })) })
    expect(result).toMatchObject({ status: 'failed', why: 'response is not JSON', rawText: '<html>' })
  })
})

describe('twse etf split · raw ratio token is not laundered (Codex R13 fix 8)', () => {
  const twtc9u = (ratio) => ({
    status: 'ok',
    table: 'TWTC9U',
    fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'],
    rows: [['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', ratio]],
  })
  it.each([
    ['a plain token', '5.00000000', '5.00000000'],
    ['a token padded at the ends is NOT a token (Codex R4 on PR-HPI-2b: the §1 grammar has no whitespace at all)', ' 5.00000000 ', null],
    ['whitespace INSIDE the token', '5 .00000000', null],
    ['a loose comma group', '1,,000', null],
    ['a wrong comma group', '12,34', null],
    ['a legal comma group', '1,000.5', '1,000.5'],
    ['whitespace as a digit group', '1 000', null],
    ['fullwidth digits', '５', null],
  ])('%s → %s', (_label, raw, expected) => {
    const [assertion] = extractTwseEtfSplitAssertions(twtc9u(raw), { code: '00662' })
    expect(assertion.ratio).toBe(expected)
  })
})

describe('twse etf split · a row that is not as wide as fields is malformed (Codex R2 on PR-HPI-2b)', () => {
  const payload = (rows) => ({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: rows })
  it.each([
    ['a short row', [['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17']]],
    ['a long row', [['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', '5.00000000', 'extra']]],
    ['a non-array row', ['115/11/11,00662']],
  ])('%s on the current-only table → malformed, never a misaligned parse', (_label, rows) => {
    expect(parseTwseEtfSplitTable('TWTC9U', payload(rows))).toMatchObject({ status: 'malformed', why: 'a row is not as wide as fields' })
  })
  it('an exact-width row still parses', () => {
    expect(parseTwseEtfSplitTable('TWTC9U', payload([['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', '5.00000000']]))).toMatchObject({ status: 'ok' })
  })
})

describe('twse etf split · a JSON number in the ratio cell is not a token (Codex R12 P1-A)', () => {
  it('TWTC9U numeric ratio → null, never String(5)', () => {
    const parsed = { status: 'ok', table: 'TWTC9U', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], rows: [['115/11/11', '00662', 'x', '分割', '115/11/17', 5]] }
    expect(extractTwseEtfSplitAssertions(parsed, { code: '00662' })[0].ratio).toBeNull()
  })
})
