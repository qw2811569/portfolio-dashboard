import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  normalizeOfficialCorporateActions,
  parseRwdDate,
  parseOfficialPrice,
  indexRwdTable,
  hasDuplicateFields,
  isEtfCode,
  isValidSecurityCode,
  applicableFamilies,
  toFactorEvents,
  OFFICIAL_ACTION_FAMILIES,
} from '../../scripts/lib/official-corporate-actions.mjs'
import {
  fetchOfficialEventTable,
  fetchOfficialCorporateActionTables,
  buildOfficialEventUrl,
  OFFICIAL_EVENT_ENDPOINTS,
} from '../../scripts/lib/podcast-official-events.mjs'
import { computeFactorChainReturn } from '../../scripts/lib/total-return-calc.mjs'

const FIXTURE = JSON.parse(
  readFileSync(path.join(process.cwd(), 'tests/fixtures/total-return/rwd-official-real-2024.json'), 'utf8')
)

const WIN = { startDate: '2024-06-30', asOfDate: '2025-07-31' }
const compact = (iso) => iso.replace(/-/g, '')
const served = (win) => ({ start: compact(win.startDate), end: compact(win.asOfDate) })
const okStatus = () => ({ dividendRights: 'ok', capitalReduction: 'ok', parValueChange: 'ok' })
const tablesOf = () => ({ dividendRights: FIXTURE.dividendRights, capitalReduction: FIXTURE.capitalReduction, parValueChange: FIXTURE.parValueChange })

/** Build the per-family `sources` bundle the normalizer now consumes. */
function sourcesFrom({ tables = tablesOf(), status = okStatus(), win = WIN, servedByFamily, stampByFamily } = {}) {
  const s = served(win)
  const mk = (fam) => ({
    family: stampByFamily ? stampByFamily[fam] : fam,
    table: tables[fam],
    status: status[fam],
    endpoint: `mock:${fam}`,
    served: servedByFamily ? servedByFamily[fam] ?? null : status[fam] === 'ok' ? s : null,
  })
  return {
    dividendRights: mk('dividendRights'),
    capitalReduction: mk('capitalReduction'),
    parValueChange: mk('parValueChange'),
    etfSplit: { family: 'etfSplit', table: null, status: 'unsupported', endpoint: null, served: null },
  }
}
/** Catalog identity attestation bound to code + market + type + covering validity window. */
const idFor = (code) => ({ status: 'ok', code, market: 'twse', security_type: 'equity', valid_from: '1900-01-01', valid_through: '2100-01-01', no_transition: true })
/** Full complete-path args for a code. */
const completeArgs = (code, win = WIN) => ({ code, market: 'twse', window: win, sources: sourcesFrom({ win }), identity: idFor(code) })

/** Mock fetch: per-endpoint echo location (div/red = strDate/endDate; par = params). */
function defaultBody(key, start, end) {
  const src = key === 'div' ? FIXTURE.dividendRights : key === 'red' ? FIXTURE.capitalReduction : FIXTURE.parValueChange
  const echo = key === 'par' ? { params: { startDate: start, endDate: end } } : { strDate: start, endDate: end }
  return { stat: 'OK', fields: src.fields, data: src.data, ...echo }
}
function echoFetch(override) {
  return async (url) => {
    const start = url.match(/startDate=(\d{8})/)?.[1]
    const end = url.match(/endDate=(\d{8})/)?.[1]
    const key = url.includes('TWT49U') ? 'div' : url.includes('TWTAUU') ? 'red' : 'par'
    const body = override ? override(key, start, end) : defaultBody(key, start, end)
    return { ok: true, headers: { get: () => 'application/json' }, json: async () => body }
  }
}

describe('parseOfficialPrice — strict grammar', () => {
  it('parses plain + comma + numeric; trims only edges', () => {
    expect(parseOfficialPrice('34.20')).toBe(34.2)
    expect(parseOfficialPrice('1,045.00')).toBe(1045)
    expect(parseOfficialPrice('1,060,000.50')).toBe(1060000.5)
    expect(parseOfficialPrice(' 34.20 ')).toBe(34.2)
    expect(parseOfficialPrice(58.6)).toBe(58.6)
  })
  it('rejects blanks + non-price + INTERNAL whitespace (Codex R2-6)', () => {
    for (const v of ['', '--', '-', 'N/A', null, {}, [], Infinity, '1,2,3', '100%', '0x10', '1e3', '5e-324', '-1000', '(1000)', '12,34', '1 0', '1\t0', '1\n0']) {
      expect(parseOfficialPrice(v)).toBeNull()
    }
  })
})

describe('parseRwdDate — non-overlapping grammars', () => {
  it('parses real shapes', () => {
    expect(parseRwdDate('113年07月01日')).toBe('2024-07-01')
    expect(parseRwdDate('113/07/29')).toBe('2024-07-29')
    expect(parseRwdDate('1130729')).toBe('2024-07-29')
    expect(parseRwdDate('2024-07-01')).toBe('2024-07-01')
    expect(parseRwdDate('20240701')).toBe('2024-07-01')
  })
  it('rejects ROC 0, fixes 1911 slash, rejects internal space + drift', () => {
    for (const [v, e] of [['000年01月01日', null], ['1911/01/01', '1911-01-01'], ['1912/01/01', '1912-01-01'], ['113年02月30日', null], ['2024年07月01日', null], ['113 07 01', null]]) {
      expect(parseRwdDate(v)).toBe(e)
    }
  })
})

