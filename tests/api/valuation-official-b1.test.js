// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  B1_SCHEMA,
  datum,
  dayKeys,
  humanDate,
  multipleToken,
  officialDate,
  parseOfficialPayload,
  projectHistories,
  projectIdentity,
  projectOfficialPe,
  rawHash,
} from '../../api/_lib/valuation-official-b1.js'
import {
  OFFICIAL_MIN_SPACING_MS,
  createOfficialCollector,
  officialRequest,
} from '../../api/_lib/valuation-raw-ledger.js'
import { runOfficialBackfill } from '../../api/_lib/valuation-official-backfill.js'
import { computeValuationRulers, resolveMultipleWindow } from '../../src/lib/valuationRulers.js'
import { _getOfficialDailyLimiterStateForTest } from '../../api/_lib/twse-official-daily-limiter.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'

const fixtures = resolve('tests/fixtures/valuation-official-b1')
const date = '2026-10-14'
const roots = []
const newRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), 'b1-test-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
beforeEach(() => _resetRetrySpacingForTest())
// Fake provider clock: a sleep resolves on a later macrotask and only then moves time.
const fakeClock = () => {
  const clock = { t: 0, sleeps: [] }
  clock.now = () => clock.t
  clock.sleep = (ms) =>
    new Promise((resolve) =>
      setImmediate(() => {
        clock.sleeps.push(ms)
        clock.t += ms
        resolve()
      })
    )
  return clock
}
const collector = (options) => createOfficialCollector({ clock: fakeClock(), ...options })
const proof = (fields) => {
  const rawBytes = JSON.stringify(fields)
  return { ...fields, verified: true, rawBytes, rawHash: rawHash(rawBytes) }
}
const raw = (name) => readFile(join(fixtures, name), 'utf8')
const request = (market = 'TWSE', kind = 'history', day = date) =>
  officialRequest(market, kind, day)
const evidence = (totalRows = 3) => ({
  complete: true,
  pageCount: 1,
  expectedPageCount: 1,
  totalRows,
  truncated: false,
})
const response = async (file = 'twse-history-20261014.json') => ({
  bytes: await raw(file),
  httpStatus: 200,
  evidence: evidence(),
})
const calendar = (days = [date], market = 'TWSE') => {
  const core = {
    market,
    version: 'synthetic-v1',
    source: 'synthetic-calendar',
    days: days.map((date) => ({ date, status: 'open' })),
  }
  const rawBytes = JSON.stringify(core)
  return { ...core, verified: true, rawHash: rawHash(rawBytes), rawBytes }
}
const payload = async (file = 'twse-history-20261014.json') => JSON.parse(await raw(file))
const parsed = async (market = 'TWSE', kind = 'history') => {
  const file =
    kind === 'history'
      ? market === 'TWSE'
        ? 'twse-history-20261014.json'
        : 'tpex-history.json'
      : `${market.toLowerCase()}-${kind}.json`
  return parseOfficialPayload(await payload(file), request(market, kind))
}
const projection = (chunks, cal = calendar(), code = '1101', absences = []) =>
  projectHistories({
    code,
    market: cal.market,
    start: cal.days[0].date,
    end: cal.days.at(-1).date,
    calendar: cal,
    chunks,
    absences,
  })

it('sealed fixture hashes are independently checked without rewriting bytes', async () => {
  for (const line of (await raw('SHA256SUMS')).trim().split('\n')) {
    const [hash, file] = line.split('  ')
    expect(
      createHash('sha256')
        .update(await readFile(join(fixtures, file)))
        .digest('hex')
    ).toBe(hash)
  }
})
it.each([
  ['115/10/14', date],
  ['20261014', date],
  ['1151014', date],
  ['0901219', '2001-12-19'],
  ['1150230', null],
  ['1151301', null],
  ['115101', null],
  ['2026-02-30', null],
  ['20261301', null],
  ['', null],
])('strict official date %s', (input, expected) => expect(officialDate(input)).toBe(expected))
it('human date always has year and weekday', () => expect(humanDate(date)).toBe('2026-10-14(Wed)'))
it.each([
  ['-', 'official-dash', '-'],
  ['0.00', 'official-zero', 0],
  ['-1', 'official-nonpositive', -1],
  ['1,001.00', 'valid', 1001],
  ['60.001', 'valid', 60.001],
  ['', 'blank-token', null],
  [null, 'unknown-token', null],
  ['Infinity', 'malformed-token', null],
  ['9'.repeat(400), 'nonfinite-token', null],
])('raw token %s retains independent state', (input, validity, value) =>
  expect(multipleToken(input)).toEqual({ token: input, value, validity })
)

