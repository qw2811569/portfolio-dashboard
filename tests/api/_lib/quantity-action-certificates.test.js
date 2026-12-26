// @ts-check
/**
 * Quantity-action certificates (PR-HPI-2, decision §1 精度／來源 v20, §2.4 v20, §6 witness
 * matrix). Every positive factor is pinned to a REAL official row captured 2026-09-10;
 * the end-to-end run uses the real fixtures through injected fetchers and a fake GCS
 * behind the REAL manifests store.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'

// External hygiene tooth (Codex R17 M9): the temp-dir isolation above has no witness of its own — a green
// suite says nothing about the repo `data/` — so count the repo local copy before and after and demand
// it unchanged (no rm: an assertion, never a cleanup of a fixed repo path).
const repoLocalCopy = path.join(process.cwd(), 'data', 'corporate-actions')
const countRepoLocalCopy = () => {
  if (!existsSync(repoLocalCopy)) return -1
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, entry) => n + (entry.isDirectory() ? walk(path.join(dir, entry.name)) : 1), 0)
  return walk(repoLocalCopy)
}
let repoLocalCopyBefore = null
beforeAll(() => {
  repoLocalCopyBefore = countRepoLocalCopy()
})
afterAll(() => {
  expect(countRepoLocalCopy(), 'the suite must not write the hybrid store local copy into the repo data/').toBe(repoLocalCopyBefore)
})
import {
  APPLICABILITY,
  CORPORATE_ACTION_UNCERTIFIED,
  assertCorporateActionEvent,
  assertQuantityActionCertificate,
  buildQuantityActionCertificate,
  buildTwseDetailUrl,
  decimalToRational,
  extractFinMindAssertions,
  finmindDiscoveryRange,
  extractTwseAssertions,
  factorFromAssertion,
  finmindRowBundle,
  officialRowBundle,
  parseQuantityToken,
  parseTwseSummary,
  quantityFactorFor,
  reconcileQuantityEvents,
  replayCoverageBytes,
  selectCoverageRows,
} from '../../../api/_lib/quantity-action-certificates.js'
import { publishManifest } from '../../../api/_lib/corporate-action-manifests-store.js'
import { jcsStringify } from '../../../api/_lib/jcs.js'
import {
  __resetCorporateActionManifestsStoreForTest,
  getRawObjectKey,
  readManifestVersion,
  readRawObject,
} from '../../../api/_lib/corporate-action-manifests-store.js'
import { hashRecord, sha256Hex } from '../../../api/_lib/jcs.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../fixtures/corporate-actions')
const readText = (rel) => readFileSync(path.join(FIX, rel), 'utf8')
const readJson = (rel) => JSON.parse(readText(rel))
const rational = (numerator, denominator) => ({ numerator: BigInt(numerator), denominator: BigInt(denominator) })

describe('quantity-action · §1 精度 v20 two-stage gate', () => {
  it.each([
    ['+1,000.5', true, '1000.5'],
    ['28.20593851', true, '28.20593851'],
    ['0', true, '0'],
    ['1+2', false, null],
    ['1,2', false, null],
    ['1,,000', false, null],
    ['12,34', false, null],
    ['+-1', false, null],
    ['-1', false, null],
    ['1e3', false, null],
    ['abc', false, null],
    [' 200', false, null],
  ])('token %j → ok=%s', (raw, ok, canonical) => {
    const parsed = parseQuantityToken(raw)
    expect(parsed.ok).toBe(ok)
    if (ok && parsed.ok) expect(parsed.canonical).toBe(canonical)
  })

  it('a finite decimal is a lossless exact rational, gcd-reduced', () => {
    expect(decimalToRational('28.20593851')).toEqual(rational('2820593851', '100000000'))
    expect(decimalToRational('650.00000000')).toEqual(rational('650', '1'))
  })

  it.each([
    ['1773 stockDividend A=200', { family: 'stockDividend', stockDividendPerThousand: '200' }, '6/5'],
    ['5543 stockDividend decimal', { family: 'stockDividend', stockDividendPerThousand: '28.20593851' }, '102820593851/100000000000'],
    ['5314 stockDividend non-10-par (source value, no ×100)', { family: 'stockDividend', stockDividendPerThousand: '3157.02936097' }, '415702936097/100000000000'],
    ['A=0 is a legal 1/1', { family: 'stockDividend', stockDividendPerThousand: '0' }, '1/1'],
    ['2363 capitalReduction 650/1000', { family: 'capitalReduction', newSharesPerThousand: '650.00000000' }, '13/20'],
    ['3432 capitalReduction decimal', { family: 'capitalReduction', newSharesPerThousand: '540.65419000' }, '54065419/100000000'],
    ['3064 capitalReduction 300/1000', { family: 'capitalReduction', newSharesPerThousand: '300.00000000' }, '3/10'],
    ['6763 parValueChange 10→1', { family: 'parValueChange', oldPar: '10.00', newPar: '1.00', exchangeRatio: '10.00000000' }, '10/1'],
    ['6949 parValueChange 10→0.5', { family: 'parValueChange', oldPar: '10.00', newPar: '0.50', exchangeRatio: '20.00000000' }, '20/1'],
    ['00662 split 5', { family: 'split', ratio: '5.00000000' }, '5/1'],
  ])('%s → %s', (_label, assertion, expected) => {
    const result = factorFromAssertion(assertion)
    expect(result.ok, JSON.stringify(result, (key, value) => (typeof value === 'bigint' ? value.toString() : value))).toBe(true)
    if (!result.ok) return
    expect(`${result.factor.numerator}/${result.factor.denominator}`).toBe(expected)
  })

  it.each([
    ['y=0', { family: 'capitalReduction', newSharesPerThousand: '0' }],
    ['oldPar=0', { family: 'parValueChange', oldPar: '0', newPar: '1.00' }],
    ['newPar=0', { family: 'parValueChange', oldPar: '10.00', newPar: '0' }],
    ['ETF ratio=0', { family: 'split', ratio: '0' }],
    ['a split ratio ≤ 1', { family: 'split', ratio: '0.5' }],
    ['a reverse-split ratio ≥ 1', { family: 'reverseSplit', ratio: '2' }],
    ['exchangeRatio contradicting oldPar/newPar', { family: 'parValueChange', oldPar: '10.00', newPar: '1.00', exchangeRatio: '2.00000000' }],
    ['a token outside the grammar', { family: 'stockDividend', stockDividendPerThousand: '1e3' }],
    ['a missing quantity', { family: 'capitalReduction', newSharesPerThousand: null }],
    ['an unknown family', { family: 'etfSplit', ratio: '2' }],
  ])('%s is invalid (corporate_action_uncertified)', (_label, assertion) => {
    expect(factorFromAssertion(assertion).ok).toBe(false)
  })
})

describe('quantity-action · TWSE summary + detail against the real fixtures', () => {
  const loadDetail = (fixtures) => async (url) => {
    const name = Object.keys(fixtures).find((key) => url.includes(key))
    return name ? { rawText: readText(fixtures[name]), payload: readJson(fixtures[name]) } : null
  }

  it('TWT49U 2025-06 + TWT49UDetail: 1773 除權息 2025-06-13 asserts A=200 per thousand', async () => {
    const parsed = parseTwseSummary('TWT49U', readJson('twse/twt49u-2025-06.json'), { startDate: '2025-06-01', endDate: '2025-06-30' })
    expect(parsed.status).toBe('ok')
    const rows = await extractTwseAssertions('TWT49U', parsed, { code: '1773', loadDetail: loadDetail({ 'STK_NO=1773&T1=20250613': 'twse/twt49u-detail-1773-2025-06-13.json' }) })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ family: 'stockDividend', code: '1773', effectiveDate: '2025-06-13', kind: '權息', stockDividendPerThousand: '200', malformed: null })
    expect(buildTwseDetailUrl('TWT49U', '1773,20250613')).toBe('https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=1773&T1=20250613&response=json')
  })

  it('TWTAUU 2024 + TWTAVUDetail: 2363 (650) and 3432 (540.65419000, decimal) as decimal strings; the price columns are carried, never turned into a factor', async () => {
    const parsed = parseTwseSummary('TWTAUU', readJson('twse/twtauu-2024.json'), { startDate: '2024-01-01', endDate: '2025-12-31' })
    expect(parsed.status).toBe('ok')
    const details = loadDetail({ 'STK_NO=2363': 'twse/twtavu-detail-2363-2024-07-29.json', 'STK_NO=3432': 'twse/twtavu-detail-3432-2024-01-22.json' })
    const r2363 = await extractTwseAssertions('TWTAUU', parsed, { code: '2363', loadDetail: details })
    expect(r2363[0]).toMatchObject({ family: 'capitalReduction', effectiveDate: '2024-07-29', newSharesPerThousand: '650.00000000', beforeClose: '58.60', referencePrice: '84.76' })
    const r3432 = await extractTwseAssertions('TWTAUU', parsed, { code: '3432', loadDetail: details })
    expect(r3432[0]).toMatchObject({ effectiveDate: '2024-01-22', newSharesPerThousand: '540.65419000' })
    expect(buildTwseDetailUrl('TWTAUU', '3432  ,20240110')).toContain('TWTAVUDetail?STK_NO=3432&FILE_DATE=20240110')
  })

  it('TWTB8U 2019–2026: 8070 (2020-08-17) is an EVENT with prices only — no archive ratio → malformed (incomplete), never 190/19 from the prices', async () => {
    const parsed = parseTwseSummary('TWTB8U', readJson('twse/twtb8u-2019-2026.json'), { startDate: '2019-01-01', endDate: '2026-09-10' })
    expect(parsed.status).toBe('ok')
    const rows = await extractTwseAssertions('TWTB8U', parsed, { code: '8070', loadDetail: async () => null, archiveRatioFor: async () => null })
    expect(rows[0]).toMatchObject({ family: 'parValueChange', effectiveDate: '2020-08-17', beforeClose: '190.00', referencePrice: '19.00', oldPar: null, newPar: null })
    expect(rows[0].malformed).toMatch(/no preannouncement archive ratio/u)
    // with an archived preannouncement the ratio is exact and the assertion is whole
    const tuple = { code: '8070', family: 'parValueChange', effectiveDate: '2020-08-17', oldPar: '10.00', newPar: '1.00', exchangeRatio: '10.00000000', objectKey: `corporate-action-preannouncements/twse/TWTB7U/2020-08-06/${'a'.repeat(64)}.json` }
    const archived = await extractTwseAssertions('TWTB8U', parsed, { code: '8070', loadDetail: async () => null, archiveRatioFor: async () => tuple })
    expect(archived[0]).toMatchObject({ oldPar: '10.00', newPar: '1.00', archiveKey: tuple.objectKey, malformed: null })
    // Codex R13 fix 7: an archive answer that does not name THIS (code, family, effectiveDate, capture key) is never adopted
    for (const [label, bad] of [
      ['another code', { ...tuple, code: '2330' }],
      ['another family', { ...tuple, family: 'capitalReduction' }],
      ['another date', { ...tuple, effectiveDate: '2020-08-18' }],
      ['a non-content-addressed key', { ...tuple, objectKey: 'corporate-action-preannouncements/twse/TWTB7U/2020-08-06/abc.json' }],
      ['a snapshot index key', { ...tuple, objectKey: 'corporate-action-preannouncements/twse/TWTB7U/2020-08-06/index.json' }],
    ]) {
      const [row] = await extractTwseAssertions('TWTB8U', parsed, { code: '8070', loadDetail: async () => null, archiveRatioFor: async () => bad })
      expect(row, label).toMatchObject({ oldPar: null, newPar: null, exchangeRatio: null, archiveKey: null, malformed: expect.stringMatching(/^preannouncement archive tuple mismatch/u) })
    }
    expect(factorFromAssertion(archived[0])).toMatchObject({ ok: true, factor: rational('10', '1') })
  })

  it('a summary whose echo differs from the request is range-mismatch (no assertions, never coverage)', async () => {
    const parsed = parseTwseSummary('TWT49U', readJson('twse/twt49u-2025-06.json'), { startDate: '2025-05-01', endDate: '2025-06-30' })
    expect(parsed.status).toBe('range-mismatch')
    expect(await extractTwseAssertions('TWT49U', parsed, { code: '1773', loadDetail: async () => null })).toEqual([])
  })

  it('Q-T1/Q-T2: exact 51-byte TWSE no-data reply is ok with echo null; extra key or missing ! stays failed', () => {
    const window = { startDate: '2026-12-22', endDate: '2026-12-23' }
    const exactNoDataRaw = '{"stat":"很抱歉，沒有符合條件的資料!"}'
    expect(Buffer.byteLength(exactNoDataRaw, 'utf8')).toBe(51)
    for (const endpoint of ['TWT49U', 'TWTAUU']) {
      expect(parseTwseSummary(endpoint, JSON.parse(exactNoDataRaw), window)).toEqual({
        endpoint,
        status: 'ok',
        echo: null,
        fields: [],
        rows: [],
      })
    }
    expect(parseTwseSummary('TWTAUU', { stat: '很抱歉，沒有符合條件的資料!', total: 0 }, window).status).toBe('failed')
    expect(parseTwseSummary('TWTAUU', { stat: '很抱歉，沒有符合條件的資料' }, window).status).toBe('failed')
  })
})

describe('quantity-action · TWSE detail token grammar is not laundered (Codex R13 fix 8)', () => {
  const summary = { status: 'ok', fields: ['資料日期', '股票代號', '權/息', '詳細資料'], rows: [['1140613', '1773', '權息', '1773,20250613']] }
  const detailWith = (quantity) => async () => ({ rawText: '{}', payload: { stat: 'OK', fields: ['A. 按普通股股東持股比例每千股無償配股'], data: [[quantity]] } })
  it.each([
    ['a plain token', '200', '200'],
    ['a token with its unit', '200 股', '200'],
    ['a token padded at the ends', '  200  ', '200'],
    ['whitespace INSIDE the token', '1 000', null],
    ['an ideographic space inside the token', '1\u3000000', null],
    ['fullwidth digits', '２００', null],
  ])('%s → %s', async (_label, raw, expected) => {
    const [assertion] = await extractTwseAssertions('TWT49U', summary, { code: '1773', loadDetail: detailWith(raw), archiveRatioFor: null })
    expect(assertion.stockDividendPerThousand).toBe(expected)
  })
})

describe('quantity-action · FinMind assertions are event/date/price only', () => {
  it('TaiwanStockDividend: the event date is StockExDividendTradingDate, never the top-level date (5543: 2025-01-01 vs 2024-12-26)', () => {
    const rows = readJson('finmind/TaiwanStockDividend-5543.json').data
    expect(rows[0].date).toBe('2025-01-01')
    expect(extractFinMindAssertions('TaiwanStockDividend', rows, { code: '5543', periodStart: '2024-12-25', periodEnd: '2024-12-26' })).toEqual([
      expect.objectContaining({ family: 'stockDividend', effectiveDate: '2024-12-26', stockAmountPerShareParDenominated: 0.2820593851 }),
    ])
    expect(extractFinMindAssertions('TaiwanStockDividend', rows, { code: '5543', periodStart: '2024-12-31', periodEnd: '2025-01-01' })).toEqual([])
  })
  it('TaiwanStockDividend: a missing or non-numeric amount field is null, never a fake 0 (diagnostic only)', () => {
    const base = { stock_id: '5543', StockExDividendTradingDate: '2024-12-26', date: '2025-01-01' }
    const window = { code: '5543', periodStart: '2024-12-25', periodEnd: '2024-12-26' }
    const amountOf = (row) => extractFinMindAssertions('TaiwanStockDividend', [row], window)[0].stockAmountPerShareParDenominated
    expect(amountOf({ ...base, StockEarningsDistribution: 2, StockStatutorySurplus: 0 })).toBe(2)
    // Codex R13 fix 6: a cash-only row (both stock components exactly 0) is not a quantity event at all
    expect(extractFinMindAssertions('TaiwanStockDividend', [{ ...base, StockEarningsDistribution: 0, StockStatutorySurplus: 0 }], window)).toEqual([])
    expect(extractFinMindAssertions('TaiwanStockDividend', [{ ...base, StockEarningsDistribution: '0.0', StockStatutorySurplus: '0' }], window)).toEqual([])
    expect(amountOf({ ...base, StockEarningsDistribution: '1.5', StockStatutorySurplus: '0.25' })).toBe(1.75)
    expect(amountOf({ ...base, StockEarningsDistribution: 2 })).toBeNull()
    expect(amountOf({ ...base, StockEarningsDistribution: null, StockStatutorySurplus: 0 })).toBeNull()
    expect(amountOf({ ...base, StockEarningsDistribution: 'n/a', StockStatutorySurplus: 0 })).toBeNull()
    expect(amountOf({ ...base, StockEarningsDistribution: '', StockStatutorySurplus: 0 })).toBeNull()
  })

  it('split / par value / capital reduction rows carry before/after prices and no ratio', () => {
    const split = extractFinMindAssertions('TaiwanStockSplitPrice', readJson('finmind/TaiwanStockSplitPrice-00676R.json').data, { code: '00676R', periodStart: '2025-02-18', periodEnd: '2025-02-19' })
    expect(split[0]).toMatchObject({ family: 'reverseSplit', effectiveDate: '2025-02-19', beforePrice: 2.04, afterPrice: 12.23 })
    const par = extractFinMindAssertions('TaiwanStockParValueChange', readJson('finmind/TaiwanStockParValueChange-2024-2026.json').data, { code: '6763', periodStart: '2024-09-06', periodEnd: '2024-09-09' })
    expect(par[0]).toMatchObject({ family: 'parValueChange', effectiveDate: '2024-09-09', beforePrice: 491, afterPrice: 49.1 })
    const reduction = extractFinMindAssertions('TaiwanStockCapitalReductionReferencePrice', readJson('finmind/TaiwanStockCapitalReductionReferencePrice-2363.json').data, { code: '2363', periodStart: '2024-07-26', periodEnd: '2024-07-29' })
    expect(reduction[0]).toMatchObject({ family: 'capitalReduction', effectiveDate: '2024-07-29', beforePrice: 58.6, afterPrice: 84.76 })
  })
})

describe('quantity-action · reconciliation (events, problems, ordering)', () => {
  const official1773 = { family: 'stockDividend', market: 'twse', code: '1773', effectiveDate: '2025-06-13', kind: '權息', stockDividendPerThousand: '200', row: ['r'], detailUrl: 'u', detailRawText: '{}', malformed: null }
  const finmind1773 = { family: 'stockDividend', code: '1773', effectiveDate: '2025-06-13', stockAmountPerShareParDenominated: 2, row: { x: 1 } }

  it('an official event with a FinMind counterpart on the same effective date is an event with the OFFICIAL exact factor; the FinMind amount is a diagnostic only', () => {
    const { events, problems } = reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13', official: [official1773], finmind: [finmind1773] })
    expect(problems).toEqual([])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ family: 'stockDividend', effectiveDate: '2025-06-13', numerator: '6', denominator: '5', diagnostic: { finmindStockAmountPerShareParDenominated: 2 } })
    expect(events[0].eventId).toMatch(/^twse:1773:stockDividend:2025-06-13:[0-9a-f]{12}$/u)
  })

  it('5314 precision delta: official 3157.02936097 vs FinMind 1.5785146805 (par 0.5) still reconciles — the diagnostic never gates', () => {
    const { events, problems } = reconcileQuantityEvents({
      code: '5314', market: 'tpex', periodStart: '2026-08-13', periodEnd: '2026-08-14',
      official: [{ ...official1773, market: 'tpex', code: '5314', effectiveDate: '2026-08-14', stockDividendPerThousand: '3157.02936097' }],
      finmind: [{ ...finmind1773, code: '5314', effectiveDate: '2026-08-14', stockAmountPerShareParDenominated: 1.5785146805 }],
    })
    expect(problems).toEqual([])
    expect(events[0]).toMatchObject({ numerator: '415702936097', denominator: '100000000000' })
  })

  it.each([
    ['official without FinMind', [official1773], [], /no FinMind counterpart/u],
    ['FinMind without official', [], [finmind1773], /no official counterpart/u],
    ['different effective dates', [official1773], [{ ...finmind1773, effectiveDate: '2025-06-16' }], /no FinMind counterpart/u],
    ['a price mismatch where both sides carry prices', [{ ...official1773, family: 'capitalReduction', newSharesPerThousand: '650', beforeClose: '58.60', referencePrice: '84.76' }], [{ family: 'capitalReduction', code: '1773', effectiveDate: '2025-06-13', beforePrice: 58.6, afterPrice: 84.7, row: {} }], /price differs/u],
    ['a malformed official assertion (detail missing)', [{ ...official1773, malformed: 'detail missing or malformed' }], [finmind1773], /detail missing/u],
    ['an invalid quantity token', [{ ...official1773, stockDividendPerThousand: '1e3' }], [finmind1773], /grammar/u],
  ])('%s is a problem (→ incomplete), not a judgement of who is right', (_label, official, finmind, why) => {
    const { events, problems } = reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13', official, finmind })
    expect(events).toEqual([])
    expect(problems.join('\n')).toMatch(why)
  })

  it('two official events of one family on one day cannot be paired with FinMind one-to-one → problem, no events; one official with two FinMind rows leaves an orphan', () => {
    const second = { ...official1773, detailUrl: 'u2', row: ['r2'] }
    const twoOfficial = reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13', official: [official1773, second], finmind: [finmind1773, { ...finmind1773, row: { x: 2 } }] })
    expect(twoOfficial.events).toEqual([])
    // Codex R17: ONE ambiguity line with both counts; the FinMind rows under that key are not "orphans" (official events exist)
    expect(twoOfficial.problems).toEqual([
      'stockDividend@2025-06-13: 2 official events of one family on one day cannot be paired one-to-one with FinMind (2 FinMind row(s); FinMind rows carry no shared stable discriminator)',
    ])
    // a FinMind row on ANOTHER day is still an orphan
    const withOrphan = reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-16', official: [official1773, second], finmind: [finmind1773, { ...finmind1773, effectiveDate: '2025-06-16', row: { x: 3 } }] })
    expect(withOrphan.problems).toEqual([
      'stockDividend@2025-06-13: 2 official events of one family on one day cannot be paired one-to-one with FinMind (1 FinMind row(s); FinMind rows carry no shared stable discriminator)',
      'stockDividend@2025-06-16: FinMind event has no official counterpart',
    ])
    const twoFinmind = reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13', official: [official1773], finmind: [finmind1773, { ...finmind1773, row: { x: 2 } }] })
    expect(twoFinmind.events).toHaveLength(1)
    expect(twoFinmind.problems).toEqual(['stockDividend@2025-06-13: FinMind event has no official counterpart'])
    // two families on one day are two events, no problem
    const twoFamilies = reconcileQuantityEvents({
      code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13',
      official: [official1773, { ...official1773, family: 'capitalReduction', newSharesPerThousand: '650', beforeClose: null, referencePrice: null }],
      finmind: [finmind1773, { family: 'capitalReduction', code: '1773', effectiveDate: '2025-06-13', beforePrice: null, afterPrice: null, row: { y: 1 } }],
    })
    expect(twoFamilies.problems).toEqual([])
    expect(twoFamilies.events.map((event) => event.family)).toEqual(['capitalReduction', 'stockDividend'])
  })

  it('a cash-only 除息 row (A=0) is not an event; events outside (periodStart, periodEnd] are ignored', () => {
    const cash = { ...official1773, kind: '息', stockDividendPerThousand: '0' }
    expect(reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-12', periodEnd: '2025-06-13', official: [cash], finmind: [] })).toEqual({ events: [], problems: [] })
    expect(reconcileQuantityEvents({ code: '1773', market: 'twse', periodStart: '2025-06-13', periodEnd: '2025-06-16', official: [official1773], finmind: [finmind1773] }).events).toEqual([])
  })

  it('a_{i,t} multiplies the events of (prevDate, observationDate] in (effectiveDate, family, eventId) order and is 1/1 with none', () => {
    const actions = [
      { eventId: 'twse:1:split:2026-06-15:b', code: '1', family: 'split', effectiveDate: '2026-06-15', numerator: '2', denominator: '1' },
      { eventId: 'twse:1:stockDividend:2026-06-15:a', code: '1', family: 'stockDividend', effectiveDate: '2026-06-15', numerator: '6', denominator: '5' },
      { eventId: 'twse:1:capitalReduction:2026-06-16:c', code: '1', family: 'capitalReduction', effectiveDate: '2026-06-16', numerator: '13', denominator: '20' },
    ]
    expect(quantityFactorFor(actions, { code: '1', prevDate: '2026-06-12', observationDate: '2026-06-15' })).toEqual({ numerator: '12', denominator: '5', events: ['twse:1:split:2026-06-15:b', 'twse:1:stockDividend:2026-06-15:a'] })
    expect(quantityFactorFor(actions, { code: '1', prevDate: '2026-06-15', observationDate: '2026-06-16' })).toEqual({ numerator: '13', denominator: '20', events: ['twse:1:capitalReduction:2026-06-16:c'] })
    expect(quantityFactorFor(actions, { code: '2', prevDate: '2026-06-12', observationDate: '2026-06-16' })).toEqual({ numerator: '1', denominator: '1', events: [] })
  })

  it('the applicability matrix names every required (family, endpoint) per class; split and reverseSplit are separate members', () => {
    expect(APPLICABILITY['etf/twse'].official.map((row) => row.family)).toEqual(['split', 'reverseSplit'])
    expect(APPLICABILITY['equity/twse'].official.map((row) => row.endpoint)).toEqual(['TWT49U', 'TWTAUU', 'TWTB8U'])
    expect(APPLICABILITY['equity/tpex'].official.map((row) => row.endpoint)).toEqual(['exDailyQ', 'revivt', 'pvChgRslt'])
  })
})

describe('quantity-action · end to end through the real manifests store', () => {
  function createFakeGcs() {
    const objects = new Map()
    let generation = 1000
    return {
      objects,
      gcsWriteIfGenerationImpl: vi.fn(async (bucket, key, body, expected) => {
        const current = objects.get(key)?.generation ?? 0
        if (Number(expected) !== current) {
          const error = new Error(`412 ${key}`)
          // @ts-ignore
          error.code = 412
          throw error
        }
        generation += 1
        objects.set(key, { body: String(body), generation })
        return { generation }
      }),
      gcsReadWithVersionImpl: vi.fn(async (bucket, key) => {
        const existing = objects.get(key)
        return existing ? { body: Buffer.from(existing.body), generation: existing.generation } : null
      }),
    }
  }
  const storeOptions = (gcs) => ({ storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false }, gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl, gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl })

  /** a fetch that serves the real fixtures by URL and 404s everything else */
  const fixtureFetch = (routes) => vi.fn(async (url) => {
    const hit = Object.entries(routes).find(([needle]) => String(url).includes(needle))
    return hit ? new Response(readText(hit[1]), { status: 200 }) : new Response('not found', { status: 404 })
  })
  /** a FinMind double that HONOURS startDate / endDate on the top-level `date` like the API does */
  const finmind = (byDataset) =>
    vi.fn(async (datasetKey, { startDate, endDate } = {}) => ({
      data: byDataset[datasetKey] ? readJson(byDataset[datasetKey]).data.filter((row) => (!startDate || row.date >= startDate) && (!endDate || row.date <= endDate)) : [],
    }))

  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'quantity-certificates-')) // the hybrid store's local copy, never the repo data/
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR) rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true }) // guard: the hygiene afterAll, not a TypeError here, is what catches a dropped isolation
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  it('TPEx 5543 window (2024-12-25, 2024-12-26]: every coverage present, the event matched → complete; two manifests pinned to v1 keys and hashes; the certificate row is exact', async () => {
    const gcs = createFakeGcs()
    const fetchImpl = fixtureFetch({
      'exDailyQ?startDate=113%2F12%2F25&endDate=113%2F12%2F26': 'tpex/exdailyq-2024-12-26.json',
    })
    // revivt / pvChgRslt for this window: serve the 2024 tables re-echoed for the window
    const revivt = readJson('tpex/revivt-2024.json')
    const pvchg = readJson('tpex/pvchgrslt-2020-2026.json')
    fetchImpl.mockImplementation(async (url) => {
      const text = String(url)
      if (text.includes('exDailyQ')) return new Response(readText('tpex/exdailyq-2024-12-26.json').replace('20241226~20241226', '20241225~20241226'), { status: 200 })
      if (text.includes('revivt')) return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), { status: 200 })
      if (text.includes('pvChgRslt')) return new Response(JSON.stringify({ ...pvchg, date: '20241225~20241226' }), { status: 200 })
      return new Response('not found', { status: 404 })
    })
    const finmindQuery = finmind({ dividend: 'finmind/TaiwanStockDividend-5543.json' })
    const result = await buildQuantityActionCertificate({
      code: '5543', market: 'tpex', instrumentType: 'equity', periodStart: '2024-12-25', periodEnd: '2024-12-26',
      fetchImpl,
      queryFinMindDatasetImpl: finmindQuery,
      storeOptions: storeOptions(gcs),
    })
    expect(result.problems).toEqual([])
    expect(result.status).toBe('complete')
    expect(() => assertQuantityActionCertificate(result.certificate)).not.toThrow()
    expect(result.certificate).toMatchObject({ domain: 'quantity-actions', code: '5543', market: 'tpex', periodStart: '2024-12-25', periodEnd: '2024-12-26', status: 'complete' })
    // canonical sourceKey order (Codex R13 fix 4): finmind sorts before official
    expect(result.certificate.sources.map((source) => source.sourceKey)).toEqual([
      'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/v1.json',
      'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/official/v1.json',
    ])
    expect(result.corporateActions).toHaveLength(1)
    expect(result.corporateActions[0]).toMatchObject({ family: 'stockDividend', effectiveDate: '2024-12-26', numerator: '102820593851', denominator: '100000000000' })
    // Codex R13 fix 1: the 5543 row's top-level date is 2025-01-01, AFTER periodEnd — it only arrives because
    // the request reached past the period; the double honours the range, so a period-bound request loses it
    const dividendCall = finmindQuery.mock.calls.find(([datasetKey]) => datasetKey === 'dividend')
    const discovery = finmindDiscoveryRange('2024-12-25', '2024-12-26')
    expect(dividendCall?.[1]).toMatchObject({ startDate: discovery.start, endDate: discovery.end })
    expect(dividendCall?.[1].endDate >= '2025-01-01').toBe(true)
    await expect(finmindQuery('dividend', { startDate: '2024-12-25', endDate: '2024-12-26' })).resolves.toEqual({ data: [] })
    // Codex R13 fix 3: each event source is the immutable raw object the event was read from —
    // readback bytes hash to sourceRecordHash, and those bytes ARE the JCS of the row bundle
    const [event] = result.corporateActions
    expect(() => assertCorporateActionEvent(event)).not.toThrow()
    expect(event.sources.map((source) => source.sourceKey)).toEqual(event.sources.map((source) => getRawObjectKey(source.sourceRecordHash)))
    expect(event.sources[0].sourceKey < event.sources[1].sourceKey).toBe(true)
    const bundles = []
    for (const source of event.sources) {
      const stored = await readRawObject(source.sourceRecordHash, storeOptions(gcs))
      expect(stored?.sha256).toBe(source.sourceRecordHash)
      expect(sha256Hex(stored?.body ?? '')).toBe(source.sourceRecordHash)
      const bundle = JSON.parse(stored?.body ?? 'null')
      expect(hashRecord(bundle)).toBe(source.sourceRecordHash) // JCS bytes: re-canonicalising is a fixed point
      bundles.push(bundle)
    }
    expect(bundles).toContainEqual({ row: expect.objectContaining({ stock_id: '5543', StockExDividendTradingDate: '2024-12-26' }) }) // the FinMind row
    expect(bundles).toContainEqual({ row: expect.arrayContaining(['5543']), detail: null }) // the exDailyQ summary row (no detail table)
    // and the manifests' orderedRowHashes are exactly those event hashes
    const official = await readManifestVersion(result.certificate.sources[1].sourceKey, { ...storeOptions(gcs), expectedHash: result.certificate.sources[1].sourceRecordHash })
    expect(official?.manifest.coverages.flatMap((coverage) => coverage.orderedRowHashes)).toEqual([event.sources.find((source) => bundles.find((bundle) => hashRecord(bundle) === source.sourceRecordHash && 'detail' in bundle))?.sourceRecordHash])
    expect(official?.manifest.coverages.map((coverage) => `${coverage.family}/${coverage.endpointOrDataset}/${coverage.zeroEventAssertion}`)).toEqual(['capitalReduction/revivt/true', 'parValueChange/pvChgRslt/true', 'stockDividend/exDailyQ/false'])
    const finmindManifest = await readManifestVersion(result.certificate.sources[0].sourceKey, storeOptions(gcs))
    expect(finmindManifest?.manifest.coverages).toHaveLength(3)
    // the manifest records the range actually requested (the discovery window), not the target period
    expect(finmindManifest?.manifest.coverages.map((coverage) => coverage.requestRange)).toEqual(Array(3).fill(finmindDiscoveryRange('2024-12-25', '2024-12-26')))
  })

  it('a missing required coverage (one official endpoint fails) → incomplete, and the certificate pins whatever manifests could be published', async () => {
    const gcs = createFakeGcs()
    const revivt = readJson('tpex/revivt-2024.json')
    const fetchImpl = vi.fn(async (url) => {
      const text = String(url)
      if (text.includes('exDailyQ')) return new Response(readText('tpex/exdailyq-2024-12-26.json').replace('20241226~20241226', '20241225~20241226'), { status: 200 })
      if (text.includes('revivt')) return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), { status: 200 })
      return new Response('<html>503</html>', { status: 503 }) // pvChgRslt down
    })
    const result = await buildQuantityActionCertificate({
      code: '5543', market: 'tpex', instrumentType: 'equity', periodStart: '2024-12-25', periodEnd: '2024-12-26',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ dividend: 'finmind/TaiwanStockDividend-5543.json' }),
      storeOptions: storeOptions(gcs),
    })
    expect(result.status).toBe('incomplete')
    expect(result.reason).toBe(CORPORATE_ACTION_UNCERTIFIED)
    expect(result.problems.join('\n')).toMatch(/parValueChange\/pvChgRslt: failed/u)
    expect(result.corporateActions).toHaveLength(1) // the matched event is still reported; the CERTIFICATE is what fails closed
  })

  it('ETF 0050 window (2025-06-17, 2025-06-18]: TWTCAU carries the event but no archive ratio → incomplete (0050 is a negative witness under v20)', async () => {
    const gcs = createFakeGcs()
    const twtcau = readJson('twse/twtcau-2025-05-06.json')
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('TWTCAU')) return new Response(JSON.stringify({ ...twtcau, startDate: '20250617', endDate: '20250618' }), { status: 200 })
      return new Response('not found', { status: 404 })
    })
    const result = await buildQuantityActionCertificate({
      code: '0050', market: 'twse', instrumentType: 'etf', periodStart: '2025-06-17', periodEnd: '2025-06-18',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ split: 'finmind/TaiwanStockSplitPrice-0050.json' }),
      storeOptions: storeOptions(gcs),
    })
    expect(result.status).toBe('incomplete')
    expect(result.problems.join('\n')).toMatch(/no preannouncement archive ratio/u)
    expect(result.corporateActions).toEqual([])
    // with the archive supplying the announced 4:1 the same window is complete with 4/1
    const archived = await buildQuantityActionCertificate({
      code: '0050', market: 'twse', instrumentType: 'etf', periodStart: '2025-06-17', periodEnd: '2025-06-18',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ split: 'finmind/TaiwanStockSplitPrice-0050.json' }),
      archiveRatioFor: async ({ code: c, family, effectiveDate }) => (family === 'split' ? { code: c, family, effectiveDate, ratio: '4.00000000', objectKey: `corporate-action-preannouncements/twse/TWTC9U/2025-06-10/${'d'.repeat(64)}.json` } : null),
      storeOptions: storeOptions(gcs),
    })
    expect(archived.problems).toEqual([])
    expect(archived.status).toBe('complete')
    expect(archived.corporateActions[0]).toMatchObject({ family: 'split', effectiveDate: '2025-06-18', numerator: '4', denominator: '1' })
    // The archive changes the action and status, but neither source's coverage bytes.
    expect(archived.certificate.sources).toEqual(result.certificate.sources)
    // A real change to just one source must still publish a new immutable version.
    const corrected = await buildQuantityActionCertificate({
      code: '0050', market: 'twse', instrumentType: 'etf', periodStart: '2025-06-17', periodEnd: '2025-06-18',
      fetchImpl,
      queryFinMindDatasetImpl: async () => ({ data: [] }),
      storeOptions: storeOptions(gcs),
    })
    const [oldFinmind, oldOfficial] = result.certificate.sources
    expect(corrected.certificate.sources[0].sourceKey).toMatch(/\/finmind\/v2\.json$/u)
    expect(corrected.certificate.sources[0].sourceRecordHash).not.toBe(oldFinmind.sourceRecordHash)
    expect(corrected.certificate.sources[1]).toEqual(oldOfficial)
    await expect(readManifestVersion(oldFinmind.sourceKey, storeOptions(gcs))).resolves.toMatchObject(oldFinmind)
    // an archive that answers with the ratio of ANOTHER family / date is not this event's evidence → incomplete, no event
    const mismatched = await buildQuantityActionCertificate({
      code: '0050', market: 'twse', instrumentType: 'etf', periodStart: '2025-06-17', periodEnd: '2025-06-18',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ split: 'finmind/TaiwanStockSplitPrice-0050.json' }),
      archiveRatioFor: async ({ code: c, family }) => (family === 'split' ? { code: c, family: 'reverseSplit', effectiveDate: '2025-06-18', ratio: '4.00000000', objectKey: `corporate-action-preannouncements/twse/TWTC9U/2025-06-10/${'d'.repeat(64)}.json` } : null),
      storeOptions: storeOptions(gcs),
    })
    expect(mismatched.status).toBe('incomplete')
    expect(mismatched.problems.join('\n')).toMatch(/preannouncement archive tuple mismatch \(family "reverseSplit" ≠ split\)/u)
    expect(mismatched.corporateActions).toEqual([])
  })

  it('Q-T1/Q-T2: TWSE equity with exact TWTAUU no-data reply is complete (echoedRange null); extra key or missing ! stays incomplete', async () => {
    const startDate = '2026-12-22'
    const endDate = '2026-12-23'
    const twt49uFields = readJson('twse/twt49u-2025-06.json').fields
    const twtb8uFields = readJson('twse/twtb8u-2019-2026.json').fields
    const emptyTwt49u = JSON.stringify({
      stat: 'OK',
      strDate: '20261222',
      endDate: '20261223',
      title: '115年12月22日 至 115年12月23日 除權除息計算結果表',
      fields: twt49uFields,
      data: [],
    })
    const emptyTwtb8u = JSON.stringify({
      stat: 'OK',
      params: { startDate: '20261222', endDate: '20261223' },
      fields: twtb8uFields,
      data: [],
    })
    const runWithTwtauu = async (twtauuBody) => {
      const gcs = createFakeGcs()
      const fetchImpl = vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('TWT49U')) return new Response(emptyTwt49u, { status: 200 })
        if (text.includes('TWTAUU')) return new Response(twtauuBody, { status: 200 })
        if (text.includes('TWTB8U')) return new Response(emptyTwtb8u, { status: 200 })
        return new Response('not found', { status: 404 })
      })
      const result = await buildQuantityActionCertificate({
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: startDate,
        periodEnd: endDate,
        fetchImpl,
        queryFinMindDatasetImpl: async () => ({ data: [] }),
        storeOptions: storeOptions(gcs),
      })
      return { gcs, result }
    }

    const exactNoData = '{"stat":"很抱歉，沒有符合條件的資料!"}'
    const ok = await runWithTwtauu(exactNoData)
    expect(ok.result.problems).toEqual([])
    expect(ok.result.status).toBe('complete')
    const officialRef = ok.result.certificate.sources.find((s) => s.sourceKey.includes('/official/'))
    const official = await readManifestVersion(officialRef.sourceKey, {
      ...storeOptions(ok.gcs),
      expectedHash: officialRef.sourceRecordHash,
    })
    const capRed = official?.manifest.coverages.find((c) => c.family === 'capitalReduction')
    expect(capRed).toMatchObject({
      endpointOrDataset: 'TWTAUU',
      echoedRange: null,
      zeroEventAssertion: true,
    })
    expect(replayCoverageBytes(capRed, exactNoData, [])).toEqual({ ok: true })

    const withExtraField = await runWithTwtauu('{"stat":"很抱歉，沒有符合條件的資料!","total":0}')
    expect(withExtraField.result.status).toBe('incomplete')
    expect(withExtraField.result.problems.join('\n')).toMatch(/capitalReduction\/TWTAUU: failed/u)

    const missingBang = await runWithTwtauu('{"stat":"很抱歉，沒有符合條件的資料"}')
    expect(missingBang.result.status).toBe('incomplete')
    expect(missingBang.result.problems.join('\n')).toMatch(/capitalReduction\/TWTAUU: failed/u)
  })

  it('M2: classifies HTTP 503, timeout, non-JSON, network, FinMind error, and FinMind 429 as structured unavailableSources without changing default status', async () => {
    const startDate = '2026-12-22'
    const endDate = '2026-12-23'
    const twt49uFields = readJson('twse/twt49u-2025-06.json').fields
    const twtb8uFields = readJson('twse/twtb8u-2019-2026.json').fields
    const emptyTwt49u = JSON.stringify({
      stat: 'OK',
      strDate: '20261222',
      endDate: '20261223',
      fields: twt49uFields,
      data: [],
    })
    const emptyTwtauu = '{"stat":"很抱歉，沒有符合條件的資料!"}'
    const emptyTwtb8u = JSON.stringify({
      stat: 'OK',
      params: { startDate: '20261222', endDate: '20261223' },
      fields: twtb8uFields,
      data: [],
    })
    const runCase = async ({ twtauuImpl, finmindImpl, failFastOnUnavailable = false }) => {
      const gcs = createFakeGcs()
      const putRawObject = vi.fn(async () => {})
      const publishManifest = vi.fn(async () => ({
        sourceKey: 'corporate-action-manifests/twse/2330/2026-12-22_2026-12-23/official/v1.json',
        sourceRecordHash: '0'.repeat(64),
        version: 1,
      }))
      const readManifestHead = vi.fn(async () => null)
      const fetchImpl = vi.fn(async (url) => {
        const text = String(url)
        if (text.includes('TWT49U')) return new Response(emptyTwt49u, { status: 200 })
        if (text.includes('TWTAUU')) return twtauuImpl()
        if (text.includes('TWTB8U')) return new Response(emptyTwtb8u, { status: 200 })
        return new Response('not found', { status: 404 })
      })
      const result = await buildQuantityActionCertificate({
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: startDate,
        periodEnd: endDate,
        fetchImpl,
        queryFinMindDatasetImpl: finmindImpl ?? (async () => ({ data: [] })),
        failFastOnUnavailable,
        store: { putRawObject, publishManifest, readManifestHead },
        storeOptions: storeOptions(gcs),
      })
      return { result, putRawObject, publishManifest }
    }

    const cases = [
      [
        'HTTP 503',
        { twtauuImpl: async () => new Response('down', { status: 503 }) },
        { source: 'official', endpointOrDataset: 'TWTAUU', kind: 'http', statusCode: 503 },
      ],
      [
        'timeout',
        { twtauuImpl: async () => Promise.reject(new DOMException('timed out', 'TimeoutError')) },
        { source: 'official', endpointOrDataset: 'TWTAUU', kind: 'timeout', statusCode: null },
      ],
      [
        'non-JSON',
        { twtauuImpl: async () => new Response('<html>maintenance</html>', { status: 200 }) },
        { source: 'official', endpointOrDataset: 'TWTAUU', kind: 'non_json', statusCode: 200 },
      ],
      [
        'network',
        { twtauuImpl: async () => Promise.reject(new Error('ECONNRESET')) },
        { source: 'official', endpointOrDataset: 'TWTAUU', kind: 'network', statusCode: null },
      ],
      [
        'FinMind error',
        {
          twtauuImpl: async () => new Response(emptyTwtauu, { status: 200 }),
          finmindImpl: async () => Promise.reject(new Error('upstream boom')),
        },
        { source: 'finmind', kind: 'finmind_error', statusCode: null },
      ],
      [
        'FinMind 429',
        {
          twtauuImpl: async () => new Response(emptyTwtauu, { status: 200 }),
          finmindImpl: async () =>
            Promise.reject(Object.assign(new Error('rate limited'), { status: 429 })),
        },
        { source: 'finmind', kind: 'finmind_rate_limit', statusCode: 429 },
      ],
    ]

    for (const [label, opts, expected] of cases) {
      const defaultRes = await runCase({ ...opts, failFastOnUnavailable: false })
      expect(defaultRes.result.status, `${label} default status`).toBe('incomplete')
      expect(defaultRes.result.unavailableSources, `${label} default unavailableSources`).toEqual(
        expect.arrayContaining([expect.objectContaining(expected)])
      )

      const failFastRes = await runCase({ ...opts, failFastOnUnavailable: true })
      expect(failFastRes.result.status, `${label} failFast status`).toBe('unavailable')
      expect(failFastRes.result.reason, `${label} failFast reason`).toBe('source_unavailable')
      expect(failFastRes.result.certificate, `${label} failFast certificate`).toBeNull()
      expect(failFastRes.putRawObject, `${label} zero putRawObject`).not.toHaveBeenCalled()
      expect(failFastRes.publishManifest, `${label} zero publishManifest`).not.toHaveBeenCalled()
    }

    // Negative control: valid 200 JSON with content error is NOT unavailable even with failFastOnUnavailable: true.
    for (const [label, body] of [
      [
        'range-mismatch',
        JSON.stringify({ stat: 'OK', strDate: '20261220', endDate: '20261221', fields: twt49uFields, data: [] }),
      ],
      ['unknown stat', JSON.stringify({ stat: 'BUSY', data: [] })],
      ['missing required fields', JSON.stringify({ stat: 'OK', strDate: '20261222', endDate: '20261223', fields: ['股票代號'], data: [] })],
    ]) {
      const gcs = createFakeGcs()
      const res = await buildQuantityActionCertificate({
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        periodStart: startDate,
        periodEnd: endDate,
        fetchImpl: async (url) => {
          const text = String(url)
          if (text.includes('TWT49U')) return new Response(body, { status: 200 })
          if (text.includes('TWTAUU')) return new Response(emptyTwtauu, { status: 200 })
          return new Response(emptyTwtb8u, { status: 200 })
        },
        queryFinMindDatasetImpl: async () => ({ data: [] }),
        failFastOnUnavailable: true,
        storeOptions: storeOptions(gcs),
      })
      expect(res.status, label).toBe('incomplete')
      expect(res.unavailableSources, label).toEqual([])
    }
  })

  it('Codex R15 finding 2: the BUILDER runs the replay over the bytes it holds — a store override that never calls the callback cannot yield an unreplayed `complete`, and a failing builder replay is incomplete', async () => {
    const gcs = createFakeGcs()
    const revivt = readJson('tpex/revivt-2024.json')
    const pvchg = readJson('tpex/pvchgrslt-2020-2026.json')
    const fetchImpl = vi.fn(async (url) => {
      const text = String(url)
      if (text.includes('exDailyQ')) return new Response(readText('tpex/exdailyq-2024-12-26.json').replace('20241226~20241226', '20241225~20241226'), { status: 200 })
      if (text.includes('revivt')) return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), { status: 200 })
      if (text.includes('pvChgRslt')) return new Response(JSON.stringify({ ...pvchg, date: '20241225~20241226' }), { status: 200 })
      return new Response('not found', { status: 404 })
    })
    // a store that publishes valid-looking pins and IGNORES options.replayCoverage
    const ignoringStore = {
      publishManifest: vi.fn(async (manifest) => ({ sourceKey: `corporate-action-manifests/${manifest.market}/${manifest.code}/${manifest.periodStart}_${manifest.periodEnd}/${manifest.source}/v1.json`, sourceRecordHash: hashRecord(manifest), version: 1 })),
    }
    const replays = []
    const spyReplay = (coverage, body, bundles) => {
      const verdict = replayCoverageBytes(coverage, body, bundles)
      replays.push({ key: `${coverage.family}/${coverage.endpointOrDataset}`, ok: verdict.ok, bundles: bundles.length })
      return verdict
    }
    const honest = await buildQuantityActionCertificate({
      code: '5543', market: 'tpex', instrumentType: 'equity', periodStart: '2024-12-25', periodEnd: '2024-12-26',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ dividend: 'finmind/TaiwanStockDividend-5543.json' }),
      store: ignoringStore,
      storeOptions: storeOptions(gcs),
      replayCoverageBytesImpl: spyReplay,
    })
    expect(ignoringStore.publishManifest).toHaveBeenCalledTimes(2)
    expect(ignoringStore.publishManifest.mock.calls.every(([, opts]) => typeof opts.replayCoverage === 'function')).toBe(true) // offered, ignored
    expect(replays).toHaveLength(6) // the builder replayed every coverage itself, over its own bytes
    expect(replays.filter((replay) => replay.ok)).toHaveLength(6)
    expect(replays.find((replay) => replay.key === 'stockDividend/exDailyQ')?.bundles).toBe(1)
    expect(honest.status).toBe('complete')
    // the same run with a builder replay that disagrees → incomplete, whatever the store says
    const refused = await buildQuantityActionCertificate({
      code: '5543', market: 'tpex', instrumentType: 'equity', periodStart: '2024-12-25', periodEnd: '2024-12-26',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ dividend: 'finmind/TaiwanStockDividend-5543.json' }),
      store: ignoringStore,
      storeOptions: storeOptions(gcs),
      replayCoverageBytesImpl: (coverage) => (coverage.family === 'stockDividend' ? { ok: false, why: 'bytes select 1 row, manifest lists 0' } : { ok: true }),
    })
    expect(refused.status).toBe('incomplete')
    expect(refused.problems).toEqual(['stockDividend/exDailyQ: builder replay bytes select 1 row, manifest lists 0', 'stockDividend/TaiwanStockDividend: builder replay bytes select 1 row, manifest lists 0']) // official coverages first, then FinMind
  })

  it('end to end: a manifest whose stockDividend coverage is emptied on the way to the store is refused by the store\'s own replay → the certificate is incomplete and pins only the FinMind manifest', async () => {
    const gcs = createFakeGcs()
    const revivt = readJson('tpex/revivt-2024.json')
    const pvchg = readJson('tpex/pvchgrslt-2020-2026.json')
    const fetchImpl = vi.fn(async (url) => {
      const text = String(url)
      if (text.includes('exDailyQ')) return new Response(readText('tpex/exdailyq-2024-12-26.json').replace('20241226~20241226', '20241225~20241226'), { status: 200 })
      if (text.includes('revivt')) return new Response(JSON.stringify({ ...revivt, date: '20241225~20241226' }), { status: 200 })
      if (text.includes('pvChgRslt')) return new Response(JSON.stringify({ ...pvchg, date: '20241225~20241226' }), { status: 200 })
      return new Response('not found', { status: 404 })
    })
    const tampering = vi.fn(async (manifest, opts) => {
      const coverages = manifest.coverages.map((coverage) => (coverage.family === 'stockDividend' && manifest.source === 'official' ? { ...coverage, rawObjectKeys: [], orderedRowHashes: [], zeroEventAssertion: true } : coverage))
      return publishManifest({ ...manifest, coverages }, opts)
    })
    const result = await buildQuantityActionCertificate({
      code: '5543', market: 'tpex', instrumentType: 'equity', periodStart: '2024-12-25', periodEnd: '2024-12-26',
      fetchImpl,
      queryFinMindDatasetImpl: finmind({ dividend: 'finmind/TaiwanStockDividend-5543.json' }),
      store: { publishManifest: tampering },
      storeOptions: storeOptions(gcs),
    })
    expect(result.status).toBe('incomplete')
    expect(result.problems).toEqual([expect.stringMatching(/^official manifest: .*coverages\[\d\] \(stockDividend\/exDailyQ\): replay .*select 1 row\(s\) for the filter, the manifest lists 0/u)])
    expect(result.certificate.sources.map((source) => source.sourceKey)).toEqual(['corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/v1.json'])
    expect([...gcs.objects.keys()].filter((key) => key.includes('/official/'))).toEqual([])
  })
})