describe('isValidSecurityCode — bound suffix (Codex R2-2)', () => {
  it('accepts real codes, rejects look-alikes + bare 7-digit', () => {
    for (const c of ['0050', '2330', '00632R', '00675L', '2887Z1', '006208']) expect(isValidSecurityCode(c)).toBe(true)
    for (const c of ['233O', '12', '', '1234567', '123456A7', 'A2330']) expect(isValidSecurityCode(c)).toBe(false)
  })
  it('indexRwdTable / hasDuplicateFields / etf applicability', () => {
    expect(indexRwdTable(FIXTURE.dividendRights)[0]['股票代號']).toBe('1101')
    expect(indexRwdTable({ fields: ['資料日期', '股票代號', 'X'], data: [['113年07月01日', '9999']] })[0].__malformed).toBe(true)
    expect(hasDuplicateFields(['a', 'a'])).toBe(true)
    expect(applicableFamilies('0050')).toContain('etfSplit')
    expect(applicableFamilies('2330')).toEqual(['dividendRights', 'capitalReduction', 'parValueChange'])
    expect(isEtfCode('00878')).toBe(true)
  })
})

describe('normalizeOfficialCorporateActions — real TWSE rows (teeth)', () => {
  it('台泥1101 除息 factor + complete (bound sources + identity)', () => {
    const { events, coverage, certificate } = normalizeOfficialCorporateActions(completeArgs('1101'))
    const div = events.find((e) => e.date === '2024-07-01')
    expect(div.before).toBe(34.2)
    expect(div.reference).toBe(33.2)
    expect(div.factor).toBeCloseTo(33.2 / 34.2, 10)
    expect(coverage).toBe('complete')
    expect(certificate.identity_proven).toBe(true)
    expect(certificate.action_sources.dividendRights.range_echo_ok).toBe(true)
  })
  it('台積電2330 thousand-separator quarterly — 4 events complete', () => {
    const { events, coverage } = normalizeOfficialCorporateActions(completeArgs('2330'))
    expect(events.length).toBe(4)
    const ce = events.find((e) => e.date === '2024-12-12')
    expect(ce.before).toBe(1045)
    expect(ce.reference).toBe(1041)
    expect(ce.factor).toBeCloseTo(1041 / 1045, 10)
    expect(coverage).toBe('complete')
  })
  it('矽統2363 減資 + 長華8070 面額', () => {
    const rWin = { startDate: '2024-01-01', asOfDate: '2025-07-31' }
    const r = normalizeOfficialCorporateActions(completeArgs('2363', rWin)).events.find((e) => e.family === 'capitalReduction')
    expect(r.before).toBe(58.6)
    expect(r.reference).toBe(84.76)
    expect(r.factor).toBeCloseTo(84.76 / 58.6, 10)
    const pWin = { startDate: '2019-01-01', asOfDate: '2025-07-31' }
    const p = normalizeOfficialCorporateActions(completeArgs('8070', pWin)).events.find((e) => e.family === 'parValueChange')
    expect(p.before).toBe(190)
    expect(p.reference).toBe(19)
    expect(p.factor).toBeCloseTo(0.1, 12)
  })
})

describe('per-family range binding (Codex R3-1)', () => {
  it('a family whose served range ≠ window → range-mismatch → incomplete', () => {
    const sources = sourcesFrom({ servedByFamily: {
      dividendRights: { start: '20250101', end: '20250131' }, // stale table, wrong served window
      capitalReduction: served(WIN),
      parValueChange: served(WIN),
    } })
    const { coverage, certificate } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(coverage).toBe('incomplete')
    expect(certificate.action_sources.dividendRights.status).toBe('range-mismatch')
    expect(certificate.action_sources.dividendRights.range_echo_ok).toBe(false)
  })
  it('missing served (null) → range-mismatch → incomplete', () => {
    const sources = sourcesFrom({ servedByFamily: { dividendRights: null, capitalReduction: served(WIN), parValueChange: served(WIN) } })
    const { coverage } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(coverage).toBe('incomplete')
  })
  it('integration: narrow-fetch tables normalized for a WIDE window → incomplete (no cross-mix)', async () => {
    const narrow = { startDate: '2024-07-01', endDate: '2024-07-31' }
    const { sources } = await fetchOfficialCorporateActionTables({ ...narrow, fetchImpl: echoFetch() })
    // certify a WIDER window than was fetched → each family's served (narrow) ≠ window
    const { coverage } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: '2024-07-01', asOfDate: '2025-07-31' }, sources, identity: idFor('1101') })
    expect(coverage).toBe('incomplete')
  })
})

describe('identity contract bound to code/market/window (Codex R3-2 / Qwen F1)', () => {
  const base = (identity) => normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: sourcesFrom(), identity })
  it('events do NOT self-prove — 1101 with events but NO identity → incomplete', () => {
    const { coverage, certificate } = base(null)
    expect(coverage).toBe('incomplete')
    expect(certificate.reason_codes).toContain('identity:unverified')
    expect(certificate.event_count).toBe(2) // events still emitted for telemetry
  })
  it('rejects {listed:true} shape / market-optional (Qwen F1)', () => {
    expect(base({ listed: true }).coverage).toBe('incomplete')
  })
  it("rejects another code's identity object reused", () => {
    expect(base(idFor('2330')).coverage).toBe('incomplete') // identity.code 2330 ≠ target 1101
  })
  it('rejects wrong market / transition / listed-after-start', () => {
    expect(base({ ...idFor('1101'), market: 'tpex' }).coverage).toBe('incomplete')
    expect(base({ ...idFor('1101'), no_transition: false }).coverage).toBe('incomplete')
    expect(base({ ...idFor('1101'), valid_from: '2025-01-01' }).coverage).toBe('incomplete') // listed after window start 2024-06-30
    expect(base({ ...idFor('1101'), valid_through: '2025-01-01' }).coverage).toBe('incomplete') // delisted before asOf
  })
  it('accepts a fully-bound identity → complete', () => {
    expect(base(idFor('1101')).coverage).toBe('complete')
  })
  it('wrong-market TPEx code (5347) with zero TWSE events → incomplete even with any identity', () => {
    const { events, coverage } = normalizeOfficialCorporateActions({ code: '5347', market: 'twse', window: WIN, sources: sourcesFrom(), identity: idFor('1101') })
    expect(events.length).toBe(0)
    expect(coverage).toBe('incomplete') // identity.code 1101 ≠ 5347
  })
})