for (const market of ['TWSE', 'TPEx']) {
  describe(market, () => {
    it('maps official identity 17, KY 20 and unknown without name inference', async () => {
      const p = await parsed(market, 'identity')
      expect(p.rows.map((row) => [row.code, row.industryCode, row.listingDate])).toEqual([
        ['2881', '17', '2001-12-19'],
        ['5871', '20', '2011-12-13'],
        ['1101', null, null],
      ])
      const chunk = {
        parsed: p,
        receipt: {
          receiptId: 'fixture',
          request: request(market, 'identity'),
          payloadDates: p.payloadDates,
        },
      }
      expect(projectIdentity(chunk, '5871').kind).toBe('unknown')
      for (const kind of ['stock', 'etf', 'fund', 'warrant']) {
        const instrument = proof({
          code: '5871',
          market,
          asOf: date,
          source: 'synthetic-official-instrument',
          rawHash: rawHash(kind),
          kind,
          verified: true,
        })
        const identity = projectIdentity(chunk, ' 5871 ', instrument)
        expect(identity.kind).toBe(kind)
        expect(identity.industryCode.value).toBe('20')
        const result = computeValuationRulers({
          requestedAsOf: date,
          resolvedAsOf: date,
          identity,
          officialPe: datum('-', date, 'synthetic', true),
          fundamentals: {},
          histories: {},
        })
        if (kind !== 'stock') expect(result.selection.status).toBe('not-applicable')
        expect(
          projectIdentity(
            chunk,
            '5871',
            proof({
              code: instrument.code,
              market,
              kind,
              source: instrument.source,
              asOf: '2026-10-13',
            })
          ).kind
        ).toBe('unknown')
      }
      expect(projectIdentity(chunk, '1101').industryCode.verified).toBe(false)
      expect(projectIdentity(chunk, '9999').listingDate.verified).toBe(false)
    })
    it('maps original all-market daily and latest PE/PB raw fields', async () => {
      for (const kind of ['history', 'latest']) {
        const p = await parsed(market, kind)
        expect(p.rows[0].PE.value).toBe(10)
        expect(p.rows[1].PE.token).toBe('-')
        expect(p.rows[2].PE.value).toBe(60.001)
        expect(p.rows[2].PB.validity).toBe('official-nonpositive')
      }
    })
  })
}
it.each(['wrong', 'missing', 'invalid'])(
  'rejects %s payload date; never substitutes queryDate',
  async (mode) => {
    for (const market of ['TWSE', 'TPEx']) {
      const p = await payload(
        market === 'TWSE' ? 'twse-history-20261014.json' : 'tpex-history.json'
      )
      if (mode === 'missing') delete p.date
      else p.date = mode === 'wrong' ? '20261013' : '20260230'
      expect(() => parseOfficialPayload(p, request(market))).toThrow('payload-date-mismatch')
    }
  }
)
it('rejects conflicting outer/table dates and latest mixed dates', async () => {
  const p = await payload('tpex-history.json')
  p.tables[0].date = '115/10/13'
  expect(() => parseOfficialPayload(p, request('TPEx'))).toThrow('payload-date-mismatch')
  const latest = await payload('twse-latest.json')
  latest[1].Date = '20261013'
  expect(() => parseOfficialPayload(latest, request('TWSE', 'latest'))).toThrow(
    'payload-date-mismatch'
  )
})
it.each(['fields', 'truncated', 'conflict'])('rejects history %s', async (mode) => {
  const p = await payload()
  if (mode === 'fields') p.fields[2] = 'unexpected'
  if (mode === 'truncated') p.data[0].pop()
  if (mode === 'conflict') p.data.push(['1101', 'synthetic-stock', '11.00', '2.00'])
  p.total = p.data.length
  expect(() => parseOfficialPayload(p, request())).toThrow(
    mode === 'fields'
      ? 'history-fields'
      : mode === 'truncated'
        ? 'truncated-row'
        : 'conflicting-duplicate'
  )
})
it('retains identical duplicates in receipt without counting extra samples', async () => {
  const p = await payload()
  p.data.push([...p.data[0]])
  p.total = p.data.length
  const root = await newRoot()
  const c = collector({
    root,
    transport: async () => ({ bytes: JSON.stringify(p), httpStatus: 200, evidence: evidence(4) }),
  })
  const chunk = await c.fetch('TWSE', 'history', date)
  expect(chunk.parsed.rows).toHaveLength(3)
  expect(chunk.receipt.duplicates).toEqual([{ code: '1101', conflict: false }])
  expect(chunk.receipt.rowCount).toBe(4)
})
it('simultaneous multiple securities and collector instances share one request; restart uses actual disk cache', async () => {
  const root = await newRoot()
  const transport = vi.fn(async () => response())
  const a = collector({ root, transport })
  const b = collector({ root, transport })
  const chunks = await Promise.all([
    a.fetch('TWSE', 'history', date),
    b.fetch('TWSE', 'history', date),
    a.fetch('TWSE', 'history', date),
  ])
  expect(transport).toHaveBeenCalledTimes(1)
  expect(projectOfficialPe(chunks[0], '2881')).toMatchObject({
    value: '-',
    verified: true,
    asOf: date,
  })
  expect(projectOfficialPe(chunks[0], '9999')).toMatchObject({ value: null, verified: false })
  const offline = collector({
    root,
    transport: () => {
      throw new Error('must-not-call')
    },
  })
  expect((await offline.fetch('TWSE', 'history', date)).cacheHit).toBe(true)
  expect(await readdir(join(root, 'raw'))).toHaveLength(1)
  expect(await readdir(join(root, 'receipts'))).toHaveLength(1)
})
it('provider and parser/schema versions never reuse each other cache', async () => {
  const root = await newRoot()
  const transport = vi.fn(async (r) =>
    response(r.market === 'TWSE' ? 'twse-history-20261014.json' : 'tpex-history.json')
  )
  const c = collector({ root, transport })
  await c.fetch('TWSE', 'history', date)
  await c.fetch('TPEx', 'history', date)
  await collector({ root, transport, schemaVersion: 'b1-fixture-v2' }).fetch(
    'TWSE',
    'history',
    date
  )
  expect(transport).toHaveBeenCalledTimes(3)
})
it('uses the real process-wide limiter and releases on upstream error', async () => {
  const root = await newRoot()
  let active = 0
  let peak = 0
  const c = collector({
    root,
    transport: async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      throw new Error('synthetic-failure')
    },
  })
  const days = dayKeys('2026-10-01', '2026-10-12')
  await Promise.allSettled(days.map((d) => c.fetch('TWSE', 'history', d)))
  expect(peak).toBeLessThanOrEqual(_getOfficialDailyLimiterStateForTest().maxInFlight)
  expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(0)
  expect(await readdir(join(root, 'receipts'))).toHaveLength(12)
})
it.each(['http', 'truncation', 'no-evidence', 'date', 'duplicate'])(
  'retains failed %s raw and never caches successful empty response',
  async (mode) => {
    const root = await newRoot()
    const r = await response()
    if (mode === 'http') r.httpStatus = 503
    if (mode === 'truncation') r.evidence.truncated = true
    if (mode === 'no-evidence') delete r.evidence
    if (mode === 'date' || mode === 'duplicate') {
      const p = JSON.parse(r.bytes)
      if (mode === 'date') p.date = '20261013'
      else p.data.push(['1101', 'synthetic-stock', '11.00', '2.00'])
      p.total = p.data.length
      r.bytes = JSON.stringify(p)
    }
    let fail = true
    const c = collector({ root, transport: async () => (fail ? r : response()) })
    await expect(c.fetch('TWSE', 'history', date)).rejects.toThrow()
    expect(await c.read('TWSE', 'history', date)).toBeNull()
    const failed = JSON.parse(
      await readFile(join(root, 'receipts', (await readdir(join(root, 'receipts')))[0]), 'utf8')
    )
    expect(failed.status).toBe('failed')
    expect(failed.rawHash).toBe(rawHash(r.bytes))
    fail = false
    expect((await c.fetch('TWSE', 'history', date)).receipt.status).toBe('complete')
    expect(await readdir(join(root, 'receipts'))).toHaveLength(2)
  }
)
it('detects raw and receipt corruption instead of trusting a cache hit or old null marker', async () => {
  const root = await newRoot()
  const c = collector({ root, transport: () => response() })
  const chunk = await c.fetch('TWSE', 'history', date)
  const rawPath = join(root, 'raw', `${chunk.receipt.rawHash}.raw`)
  const bytes = await readFile(rawPath)
  await writeFile(rawPath, '{}')
  await expect(c.fetch('TWSE', 'history', date)).rejects.toThrow('raw-hash-mismatch')
  await writeFile(rawPath, bytes)
  const receiptPath = join(root, 'receipts', `${chunk.receipt.receiptId}.json`)
  await writeFile(receiptPath, '{}')
  await expect(c.fetch('TWSE', 'history', date)).rejects.toThrow('receipt-hash-mismatch')
  const other = await newRoot()
  await writeFile(join(other, 'legacy-null.json'), 'null')
  const t = vi.fn(() => response())
  await collector({ root: other, transport: t }).fetch('TWSE', 'history', date)
  expect(t).toHaveBeenCalledTimes(1)
})
it('exclusive day/batch ownership fails closed across processes, without stealing stale locks', async () => {
  const root = await newRoot()
  await mkdir(join(root, 'locks'))
  await mkdir(join(root, 'locks', rawHash(JSON.stringify(request()))))
  const c = collector({
    root,
    transport: () => {
      throw new Error('must-not-call')
    },
  })
  await expect(c.fetch('TWSE', 'history', date)).rejects.toThrow('batch-owner-locked')
  // A held batch lock alone (no day lock) must stop the CLI before any ledger write.
  const batchRoot = await newRoot()
  await mkdir(join(batchRoot, 'batch-owner.lock'))
  const bundle = JSON.parse(await raw('bundle.json'))
  let failure = null
  try {
    execFileSync(
      process.execPath,
      [
        'scripts/valuation-official-backfill.mjs',
        '--offline',
        join(fixtures, 'bundle.json'),
        '--ledger',
        batchRoot,
        '--report',
        join(batchRoot, 'report.json'),
      ],
      { cwd: process.cwd(), stdio: 'pipe', encoding: 'utf8' }
    )
  } catch (error) {
    failure = error
  }
  expect(failure?.status).toBe(1)
  expect(failure.stderr).toMatch(/^batch-owner-locked$/m)
  expect(await readdir(batchRoot)).toEqual(['batch-owner.lock'])
  expect(bundle.synthetic).toBe(true)
})
it('known invalid, unknown row, malformed token and official suspension stay distinct', async () => {
  const root = await newRoot()
  const c = collector({ root, transport: () => response() })
  const chunk = await c.fetch('TWSE', 'history', date)
  expect(projection([chunk], calendar(), '2881').histories.PE).toMatchObject({
    coverageComplete: true,
    rows: [{ value: '-', verified: true }],
  })
  expect(projection([chunk], calendar(), '9999').histories.PE.coverageComplete).toBe(false)
  expect(projection([chunk], calendar(), '9999').diagnostics[0].reason).toBe('unknown-missing-row')
  const absence = proof({
    code: '9999',
    market: 'TWSE',
    date,
    reason: 'suspended',
    verified: true,
    source: 'synthetic-official-absence',
  })
  expect(projection([chunk], calendar(), '9999', [absence]).histories.PE.coverageComplete).toBe(
    true
  )
  expect(projection([], calendar(), '9999', [absence]).histories.PE.coverageComplete).toBe(false)
  expect(
    projection([chunk], calendar(), '9999', [{ ...absence, date: '2026-10-13' }]).histories.PE
      .coverageComplete
  ).toBe(false)
  const p = await payload()
  p.data[0][2] = ''
  const corruptRoot = await newRoot()
  const corrupt = await collector({
    root: corruptRoot,
    transport: async () => ({ bytes: JSON.stringify(p), httpStatus: 200, evidence: evidence() }),
  }).fetch('TWSE', 'history', date)
  const result = projection([corrupt]).histories
  expect(result.PE.coverageComplete).toBe(false)
  expect(result.PB.coverageComplete).toBe(true)
})
it('rejects calendar gaps, duplicate days and unverified calendars', () => {
  const cal = calendar(['2026-10-12', date])
  expect(() => projection([], cal)).toThrow('calendar-incomplete')
  expect(() => projection([], { ...calendar(), verified: false })).toThrow('calendar-unverified')
  expect(() =>
    projection([], { ...calendar(), days: [...calendar().days, ...calendar().days] })
  ).toThrow('calendar-scope-mismatch')
})
it('interrupt/partial range resumes durable chunks; CLI runs twice in distinct native processes', async () => {
  const root = await newRoot()
  const bundle = JSON.parse(await raw('bundle.json'))
  const transport = vi.fn(async (r) => response(`twse-history-${r.date.replaceAll('-', '')}.json`))
  const c = collector({ root, transport })
  const first = await runOfficialBackfill({ ...bundle, collector: c, root, maxDays: 1 })
  expect(first.coverageComplete).toBe(false)
  expect(first.attempts.map((d) => d.status)).toEqual(['acquired', 'unrequested', 'unrequested'])
  const resumed = await runOfficialBackfill({
    ...bundle,
    collector: collector({ root, transport }),
    root,
  })
  expect(resumed.coverageComplete).toBe(true)
  expect(transport).toHaveBeenCalledTimes(3)
  const interruptedRoot = await newRoot()
  const controller = new AbortController()
  const interrupted = collector({
    root: interruptedRoot,
    transport: async (r) => {
      controller.abort()
      return response(`twse-history-${r.date.replaceAll('-', '')}.json`)
    },
  })
  expect(
    (
      await runOfficialBackfill({
        ...bundle,
        collector: interrupted,
        root: interruptedRoot,
        signal: controller.signal,
      })
    ).attempts.map((d) => d.status)
  ).toEqual(['acquired', 'unrequested', 'unrequested'])
  const cliRoot = await newRoot()
  const report = join(cliRoot, 'report.json')
  const args = [
    'scripts/valuation-official-backfill.mjs',
    '--offline',
    join(fixtures, 'bundle.json'),
    '--ledger',
    cliRoot,
    '--report',
    report,
  ]
  try {
    execFileSync(process.execPath, [...args, '--max-days', '1'], { encoding: 'utf8' })
    throw new Error('expected partial exit')
  } catch (error) {
    expect(error.status).toBe(2)
  }
  const output = execFileSync(process.execPath, args, { encoding: 'utf8' })
  expect(output).toContain('2026-10-12(Mon) cached')
  expect(JSON.parse(await readFile(report, 'utf8')).coverageComplete).toBe(true)
  expect(await readdir(join(cliRoot, 'receipts'))).toHaveLength(3)
})
it('failed range remains incomplete and retry requests only missing chunk', async () => {
  const root = await newRoot()
  const bundle = JSON.parse(await raw('bundle.json'))
  let fail = true
  const t = vi.fn(async (r) => {
    if (r.date === '2026-10-13' && fail) throw new Error('fixture-offline-failure')
    return response(`twse-history-${r.date.replaceAll('-', '')}.json`)
  })
  const c = collector({ root, transport: t })
  expect((await runOfficialBackfill({ ...bundle, collector: c, root })).coverageComplete).toBe(
    false
  )
  fail = false
  expect((await runOfficialBackfill({ ...bundle, collector: c, root })).coverageComplete).toBe(true)
  expect(t.mock.calls.map(([r]) => r.date)).toEqual([
    '2026-10-12',
    '2026-10-13',
    date,
    '2026-10-13',
  ])
})
it('240 valid dates can span more than a calendar year, but an unknown gap cannot be skipped', async () => {
  const dates = dayKeys('2024-01-01', date)
  const cal = calendar(dates)
  const chunks = dates.map((d, i) => ({
    receipt: {
      receiptId: `synthetic-${i}`,
      status: 'complete',
      request: request('TWSE', 'history', d),
      payloadDates: [d],
    },
    parsed: {
      rows: [
        {
          code: '1101',
          PE: multipleToken(i % 3 === 0 ? '10' : '-'),
          PB: multipleToken('2'),
          period: null,
        },
      ],
    },
  }))
  const h = projection(chunks, cal).histories.PE
  expect(h.coverageComplete).toBe(true)
  const window = resolveMultipleWindow(h, date)
  expect(window.status).toBe('ok')
  expect(window.dates).toHaveLength(240)
  expect(h.receipt.validCount).toBeGreaterThan(240)
  expect(h.receipt.windowDates).toEqual(window.dates)
  expect(h.receipt.windowHash).toBe(rawHash(JSON.stringify(window.dates)))
  expect(
    new Date(`${window.endDate}T00:00:00Z`) - new Date(`${window.startDate}T00:00:00Z`)
  ).toBeGreaterThan(365 * 86400000)
  const missing = projection(
    chunks.filter((c) => c.receipt.request.date !== '2026-10-13'),
    cal
  ).histories.PE
  expect(missing.coverageComplete).toBe(false)
  expect(resolveMultipleWindow(missing, date).status).toBe('incomplete')
})
it('no default transport can invoke a real provider', async () => {
  const root = await newRoot()
  await expect(createOfficialCollector({ root }).fetch('TWSE', 'history', date)).rejects.toThrow(
    'transport-not-authorized'
  )
  expect(B1_SCHEMA).toBe('valuation-official-b1-v1')
})