describe('quantity-action · exact row grammars (Codex R13 fix 3 / 4)', () => {
  const raw = (fill) => ({ sourceKey: getRawObjectKey(fill.repeat(64)), sourceRecordHash: fill.repeat(64) })
  const event = () => ({
    eventId: 'tpex:5543:stockDividend:2024-12-26:0123456789ab',
    code: '5543', market: 'tpex', family: 'stockDividend', effectiveDate: '2024-12-26', numerator: '102820593851', denominator: '100000000000',
    sources: [raw('a'), raw('b')],
  })
  it('a well-formed event passes; the bundles it hashes are the assertion row (+ detail bytes)', () => {
    expect(() => assertCorporateActionEvent(event())).not.toThrow()
    expect(officialRowBundle({ row: ['r'], detailRawText: '{"x":1}' })).toEqual({ row: ['r'], detail: '{"x":1}' })
    expect(officialRowBundle({ row: ['r'], detailHtml: '<td>1</td>' })).toEqual({ row: ['r'], detail: '<td>1</td>' })
    expect(officialRowBundle({ row: ['r'] })).toEqual({ row: ['r'], detail: null })
    expect(finmindRowBundle({ row: { a: 1 }, extra: true })).toEqual({ row: { a: 1 } })
  })
  it.each([
    ['an extra key', (e) => ({ ...e, note: 'x' })],
    ['a missing key', (e) => { const { denominator, ...rest } = e; return rest }],
    ['an uppercase market', (e) => ({ ...e, market: 'TPEX', eventId: 'TPEX:5543:stockDividend:2024-12-26:0123456789ab' })],
    ['an eventId that spells another code', (e) => ({ ...e, eventId: 'tpex:5314:stockDividend:2024-12-26:0123456789ab' })],
    ['an eventId that spells another date', (e) => ({ ...e, eventId: 'tpex:5543:stockDividend:2024-12-27:0123456789ab' })],
    ['a short discriminator', (e) => ({ ...e, eventId: 'tpex:5543:stockDividend:2024-12-26:0123' })],
    ['a zero denominator', (e) => ({ ...e, denominator: '0' })],
    ['an unreduced rational (2/4)', (e) => ({ ...e, numerator: '2', denominator: '4' })], // Codex R15 finding 3
    ['an identity factor (1/1) — no quantity change is no event', (e) => ({ ...e, numerator: '1', denominator: '1' })], // Codex R17
    ['an unreduced rational (102820593851/100000000000 × 2)', (e) => ({ ...e, numerator: '205641187702', denominator: '200000000000' })],
    ['an impossible effective date (2026-02-30)', (e) => ({ ...e, effectiveDate: '2026-02-30', eventId: 'tpex:5543:stockDividend:2026-02-30:0123456789ab' })],
    ['a non-integer numerator', (e) => ({ ...e, numerator: '1.5' })],
    ['a source whose key is not the key of its hash', (e) => ({ ...e, sources: [raw('a'), { sourceKey: getRawObjectKey('c'.repeat(64)), sourceRecordHash: 'b'.repeat(64) }] })],
    ['a manifest key as an event source', (e) => ({ ...e, sources: [raw('a'), { sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/official/v1.json', sourceRecordHash: 'b'.repeat(64) }] })],
    ['unsorted sources', (e) => ({ ...e, sources: [raw('b'), raw('a')] })],
    ['duplicate sources', (e) => ({ ...e, sources: [raw('a'), raw('a')] })],
    ['one source', (e) => ({ ...e, sources: [raw('a')] })],
    ['three sources', (e) => ({ ...e, sources: [raw('a'), raw('b'), raw('c')] })],
    ['a source with an extra key', (e) => ({ ...e, sources: [raw('a'), { ...raw('b'), via: 'x' }] })],
  ])('an event with %s is invalid', (_label, mutate) => {
    expect(() => assertCorporateActionEvent(mutate(event()))).toThrow(/\[quantity-action\]/u)
  })

  const cert = () => ({
    domain: 'quantity-actions', code: '5543', market: 'tpex', periodStart: '2024-12-25', periodEnd: '2024-12-26', status: 'complete',
    sources: [
      { sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/v1.json', sourceRecordHash: 'a'.repeat(64) },
      { sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/official/v3.json', sourceRecordHash: 'b'.repeat(64) },
    ],
  })
  it('a well-formed certificate passes; incomplete may pin one or none', () => {
    expect(() => assertQuantityActionCertificate(cert())).not.toThrow()
    expect(() => assertQuantityActionCertificate({ ...cert(), status: 'incomplete', sources: [] })).not.toThrow()
    expect(() => assertQuantityActionCertificate({ ...cert(), status: 'incomplete', sources: cert().sources.slice(1) })).not.toThrow()
  })
  it.each([
    ['sources in official-first order', (c) => ({ ...c, sources: [c.sources[1], c.sources[0]] })],
    ['a source naming another code', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: 'corporate-action-manifests/tpex/5314/2024-12-25_2024-12-26/official/v1.json' }] })],
    ['a source naming another period', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-24_2024-12-26/official/v1.json' }] })],
    ['a source naming another market', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: 'corporate-action-manifests/twse/5543/2024-12-25_2024-12-26/official/v1.json' }] })],
    ['a head key as a source', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/official/head.json' }] })],
    ['a raw key as a source', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: getRawObjectKey('b'.repeat(64)) }] })],
    ['two official manifests', (c) => ({ ...c, sources: [{ ...c.sources[1], sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/official/v1.json' }, c.sources[1]] })],
    ['complete with only the official manifest', (c) => ({ ...c, sources: [c.sources[1]] })],
    ['complete with only the finmind manifest', (c) => ({ ...c, sources: [c.sources[0]] })],
    ['a bad hash', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceRecordHash: 'zz' }] })],
    ['a source with an extra key', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], version: 3 }] })],
    ['an uppercase market', (c) => ({ ...c, market: 'TPEX' })],
    ['a reversed period', (c) => ({ ...c, periodStart: '2024-12-27' })],
    ['an impossible period date (2026-02-30) in the row AND its locators', (c) => ({ ...c, periodStart: '2026-02-28', periodEnd: '2026-02-30', sources: c.sources.map((source) => ({ ...source, sourceKey: source.sourceKey.replace('2024-12-25_2024-12-26', '2026-02-28_2026-02-30') })) })], // Codex R15 finding 3
    ['an impossible date in a locator only', (c) => ({ ...c, sources: [c.sources[0], { ...c.sources[1], sourceKey: 'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-31/official/v3.json' }] })],
    ['a non-code', (c) => ({ ...c, code: 'TAIEX' })],
    ['an unknown status', (c) => ({ ...c, status: 'partial' })],
    ['an extra key', (c) => ({ ...c, reason: null })],
  ])('a certificate with %s is invalid', (_label, mutate) => {
    expect(() => assertQuantityActionCertificate(mutate(cert()))).toThrow(/\[quantity-action\]/u)
  })
})