describe('window + envelope + status gates', () => {
  it('missing / inverted / invalid-calendar window → incomplete', () => {
    for (const w of [{}, { startDate: '2025-12-31', asOfDate: '2024-01-01' }, { startDate: '2024-02-30', asOfDate: '2024-03-01' }]) {
      expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: w, sources: sourcesFrom({ win: WIN }), identity: idFor('1101') }).coverage).toBe('incomplete')
    }
  })
  it('pure normalizer rejects non-array data at status ok (Codex R2-4)', () => {
    const sources = sourcesFrom()
    sources.dividendRights.table = { fields: FIXTURE.dividendRights.fields, data: { error: 'truncated' } }
    const { certificate, coverage } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(certificate.action_sources.dividendRights.status).toBe('malformed')
    expect(coverage).toBe('incomplete')
  })
  it('preserves adapter malformed / range-mismatch; missing → failed; ETF gap; floor', () => {
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: sourcesFrom({ status: { ...okStatus(), capitalReduction: 'malformed' } }), identity: idFor('1101') }).certificate.action_sources.capitalReduction.status).toBe('malformed')
    const etf = normalizeOfficialCorporateActions(completeArgs('0050'))
    expect(etf.coverage).toBe('incomplete')
    expect(etf.certificate.unsupported_actions).toContain('etfSplit')
    const floorWin = { startDate: '2015-01-01', asOfDate: '2025-07-31' }
    const floor = normalizeOfficialCorporateActions(completeArgs('8070', floorWin))
    expect(floor.certificate.action_sources.parValueChange.status).toBe('window-uncovered')
  })
  it('duplicate required header → malformed', () => {
    const sources = sourcesFrom()
    sources.dividendRights.table = { fields: [...FIXTURE.dividendRights.fields, '除權息前收盤價'], data: [] }
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') }).certificate.action_sources.dividendRights.status).toBe('malformed')
  })
  it('forces unsupported on non-TWSE market', () => {
    const { coverage, certificate } = normalizeOfficialCorporateActions({ code: '1101', market: 'tpex', window: WIN, sources: sourcesFrom(), identity: { ...idFor('1101'), market: 'tpex' } })
    expect(coverage).toBe('incomplete')
    expect(certificate.market_ok).toBe(false)
    expect(certificate.action_sources.dividendRights.status).toBe('unsupported')
  })
})

describe('malformed attribution (Codex R2-3)', () => {
  const withDiv = (divData) => ({ ...completeArgs('1101'), sources: sourcesFrom({ tables: { ...tablesOf(), dividendRights: { fields: FIXTURE.dividendRights.fields, data: divData } } }) })
  const valid1101 = ['113年07月01日', '1101', '台泥', '34.20', '33.20', '1', '息', '', '', '33.20', '33.20', '', '', '', '']
  it('a VALID other security (2887Z1) does NOT degrade target', () => {
    // Contract cells (date/code/before/reference) match the live 2887Z1 row; other
    // cells are illustrative (NOT a verbatim snapshot).
    const z = ['113年07月02日', '2887Z1', '台新新光己特', '16.70', '16.04', '0.653050', '息', '', '', '16.05', '16.04', '', '', '', '']
    expect(normalizeOfficialCorporateActions(withDiv([z, valid1101])).coverage).toBe('complete')
  })
  it('INVALID code (233O) / blank / length-mismatch shifted row → degrade', () => {
    const bad233O = ['113年07月05日', '233O', 'x', '50.00', '49.00', '1', '息', '', '', '49.00', '49.00', '', '', '', '']
    expect(normalizeOfficialCorporateActions(withDiv([bad233O, valid1101])).coverage).toBe('incomplete')
    const blank = ['113年07月01日', '', '台泥', '34.20', '33.20', '1', '息', '', '', '33.20', '33.20', '', '', '', '']
    expect(normalizeOfficialCorporateActions(withDiv([blank])).coverage).toBe('incomplete')
    const shifted = ['1101', '台泥', '34.20', '33.20'] // wrong length
    expect(normalizeOfficialCorporateActions(withDiv([shifted, valid1101])).coverage).toBe('incomplete')
  })
  it('a VALID other code (9999) full row does NOT degrade target', () => {
    const okOther = ['113年08月01日', '9999', '別股', '20.00', '19.00', '1', '息', '', '', '19.00', '19.00', '', '', '', '']
    expect(normalizeOfficialCorporateActions(withDiv([okOther, valid1101])).coverage).toBe('complete')
  })
  it('in-window non-price target row degrades + sets malformed_any (Codex R3-5)', () => {
    const bad = ['113年07月01日', '1101', '台泥', '5e-324', '1', '1', '息', '', '', '', '', '', '', '', '']
    const { coverage, certificate, events } = normalizeOfficialCorporateActions(withDiv([bad]))
    expect(events.find((e) => e.family === 'dividendRights')).toBeUndefined()
    expect(coverage).toBe('incomplete')
    expect(certificate.action_sources.dividendRights.status).toBe('malformed')
    expect(certificate.action_sources.dividendRights.malformed_any).toBe(true)
  })
  it('out-of-window target row is SKIPPED regardless of price (Codex R3-4)', () => {
    const w = { startDate: '2024-01-01', asOfDate: '2024-12-31' }
    // 2026 row (out of window) with a BAD price must be skipped, not degrade.
    const outBadPrice = ['115年07月01日', '1101', '台泥', '--', '29.00', '1', '息', '', '', '', '', '', '', '', '']
    const args = { code: '1101', market: 'twse', window: w, sources: sourcesFrom({ win: w, tables: { ...tablesOf(), dividendRights: { fields: FIXTURE.dividendRights.fields, data: [outBadPrice] } } }), identity: idFor('1101') }
    const { events, coverage } = normalizeOfficialCorporateActions(args)
    expect(events.length).toBe(0)
    expect(coverage).toBe('complete') // out-of-window bad-price row skipped, families ok
  })
})