it('identity and latest adapters run through sealed collector, not legacy walkback', async () => {
  const root = await newRoot()
  const calls = []
  const c = collector({
    root,
    transport: async (r) => {
      calls.push(r)
      return response(`${r.market.toLowerCase()}-${r.kind}.json`)
    },
  })
  for (const market of ['TWSE', 'TPEx']) {
    const identity = await c.fetch(market, 'identity', date)
    const latest = await c.fetch(market, 'latest', date)
    expect(projectIdentity(identity, '2881').industryCode.value).toBe('17')
    expect(projectOfficialPe(latest, '2881')).toMatchObject({ value: '-', verified: true })
    expect(latest.receipt.invalidTokens).toContainEqual(
      expect.objectContaining({ code: '2881', field: 'PE', token: '-', validity: 'official-dash' })
    )
  }
  expect(calls.map((r) => r.route)).toEqual([
    '/v1/opendata/t187ap03_L',
    '/v1/exchangeReport/BWIBBU_ALL',
    '/openapi/v1/mopsfin_t187ap03_O',
    '/openapi/v1/tpex_mainboard_peratio_analysis',
  ])
  expect(officialRequest('TWSE', 'history', date).params).toEqual({
    date: '20261014',
    selectType: 'ALL',
    response: 'json',
  })
  expect(officialRequest('TPEx', 'history', date).params).toEqual({
    date: '2026/10/14',
    cate: '',
    response: 'json',
  })
})
it('orphan raw and successful receipt without atomic cache pointer never become a hit', async () => {
  const original = await newRoot()
  const c = collector({ root: original, transport: () => response() })
  const chunk = await c.fetch('TWSE', 'history', date)
  for (const stage of ['raw-only', 'raw-and-receipt']) {
    const root = await newRoot()
    await mkdir(join(root, 'raw'))
    await mkdir(join(root, 'receipts'))
    await writeFile(
      join(root, 'raw', `${chunk.receipt.rawHash}.raw`),
      await readFile(join(original, 'raw', `${chunk.receipt.rawHash}.raw`))
    )
    if (stage === 'raw-and-receipt')
      await writeFile(
        join(root, 'receipts', `${chunk.receipt.receiptId}.json`),
        await readFile(join(original, 'receipts', `${chunk.receipt.receiptId}.json`))
      )
    const transport = vi.fn(() => response())
    const resumed = collector({ root, transport })
    expect(await resumed.read('TWSE', 'history', date)).toBeNull()
    expect((await resumed.fetch('TWSE', 'history', date)).receipt.status).toBe('complete')
    expect(transport).toHaveBeenCalledTimes(1)
  }
})
it('calendar byte drift cannot validate a changed date/status; closed dates use calendar proof', async () => {
  const cal = calendar(['2026-10-12', '2026-10-13', date])
  expect(() => projection([], { ...cal, rawBytes: '{}' })).toThrow('calendar-hash-mismatch')
  const closed = calendar()
  closed.days[0].status = 'closed'
  expect(() => projection([], closed)).toThrow('calendar-scope-mismatch')
  closed.rawBytes = JSON.stringify({
    market: closed.market,
    version: closed.version,
    source: closed.source,
    days: closed.days,
  })
  closed.rawHash = rawHash(closed.rawBytes)
  expect(projection([], closed).histories.PE.coverageComplete).toBe(true)
  const root = await newRoot()
  const c = collector({ root, transport: () => response() })
  const chunk = await c.fetch('TWSE', 'history', date)
  expect(() =>
    projection([{ ...chunk, receipt: { ...chunk.receipt, request: request('TPEx') } }])
  ).toThrow('chunk-scope-mismatch')
})

