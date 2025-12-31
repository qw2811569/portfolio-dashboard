// @ts-check
/**
 * Instrument identity certificates (PR-HPI-2, §1 gate 2 / §2.4 v20) against the REAL
 * FinMind TaiwanStockInfo / WithWarrant and TWSE listed-catalog fixtures captured
 * 2026-09-10, plus the uncertified / unavailable outcomes.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  IDENTITY_SOURCE_UNAVAILABLE,
  IDENTITY_UNCERTIFIED,
  assertInstrumentIdentity,
  certifyHoldingsIdentities,
  certifyInstrumentIdentities,
  holdingsCodeUnion,
} from '../../../api/_lib/instrument-identity-certificates.js'
import { SecurityMasterContractError } from '../../../api/_lib/adapters/security-master.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIX = path.resolve(here, '../../fixtures/corporate-actions')
const readJson = (rel) => JSON.parse(readFileSync(path.join(FIX, rel), 'utf8'))

const stockInfoRows = readJson('finmind/TaiwanStockInfo.json').data
const warrantRows = readJson('finmind/TaiwanStockInfoWithWarrant.json').data
// the TWSE OpenAPI catalog row grammar → the security master's `{ code }` shape
const twseCatalogRows = readJson('twse/t187ap03_L-listed-catalog.json').map((row) => ({
  code: String(row['公司代號'] || '').trim(),
}))
const SOURCES = { stockInfoRows, warrantRows, twseCatalogRows }

describe('instrument identity certificates · real security-master fixtures', () => {
  it('2330 (equity/twse cross-checked), 0050 (etf), 054530 (warrant) and a TPEx equity certify with exact §2.4 rows', () => {
    const tpex = stockInfoRows.find(
      (row) =>
        row.type === 'tpex' && /^[0-9]{4}$/u.test(row.stock_id) && row.industry_category !== 'ETF'
    )
    const result = certifyInstrumentIdentities(['2330', '0050', '054530', tpex.stock_id], SOURCES)
    expect(result.status).toBe('certified')
    if (result.status !== 'certified') return
    const byCode = Object.fromEntries(result.instrumentIdentities.map((row) => [row.code, row]))
    expect(byCode['2330']).toMatchObject({
      market: 'twse',
      instrumentType: 'equity',
      sourceKey: 'finmind:TaiwanStockInfo+twse:t187ap03_L',
    })
    expect(byCode['0050']).toMatchObject({
      market: 'twse',
      instrumentType: 'etf',
      sourceKey: 'finmind:TaiwanStockInfo',
    })
    expect(byCode['054530']).toMatchObject({
      market: 'twse',
      instrumentType: 'warrant',
      sourceKey: 'finmind:TaiwanStockInfoWithWarrant',
    })
    expect(byCode[tpex.stock_id]).toMatchObject({ market: 'tpex', instrumentType: 'equity' })
    for (const row of result.instrumentIdentities)
      expect(() => assertInstrumentIdentity(row)).not.toThrow()
    expect(result.certificateHash).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('one uncertifiable code in the union makes the WHOLE gate uncertified, naming the code and why; the certified rows are still reported', () => {
    const result = certifyInstrumentIdentities(['2330', '9999X9'], SOURCES)
    expect(result.status).toBe('uncertified')
    if (result.status !== 'uncertified') return
    expect(result.reason).toBe(IDENTITY_UNCERTIFIED)
    expect(result.details.codes).toEqual(['9999X9'])
    expect(result.details.why['9999X9']).toMatch(/not in TaiwanStockInfo/u)
    expect(result.instrumentIdentities.map((row) => row.code)).toEqual(['2330'])
  })

  it('the union is H(t−1) ∪ H(t), canonical and sorted, warrants included (they pass the gate before instrumentScope excludes them)', () => {
    expect(
      holdingsCodeUnion(
        [{ code: '2330' }, { code: '0050' }],
        [{ code: '2330' }, { code: '054530' }, { code: ' 00878 ' }]
      )
    ).toEqual(['0050', '00878', '054530', '2330'])
    expect(holdingsCodeUnion(null, undefined)).toEqual([])
  })

  it('the §2.4 row grammar is exact: an extra key, an uppercase market, a foreign type or a bad hash is invalid', () => {
    const good = {
      code: '2330',
      market: 'twse',
      instrumentType: 'equity',
      sourceKey: 'finmind:TaiwanStockInfo',
      sourceRecordHash: 'a'.repeat(64),
    }
    expect(() => assertInstrumentIdentity(good)).not.toThrow()
    expect(() => assertInstrumentIdentity({ ...good, extra: 1 })).toThrow(/keys must be exactly/u)
    expect(() => assertInstrumentIdentity({ ...good, market: 'TWSE' })).toThrow(/market/u)
    expect(() => assertInstrumentIdentity({ ...good, instrumentType: 'fund' })).toThrow(
      /instrumentType/u
    )
    expect(() => assertInstrumentIdentity({ ...good, sourceRecordHash: 'nope' })).toThrow(/sha256/u)
  })

  it('a transient source failure is identity_source_unavailable for the run — never a per-code miss', async () => {
    // the FinMind request signal's own timeout (AbortSignal.timeout → DOMException TimeoutError), not a message
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    const result = await certifyHoldingsIdentities({
      previousRows: [{ code: '2330' }],
      currentRows: [{ code: '0050' }],
      deps: {
        queryFinMindDatasetImpl: vi.fn(async () => Promise.reject(timeout)),
        fetchListedStocksCatalogImpl: vi.fn(async () => twseCatalogRows),
      },
    })
    expect(result).toMatchObject({
      status: 'unavailable',
      reason: IDENTITY_SOURCE_UNAVAILABLE,
      details: { codes: ['0050', '2330'] },
    })
  })

  it('a permanent source failure is thrown through, not turned into unavailable (#15)', async () => {
    // a message that merely SAYS timeout is no structured tag: the runner's bug, not an outage
    const call = certifyHoldingsIdentities({
      previousRows: [{ code: '2330' }],
      currentRows: [{ code: '0050' }],
      deps: {
        queryFinMindDatasetImpl: vi.fn(async () => Promise.reject(new Error('timeout'))),
        fetchListedStocksCatalogImpl: vi.fn(async () => twseCatalogRows),
      },
    })
    await expect(call).rejects.toBeInstanceOf(SecurityMasterContractError)
    await expect(call).rejects.toThrow(/TaiwanStockInfo: Error: timeout/u)
  })

  it('the runner entry loads and certifies end to end with the injected sources', async () => {
    const result = await certifyHoldingsIdentities({
      previousRows: [{ code: '2330' }],
      currentRows: [{ code: '0050' }],
      deps: {
        queryFinMindDatasetImpl: vi.fn(async (dataset) => ({
          data: dataset === 'stockInfo' ? stockInfoRows : warrantRows,
        })),
        fetchListedStocksCatalogImpl: vi.fn(async () => twseCatalogRows),
      },
    })
    expect(result.status).toBe('certified')
    expect(result.codes).toEqual(['0050', '2330'])
  })

  // The unit tests above inject queryFinMindDatasetImpl, which hid that the security master passed
  // FinMind names ('TaiwanStockInfo') where the governor wants registry keys ('stockInfo'): the
  // first scheduled jcv-dev run (2026-09-30 03:31 Taipei) failed every time with
  // `Unsupported FinMind dataset: TaiwanStockInfo`. This goes through the production wiring —
  // realSources → real governor → global fetch — and stubs only the network.
  it('production wiring (realSources → governor → fetch) loads the security master and certifies', async () => {
    const { realSources } = await import('../../../api/_lib/hpi-runner/sources.js')
    const rawCatalog = readJson('twse/t187ap03_L-listed-catalog.json')
    const requested = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        const href = String(url)
        requested.push(href)
        const json = (body) => ({
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        })
        if (href.includes('dataset=TaiwanStockInfoWithWarrant'))
          return json({ status: 200, msg: 'success', data: warrantRows })
        if (href.includes('dataset=TaiwanStockInfo'))
          return json({ status: 200, msg: 'success', data: stockInfoRows })
        if (href.includes('t187ap03_L')) return json(rawCatalog)
        return { ok: false, status: 404, json: async () => ({}), text: async () => 'not stubbed' }
      })
    )
    try {
      const result = await realSources.certifyIdentities(
        { previousRows: [{ code: '2330' }], currentRows: [{ code: '0050' }] },
        { signal: new AbortController().signal }
      )
      expect(result.status).toBe('certified')
      expect(result.codes).toEqual(['0050', '2330'])
      const datasets = requested
        .map((href) => new URL(href).searchParams.get('dataset'))
        .filter(Boolean)
        .sort()
      expect(datasets).toEqual(['TaiwanStockInfo', 'TaiwanStockInfoWithWarrant'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