describe('dedup + same-day conflict (Codex #8)', () => {
  it('dedups exact same-family repeats', () => {
    const dup = { fields: FIXTURE.dividendRights.fields, data: [
      ['113年07月01日', '1101', '台泥', '34.20', '33.20', '1', '息', '', '', '33.20', '33.20', '', '', '', ''],
      ['113年07月01日', '1101', '台泥', '34.20', '33.20', '1', '息', '', '', '33.20', '33.20', '', '', '', ''],
    ] }
    const args = { ...completeArgs('1101'), sources: sourcesFrom({ tables: { ...tablesOf(), dividendRights: dup } }) }
    expect(normalizeOfficialCorporateActions(args).events.filter((e) => e.date === '2024-07-01').length).toBe(1)
  })
  it('same code+date across families → conflict + incomplete', () => {
    const div = { fields: FIXTURE.dividendRights.fields, data: [['113年07月01日', '1101', '台泥', '100.00', '90.00', '1', '息', '', '', '90.00', '90.00', '', '', '', '']] }
    const par = { fields: FIXTURE.parValueChange.fields, data: [['113/07/01', '1101', '台泥', '100.00', '90.00', '', '', '', '']] }
    const args = { code: '1101', market: 'twse', window: WIN, sources: sourcesFrom({ tables: { ...tablesOf(), dividendRights: div, parValueChange: par } }), identity: idFor('1101') }
    const { certificate, coverage } = normalizeOfficialCorporateActions(args)
    expect(coverage).toBe('incomplete')
    expect(certificate.conflicts.length).toBe(1)
    expect(certificate.reason_codes).toContain('events:same-day-conflict')
  })
})

describe('fetchOfficialEventTable / fan-out — I/O + echo + attestation', () => {
  const window = { startDate: '2024-07-01', endDate: '2025-07-31' }
  it('builds URL; throws on invalid-calendar / inverted (Codex R2-5)', () => {
    expect(buildOfficialEventUrl('dividendRights', window).url).toContain('startDate=20240701')
    expect(() => buildOfficialEventUrl('dividendRights', { startDate: '2024-02-30', endDate: '2025-07-31' })).toThrow()
    expect(() => buildOfficialEventUrl('dividendRights', { startDate: '20250731', endDate: '20240101' })).toThrow()
  })
  it('matching echo → ok; wrong echo → range-mismatch; par reads params not strDate', async () => {
    expect((await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: echoFetch() })).status).toBe('ok')
    const mm = await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: echoFetch(() => ({ stat: 'OK', fields: FIXTURE.dividendRights.fields, data: [], strDate: '20250101', endDate: '20250131' })) })
    expect(mm.status).toBe('range-mismatch')
    const parWrong = await fetchOfficialEventTable('parValueChange', { ...window, fetchImpl: echoFetch((k, s, e) => ({ stat: 'OK', fields: FIXTURE.parValueChange.fields, data: [], strDate: s, endDate: e })) })
    expect(parWrong.status).toBe('range-mismatch') // par echo must be in params
  })
  it('numeric echo canonicalizes and still binds (Codex R3-3)', async () => {
    const numEcho = echoFetch((k, s, e) => {
      const src = k === 'div' ? FIXTURE.dividendRights : k === 'red' ? FIXTURE.capitalReduction : FIXTURE.parValueChange
      return k === 'par'
        ? { stat: 'OK', fields: src.fields, data: src.data, params: { startDate: Number(s), endDate: Number(e) } }
        : { stat: 'OK', fields: src.fields, data: src.data, strDate: Number(s), endDate: Number(e) }
    })
    const { sources } = await fetchOfficialCorporateActionTables({ ...window, fetchImpl: numEcho })
    expect(sources.dividendRights.served).toEqual({ start: '20240701', end: '20250731' })
    const { coverage } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: '2024-07-01', asOfDate: '2025-07-31' }, sources, identity: idFor('1101') })
    expect(coverage).toBe('complete')
  })
  it('non-array → malformed; dup header → malformed; HTML / stat≠OK → failed', async () => {
    expect((await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: echoFetch((k, s, e) => ({ stat: 'OK', fields: FIXTURE.dividendRights.fields, data: { x: 1 }, strDate: s, endDate: e })) })).status).toBe('malformed')
    expect((await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: echoFetch((k, s, e) => ({ stat: 'OK', fields: [...FIXTURE.dividendRights.fields, '除權息前收盤價'], data: [], strDate: s, endDate: e })) })).status).toBe('malformed')
    expect((await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: async () => ({ ok: true, headers: { get: () => 'text/html' }, json: async () => null }) })).status).toBe('failed')
    expect((await fetchOfficialEventTable('dividendRights', { ...window, fetchImpl: async () => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => ({ stat: '很抱歉', fields: [], data: [] }) }) })).status).toBe('failed')
  })
  it('fan-out binds served per family; etfSplit unsupported; mismatch → served null', async () => {
    const ok = await fetchOfficialCorporateActionTables({ ...window, fetchImpl: echoFetch() })
    expect(ok.sources.etfSplit.status).toBe('unsupported')
    expect(ok.sources.dividendRights.status).toBe('ok')
    expect(ok.sources.dividendRights.served).toEqual({ start: '20240701', end: '20250731' })
    expect(ok.sources.dividendRights.table.data.length).toBe(6)
    const bad = await fetchOfficialCorporateActionTables({ ...window, fetchImpl: echoFetch((k, s, e) => (k === 'red' ? { stat: 'OK', fields: FIXTURE.capitalReduction.fields, data: [], strDate: '20200101', endDate: '20200131' } : defaultBody(k, s, e))) })
    expect(bad.sources.capitalReduction.status).toBe('range-mismatch')
    expect(bad.sources.capitalReduction.served).toBeNull()
  })
})

