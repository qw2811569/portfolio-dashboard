// @ts-check
/**
 * TPEx bulletins adapter (PR-HPI-2, decision §1 來源 v20): three date grammars, echoed
 * range must equal the request, label-strict detail HTML, raw quantity assertions as
 * decimal strings. Every positive row is a REAL response captured 2026-09-10
 * (tests/fixtures/corporate-actions/tpex/MANIFEST.md).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  buildTpexBulletinUrl,
  extractTpexQuantityAssertions,
  fetchTpexBulletin,
  parseTpexBulletin,
  parseTpexDate,
  parseTpexDetailTable,
  serializeTpexDate,
} from '../../../../api/_lib/adapters/tpex-corporate-actions.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../../fixtures/corporate-actions/tpex')
const readJson = (name) => JSON.parse(readFileSync(path.join(FIX, name), 'utf8'))
const readText = (name) => readFileSync(path.join(FIX, name), 'utf8')

describe('tpex adapter · date grammars and URLs', () => {
  it('serialises the request per bulletin (ROC slash for exDailyQ, Gregorian slash for revivt / pvChgRslt)', () => {
    expect(serializeTpexDate('2024-12-26', 'roc-slash')).toBe('113/12/26')
    expect(serializeTpexDate('2024-01-01', 'gregorian-slash')).toBe('2024/01/01')
    expect(buildTpexBulletinUrl('exDailyQ', { startDate: '2024-12-26', endDate: '2024-12-26' })).toBe('https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=113%2F12%2F26&endDate=113%2F12%2F26')
    expect(buildTpexBulletinUrl('revivt', { startDate: '2024-01-01', endDate: '2024-12-31' })).toBe('https://www.tpex.org.tw/www/zh-tw/bulletin/revivt?startDate=2024%2F01%2F01&endDate=2024%2F12%2F31')
    expect(() => buildTpexBulletinUrl('revivt', { startDate: '2024-12-31', endDate: '2024-01-01' })).toThrow(/invalid window/u)
    expect(() => buildTpexBulletinUrl('decap', { startDate: '2024-01-01', endDate: '2024-01-02' })).toThrow(/unknown bulletin/u)
  })

  it('reads every TPEx date spelling back to ISO and refuses the rest', () => {
    expect(parseTpexDate('113/12/26')).toBe('2024-12-26')
    expect(parseTpexDate('1130205')).toBe('2024-02-05')
    expect(parseTpexDate('115/08/14')).toBe('2026-08-14')
    expect(parseTpexDate('2024/09/09')).toBe('2024-09-09')
    expect(parseTpexDate('2024-09-09')).toBeNull()
    expect(parseTpexDate('115/02/30')).toBeNull()
    expect(parseTpexDate('1150230')).toBeNull()
    expect(parseTpexDate('')).toBeNull()
  })
})

describe('tpex adapter · parse against the requested window', () => {
  it('exDailyQ 2024-12-26: echo matches, 5543 carries 每仟股無償配股 28.20593851 as a decimal STRING', () => {
    const parsed = parseTpexBulletin('exDailyQ', readJson('exdailyq-2024-12-26.json'), { startDate: '2024-12-26', endDate: '2024-12-26' })
    expect(parsed.status).toBe('ok')
    if (parsed.status !== 'ok') return
    expect(parsed.echo).toEqual({ start: '20241226', end: '20241226' })
    const rows = extractTpexQuantityAssertions(parsed, { code: '5543' })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ family: 'stockDividend', market: 'tpex', code: '5543', effectiveDate: '2024-12-26', stockDividendPerThousand: '28.20593851', kind: '除權息' })
  })

  it('exDailyQ 2026-08-14: 5314 (par 0.5 since 2025-03-31) asserts 3157.02936097 per thousand — the source value, no ×100', () => {
    const parsed = parseTpexBulletin('exDailyQ', readJson('exdailyq-2026-08-14.json'), { startDate: '2026-08-14', endDate: '2026-08-14' })
    const rows = extractTpexQuantityAssertions(parsed, { code: '5314' })
    expect(rows[0]).toMatchObject({ code: '5314', effectiveDate: '2026-08-14', stockDividendPerThousand: '3157.02936097' })
    // every row of the day is returned without a code filter; codes are trimmed
    expect(extractTpexQuantityAssertions(parsed).map((row) => row.code)).toHaveLength(3)
  })

  it('revivt 2024: 3064 → 300.00000000 shares per thousand (2024-02-05), 6208 → 800.00000000 (2024-09-30), parsed by LABEL from the detail table', () => {
    const parsed = parseTpexBulletin('revivt', readJson('revivt-2024.json'), { startDate: '2024-01-01', endDate: '2024-12-31' })
    expect(parsed.status).toBe('ok')
    const byCode = Object.fromEntries(extractTpexQuantityAssertions(parsed).map((row) => [row.code, row]))
    expect(byCode['3064']).toMatchObject({ family: 'capitalReduction', effectiveDate: '2024-02-05', newSharesPerThousand: '300.00000000' })
    expect(byCode['6208']).toMatchObject({ family: 'capitalReduction', effectiveDate: '2024-09-30', newSharesPerThousand: '800.00000000' })
    // the detail HTML captured standalone is byte-identical to the JSON cell
    expect(byCode['3064'].detailHtml).toBe(readText('revivt-detail-3064-2024-02-05.html').trim())
  })

  it('pvChgRslt 2020–2026: 6763 → ratio 10.00000000, old par 10.00, new par 1.00 (2024-09-09)', () => {
    const parsed = parseTpexBulletin('pvChgRslt', readJson('pvchgrslt-2020-2026.json'), { startDate: '2020-01-01', endDate: '2026-09-10' })
    expect(parsed.status).toBe('ok')
    const rows = extractTpexQuantityAssertions(parsed, { code: '6763' })
    expect(rows[0]).toMatchObject({ family: 'parValueChange', effectiveDate: '2024-09-09', exchangeRatio: '10.00000000', oldPar: '10.00', newPar: '1.00' })
  })

  it('a response whose echoed range differs from the request is range-mismatch — never trusted as coverage', () => {
    const parsed = parseTpexBulletin('revivt', readJson('revivt-2024.json'), { startDate: '2024-01-01', endDate: '2025-12-31' })
    expect(parsed).toMatchObject({ status: 'range-mismatch', echo: { start: '20240101', end: '20241231' } })
  })

  it.each([
    ['a non-ok stat', (p) => ({ ...p, stat: 'error' }), 'failed'],
    ['a missing date echo', (p) => ({ ...p, date: undefined }), 'malformed'],
    ['two tables', (p) => ({ ...p, tables: [p.tables[0], p.tables[0]] }), 'malformed'],
    ['a renamed required field', (p) => ({ ...p, tables: [{ ...p.tables[0], fields: p.tables[0].fields.map((f) => (f === '每仟股無償配股' ? '每仟股配股' : f)) }] }), 'malformed'],
    ['a duplicate field', (p) => ({ ...p, tables: [{ ...p.tables[0], fields: [...p.tables[0].fields, '代號'] }] }), 'malformed'],
    ['a totalCount that disagrees with the rows', (p) => ({ ...p, tables: [{ ...p.tables[0], totalCount: 99 }] }), 'malformed'],
    ['data that is not an array', (p) => ({ ...p, tables: [{ ...p.tables[0], data: { truncated: true } }] }), 'malformed'],
  ])('%s is %s, not an empty table', (_label, mutate, status) => {
    const parsed = parseTpexBulletin('exDailyQ', mutate(readJson('exdailyq-2024-12-26.json')), { startDate: '2024-12-26', endDate: '2024-12-26' })
    expect(parsed.status).toBe(status)
    expect(extractTpexQuantityAssertions(parsed)).toEqual([])
  })

  it('detail tables are parsed by label; a duplicate label or a positional shuffle cannot swap values', () => {
    const map = parseTpexDetailTable('<table><tr><th>變更後股票面額:</th><td>1.00</td></tr><tr><th>變更股票面額換股率:</th><td>10.00000000</td></tr><tr><th>變更前股票面額:</th><td>10.00</td></tr></table>')
    expect(Object.fromEntries(map)).toEqual({ 變更後股票面額: '1.00', 變更股票面額換股率: '10.00000000', 變更前股票面額: '10.00' })
    expect(() => parseTpexDetailTable('<table><tr><th>a:</th><td>1</td></tr><tr><th>a:</th><td>2</td></tr></table>')).toThrow(/appears twice/u)
    expect(parseTpexDetailTable('<table><tr><th>每壹仟股換發新股票:</th><td>NA</td></tr></table>').get('每壹仟股換發新股票')).toBe('NA')
  })
})

describe('tpex adapter · fetch', () => {
  it('keeps the raw response text (the content-addressed bytes) alongside the parse', async () => {
    const body = readText('exdailyq-2024-12-26.json')
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
    const result = await fetchTpexBulletin('exDailyQ', { startDate: '2024-12-26', endDate: '2024-12-26', fetchImpl })
    expect(result.status).toBe('ok')
    expect(result.rawText).toBe(body)
    expect(fetchImpl.mock.calls[0][0]).toContain('startDate=113%2F12%2F26')
  })

  it('an HTML error page / a non-200 / a thrown fetch is failed, with the bytes kept when there are any', async () => {
    const html = await fetchTpexBulletin('revivt', { startDate: '2024-01-01', endDate: '2024-12-31', fetchImpl: vi.fn(async () => new Response('<html>oops</html>', { status: 200 })) })
    expect(html).toMatchObject({ status: 'failed', why: 'response is not JSON', rawText: '<html>oops</html>' })
    const denied = await fetchTpexBulletin('revivt', { startDate: '2024-01-01', endDate: '2024-12-31', fetchImpl: vi.fn(async () => new Response('{}', { status: 503 })) })
    expect(denied).toMatchObject({ status: 'failed', why: 'HTTP 503' })
    const thrown = await fetchTpexBulletin('revivt', { startDate: '2024-01-01', endDate: '2024-12-31', fetchImpl: vi.fn(async () => Promise.reject(new Error('ECONNRESET'))) })
    expect(thrown).toMatchObject({ status: 'failed', why: 'ECONNRESET', rawText: null })
  })
})

describe('tpex adapter · raw token grammar is not laundered (Codex R13 fix 8)', () => {
  const exDailyQ = (quantity) => ({
    status: 'ok',
    bulletin: 'exDailyQ',
    fields: ['除權息日期', '代號', '名稱', '權/息', '每仟股無償配股'],
    rows: [['113/12/26', '5543', '桓鼎-KY', '權', quantity]],
  })
  it.each([
    ['a plain token', '300.00000000', '300.00000000'],
    ['a token with its unit', '300.00000000 股', '300.00000000'],
    ['a token padded at the ends', '  300.00000000  ', '300.00000000'],
    ['whitespace INSIDE the token is not a digit group', '1 000', null],
    ['an ideographic space inside the token', '1\u3000000', null],
    ['fullwidth digits', '１２３', null],
    ['a unit in the middle', '300 股 000', null],
  ])('%s → %s', (_label, raw, expected) => {
    const [assertion] = extractTpexQuantityAssertions(exDailyQ(raw), { code: '5543' })
    expect(assertion.stockDividendPerThousand).toBe(expected)
  })
})