describe('quantity-action · the replay gate re-derives the manifest rows from the stored coverage bytes (Codex R13 fix 2)', () => {
  const coverageBody = readText('tpex/exdailyq-2024-12-26.json').replace('20241226~20241226', '20241225~20241226')
  const filter = { source: 'official', endpointOrDataset: 'exDailyQ', market: 'tpex', instrumentType: 'equity', code: '5543', family: 'stockDividend', periodStart: '2024-12-25', periodEnd: '2024-12-26', requestRange: { start: '2024-12-25', end: '2024-12-26' } }
  const [row5543] = selectCoverageRows(filter, coverageBody)
  const bundle = jcsStringify({ row: row5543, detail: null })
  const coverageOf = (overrides = {}) => ({ filterRule: JSON.stringify(filter), orderedRowHashes: [sha256Hex(bundle)], ...overrides })

  it('the executable filter selects the code\'s rows of the parsed table, and nothing when the bytes are another table / range', () => {
    expect(row5543).toEqual(expect.arrayContaining(['5543']))
    expect(selectCoverageRows({ ...filter, code: '9999' }, coverageBody)).toEqual([])
    expect(selectCoverageRows({ ...filter, requestRange: { start: '2024-12-26', end: '2024-12-26' } }, coverageBody)).toBeNull() // the echo says 1225~1226
    expect(selectCoverageRows(filter, 'not json')).toBeNull()
    // FinMind: rows by effective date in the period, family-filtered
    const dividendRows = readJson('finmind/TaiwanStockDividend-5543.json').data
    const finmindFilter = { source: 'finmind', endpointOrDataset: 'TaiwanStockDividend', market: 'tpex', instrumentType: 'equity', code: '5543', family: 'stockDividend', periodStart: '2024-12-25', periodEnd: '2024-12-26', requestRange: finmindDiscoveryRange('2024-12-25', '2024-12-26') }
    expect(selectCoverageRows(finmindFilter, JSON.stringify(dividendRows))).toEqual([expect.objectContaining({ StockExDividendTradingDate: '2024-12-26' })])
    expect(selectCoverageRows({ ...finmindFilter, periodStart: '2024-12-26', periodEnd: '2024-12-31' }, JSON.stringify(dividendRows))).toEqual([])
  })

  it.each([
    ['the honest pair', coverageOf(), [bundle], { ok: true }],
    ['bytes that carry the row while the manifest claims none', coverageOf({ orderedRowHashes: [] }), [], { ok: false, why: 'coverage bytes select 1 row(s) for the filter, the manifest lists 0' }],
    ['a listed bundle that is not the row the bytes select', coverageOf({ orderedRowHashes: [sha256Hex(jcsStringify({ row: ['other'], detail: null }))] }), [jcsStringify({ row: ['other'], detail: null })], { ok: false, why: 'raw bundle 0 is not the 1th row the coverage bytes select' }],
    ['a bundle whose bytes do not hash to the listed hash', coverageOf(), [jcsStringify({ row: row5543, detail: 'x' })], { ok: false, why: 'raw bundle 0 bytes do not hash to orderedRowHashes[0]' }],
    ['a prose filterRule', coverageOf({ filterRule: 'code=5543 family=stockDividend' }), [bundle], { ok: false, why: 'filterRule is not an executable JSON filter' }],
    ['missing coverage bytes', coverageOf(), [bundle], { ok: false, why: 'coverage bytes are not stored' }, 'MISSING'],
    ['raw bodies that do not pair', coverageOf(), [], { ok: false, why: 'raw bundles do not pair with orderedRowHashes' }],
  ])('%s', (_label, coverage, rawBodies, verdict, body = coverageBody) => {
    expect(replayCoverageBytes(coverage, body === 'MISSING' ? undefined : body, rawBodies)).toEqual(verdict)
  })

})