it('phantom or mismatched ancillary proofs cannot elevate identity or missing-row coverage', async () => {
  const root = await newRoot()
  const c = collector({
    root,
    transport: (r) =>
      response(r.kind === 'identity' ? 'twse-identity.json' : 'twse-history-20261014.json'),
  })
  const identityChunk = await c.fetch('TWSE', 'identity', date)
  const instrument = proof({
    code: '5871',
    market: 'TWSE',
    asOf: date,
    kind: 'stock',
    source: 'synthetic-instrument-proof',
  })
  expect(projectIdentity(identityChunk, '5871', instrument).kind).toBe('stock')
  expect(
    projectIdentity(identityChunk, '5871', { ...instrument, rawHash: rawHash('phantom') }).kind
  ).toBe('unknown')
  expect(projectIdentity(identityChunk, '5871', { ...instrument, kind: 'etf' }).kind).toBe(
    'unknown'
  )
  const chunk = await c.fetch('TWSE', 'history', date)
  const absence = proof({
    code: '9999',
    market: 'TWSE',
    date,
    reason: 'suspended',
    source: 'synthetic-absence-proof',
  })
  expect(projection([chunk], calendar(), '9999', [absence]).histories.PE.coverageComplete).toBe(
    true
  )
  expect(
    projection([chunk], calendar(), '9999', [{ ...absence, rawHash: rawHash('phantom') }]).histories
      .PE.coverageComplete
  ).toBe(false)
  expect(
    projection([chunk], calendar(), '9999', [{ ...absence, reason: 'not-applicable' }]).histories.PE
      .coverageComplete
  ).toBe(false)
})

