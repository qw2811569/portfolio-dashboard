// @ts-check
/**
 * Archive → ratio projection (PR-HPI-2b): the four current-only table grammars against the
 * real captures, and the v20 projection rules (last capture before the effective date,
 * revision → revisedFrom, disappearance → cancelled, tie-break by captureSeq).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  PREANNOUNCEMENT_TABLE_FIELDS,
  createArchiveRatioResolver,
  parsePreannouncementCapture,
  projectPreannouncement,
  tablesFor,
  timesThousand,
} from '../../../api/_lib/corporate-action-preannouncement-projection.js'
import { getCaptureKey, sha256Hex } from '../../../api/_lib/corporate-action-preannouncements-store.js'
import { validateArchiveResult } from '../../../api/_lib/quantity-action-certificates.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const readText = (name) => readFileSync(path.join(here, '../../fixtures/corporate-actions', name), 'utf8')

describe('preannouncement projection · table grammars against the real captures', () => {
  it('TWTC9U (2026-09-10 capture): 00662 split 5.00000000 resuming 2026-11-17', () => {
    const rows = parsePreannouncementCapture('TWTC9U', readText('twse/twtc9u-current.json'))
    expect(rows).toContainEqual(expect.objectContaining({ code: '00662', family: 'split', effectiveDate: '2026-11-17', haltDate: '2026-11-11', ratio: '5.00000000' }))
  })
  it('TWTB7U (2026-09-10 capture): 6949 par 10.00 → 0.50, 換股率 20.00000000, resuming 2026-09-07', () => {
    const rows = parsePreannouncementCapture('TWTB7U', readText('twse/twtb7u-current.json'))
    expect(rows).toEqual([expect.objectContaining({ code: '6949', family: 'parValueChange', effectiveDate: '2026-09-07', haltDate: '2026-08-27', exchangeRatio: '20.00000000', oldPar: '10.00', newPar: '0.50' })])
  })
  it('decap (2026-09-11 capture): 5 rows, compact ROC dates, raw 減資換股率; 3710 resumes 2026-09-21 at 0.61648854', () => {
    const rows = parsePreannouncementCapture('decap', readText('tpex/decap-current-2026-09-11.json'))
    expect(rows).toHaveLength(5)
    expect(rows[0]).toEqual(expect.objectContaining({ code: '3710', family: 'capitalReduction', effectiveDate: '2026-09-21', haltDate: '2026-09-10', capitalReductionRatio: '0.61648854' }))
  })
  it('pvChgAnn (2026-09-11 capture): zero rows but the schema is the declared one', () => {
    expect(parsePreannouncementCapture('pvChgAnn', readText('tpex/pvchgann-current-2026-09-11.json'))).toEqual([])
    const payload = JSON.parse(readText('tpex/pvchgann-current-2026-09-11.json'))
    for (const field of PREANNOUNCEMENT_TABLE_FIELDS.pvChgAnn) expect(payload.tables[0].fields).toContain(field)
  })
  it.each([
    ['another table\'s bytes', 'decap', readText('twse/twtc9u-current.json')],
    ['a result table (not a preannouncement)', 'TWTC9U', readText('twse/twtcau-2025-05-06.json')],
    ['not JSON', 'TWTB7U', 'not json'],
    ['a TPEx table whose totalCount disagrees with the rows', 'decap', JSON.stringify({ stat: 'ok', tables: [{ ...JSON.parse(readText('tpex/decap-current-2026-09-11.json')).tables[0], totalCount: 9 }] })],
    ['a TWSE table with a duplicated field', 'TWTB7U', JSON.stringify({ ...JSON.parse(readText('twse/twtb7u-current.json')), fields: [...JSON.parse(readText('twse/twtb7u-current.json')).fields.slice(0, -1), '名稱'] })],
  ])('%s parses to null (contributes nothing)', (_label, table, body) => {
    expect(parsePreannouncementCapture(table, body)).toBeNull()
  })
  it('timesThousand shifts the decimal point exactly, on §1 raw tokens only (Codex R2: no trim, digit groups only as 1,000)', () => {
    expect(timesThousand('0.61648854')).toBe('616.48854')
    expect(timesThousand('0.9')).toBe('900')
    expect(timesThousand('1')).toBe('1000')
    expect(timesThousand('1.23456')).toBe('1234.56')
    expect(timesThousand('0.0005')).toBe('0.5')
    expect(timesThousand('+1,000.5')).toBe('1000500')
    for (const bad of ['1 000', '', ' 0.5 ', '0.5 ', '1,,000', '1,2', '12,34', '01', '.5', '1.', 'abc']) expect(timesThousand(bad), bad).toBeNull()
  })
  it('a quantity cell that is not a §1 raw token is null in the parsed row (never laundered)', () => {
    const body = JSON.stringify({ stat: 'ok', tables: [{ title: '', subtitle: '', totalCount: 2, fields: ['代號', '名稱', '停止買賣日期', '減資換股率', '恢復買賣日期'], data: [['3710', 'x', '1150910', '1,,000', '1150921'], ['4527', 'y', '1150930', '0.9', '1151007']] }] })
    const rows = parsePreannouncementCapture('decap', body)
    expect(rows?.map((row) => [row.code, row.capitalReductionRatio])).toEqual([['3710', null], ['4527', '0.9']])
  })
  it('tablesFor names the archived tables per (market, family) and nothing for families the archive does not carry', () => {
    expect(tablesFor('twse', 'split')).toEqual(['TWTC9U'])
    expect(tablesFor('twse', 'reverseSplit')).toEqual(['TWTC9U'])
    expect(tablesFor('twse', 'parValueChange')).toEqual(['TWTB7U'])
    expect(tablesFor('tpex', 'parValueChange')).toEqual(['pvChgAnn'])
    expect(tablesFor('tpex', 'capitalReduction')).toEqual(['decap'])
    expect(tablesFor('twse', 'stockDividend')).toEqual([])
    expect(tablesFor('tpex', 'split')).toEqual([])
  })
})

describe('preannouncement projection · v20 rules over an archive double', () => {
  const twtc9u = (rows) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: rows })
  const ROW_5 = ['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', '5.00000000']
  const ROW_4 = ['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', '4.00000000']
  const OTHER = ['115/11/11', '00757', '統一FANG+', '分割', '115/11/17', '3.00000000']
  const LOC = { market: 'twse', table: 'TWTC9U' }
  const capture = (capturedDate, seq, body, at = `${capturedDate}T0${seq}:00:00.000Z`) => ({
    entry: { captureSeq: String(seq).padStart(4, '0'), capturedAt: at, runId: 'r', contentSha256: sha256Hex(body), objectKey: getCaptureKey({ ...LOC, capturedDate }, sha256Hex(body)) },
    body,
  })
  const archive = (byDay) => ({
    listCommittedCapturesImpl: async ({ market, table, capturedDate }) => (market === 'twse' && table === 'TWTC9U' ? (byDay[capturedDate] ?? []) : []),
  })
  const query = (capturedDates) => ({ market: 'twse', code: '00662', family: 'split', effectiveDate: '2026-11-17', capturedDates })

  it('found: the last capture before the effective date carries the ratio; captures on/after the effective date are ignored', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([ROW_5]))
    const day2 = capture('2026-11-13', 1, twtc9u([ROW_5, OTHER]))
    const late = capture('2026-11-17', 1, twtc9u([ROW_4])) // the effective date itself: not consulted
    const result = await projectPreannouncement(query(['2026-11-12', '2026-11-13', '2026-11-17']), archive({ '2026-11-12': [day1], '2026-11-13': [day2], '2026-11-17': [late] }))
    expect(result).toEqual({ status: 'found', archived: expect.objectContaining({ code: '00662', family: 'split', effectiveDate: '2026-11-17', ratio: '5.00000000', objectKey: day2.entry.objectKey, capturedDate: '2026-11-13', revisedFrom: null }) })
  })
  it('revision: a ratio that changes between captures → the last wins and revisedFrom names the previous committed capture', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([ROW_5]))
    const day2 = capture('2026-11-13', 1, twtc9u([ROW_4]))
    const day3 = capture('2026-11-14', 1, twtc9u([ROW_4]))
    const result = await projectPreannouncement(query(['2026-11-12', '2026-11-13', '2026-11-14']), archive({ '2026-11-12': [day1], '2026-11-13': [day2], '2026-11-14': [day3] }))
    expect(result).toEqual({ status: 'found', archived: expect.objectContaining({ ratio: '4.00000000', objectKey: day3.entry.objectKey, revisedFrom: day1.entry.objectKey }) })
  })
  it('cancellation: the row disappears in a later capture before the effective date → cancelled, naming the last capture that carried it', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([ROW_5]))
    const day2 = capture('2026-11-13', 1, twtc9u([OTHER]))
    const result = await projectPreannouncement(query(['2026-11-12', '2026-11-13']), archive({ '2026-11-12': [day1], '2026-11-13': [day2] }))
    expect(result).toEqual({ status: 'cancelled', lastSeen: expect.objectContaining({ ratio: '5.00000000', objectKey: day1.entry.objectKey }), cancelledBy: day2.entry.objectKey })
    // a row that comes BACK after a cancellation is found again, revised from the capture that cancelled it (Codex R2)
    const day3 = capture('2026-11-14', 1, twtc9u([ROW_5]))
    const back = await projectPreannouncement(query(['2026-11-12', '2026-11-13', '2026-11-14']), archive({ '2026-11-12': [day1], '2026-11-13': [day2], '2026-11-14': [day3] }))
    expect(back).toEqual({ status: 'found', archived: expect.objectContaining({ objectKey: day3.entry.objectKey, revisedFrom: day2.entry.objectKey }) })
  })
  it('absent: no capture carries the row; a family the archive does not carry is absent without consulting the store', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([OTHER]))
    expect(await projectPreannouncement(query(['2026-11-12']), archive({ '2026-11-12': [day1] }))).toEqual({ status: 'absent' })
    expect(await projectPreannouncement({ ...query(['2026-11-12']), family: 'stockDividend' }, { listCommittedCapturesImpl: async () => { throw new Error('must not be consulted') } })).toEqual({ status: 'absent' })
  })
  it('same day, two captures: INDEX order decides even when capturedAt runs backwards (Codex R2); a capture that is not the table contributes nothing', async () => {
    const at = '2026-11-12T01:00:00.000Z'
    const first = capture('2026-11-12', 1, twtc9u([ROW_5]), '2026-11-12T05:00:00.000Z') // a later clock that committed FIRST
    const second = capture('2026-11-12', 2, twtc9u([ROW_4]), at)
    const garbage = capture('2026-11-12', 3, '{"stat":"ok","tables":[]}', '2026-11-12T02:00:00.000Z')
    const result = await projectPreannouncement(query(['2026-11-12']), archive({ '2026-11-12': [second, garbage, first] })) // unsorted on purpose
    expect(result).toEqual({ status: 'found', archived: expect.objectContaining({ ratio: '4.00000000', objectKey: second.entry.objectKey, captureSeq: '0002', revisedFrom: first.entry.objectKey }) })
  })
  it('the resolver answers the certificate contract (tuple + content-addressed key), and validateArchiveResult accepts it', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([ROW_5]))
    const resolver = createArchiveRatioResolver({ market: 'twse', capturedDatesFor: () => ['2026-11-12'] }, archive({ '2026-11-12': [day1] }))
    const answer = await resolver({ code: '00662', family: 'split', effectiveDate: '2026-11-17' })
    expect(answer).toEqual({ code: '00662', family: 'split', effectiveDate: '2026-11-17', objectKey: day1.entry.objectKey, revisedFrom: null, ratio: '5.00000000' })
    expect(validateArchiveResult(answer, { code: '00662', family: 'split', effectiveDate: '2026-11-17' })).toEqual({ ok: true, archived: answer })
    expect(await resolver({ code: '00662', family: 'split', effectiveDate: '2026-11-18' })).toBeNull()
    // a CANCELLED row is not a ratio either (ledger m16): the archive last said "gone"
    const day2gone = capture('2026-11-13', 1, twtc9u([OTHER]))
    const cancelledResolver = createArchiveRatioResolver({ market: 'twse', capturedDatesFor: () => ['2026-11-12', '2026-11-13'] }, archive({ '2026-11-12': [day1], '2026-11-13': [day2gone] }))
    expect(await cancelledResolver({ code: '00662', family: 'split', effectiveDate: '2026-11-17' })).toBeNull()
    // TPEx capital reduction: the raw 減資換股率 becomes 每壹仟股換發新股票 by an exact decimal shift
    const decapBody = readText('tpex/decap-current-2026-09-11.json')
    const decapCapture = { entry: { captureSeq: '0001', capturedAt: '2026-09-11T01:25:09.000Z', runId: 'r', contentSha256: sha256Hex(decapBody), objectKey: getCaptureKey({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, sha256Hex(decapBody)) }, body: decapBody }
    const tpex = createArchiveRatioResolver({ market: 'tpex', capturedDatesFor: () => ['2026-09-11'] }, { listCommittedCapturesImpl: async ({ table }) => (table === 'decap' ? [decapCapture] : []) })
    expect(await tpex({ code: '3710', family: 'capitalReduction', effectiveDate: '2026-09-21' })).toEqual({ code: '3710', family: 'capitalReduction', effectiveDate: '2026-09-21', objectKey: decapCapture.entry.objectKey, revisedFrom: null, newSharesPerThousand: '616.48854' })
  })
})

describe('preannouncement projection · capture-level §1 grammar (Codex R4 P1-B: the PARSERS, not just the helper)', () => {
  const twtc9u = (ratio) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: [['115/11/11', '00662', 'x', '分割', '115/11/17', ratio]] })
  const twtb7u = (ratio) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', '股票代號', '名稱', '恢復買賣日期', '變更股票面額換股率', '變更前面額', '變更後面額'], data: [['115/08/27', '6949', 'x', '115/09/07', ratio, '10.00', '0.50']] })
  const pvchgann = (ratio) => JSON.stringify({ stat: 'ok', tables: [{ title: '', subtitle: '', totalCount: 1, fields: ['證券代號', '證券名稱', '停止買賣日期', '變更股票面額換股率', '變更前股票面額', '變更後股票面額', '恢復買賣日期'], data: [['6949', 'x', '1150827', ratio, '10.00', '0.50', '1150907']] }] })
  const decap = (ratio) => JSON.stringify({ stat: 'ok', tables: [{ title: '', subtitle: '', totalCount: 1, fields: ['代號', '名稱', '停止買賣日期', '減資換股率', '恢復買賣日期'], data: [['3710', 'x', '1150910', ratio, '1150921']] }] })
  const tokenOf = { TWTC9U: (row) => row.ratio, TWTB7U: (row) => row.exchangeRatio, pvChgAnn: (row) => row.exchangeRatio, decap: (row) => row.capitalReductionRatio }
  const bodyOf = { TWTC9U: twtc9u, TWTB7U: twtb7u, pvChgAnn: pvchgann, decap }
  it.each([
    ['a plain token', '0.61648854', '0.61648854'],
    ['a legal comma group', '1,000.5', '1,000.5'],
    ['outer whitespace', ' 0.5 ', null],
    ['trailing whitespace', '0.5 ', null],
    ['a loose comma group', '1,,000', null],
    ['a wrong comma group', '12,34', null],
    ['a leading zero', '01', null],
    ['a bare fraction', '.5', null],
  ])('every table: %s → %s', (_label, raw, expected) => {
    for (const table of ['TWTC9U', 'TWTB7U', 'pvChgAnn', 'decap']) {
      const rows = parsePreannouncementCapture(table, bodyOf[table](raw))
      expect(rows, table).toHaveLength(1)
      expect(tokenOf[table](rows[0]), `${table} ${JSON.stringify(raw)}`).toBe(expected)
    }
  })
})

describe('preannouncement projection · duplicates are AMBIGUOUS, the halt date is not a revision (Codex R6 P1 / P2)', () => {
  const twtc9u = (rows) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: rows })
  const ROW = (ratio, halt = '115/11/11') => [halt, '00662', '富邦NASDAQ', '分割', '115/11/17', ratio]
  const LOC = { market: 'twse', table: 'TWTC9U' }
  const capture = (capturedDate, seq, body) => ({
    entry: { captureSeq: String(seq).padStart(4, '0'), capturedAt: `${capturedDate}T0${seq}:00:00.000Z`, runId: 'r', contentSha256: sha256Hex(body), objectKey: getCaptureKey({ ...LOC, capturedDate }, sha256Hex(body)) },
    body,
  })
  const archive = (byDay) => ({ listCommittedCapturesImpl: async ({ market, table, capturedDate }) => (market === 'twse' && table === 'TWTC9U' ? (byDay[capturedDate] ?? []) : []) })
  const query = (days) => ({ market: 'twse', code: '00662', family: 'split', effectiveDate: '2026-11-17', capturedDates: days })

  it.each([
    ['two rows with DIFFERENT factors', [ROW('2.00000000'), ROW('4.00000000')]],
    ['two rows with the SAME factor', [ROW('5.00000000'), ROW('5.00000000')]],
    ['the same two rows in reverse order', [ROW('4.00000000'), ROW('2.00000000')]],
  ])('%s for one (code, family, effectiveDate) → ambiguous, never the first row, order-independent', async (_label, rows) => {
    const day = capture('2026-11-12', 1, twtc9u(rows))
    const result = await projectPreannouncement(query(['2026-11-12']), archive({ '2026-11-12': [day] }))
    expect(result).toMatchObject({ status: 'ambiguous', ambiguousIn: day.entry.objectKey, lastSeen: null })
    expect(result.status === 'ambiguous' ? [...result.candidates.map((candidate) => candidate.ratio)].sort() : null).toEqual([...rows.map((row) => row[5])].sort()) // canonical order, not response order
    // the resolver answers null → the certificate stays incomplete
    const resolver = createArchiveRatioResolver({ market: 'twse', capturedDatesFor: () => ['2026-11-12'] }, archive({ '2026-11-12': [day] }))
    expect(await resolver({ code: '00662', family: 'split', effectiveDate: '2026-11-17' })).toBeNull()
  })

  it('an ambiguous capture after a clean one muddles the row until a later single-row capture, which is revised from the muddling capture', async () => {
    const clean = capture('2026-11-12', 1, twtc9u([ROW('5.00000000')]))
    const muddled = capture('2026-11-13', 1, twtc9u([ROW('5.00000000'), ROW('4.00000000')]))
    const after = capture('2026-11-14', 1, twtc9u([ROW('4.00000000')]))
    expect(await projectPreannouncement(query(['2026-11-12', '2026-11-13']), archive({ '2026-11-12': [clean], '2026-11-13': [muddled] }))).toMatchObject({ status: 'ambiguous', ambiguousIn: muddled.entry.objectKey, lastSeen: expect.objectContaining({ objectKey: clean.entry.objectKey }) })
    expect(await projectPreannouncement(query(['2026-11-12', '2026-11-13', '2026-11-14']), archive({ '2026-11-12': [clean], '2026-11-13': [muddled], '2026-11-14': [after] }))).toMatchObject({ status: 'found', archived: expect.objectContaining({ ratio: '4.00000000', revisedFrom: muddled.entry.objectKey }) })
  })

  it('a halt-date change with the same quantity is NOT a revision (decision v22: quantity or presence only)', async () => {
    const day1 = capture('2026-11-12', 1, twtc9u([ROW('5.00000000', '115/11/11')]))
    const day2 = capture('2026-11-13', 1, twtc9u([ROW('5.00000000', '115/11/12')]))
    const result = await projectPreannouncement(query(['2026-11-12', '2026-11-13']), archive({ '2026-11-12': [day1], '2026-11-13': [day2] }))
    expect(result).toMatchObject({ status: 'found', archived: expect.objectContaining({ ratio: '5.00000000', haltDate: '2026-11-12', objectKey: day2.entry.objectKey, revisedFrom: null }) })
    // while a ratio change IS
    const day3 = capture('2026-11-14', 1, twtc9u([ROW('4.00000000', '115/11/12')]))
    const revised = await projectPreannouncement(query(['2026-11-12', '2026-11-13', '2026-11-14']), archive({ '2026-11-12': [day1], '2026-11-13': [day2], '2026-11-14': [day3] }))
    // Codex R8 P1-B: A→A→B is revised from the LAST STATE CHANGE (the first A), not the latest unchanged snapshot
    expect(revised).toMatchObject({ status: 'found', archived: expect.objectContaining({ ratio: '4.00000000', revisedFrom: day1.entry.objectKey }) })
  })

  it('candidates of an ambiguous capture are listed in a canonical order, whatever the response order (Codex R8 P2-A)', async () => {
    const forward = capture('2026-11-12', 1, twtc9u([ROW('2.00000000'), ROW('4.00000000')]))
    const reversed = capture('2026-11-12', 1, twtc9u([ROW('4.00000000'), ROW('2.00000000')]))
    const a = await projectPreannouncement(query(['2026-11-12']), archive({ '2026-11-12': [forward] }))
    const b = await projectPreannouncement(query(['2026-11-12']), archive({ '2026-11-12': [reversed] }))
    expect(a.status).toBe('ambiguous')
    expect(a.status === 'ambiguous' && b.status === 'ambiguous' ? [a.candidates, b.candidates] : null).toEqual([b.status === 'ambiguous' ? b.candidates : null, b.status === 'ambiguous' ? b.candidates : null])
  })
})

describe('preannouncement projection · the full state machine (Codex R8 ruling): revisedFrom / cancelledBy point at the last capture that changed quantity or presence', () => {
  const twtc9u = (rows) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: rows })
  const ROW = (ratio) => ['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', ratio]
  const LOC = { market: 'twse', table: 'TWTC9U' }
  const day = (n) => `2026-11-${String(10 + n).padStart(2, '0')}`
  const cap = (n, rows) => {
    const body = twtc9u(rows)
    return { entry: { captureSeq: '0001', capturedAt: `${day(n)}T01:00:00.000Z`, runId: 'r', contentSha256: sha256Hex(body), objectKey: getCaptureKey({ ...LOC, capturedDate: day(n) }, sha256Hex(body)) }, body }
  }
  const run = async (captures) => {
    const byDay = Object.fromEntries(captures.map((c, i) => [day(i + 1), [c]]))
    return projectPreannouncement({ market: 'twse', code: '00662', family: 'split', effectiveDate: '2026-11-17', capturedDates: Object.keys(byDay) }, { listCommittedCapturesImpl: async ({ table, capturedDate }) => (table === 'TWTC9U' ? (byDay[capturedDate] ?? []) : []) })
  }
  const A = () => [ROW('5.00000000')]
  const B = () => [ROW('4.00000000')]
  const C = () => [ROW('3.00000000')]
  const DUP = () => [ROW('5.00000000'), ROW('4.00000000')]
  const DUP2 = () => [ROW('4.00000000'), ROW('5.00000000')] // same candidate set, other order
  const DUP3 = () => [ROW('5.00000000'), ROW('3.00000000')]
  const GONE = () => []

  it('A → A → B: B is revised from the first A; A → B → B keeps A; A → B → B → C points at B', async () => {
    const [a1, a2, b3] = [cap(1, A()), cap(2, A()), cap(3, B())]
    expect((await run([a1, a2, b3]))).toMatchObject({ status: 'found', archived: expect.objectContaining({ objectKey: b3.entry.objectKey, revisedFrom: a1.entry.objectKey }) })
    const [a, b1, b2, c] = [cap(1, A()), cap(2, B()), cap(3, B()), cap(4, C())]
    expect((await run([a, b1, b2]))).toMatchObject({ status: 'found', archived: expect.objectContaining({ objectKey: b2.entry.objectKey, revisedFrom: a.entry.objectKey }) })
    expect((await run([a, b1, b2, c]))).toMatchObject({ status: 'found', archived: expect.objectContaining({ objectKey: c.entry.objectKey, revisedFrom: b1.entry.objectKey }) })
  })

  it('ambiguous → gone is CANCELLED by the gone capture; found → ambiguous → gone too; ambiguous → gone → clean is revised from the gone capture', async () => {
    const [dup, gone, clean] = [cap(1, DUP()), cap(2, GONE()), cap(3, A())]
    expect(await run([dup, gone])).toMatchObject({ status: 'cancelled', cancelledBy: gone.entry.objectKey, lastSeen: null })
    const [a, dup2, gone2] = [cap(1, A()), cap(2, DUP()), cap(3, GONE())]
    expect(await run([a, dup2, gone2])).toMatchObject({ status: 'cancelled', cancelledBy: gone2.entry.objectKey, lastSeen: expect.objectContaining({ objectKey: a.entry.objectKey }) })
    expect(await run([dup, gone, clean])).toMatchObject({ status: 'found', archived: expect.objectContaining({ revisedFrom: gone.entry.objectKey }) })
    // and the symmetric found → gone → clean still points at the gone capture
    const [a3, gone3, clean3] = [cap(1, A()), cap(2, GONE()), cap(3, A())]
    expect(await run([a3, gone3, clean3])).toMatchObject({ status: 'found', archived: expect.objectContaining({ revisedFrom: gone3.entry.objectKey }) })
  })

  it('ambiguous → ambiguous with the SAME candidate set is not a state change (ambiguousIn stays); a different set is', async () => {
    const [d1, d2, d3] = [cap(1, DUP()), cap(2, DUP2()), cap(3, DUP3())]
    expect(await run([d1, d2])).toMatchObject({ status: 'ambiguous', ambiguousIn: d1.entry.objectKey })
    expect(await run([d1, d2, d3])).toMatchObject({ status: 'ambiguous', ambiguousIn: d3.entry.objectKey })
    // and coming clean after the same-set repeat is revised from the FIRST muddling capture
    const clean = cap(3, A())
    expect(await run([d1, d2, clean])).toMatchObject({ status: 'found', archived: expect.objectContaining({ revisedFrom: d1.entry.objectKey }) })
  })

  it('Codex R10 P1-A: an ambiguous set that only moved its HALT DATE is the same ambiguous state — ambiguousIn stays, and coming clean is revised from the FIRST ambiguous capture', async () => {
    const DUP_HALT = (halt) => [['115/11/' + halt, '00662', '富邦NASDAQ', '分割', '115/11/17', '5.00000000'], ['115/11/' + halt, '00662', '富邦NASDAQ', '分割', '115/11/17', '4.00000000']]
    const [d1, d2, clean] = [cap(1, DUP_HALT('11')), cap(2, DUP_HALT('12')), cap(3, B())]
    expect(await run([d1, d2])).toMatchObject({ status: 'ambiguous', ambiguousIn: d1.entry.objectKey })
    expect(await run([d1, d2, clean])).toMatchObject({ status: 'found', archived: expect.objectContaining({ revisedFrom: d1.entry.objectKey }) })
    // the returned candidates still carry the latest halt date (payload), identity is quantity-only
    const r = await run([d1, d2])
    expect(r.status === 'ambiguous' ? r.candidates.map((candidate) => candidate.haltDate) : null).toEqual(['2026-11-11', '2026-11-11']) // the FIRST ambiguous capture's payload (no state change since)
  })

  it('cancelled → gone keeps the original cancelledBy; cancelled → ambiguous keeps lastSeen; absent → gone stays absent', async () => {
    const [a, g1, g2] = [cap(1, A()), cap(2, GONE()), cap(3, GONE())]
    expect(await run([a, g1, g2])).toMatchObject({ status: 'cancelled', cancelledBy: g1.entry.objectKey })
    const dup = cap(3, DUP())
    expect(await run([a, g1, dup])).toMatchObject({ status: 'ambiguous', ambiguousIn: dup.entry.objectKey, lastSeen: expect.objectContaining({ objectKey: a.entry.objectKey }) })
    expect(await run([cap(1, GONE()), cap(2, GONE())])).toEqual({ status: 'absent' })
  })
})

describe('preannouncement projection · quantity cells are never coerced; identity is numeric (Codex R12 P1-A / P2-A)', () => {
  it('a JSON NUMBER in a quantity cell is not a token on any table (its decimal bytes are already gone)', () => {
    const twtc9u = JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: [['115/11/11', '00662', 'x', '分割', '115/11/17', 5]] })
    const twtb7u = JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', '股票代號', '名稱', '恢復買賣日期', '變更股票面額換股率', '變更前面額', '變更後面額'], data: [['115/08/27', '6949', 'x', '115/09/07', 20, 10, 0.5]] })
    const pvchgann = JSON.stringify({ stat: 'ok', tables: [{ title: '', subtitle: '', totalCount: 1, fields: ['證券代號', '證券名稱', '停止買賣日期', '變更股票面額換股率', '變更前股票面額', '變更後股票面額', '恢復買賣日期'], data: [['6949', 'x', '1150827', 20, 10, 0.5, '1150907']] }] })
    const decap = JSON.stringify({ stat: 'ok', tables: [{ title: '', subtitle: '', totalCount: 1, fields: ['代號', '名稱', '停止買賣日期', '減資換股率', '恢復買賣日期'], data: [['3710', 'x', '1150910', 0.61648854, '1150921']] }] })
    expect(parsePreannouncementCapture('TWTC9U', twtc9u)?.[0]).toMatchObject({ code: '00662', ratio: null })
    expect(parsePreannouncementCapture('TWTB7U', twtb7u)?.[0]).toMatchObject({ code: '6949', exchangeRatio: null, oldPar: null, newPar: null })
    expect(parsePreannouncementCapture('pvChgAnn', pvchgann)?.[0]).toMatchObject({ code: '6949', exchangeRatio: null, oldPar: null, newPar: null })
    expect(parsePreannouncementCapture('decap', decap)?.[0]).toMatchObject({ code: '3710', capitalReductionRatio: null })
  })

  const twtc9u = (rows) => JSON.stringify({ stat: 'OK', fields: ['停止買賣日期', 'ETF代號', '名稱', '分割(反分割)', '恢復買賣日期', '分割(反分割)比率'], data: rows })
  const ROW = (ratio) => ['115/11/11', '00662', '富邦NASDAQ', '分割', '115/11/17', ratio]
  const LOC = { market: 'twse', table: 'TWTC9U' }
  const day = (n) => `2026-11-${String(10 + n).padStart(2, '0')}`
  const cap = (n, rows) => {
    const body = twtc9u(rows)
    return { entry: { captureSeq: '0001', capturedAt: `${day(n)}T01:00:00.000Z`, runId: 'r', contentSha256: sha256Hex(body), objectKey: getCaptureKey({ ...LOC, capturedDate: day(n) }, sha256Hex(body)) }, body }
  }
  const run = async (captures) => {
    const byDay = Object.fromEntries(captures.map((c, i) => [day(i + 1), [c]]))
    return projectPreannouncement({ market: 'twse', code: '00662', family: 'split', effectiveDate: '2026-11-17', capturedDates: Object.keys(byDay) }, { listCommittedCapturesImpl: async ({ table, capturedDate }) => (table === 'TWTC9U' ? (byDay[capturedDate] ?? []) : []) })
  }
  it('`5` → `5.0` → `+5.000` is one quantity: no revision; a numerically different value is', async () => {
    const [a, b, c] = [cap(1, [ROW('5')]), cap(2, [ROW('5.0')]), cap(3, [ROW('+5.000')])]
    const same = await run([a, b, c])
    expect(same).toMatchObject({ status: 'found', archived: expect.objectContaining({ ratio: '+5.000', objectKey: c.entry.objectKey, revisedFrom: null }) }) // raw payload kept, no state change
    const d = cap(4, [ROW('5.5')])
    expect(await run([a, b, c, d])).toMatchObject({ status: 'found', archived: expect.objectContaining({ ratio: '5.5', revisedFrom: a.entry.objectKey }) })
  })
  it('Codex R14 P2-A: two presentations of the SAME quantity in one ambiguous capture are listed in a canonical order whatever the response order', async () => {
    const forward = cap(1, [ROW('5'), ROW('5.0')])
    const reversed = cap(1, [ROW('5.0'), ROW('5')])
    const a = await run([forward])
    const b = await run([reversed])
    expect(a.status).toBe('ambiguous')
    const ratiosA = a.status === 'ambiguous' ? a.candidates.map((candidate) => candidate.ratio) : null
    const ratiosB = b.status === 'ambiguous' ? b.candidates.map((candidate) => candidate.ratio) : null
    expect(ratiosA).toEqual(ratiosB)
    expect([...ratiosA].sort()).toEqual(['5', '5.0'])
    // and the two are ONE ambiguous state (numeric identity), so a restatement in the other order is not a change
    expect(await run([forward, cap(2, [ROW('5.0'), ROW('5')])])).toMatchObject({ status: 'ambiguous', ambiguousIn: forward.entry.objectKey })
  })

  it('Codex R16 m69: two rows with the SAME ratio text and only a different haltDate are still listed in one canonical order whatever the response order', async () => {
    const withHalt = (ratio, halt) => [halt, '00662', '富邦NASDAQ', '分割', '115/11/17', ratio]
    const forward = cap(1, [withHalt('5', '115/11/10'), withHalt('5', '115/11/11')])
    const reversed = cap(1, [withHalt('5', '115/11/11'), withHalt('5', '115/11/10')])
    const a = await run([forward])
    const b = await run([reversed])
    expect(a.status).toBe('ambiguous')
    const shape = (result) => (result.status === 'ambiguous' ? result.candidates.map((candidate) => [candidate.ratio, candidate.haltDate]) : null)
    expect(shape(a)).toEqual(shape(b)) // numeric identity AND raw ratio tie → the raw-payload hash (haltDate included) still orders them
    expect([...shape(a)].sort()).toEqual([['5', '2026-11-10'], ['5', '2026-11-11']])
    // the two restatements are ONE ambiguous state (numeric identity only; haltDate is not a quantity)
    expect(await run([forward, cap(2, [withHalt('5', '115/11/11'), withHalt('5', '115/11/10')])])).toMatchObject({ status: 'ambiguous', ambiguousIn: forward.entry.objectKey })
  })

  it('an ambiguous set `{5, 4}` restated as `{5.0, 4.00}` is the same ambiguous state', async () => {
    const [d1, d2] = [cap(1, [ROW('5'), ROW('4')]), cap(2, [ROW('5.0'), ROW('4.00')])]
    expect(await run([d1, d2])).toMatchObject({ status: 'ambiguous', ambiguousIn: d1.entry.objectKey })
    const d3 = cap(3, [ROW('5.0'), ROW('4.5')])
    expect(await run([d1, d2, d3])).toMatchObject({ status: 'ambiguous', ambiguousIn: d3.entry.objectKey })
  })
})
