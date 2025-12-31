// @ts-check
/**
 * Security master (PR-HPI-2, decision §2.4 v20): identity per CLASS from sources, never
 * from what a code looks like; the `equity/twse` five-row matrix; `bond` always
 * uncertified; a fetch failure is `identity_source_unavailable` for the batch.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  FINMIND_STOCK_INFO,
  FINMIND_STOCK_INFO_WITH_WARRANT,
  IDENTITY_SOURCE_UNAVAILABLE,
  IDENTITY_UNCERTIFIED,
  TWSE_LISTED_CATALOG,
  buildInstrumentIdentities,
  classOfFinMindCategory,
  classifyTwseEquityMatrix,
  latestClassificationRows,
  isCanonicalInstrumentCode,
  loadSecurityMaster,
  normalizeInstrumentId,
  resolveInstrumentIdentity,
  SecurityMasterContractError,
} from '../../../../api/_lib/adapters/security-master.js'
import { FinMindApiError } from '../../../../api/_lib/finmind-errors.js'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashRecord } from '../../../../api/_lib/jcs.js'

const info = (stock_id, type, industry_category, stock_name = `名${stock_id}`) => ({
  industry_category,
  stock_id,
  stock_name,
  type,
  date: '2026-09-10',
})

const SOURCES = Object.freeze({
  stockInfoRows: [
    info('2330', 'twse', '半導體業', '台積電'),
    info('2330', 'twse', '電子工業', '台積電'),
    info('0050', 'twse', 'ETF', '元大台灣50'),
    info('5314', 'tpex', '半導體業', '世紀'),
    info('TAIEX', 'twse', 'Index', '發行量加權股價指數'),
    info('9999', 'twse', '光電業', '單名'),
    info('9999', 'twse', '電子工業', '單名'),
    info('8888', 'otc', '其他', '怪市場'),
    info('7777', 'twse', 'ETF', '被公司表帶到的ETF'),
    info('TPEx', 'tpex', '大盤', '櫃買指數'),
    info('00835B', 'tpex', '上櫃指數股票型基金(ETF)', '第一金科技債10+'),
    info('00835B', 'tpex', '上櫃ETF', '第一金科技債10+'),
    info('6763', 'tpex', '電子商務業', '綠界科技'),
    info('6763', 'tpex', '數位雲端類', '綠界科技*'),
    info('020001', 'twse', 'ETN', '富邦特選大蘋果N'),
    info('01001T', 'twse', '受益證券', '土銀富邦R1'),
    info('910322', 'twse', '存託憑證', '康師傅-DR'),
  ],
  warrantRows: [
    info('054530', 'twse', '認購', '台積電購01'),
    info('054530', 'twse', '認購', '台積電購01'),
  ],
  twseCatalogRows: [{ code: '2330' }, { code: '6666' }, { code: '5314' }, { code: '7777' }],
})

describe('security master · per-class resolution', () => {
  it('equity/twse: both sources agree → certified with the combined source key and a hash over BOTH row bundles', () => {
    const result = resolveInstrumentIdentity('2330', SOURCES)
    expect(result.status).toBe('certified')
    if (result.status !== 'certified') return
    expect(result.identity).toEqual({
      code: '2330',
      market: 'twse',
      instrumentType: 'equity',
      sourceKey: `${FINMIND_STOCK_INFO}+${TWSE_LISTED_CATALOG}`,
      sourceRecordHash: hashRecord({
        finmind: SOURCES.stockInfoRows.slice(0, 2),
        twse: [{ code: '2330' }],
      }),
    })
    expect(classifyTwseEquityMatrix('2330', SOURCES)).toBe('both-agree')
  })

  it.each([
    ['FinMind-only (not in the TWSE listed catalog)', '9999', 'finmind-only', /FinMind-only/u],
    ['TWSE-only (not in FinMind)', '6666', 'twse-only', /not in TaiwanStockInfo/u],
    [
      'type conflict (FinMind says ETF, the listed-company catalog carries it)',
      '7777',
      'type-conflict',
      /type conflict/u,
    ],
    [
      'market conflict (FinMind tpex, TWSE catalog carries it)',
      '5314',
      'market-conflict',
      /market conflict/u,
    ],
    ['neither source', '1234', 'neither', /not in TaiwanStockInfo/u],
  ])('equity/twse matrix · %s → uncertified', (_label, code, matrixRow, why) => {
    expect(classifyTwseEquityMatrix(code, SOURCES)).toBe(matrixRow)
    const result = resolveInstrumentIdentity(code, SOURCES)
    expect(result.status).toBe('uncertified')
    if (result.status !== 'uncertified') return
    expect(result.reason).toBe(IDENTITY_UNCERTIFIED)
    expect(result.why).toMatch(why)
  })

  it('equity/tpex is single-source (FinMind type=tpex) when the TWSE catalog does not carry it', () => {
    const sources = { ...SOURCES, twseCatalogRows: [{ code: '2330' }] }
    const result = resolveInstrumentIdentity('5314', sources)
    expect(result.status).toBe('certified')
    if (result.status !== 'certified') return
    expect(result.identity).toMatchObject({
      code: '5314',
      market: 'tpex',
      instrumentType: 'equity',
      sourceKey: FINMIND_STOCK_INFO,
    })
  })

  it('etf / index / warrant are single-source classes; bond has no source', () => {
    expect(resolveInstrumentIdentity('0050', SOURCES)).toMatchObject({
      status: 'certified',
      identity: { market: 'twse', instrumentType: 'etf', sourceKey: FINMIND_STOCK_INFO },
    })
    // Codex R13 fix 5: an index carries the source's own token as its id — `Index` (sector) and `大盤` (market) rows both class as index
    expect(resolveInstrumentIdentity('TAIEX', SOURCES)).toMatchObject({
      status: 'certified',
      identity: {
        code: 'TAIEX',
        market: 'twse',
        instrumentType: 'index',
        sourceKey: FINMIND_STOCK_INFO,
      },
    })
    expect(resolveInstrumentIdentity('TPEx', SOURCES)).toMatchObject({
      status: 'certified',
      identity: { code: 'TPEx', market: 'tpex', instrumentType: 'index' },
    })
    expect(resolveInstrumentIdentity('tpex', SOURCES)).toMatchObject({ status: 'uncertified' }) // the token is the id: casing is not normalized away
    // the TPEx ETF taxonomy strings are ETF class, in either spelling, and two ETF spellings are ONE class
    expect(resolveInstrumentIdentity('00835B', SOURCES)).toMatchObject({
      status: 'certified',
      identity: { code: '00835B', market: 'tpex', instrumentType: 'etf' },
    })
    // real classes with no v20 applicability matrix are uncertified BY NAME, never guessed into equity
    expect(resolveInstrumentIdentity('020001', SOURCES)).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/^etn is a real class/u),
    })
    expect(resolveInstrumentIdentity('01001T', SOURCES)).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/^beneficiaryCertificate/u),
    })
    expect(resolveInstrumentIdentity('910322', SOURCES)).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/^depositaryReceipt/u),
    })
    expect(resolveInstrumentIdentity('054530', SOURCES)).toMatchObject({
      status: 'certified',
      identity: {
        market: 'twse',
        instrumentType: 'warrant',
        sourceKey: FINMIND_STOCK_INFO_WITH_WARRANT,
      },
    })
    // a bond code is in no source: uncertified (never inferred from the code shape)
    expect(resolveInstrumentIdentity('B12345', SOURCES)).toMatchObject({
      status: 'uncertified',
      reason: IDENTITY_UNCERTIFIED,
    })
  })

  it('an unsupported FinMind market (otc) and a non-uniform name are uncertified — nothing is guessed from the code', () => {
    expect(resolveInstrumentIdentity('8888', SOURCES)).toMatchObject({ status: 'uncertified' })
    const diverging = {
      ...SOURCES,
      stockInfoRows: [info('7778', 'twse', 'ETF', 'X'), info('7778', 'twse', '電子工業', 'X')],
      twseCatalogRows: [],
    }
    expect(resolveInstrumentIdentity('7778', diverging)).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/classes diverge/u),
    })
    // a historical name change is not an identity conflict (the identity row carries no name): 6763 綠界科技 / 綠界科技* stays one equity
    expect(resolveInstrumentIdentity('6763', SOURCES)).toMatchObject({
      status: 'certified',
      identity: { code: '6763', market: 'tpex', instrumentType: 'equity' },
    })
    const renamed = {
      ...SOURCES,
      stockInfoRows: [info('2330', 'twse', 'A', '台積電'), info('2330', 'twse', 'B', '台積電二')],
    }
    expect(resolveInstrumentIdentity('2330', renamed)).toMatchObject({
      status: 'certified',
      identity: { instrumentType: 'equity' },
    })
    // but an ETF row AND a sector row for the same code are two classes → conflict
    const twoClasses = {
      ...SOURCES,
      stockInfoRows: [info('00700', 'twse', 'ETF', 'X'), info('00700', 'twse', '半導體業', 'X')],
      twseCatalogRows: [],
    }
    expect(resolveInstrumentIdentity('00700', twoClasses)).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/classes diverge/u),
    })
    // a code that LOOKS like an ETF (00xxx) but is listed as equity stays equity
    const lookalike = {
      stockInfoRows: [info('00999', 'twse', '電子工業', '偽ETF')],
      warrantRows: [],
      twseCatalogRows: [{ code: '00999' }],
    }
    expect(resolveInstrumentIdentity('00999', lookalike)).toMatchObject({
      status: 'certified',
      identity: { instrumentType: 'equity' },
    })
  })

  it('a batch lists every code exactly once, sorted, and names the uncertified ones', () => {
    const batch = buildInstrumentIdentities(['2330', '0050', '2330', '6666', 'x'], SOURCES)
    expect(
      batch.identities.map((row) => `${row.code}/${row.market}/${row.instrumentType}`)
    ).toEqual(['0050/twse/etf', '2330/twse/equity'])
    expect(batch.uncertified.map((row) => row.code)).toEqual(['6666', 'x'])
  })
})

describe('security master · loading', () => {
  it('a recognisable transient failure of ANY source is identity_source_unavailable for the whole batch', async () => {
    // the governor's real quota error (code AND status), not a message that mentions 402 (#15)
    const quota = new FinMindApiError(
      'FinMind TaiwanStockInfoWithWarrant requests reached upper limit',
      {
        status: 402,
        code: 'rate_limited',
      }
    )
    const result = await loadSecurityMaster({
      queryFinMindDatasetImpl: vi.fn(async (dataset) =>
        dataset === 'stockInfo' ? { data: SOURCES.stockInfoRows } : Promise.reject(quota)
      ),
      fetchListedStocksCatalogImpl: vi.fn(async () => SOURCES.twseCatalogRows),
    })
    expect(result).toMatchObject({
      ok: false,
      reason: IDENTITY_SOURCE_UNAVAILABLE,
      why: expect.stringContaining('upper limit'),
    })
  })

  it('a response without rows is a contract failure — thrown, not unavailable, not an empty registry (#15)', async () => {
    const call = loadSecurityMaster({
      queryFinMindDatasetImpl: vi.fn(async () => ({ msg: 'ok' })),
      fetchListedStocksCatalogImpl: vi.fn(async () => SOURCES.twseCatalogRows),
    })
    await expect(call).rejects.toBeInstanceOf(SecurityMasterContractError)
    await expect(call).rejects.toMatchObject({
      failures: [
        { source: 'TaiwanStockInfo', code: 'no_rows' },
        { source: 'TaiwanStockInfoWithWarrant', code: 'no_rows' },
      ],
    })
  })

  it('loads the three sources and hands them to the pure resolver', async () => {
    const result = await loadSecurityMaster({
      queryFinMindDatasetImpl: vi.fn(async (dataset) => {
        // registry keys, not FinMind names — the governor rejects 'TaiwanStockInfo'
        if (dataset === 'stockInfo') return { data: SOURCES.stockInfoRows }
        if (dataset === 'stockInfoWithWarrant') return { data: SOURCES.warrantRows }
        throw new Error(`Unsupported FinMind dataset: ${dataset}`)
      }),
      fetchListedStocksCatalogImpl: vi.fn(async () => SOURCES.twseCatalogRows),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(resolveInstrumentIdentity('054530', result.sources)).toMatchObject({
      status: 'certified',
      identity: { instrumentType: 'warrant' },
    })
  })
})

describe('security master · the class map is exact and the real TaiwanStockInfo capture resolves by class (Codex R13 fix 5)', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const fixture = (name) =>
    JSON.parse(readFileSync(path.join(here, '../../../fixtures/corporate-actions', name), 'utf8'))

  it.each([
    ['ETF', 'etf'],
    ['上櫃ETF', 'etf'],
    ['上櫃指數股票型基金(ETF)', 'etf'],
    ['ETN', 'etn'],
    ['指數投資證券(ETN)', 'etn'],
    ['Index', 'index'],
    ['大盤', 'index'],
    ['受益證券', 'beneficiaryCertificate'],
    ['存託憑證', 'depositaryReceipt'],
    ['半導體業', 'equity'],
    ['數位雲端類', 'equity'],
    ['所有證券', null],
    ['', null],
  ])('category %s → class %s', (category, cls) => {
    expect(classOfFinMindCategory(category)).toBe(cls)
  })

  it('id grammar is class-specific: indices carry a token, everything else a numeric code', () => {
    expect(normalizeInstrumentId(' 00878 ')).toBe('00878')
    expect(normalizeInstrumentId('taiex')).toBe('taiex') // a token is kept verbatim; the source decides whether it exists
    expect(normalizeInstrumentId('TPEx')).toBe('TPEx')
    expect(normalizeInstrumentId('not an id!')).toBe('')
    expect(isCanonicalInstrumentCode('TAIEX', 'index')).toBe(true)
    expect(isCanonicalInstrumentCode('TAIEX', 'equity')).toBe(false)
    expect(isCanonicalInstrumentCode('2330', 'index')).toBe(false)
    expect(isCanonicalInstrumentCode('2330', 'equity')).toBe(true)
    expect(isCanonicalInstrumentCode('2330 ', 'equity')).toBe(false)
  })

  it('live capture 2026-09-10: 00835B is a TPEx ETF, TAIEX / TPEx are indices, 6763 (renamed) is one TPEx equity, 0050 an ETF, 2330 a cross-checked equity', () => {
    const stockInfoRows = fixture('finmind/TaiwanStockInfo.json').data
    const sources = { stockInfoRows, warrantRows: [], twseCatalogRows: [{ code: '2330' }] }
    expect(resolveInstrumentIdentity('00835B', sources)).toMatchObject({
      status: 'certified',
      identity: { code: '00835B', market: 'tpex', instrumentType: 'etf' },
    })
    expect(resolveInstrumentIdentity('TAIEX', sources)).toMatchObject({
      status: 'certified',
      identity: { code: 'TAIEX', market: 'twse', instrumentType: 'index' },
    })
    expect(resolveInstrumentIdentity('TPEx', sources)).toMatchObject({
      status: 'certified',
      identity: { code: 'TPEx', market: 'tpex', instrumentType: 'index' },
    })
    expect(resolveInstrumentIdentity('6763', sources)).toMatchObject({
      status: 'certified',
      identity: { code: '6763', market: 'tpex', instrumentType: 'equity' },
    })
    expect(resolveInstrumentIdentity('0050', sources)).toMatchObject({
      status: 'certified',
      identity: { code: '0050', market: 'twse', instrumentType: 'etf' },
    })
    expect(resolveInstrumentIdentity('2330', sources)).toMatchObject({
      status: 'certified',
      identity: {
        code: '2330',
        market: 'twse',
        instrumentType: 'equity',
        sourceKey: `${FINMIND_STOCK_INFO}+${TWSE_LISTED_CATALOG}`,
      },
    })
    // a sector index row (`Index`) is an index too, under its own token
    expect(resolveInstrumentIdentity('Semiconductor', sources)).toMatchObject({
      status: 'certified',
      identity: { instrumentType: 'index', market: 'twse' },
    })
    // Codex R15 finding 1: history is not identity — the CURRENT (latest-dated) rows decide the market
    expect(
      resolveInstrumentIdentity('6438', { ...sources, twseCatalogRows: [{ code: '6438' }] })
    ).toMatchObject({
      status: 'certified',
      identity: { code: '6438', market: 'twse', instrumentType: 'equity' },
    }) // tpex (2021) → twse (2026)
    expect(
      resolveInstrumentIdentity('6914', { ...sources, twseCatalogRows: [{ code: '6914' }] })
    ).toMatchObject({ status: 'certified', identity: { market: 'twse', instrumentType: 'equity' } }) // emerging (2024) → twse (2026)
    expect(resolveInstrumentIdentity('6423', sources)).toMatchObject({
      status: 'certified',
      identity: { market: 'tpex', instrumentType: 'equity' },
    }) // emerging → twse → tpex (2026-09-10)
    expect(
      resolveInstrumentIdentity('6589', { ...sources, twseCatalogRows: [{ code: '6589' }] })
    ).toMatchObject({ status: 'certified', identity: { market: 'twse', instrumentType: 'equity' } }) // tpex (2025) → twse (2026)
    // the hash pins the rows that decided (the current projection), not the whole history
    const r6438 = resolveInstrumentIdentity('6438', {
      ...sources,
      twseCatalogRows: [{ code: '6438' }],
    })
    const current6438 = stockInfoRows.filter(
      (row) => row.stock_id === '6438' && row.date === '2026-09-10'
    )
    expect(current6438).toHaveLength(2)
    if (r6438.status === 'certified')
      expect(r6438.identity.sourceRecordHash).toBe(
        hashRecord({ finmind: current6438, twse: [{ code: '6438' }] })
      )
    // full-table latest classification (Codex R17): the 163 multi-market HISTORIES are no longer rejected,
    // the 387 ids whose latest classification is pure `emerging` still are — that is a real unsupported market
    const ids = [...new Set(stockInfoRows.map((row) => row.stock_id))]
    const catalog = ids
      .filter((id) => stockInfoRows.some((row) => row.stock_id === id && row.type === 'twse'))
      .map((code) => ({ code }))
    const all = { stockInfoRows, warrantRows: [], twseCatalogRows: catalog }
    const marketRejects = ids
      .map((id) => resolveInstrumentIdentity(id, all))
      .filter(
        (result) =>
          result.status === 'uncertified' && /not a single supported market/u.test(result.why)
      )
    expect(marketRejects.filter((result) => /market \([a-z]+\|/u.test(result.why))).toEqual([]) // no "history" rejects
    expect(marketRejects.filter((result) => /market \(emerging\)/u.test(result.why))).toHaveLength(
      387
    ) // latest = emerging
    expect(marketRejects).toHaveLength(387)
    // stale residual, accepted risk (decision v22): 6238's latest rows are 2020-06-13 tpex and v20 has no TPEx
    // member catalog — it is certified equity/tpex on its latest classification, hash over those rows
    const r6238 = resolveInstrumentIdentity('6238', all)
    const rows6238 = stockInfoRows.filter((row) => row.stock_id === '6238')
    expect(rows6238.map((row) => row.date)).toEqual(['2020-06-13'])
    expect(r6238).toMatchObject({
      status: 'certified',
      identity: {
        market: 'tpex',
        instrumentType: 'equity',
        sourceRecordHash: hashRecord({ finmind: rows6238 }),
      },
    })
    // the capture has no row for a made-up token: uncertified, never guessed
    expect(resolveInstrumentIdentity('NOPE', sources)).toMatchObject({ status: 'uncertified' })
  })
})

describe("security master · current projection of a code's history (Codex R15 finding 1)", () => {
  const row = (date, type, category = '半導體業') => ({
    stock_id: '6438',
    stock_name: '迅得',
    type,
    industry_category: category,
    date,
  })
  it('keeps only the rows of the latest valid date; drops undated rows when a dated one exists; keeps everything for an all-undated id', () => {
    expect(
      latestClassificationRows([
        row('2021-01-21', 'tpex'),
        row('2026-09-10', 'twse', '其他電子業'),
        row('2026-09-10', 'twse', '電子工業'),
      ])
    ).toEqual([row('2026-09-10', 'twse', '其他電子業'), row('2026-09-10', 'twse', '電子工業')])
    expect(latestClassificationRows([row('2026-09-10', 'twse'), row('None', 'tpex')])).toEqual([
      row('2026-09-10', 'twse'),
    ])
    expect(
      latestClassificationRows([row('2026-02-30', 'tpex'), row('2026-09-10', 'twse')])
    ).toEqual([row('2026-09-10', 'twse')]) // an impossible date is not a date
    // Codex R17 M3: the impossible date sorts LATER than the valid one lexically — a shape-only check would pick it
    expect(
      latestClassificationRows([row('2026-09-10', 'twse'), row('9999-02-30', 'tpex')])
    ).toEqual([row('2026-09-10', 'twse')])
    expect(
      latestClassificationRows([row('2026-09-10', 'twse'), row('2026-09-31', 'tpex')])
    ).toEqual([row('2026-09-10', 'twse')])
    expect(
      latestClassificationRows([row('None', 'twse', '大盤'), row('None', 'twse', 'Index')])
    ).toHaveLength(2)
    expect(latestClassificationRows([])).toEqual([])
  })
  it('two markets on the SAME latest date are still a conflict (that is not history)', () => {
    expect(
      resolveInstrumentIdentity('6438', {
        stockInfoRows: [row('2026-09-10', 'twse'), row('2026-09-10', 'tpex')],
        warrantRows: [],
        twseCatalogRows: [{ code: '6438' }],
      })
    ).toMatchObject({
      status: 'uncertified',
      why: expect.stringMatching(/not a single supported market/u),
    })
  })
})