it('a changed calendar cannot silently skip a sealed official trading-day chunk', async () => {
  const root = await newRoot()
  const transport = vi.fn(() => response())
  const c = collector({ root, transport })
  const chunk = await c.fetch('TWSE', 'history', date)
  const cal = calendar()
  cal.days[0].status = 'closed'
  cal.rawBytes = JSON.stringify({
    market: cal.market,
    version: cal.version,
    source: cal.source,
    days: cal.days,
  })
  cal.rawHash = rawHash(cal.rawBytes)
  const result = projection([chunk], cal)
  expect(result.histories.PE.coverageComplete).toBe(false)
  expect(result.diagnostics[0].reason).toBe('calendar-conflict')
  const run = await runOfficialBackfill({
    collector: c,
    root,
    market: 'TWSE',
    start: date,
    end: date,
    codes: ['1101'],
    calendar: cal,
  })
  expect(run.coverageComplete).toBe(false)
  expect(run.attempts[0].status).toBe('calendar-conflict')
  expect(transport).toHaveBeenCalledTimes(1)
})

// Repo-sealed real TWSE responses. Expected counts come from an independent python pass
// over the raw bytes (Claude R1 §1), never from this parser's output.
const REAL_CATALOG = 'tests/fixtures/corporate-actions/twse/t187ap03_L-listed-catalog.json'
const REAL_BWIBBU_D = 'tests/fixtures/valuation-rulers/wistron/bwibbu_d-20260916-all.json'
const receipts = async (root) =>
  Promise.all(
    (await readdir(join(root, 'receipts'))).map(async (name) =>
      JSON.parse(await readFile(join(root, 'receipts', name), 'utf8'))
    )
  )