describe('integration: adapter → normalizer → toFactorEvents → computeFactorChainReturn (Codex R2-7)', () => {
  it('threads REAL coverage + range binding into the factor chain', async () => {
    const win = { startDate: '2024-07-01', endDate: '2025-07-31' }
    const { sources } = await fetchOfficialCorporateActionTables({ ...win, fetchImpl: echoFetch() })
    const { events, coverage, certificate } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: win.startDate, asOfDate: win.endDate }, sources, identity: idFor('1101') })
    expect(coverage).toBe('complete')
    expect(certificate.action_sources.dividendRights.range_echo_ok).toBe(true)
    // toFactorEvents now takes the WHOLE result so coverage travels with events.
    const factorInput = toFactorEvents({ events, coverage })
    expect(factorInput.coverage).toBe('complete')
    const rawRows = [
      { date: '2024-06-28', open: 34.5, close: 34.2 },
      { date: '2024-07-01', open: 33.2, close: 33.2 },
      { date: '2024-07-05', open: 33.4, close: 33.5 },
    ]
    const chain = computeFactorChainReturn({ rawRows, joinDate: '2024-06-27', asOfDate: '2024-07-05', events: factorInput.events, coverage: factorInput.coverage })
    expect(chain.coverage).toBe('complete')
    expect(chain.event_count).toBe(1)
    expect(chain.factor_product).toBeCloseTo(33.2 / 34.2, 10)
    const chain2 = computeFactorChainReturn({ rawRows, joinDate: '2024-06-30', asOfDate: '2024-07-05', events: factorInput.events, coverage: factorInput.coverage })
    expect(chain2.event_count).toBe(0)
  })
})