it('real sealed TWSE catalog: seven-digit ROC 出表日期 serves the next query day as of its own date', async () => {
  const bytes = await readFile(resolve(REAL_CATALOG))
  const root = await newRoot()
  const c = collector({
    root,
    transport: async () => ({ bytes, httpStatus: 200, evidence: evidence(1094) }),
  })
  const chunk = await c.fetch('TWSE', 'identity', '2026-09-10')
  expect(chunk.receipt).toMatchObject({
    status: 'complete',
    payloadDates: ['2026-09-09'],
    rowCount: 1094,
    completenessSource: 'transport-asserted',
  })
  expect(chunk.receipt.request.date).toBe('2026-09-10')
  expect(chunk.parsed.rows).toHaveLength(1094)
  expect(chunk.parsed.rows.filter((row) => row.industryCode === '17')).toHaveLength(31)
  const instrument = proof({
    code: '2881',
    market: 'TWSE',
    asOf: '2026-09-09',
    kind: 'stock',
    source: 'synthetic-instrument-proof',
  })
  const identity = projectIdentity(chunk, '2881', instrument)
  expect(identity.kind).toBe('stock')
  expect(identity.industryCode).toMatchObject({ value: '17', asOf: '2026-09-09', verified: true })
  expect(identity.listingDate).toMatchObject({
    value: '2001-12-19',
    asOf: '2026-09-09',
    verified: true,
  })
  expect(
    computeValuationRulers({
      requestedAsOf: '2026-09-10',
      resolvedAsOf: '2026-09-10',
      identity,
      officialPe: datum(null, '2026-09-10', 'synthetic', false),
      fundamentals: {},
      histories: {},
    }).selection
  ).toMatchObject({ status: 'ok', ruler: 'PB' })
  const catalog = JSON.parse(bytes.toString('utf8'))
  expect(
    parseOfficialPayload(catalog, request('TWSE', 'identity', '2026-09-09')).payloadDates
  ).toEqual(['2026-09-09'])
  expect(() => parseOfficialPayload(catalog, request('TWSE', 'identity', '2026-09-08'))).toThrow(
    'payload-date-mismatch'
  )
})
it('real sealed BWIBBU_d: raw total binds completeness; dash stays official; values from raw', async () => {
  const bytes = await readFile(resolve(REAL_BWIBBU_D))
  const root = await newRoot()
  const c = collector({
    root,
    transport: async () => ({ bytes, httpStatus: 200, evidence: evidence(1080) }),
  })
  const chunk = await c.fetch('TWSE', 'history', '2026-09-16')
  expect(chunk.receipt).toMatchObject({
    status: 'complete',
    payloadDates: ['2026-09-16'],
    rowCount: 1080,
    rawTotal: 1080,
    completenessSource: 'raw-total',
  })
  const rows = chunk.parsed.rows
  expect(rows).toHaveLength(1080)
  expect(rows.filter((row) => row.PE.validity === 'official-dash')).toHaveLength(211)
  expect(rows.filter((row) => row.PE.validity === 'valid')).toHaveLength(869)
  expect(rows.filter((row) => row.PB.validity === 'valid')).toHaveLength(1080)
  expect(rows.find((row) => row.code === '3231')).toMatchObject({
    PE: { value: 14.54 },
    PB: { value: 3 },
    period: '115/2',
  })
  const short = JSON.parse(bytes.toString('utf8'))
  short.data.pop()
  expect(() => parseOfficialPayload(short, request('TWSE', 'history', '2026-09-16'))).toThrow(
    'acquisition-incomplete'
  )
  expect(() =>
    parseOfficialPayload(
      JSON.parse(bytes.toString('utf8')),
      request('TWSE', 'history', '2026-09-17')
    )
  ).toThrow('payload-date-mismatch')
})
it.each(['TWSE', 'TPEx'])(
  '%s identity published D-1 serves query D as of D-1; latest stays exact-date',
  async (market) => {
    const next = '2026-10-15'
    const root = await newRoot()
    const c = collector({
      root,
      transport: (r) => response(`${market.toLowerCase()}-${r.kind}.json`),
    })
    const chunk = await c.fetch(market, 'identity', next)
    expect(chunk.receipt.request.date).toBe(next)
    expect(chunk.receipt.payloadDates).toEqual([date])
    const identity = projectIdentity(
      chunk,
      '2881',
      proof({ code: '2881', market, asOf: date, kind: 'stock', source: 'synthetic-proof' })
    )
    expect(identity.kind).toBe('stock')
    expect(identity.industryCode).toMatchObject({ value: '17', asOf: date, verified: true })
    await expect(c.fetch(market, 'latest', next)).rejects.toThrow('payload-date-mismatch')
    const key = market === 'TWSE' ? '出表日期' : 'Date'
    for (const token of [market === 'TWSE' ? '1151013' : '115/10/13', '']) {
      const mixed = await payload(`${market.toLowerCase()}-identity.json`)
      mixed[1][key] = token
      expect(() => parseOfficialPayload(mixed, request(market, 'identity', next))).toThrow(
        'payload-date-mismatch'
      )
    }
    const future = await payload(`${market.toLowerCase()}-identity.json`)
    expect(() => parseOfficialPayload(future, request(market, 'identity', '2026-10-13'))).toThrow(
      'payload-date-mismatch'
    )
    for (const payloadDates of [['2026-10-16'], [date, '2026-10-13'], []])
      expect(() =>
        projectIdentity({ ...chunk, receipt: { ...chunk.receipt, payloadDates } }, '2881')
      ).toThrow('chunk-scope-mismatch')
  }
)
it.each([
  ['complete', { complete: false }],
  ['pageCount', { pageCount: 2 }],
  ['expectedPageCount', { expectedPageCount: 2 }],
  ['totalRows', { totalRows: 4 }],
  ['truncated', { truncated: true }],
])('transport evidence %s alone fails closed for both markets', async (_, override) => {
  for (const market of ['TWSE', 'TPEx']) {
    const root = await newRoot()
    const file = market === 'TWSE' ? 'twse-history-20261014.json' : 'tpex-history.json'
    const c = collector({
      root,
      transport: async () => ({
        ...(await response(file)),
        evidence: { ...evidence(), ...override },
      }),
    })
    await expect(c.fetch(market, 'history', date)).rejects.toThrow('acquisition-incomplete')
    expect(await c.read(market, 'history', date)).toBeNull()
    expect(await receipts(root)).toEqual([
      expect.objectContaining({ status: 'failed', failure: 'acquisition-incomplete' }),
    ])
  }
})
it.each([
  ['missing', (p) => delete p.total],
  ['above the data', (p) => (p.total = 4)],
  ['a string', (p) => (p.total = '3')],
])(
  'TWSE history raw total %s is acquisition-incomplete despite complete transport evidence',
  async (_, tamper) => {
    const p = await payload()
    tamper(p)
    expect(() => parseOfficialPayload(p, request())).toThrow('acquisition-incomplete')
    const root = await newRoot()
    const c = collector({
      root,
      transport: async () => ({ bytes: JSON.stringify(p), httpStatus: 200, evidence: evidence() }),
    })
    await expect(c.fetch('TWSE', 'history', date)).rejects.toThrow('acquisition-incomplete')
    expect(await c.read('TWSE', 'history', date)).toBeNull()
    expect(await receipts(root)).toEqual([
      expect.objectContaining({
        status: 'failed',
        failure: 'acquisition-incomplete',
        rowCount: 3,
        rawTotal: p.total ?? null,
      }),
    ])
  }
)
it('receipts name the completeness source: TWSE raw total, TPEx transport-asserted only', async () => {
  const root = await newRoot()
  const c = collector({
    root,
    transport: (r) =>
      response(r.market === 'TWSE' ? 'twse-history-20261014.json' : 'tpex-history.json'),
  })
  const twse = await c.fetch('TWSE', 'history', date)
  const tpex = await c.fetch('TPEx', 'history', date)
  expect(twse.receipt).toMatchObject({ completenessSource: 'raw-total', rawTotal: 3 })
  expect(tpex.receipt).toMatchObject({ completenessSource: 'transport-asserted', rawTotal: null })
  expect((await c.read('TPEx', 'history', date)).receipt.completenessSource).toBe(
    'transport-asserted'
  )
  expect(projection([twse]).histories.PE.receipt.completenessSources).toEqual(['raw-total'])
  expect(
    projection([tpex], calendar([date], 'TPEx')).histories.PB.receipt.completenessSources
  ).toEqual(['transport-asserted'])
})
it.each([
  ['', 'blank-token'],
  ['N/A', 'malformed-token'],
])('officialPe token %j is never verified', async (token, validity) => {
  const latest = await payload('twse-latest.json')
  latest[0].PEratio = token
  const root = await newRoot()
  const chunk = await collector({
    root,
    transport: async () => ({
      bytes: JSON.stringify(latest),
      httpStatus: 200,
      evidence: evidence(),
    }),
  }).fetch('TWSE', 'latest', date)
  expect(chunk.parsed.rows[0].PE.validity).toBe(validity)
  expect(projectOfficialPe(chunk, '1101')).toMatchObject({ value: null, verified: false })
  expect(projectOfficialPe(chunk, '2881')).toMatchObject({ value: '-', verified: true })
})
it.each([
  ['status', (receipt) => ({ ...receipt, status: 'failed' })],
  ['payloadDates', (receipt) => ({ ...receipt, payloadDates: ['2026-10-13'] })],
])('projection refuses a hand-built chunk whose %s does not match', async (_, tamper) => {
  const root = await newRoot()
  const chunk = await collector({ root, transport: () => response() }).fetch(
    'TWSE',
    'history',
    date
  )
  expect(projection([chunk]).histories.PE.coverageComplete).toBe(true)
  expect(() => projection([{ ...chunk, receipt: tamper(chunk.receipt) }])).toThrow(
    'chunk-scope-mismatch'
  )
})
it('provider spacing: same-provider sends keep the floor gap, providers queue apart, cache hits never wait', async () => {
  expect(OFFICIAL_MIN_SPACING_MS).toBe(1000)
  const root = await newRoot()
  const clock = fakeClock()
  const sends = []
  const c = createOfficialCollector({
    root,
    clock,
    transport: async (r) => {
      sends.push({ provider: r.provider, at: clock.now() })
      return response(
        r.market === 'TWSE'
          ? `twse-history-${r.date.replaceAll('-', '')}.json`
          : 'tpex-history.json'
      )
    },
  })
  await Promise.all([
    c.fetch('TWSE', 'history', '2026-10-12'),
    c.fetch('TWSE', 'history', '2026-10-13'),
    c.fetch('TWSE', 'history', date),
    c.fetch('TPEx', 'history', date),
  ])
  const twse = sends.filter((send) => send.provider === 'twse').map((send) => send.at)
  expect(twse).toHaveLength(3)
  for (let i = 1; i < twse.length; i += 1)
    expect(twse[i] - twse[i - 1]).toBeGreaterThanOrEqual(OFFICIAL_MIN_SPACING_MS)
  expect(sends.filter((send) => send.provider === 'tpex')).toHaveLength(1)
  // Only the second and third TWSE sends waited; TPEx has its own key.
  expect(clock.sleeps).toEqual([OFFICIAL_MIN_SPACING_MS, OFFICIAL_MIN_SPACING_MS])
  await c.fetch('TWSE', 'history', date)
  expect(clock.sleeps).toHaveLength(2)
  expect(sends).toHaveLength(4)
  for (const minSpacingMs of [0, OFFICIAL_MIN_SPACING_MS - 1, Number.NaN])
    expect(() => createOfficialCollector({ root, transport: response, minSpacingMs })).toThrow(
      'invalid-provider-spacing'
    )
})
it('default clock really waits the floor between two sends to one provider', async () => {
  const root = await newRoot()
  const at = []
  const c = createOfficialCollector({
    root,
    transport: async (r) => {
      at.push(Date.now())
      return response(`twse-history-${r.date.replaceAll('-', '')}.json`)
    },
  })
  await c.fetch('TWSE', 'history', '2026-10-13')
  await c.fetch('TWSE', 'history', date)
  // Node timers may fire up to ~1 ms early against Date.now; 5 ms absorbs that.
  expect(at[1] - at[0]).toBeGreaterThanOrEqual(OFFICIAL_MIN_SPACING_MS - 5)
})