describe('R4 hardening — provenance / identity type / coverage binding / null ingress', () => {
  it('family-stamp mismatch (record swapped into another slot) → family-mismatch → incomplete (R4-1)', () => {
    const sources = sourcesFrom({ stampByFamily: { dividendRights: 'dividendRights', capitalReduction: 'capitalReduction', parValueChange: 'capitalReduction' } })
    const { coverage, certificate } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(coverage).toBe('incomplete')
    expect(certificate.action_sources.parValueChange.status).toBe('family-mismatch')
  })
  it('content discriminator: a 減資 table under the parValueChange slot → malformed (R4-1)', () => {
    const sources = sourcesFrom()
    sources.parValueChange = { family: 'parValueChange', table: FIXTURE.capitalReduction, status: 'ok', served: served(WIN), endpoint: 'x' } // 減資原因 present
    const { coverage, certificate } = normalizeOfficialCorporateActions({ code: '2363', market: 'twse', window: { startDate: '2024-01-01', asOfDate: '2025-07-31' }, sources: { ...sources, parValueChange: { ...sources.parValueChange, served: served({ startDate: '2024-01-01', asOfDate: '2025-07-31' }) }, dividendRights: { ...sources.dividendRights, served: served({ startDate: '2024-01-01', asOfDate: '2025-07-31' }) }, capitalReduction: { ...sources.capitalReduction, served: served({ startDate: '2024-01-01', asOfDate: '2025-07-31' }) } }, identity: idFor('2363') })
    expect(certificate.action_sources.parValueChange.status).toBe('malformed')
    expect(coverage).toBe('incomplete')
  })
  it('fan-out evidence graph is deep-frozen incl table/data/rows AND is a defensive copy (R4-1 + R6-1)', async () => {
    const win = { startDate: '2024-07-01', endDate: '2025-07-31' }
    const { sources } = await fetchOfficialCorporateActionTables({ ...win, fetchImpl: echoFetch() })
    for (const obj of [sources, sources.dividendRights, sources.dividendRights.served, sources.dividendRights.table, sources.dividendRights.table.fields, sources.dividendRights.table.data, sources.dividendRights.table.data[0]]) {
      expect(Object.isFrozen(obj)).toBe(true)
    }
    // Defensive copy: the returned data is a DIFFERENT array/rows from the mock's
    // source (freezing in place would also be frozen but would corrupt the source).
    expect(sources.dividendRights.table.data).not.toBe(FIXTURE.dividendRights.data)
    expect(sources.dividendRights.table.data[0]).not.toBe(FIXTURE.dividendRights.data[0])
    expect(Object.isFrozen(FIXTURE.dividendRights.data)).toBe(false) // source untouched
  })
  it('direct fetchOfficialEventTable result is an immutable snapshot (R6-1 direct API)', async () => {
    const r = await fetchOfficialEventTable('dividendRights', { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: echoFetch() })
    expect(Object.isFrozen(r)).toBe(true) // status/echo cannot be rewritten
    expect(Object.isFrozen(r.echo)).toBe(true)
    const status = r.status
    try { r.status = 'changed' } catch { /* frozen */ }
    expect(r.status).toBe(status)
  })
  it('fan-out bundle wrapper is frozen — sources cannot be rebound (R8-1)', async () => {
    const bundle = await fetchOfficialCorporateActionTables({ startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: echoFetch() })
    expect(Object.isFrozen(bundle)).toBe(true)
    const orig = bundle.sources
    try { bundle.sources = { forged: true } } catch { /* frozen throws in strict */ }
    expect(bundle.sources).toBe(orig) // wholesale rebind rejected
  })
  it('defensive copy DEEP-clones nested object cells; source leaf never frozen (R8-3)', async () => {
    const srcCell = { nested: { leaf: 'x' } }
    const srcRow = [srcCell] // array row whose cell is a nested object
    const f = echoFetch(() => ({ stat: 'OK', fields: FIXTURE.dividendRights.fields, data: [srcRow], strDate: '20240701', endDate: '20250731' }))
    const r = await fetchOfficialEventTable('dividendRights', { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: f })
    expect(r.table.data[0]).not.toBe(srcRow) // row cloned
    expect(r.table.data[0][0]).not.toBe(srcCell) // cell cloned
    expect(r.table.data[0][0].nested).not.toBe(srcCell.nested) // NESTED object cloned (R8-3)
    expect(Object.isFrozen(srcCell)).toBe(false) // caller-owned source untouched
    expect(Object.isFrozen(srcCell.nested)).toBe(false) // nested source leaf untouched
  })
  it('composite (array) HEADER is rejected — adapter + pure normalizer both malformed (R9-1)', async () => {
    // Adapter: a header that String() would flatten (`['資料日期']`) must not pass.
    const f = echoFetch(() => ({ stat: 'OK', fields: FIXTURE.dividendRights.fields.map((h) => [h]), data: [], strDate: '20240701', endDate: '20250731' }))
    const r = await fetchOfficialEventTable('dividendRights', { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: f })
    expect(r.status).toBe('malformed')
    // Pure normalizer: injected composite headers → malformed, coverage incomplete.
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, table: { fields: FIXTURE.dividendRights.fields.map((h) => [h]), data: FIXTURE.dividendRights.data } }
    const norm = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(norm.certificate.action_sources.dividendRights.status).toBe('malformed')
    expect(norm.coverage).toBe('incomplete')
  })
  it('composite (array) required CELL is rejected — malformed, not flattened to a scalar (R9-1)', () => {
    // `String(['34.20']) === '34.20'` must NOT parse as a price. A row with array
    // cells is schema drift → malformed row → incomplete.
    const compRow = [['113年07月01日'], ['1101'], ['台泥'], ['34.20'], ['33.20'], ['1'], ['息'], '', '', ['33.20'], ['33.20'], '', '', '', '']
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, table: { fields: FIXTURE.dividendRights.fields, data: [compRow] } }
    const norm = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(norm.events.find((e) => e.family === 'dividendRights')).toBeUndefined()
    expect(norm.certificate.action_sources.dividendRights.status).toBe('malformed')
    expect(norm.coverage).toBe('incomplete')
  })
  it('indexRwdTable flags composite cells/headers as malformed (R9-1 unit)', () => {
    expect(indexRwdTable({ fields: [['a'], 'b'], data: [] })).toEqual([]) // composite header → no rows
    const rows = indexRwdTable({ fields: ['a', 'b', 'c'], data: [['1', ['2'], '3']] })
    expect(rows[0].__malformed).toBe(true) // array cell → malformed
  })
  it('composite served / window / echo are rejected — String() flattening closed everywhere (Codex R10)', async () => {
    // composite served value → range binding fails.
    const s1 = sourcesFrom()
    for (const fam of ['dividendRights', 'capitalReduction', 'parValueChange']) {
      s1[fam] = { ...s1[fam], served: { start: ['20240630'], end: ['20250731'] } }
    }
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: s1, identity: idFor('1101') }).coverage).toBe('incomplete')
    // composite window date → parseRwdDate rejects the array.
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: ['2024-06-30'], asOfDate: ['2025-07-31'] }, sources: sourcesFrom(), identity: idFor('1101') }).coverage).toBe('incomplete')
    expect(parseRwdDate(['2024-06-30'])).toBeNull()
    // composite echo → adapter range-mismatch.
    const f = echoFetch(() => ({ stat: 'OK', fields: FIXTURE.dividendRights.fields, data: FIXTURE.dividendRights.data, strDate: ['20240701'], endDate: ['20250731'] }))
    const a = await fetchOfficialEventTable('dividendRights', { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: f })
    expect(a.status).toBe('range-mismatch')
  })
  it('composite security_type (["etf"]) does not flatten past the type gate (R10 audit)', () => {
    const sources = sourcesFrom()
    const withType = (t) => ({ code: '2330', market: 'twse', window: WIN, sources, identity: { ...idFor('2330'), security_type: t } })
    expect(normalizeOfficialCorporateActions(withType(['etf'])).coverage).toBe('incomplete')
    expect(normalizeOfficialCorporateActions(withType(['equity'])).coverage).toBe('incomplete')
    expect(normalizeOfficialCorporateActions(withType('equity')).coverage).toBe('complete') // legit string
  })
  it('composite stat (["OK"]) → failed, never flattened (R10 audit)', async () => {
    const f = echoFetch(() => ({ stat: ['OK'], fields: FIXTURE.dividendRights.fields, data: FIXTURE.dividendRights.data, strDate: '20240701', endDate: '20250731' }))
    const r = await fetchOfficialEventTable('dividendRights', { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: f })
    expect(r.status).toBe('failed')
  })
  it('legit scalar number/boolean cells still parse (R10 no false-reject)', () => {
    // Number-typed date/price cells + a boolean cell (JSON allows them) are valid
    // scalars, not drift. (isScalarCell accepts string/number/boolean.)
    const numRow = ['113年07月01日', '1101', '台泥', 34.2, 33.2, 1, '息', true, false, 33.2, 33.2, '', '', '', '']
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, table: { fields: FIXTURE.dividendRights.fields, data: [numRow] } }
    const norm = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(norm.coverage).toBe('complete')
    expect(norm.events.find((e) => e.family === 'dividendRights').factor).toBeCloseTo(33.2 / 34.2, 10)
  })
  it('composite request code / identity.code do NOT flatten past the gates (Codex R11-1)', () => {
    expect(isValidSecurityCode(['1101'])).toBe(false)
    expect(isValidSecurityCode('1101')).toBe(true)
    const reqComposite = normalizeOfficialCorporateActions({ code: ['1101'], market: 'twse', window: WIN, sources: sourcesFrom(), identity: idFor('1101') })
    expect(reqComposite.coverage).toBe('incomplete')
    expect(reqComposite.certificate.reason_codes).toContain('identity:invalid-code')
    const idComposite = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: sourcesFrom(), identity: { ...idFor('1101'), code: ['1101'] } })
    expect(idComposite.coverage).toBe('incomplete')
  })
  it('near-equal same-day revision is NOT dedup-collapsed → conflict + incomplete (Codex R11-2)', () => {
    const rev = { fields: FIXTURE.dividendRights.fields, data: [
      ['113年07月01日', '1101', '台泥', '34.20000001', '33.20000001', '1', '息', '', '', '33.2', '33.2', '', '', '', ''],
      ['113年07月01日', '1101', '台泥', '34.20000002', '33.20000002', '1', '息', '', '', '33.2', '33.2', '', '', '', ''],
    ] }
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, table: rev }
    const norm = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(norm.coverage).toBe('incomplete')
    expect(norm.certificate.conflicts.length).toBe(1)
    // exact repeats still collapse (same before/reference) → no conflict.
    const dup = { fields: FIXTURE.dividendRights.fields, data: [rev.data[0], rev.data[0]] }
    const s2 = sourcesFrom()
    s2.dividendRights = { ...s2.dividendRights, table: dup }
    const norm2 = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: s2, identity: idFor('1101') })
    expect(norm2.events.filter((e) => e.family === 'dividendRights').length).toBe(1)
  })
  it('composite family selects no endpoint (property-key coercion closed, R11-4)', async () => {
    expect(() => buildOfficialEventUrl(['dividendRights'], { startDate: '2024-07-01', endDate: '2025-07-31' })).toThrow()
    const r = await fetchOfficialEventTable(['dividendRights'], { startDate: '2024-07-01', endDate: '2025-07-31', fetchImpl: echoFetch() })
    expect(r.status).toBe('unsupported')
  })
  it('composite endpoint in a source is sanitized to null and NOT frozen (R11-4)', () => {
    const badEndpoint = { transport: 'drift' }
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, endpoint: badEndpoint }
    const norm = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') })
    expect(norm.certificate.action_sources.dividendRights.endpoint).toBeNull() // sanitized
    expect(Object.isFrozen(badEndpoint)).toBe(false) // caller object not frozen
  })
  it('one-variable composite served (start only) still fails range binding (R11-5)', () => {
    const sources = sourcesFrom()
    sources.dividendRights = { ...sources.dividendRights, served: { start: ['20240630'], end: '20250731' } }
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources, identity: idFor('1101') }).coverage).toBe('incomplete')
  })
  it('mutating a fetched table CANNOT turn a code into false zero-event complete (R6-1)', async () => {
    const win = { startDate: '2024-07-01', endDate: '2025-07-31' }
    const { sources } = await fetchOfficialCorporateActionTables({ ...win, fetchImpl: echoFetch() })
    const before = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: win.startDate, asOfDate: win.endDate }, sources, identity: idFor('1101') })
    expect(before.coverage).toBe('complete')
    expect(before.events.length).toBe(2)
    try { sources.dividendRights.table.data.length = 0 } catch { /* frozen throws in strict */ }
    const after = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: { startDate: win.startDate, asOfDate: win.endDate }, sources, identity: idFor('1101') })
    expect(after.events.length).toBe(2) // unchanged — table was immutable
  })
  it('toFactorEvents certified events + inner objects frozen, NOT aliased to best_effort (R6-3)', () => {
    const result = normalizeOfficialCorporateActions(completeArgs('1101'))
    const fi = toFactorEvents(result)
    expect(fi.events).not.toBe(fi.best_effort) // distinct arrays
    expect(fi.events[0]).not.toBe(fi.best_effort[0]) // distinct inner objects
    expect(Object.isFrozen(fi)).toBe(true) // wrapper frozen (can't rebind events/coverage)
    expect(Object.isFrozen(fi.events)).toBe(true)
    expect(Object.isFrozen(fi.events[0])).toBe(true) // inner event object frozen too
    const certifiedLen = fi.events.length
    const certifiedFactor = fi.events[0].factor
    fi.best_effort.length = 0
    fi.best_effort.push({ tampered: true })
    expect(fi.events.length).toBe(certifiedLen)
    expect(fi.events[0].factor).toBe(certifiedFactor)
  })
  it('normalization result graph is deep-frozen — cannot double a factor before projection (R7-1)', () => {
    const result = normalizeOfficialCorporateActions(completeArgs('1101'))
    expect(result.coverage).toBe('complete')
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.events)).toBe(true)
    expect(Object.isFrozen(result.events[0])).toBe(true)
    expect(Object.isFrozen(result.certificate)).toBe(true)
    expect(Object.isFrozen(result.certificate.action_sources.dividendRights)).toBe(true)
    const origFactor = toFactorEvents(result).events[0].factor
    try { result.events[0].reference = result.events[0].before * 2 } catch { /* frozen throws in strict */ }
    try { result.certificate.complete = true } catch { /* frozen */ }
    expect(toFactorEvents(result).events[0].factor).toBe(origFactor) // certified projection unchanged
  })
  it('top-level null args fail closed with EXACT status, never throw (R6-4)', async () => {
    expect(() => normalizeOfficialCorporateActions(null)).not.toThrow()
    expect(normalizeOfficialCorporateActions(null).coverage).toBe('incomplete')
    const single = await fetchOfficialEventTable('dividendRights', null)
    expect(single.status).toBe('failed') // invalid (missing) window → failed, not optimistic ok
    expect(single.table).toBeNull()
    const fan = await fetchOfficialCorporateActionTables(null)
    expect(fan.sources.dividendRights.status).toBe('failed')
    expect(fan.sources.etfSplit.status).toBe('unsupported')
  })
  it('identity security_type must be equity/etf — warrant/unknown rejected (R4-2)', () => {
    // 702157 is a non-`00` code, so an equity identity is consistent; a warrant/
    // undefined type is rejected. (etf type on a non-00 code is a divergence — see
    // the R6-2 test below, not here.)
    const base = (identity) => normalizeOfficialCorporateActions({ code: '702157', market: 'twse', window: WIN, sources: sourcesFrom(), identity }).coverage
    expect(base({ ...idFor('702157'), security_type: 'warrant' })).toBe('incomplete') // warrant not modelled
    expect(base({ ...idFor('702157'), security_type: undefined })).toBe('incomplete') // missing type
    expect(base(idFor('702157'))).toBe('complete') // equity ok (attested listed, 0 events)
  })
  it('security_type / code-etf-ness divergence is rejected (Codex R6-2)', () => {
    // non-00 code with etf type → divergence. Assert identity_proven false + the
    // type folded ETF axes into applicability (so deleting either guard fails, R7-2).
    const d1 = normalizeOfficialCorporateActions({ code: '2330', market: 'twse', window: WIN, sources: sourcesFrom(), identity: { ...idFor('2330'), security_type: 'etf' } })
    expect(d1.coverage).toBe('incomplete')
    expect(d1.certificate.identity_proven).toBe(false)
    expect(d1.certificate.reason_codes).toContain('identity:type-code-divergence')
    expect(d1.certificate.action_sources.etfSplit.applicable).toBe(true) // etf type ⇒ axis applies even on non-00 code
    expect(d1.certificate.unsupported_actions).toEqual(expect.arrayContaining(['etfSplit', 'etfReverseSplit']))
    // 00 code with equity type → divergence.
    const d2 = normalizeOfficialCorporateActions({ code: '0050', market: 'twse', window: WIN, sources: sourcesFrom(), identity: { ...idFor('0050'), security_type: 'equity' } })
    expect(d2.coverage).toBe('incomplete')
    expect(d2.certificate.identity_proven).toBe(false)
    expect(d2.certificate.reason_codes).toContain('identity:type-code-divergence')
    // 00 code with etf type → consistent identity_proven, but ETF axes unsupported → still incomplete (honest gap).
    const etf = normalizeOfficialCorporateActions({ code: '0050', market: 'twse', window: WIN, sources: sourcesFrom(), identity: { ...idFor('0050'), security_type: 'etf' } })
    expect(etf.coverage).toBe('incomplete')
    expect(etf.certificate.identity_proven).toBe(true) // consistent type, only the ETF axes gap remains
    expect(etf.certificate.unsupported_actions).toEqual(expect.arrayContaining(['etfSplit', 'etfReverseSplit']))
  })
  it('identity dates must be REAL Gregorian, cover the window (R4-2)', () => {
    const base = (identity) => normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: sourcesFrom(), identity }).coverage
    expect(base({ ...idFor('1101'), valid_from: '0000-00-00' })).toBe('incomplete') // not a calendar date
    expect(base({ ...idFor('1101'), valid_through: '9999-99-99' })).toBe('incomplete')
    expect(base({ ...idFor('1101'), valid_through: '2025-7-1' })).toBe('incomplete') // non-pad → not valid calendar
    expect(base({ ...idFor('1101'), valid_through: '2025-07-15' })).toBe('incomplete') // valid but earlier than asOf 2025-07-31
    expect(base(idFor('1101'))).toBe('complete')
  })
  it('toFactorEvents binds coverage inseparably (R4-3)', () => {
    const incompleteResult = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: sourcesFrom(), identity: null }) // no identity → incomplete
    expect(incompleteResult.coverage).toBe('incomplete')
    expect(incompleteResult.events.length).toBe(2) // best-effort events still present
    const fi = toFactorEvents(incompleteResult)
    expect(fi.coverage).toBe('incomplete') // caller cannot silently get 'complete'
    // feeding coverage through the chain propagates incompleteness
    const chain = computeFactorChainReturn({ rawRows: [{ date: '2024-06-28', open: 34.5, close: 34.2 }, { date: '2024-07-05', open: 33.4, close: 33.5 }], joinDate: '2024-06-27', asOfDate: '2024-07-05', events: fi.events, coverage: fi.coverage })
    expect(chain.coverage).toBe('incomplete')
  })
  it('out-of-window UNATTRIBUTABLE (233O) row is skipped regardless (R4-4)', () => {
    const w = { startDate: '2024-01-01', asOfDate: '2024-12-31' }
    const out233O = ['115年07月01日', '233O', 'x', '50.00', '49.00', '1', '息', '', '', '49.00', '49.00', '', '', '', ''] // 2026 (out of window) + invalid code
    const sources = sourcesFrom({ win: w, tables: { ...tablesOf(), dividendRights: { fields: FIXTURE.dividendRights.fields, data: [out233O] } } })
    const { coverage } = normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: w, sources, identity: idFor('1101') })
    expect(coverage).toBe('complete') // out-of-window invalid-code row skipped, not degraded
  })
  it('null/non-object window or sources fail closed, never throw (R4-5)', () => {
    expect(() => normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: null, sources: null, identity: idFor('1101') })).not.toThrow()
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: null, sources: null, identity: idFor('1101') }).coverage).toBe('incomplete')
    expect(normalizeOfficialCorporateActions({ code: '1101', market: 'twse', window: WIN, sources: { dividendRights: 'garbage' }, identity: idFor('1101') }).coverage).toBe('incomplete')
  })
  it('endpoint manifest is DEEP-frozen — path (SSRF) + requiredFields (schema bypass) immutable (Codex R5)', () => {
    expect(Object.isFrozen(OFFICIAL_EVENT_ENDPOINTS)).toBe(true)
    expect(Object.isFrozen(OFFICIAL_EVENT_ENDPOINTS.dividendRights)).toBe(true)
    expect(Object.isFrozen(OFFICIAL_EVENT_ENDPOINTS.dividendRights.requiredFields)).toBe(true)
    const originalPath = OFFICIAL_EVENT_ENDPOINTS.dividendRights.path
    const originalLen = OFFICIAL_EVENT_ENDPOINTS.dividendRights.requiredFields.length
    try { OFFICIAL_EVENT_ENDPOINTS.dividendRights.path = 'http://127.0.0.1:9999/x' } catch { /* frozen throws in strict */ }
    try { OFFICIAL_EVENT_ENDPOINTS.dividendRights.requiredFields.length = 0 } catch { /* frozen */ }
    expect(OFFICIAL_EVENT_ENDPOINTS.dividendRights.path).toBe(originalPath)
    expect(OFFICIAL_EVENT_ENDPOINTS.dividendRights.requiredFields.length).toBe(originalLen)
    // The URL builder still resolves the real TWSE host, not a repointed one.
    expect(buildOfficialEventUrl('dividendRights', { startDate: '2024-07-01', endDate: '2024-07-31' }).url).toContain('twse.com.tw/rwd/zh/exRight/TWT49U')
  })
})

describe('OFFICIAL_ACTION_FAMILIES contract', () => {
  it('is the frozen 5-family set incl both ETF unit-change axes', () => {
    expect(OFFICIAL_ACTION_FAMILIES).toEqual(['dividendRights', 'capitalReduction', 'parValueChange', 'etfSplit', 'etfReverseSplit'])
  })
})
