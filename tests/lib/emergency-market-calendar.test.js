// @ts-check
// @vitest-environment node
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { dayPayload, dayRow } from '../fixtures/chipsDayDisplay.mjs'
import {
  buildMarketCalendar,
  EMERGENCY_MARKET_CLOSURES,
  MARKET_CALENDAR_RECORDS,
} from '../../src/lib/twse-holidays.js'
import {
  checkEmergencyEvidence,
  checkPrivateDateLists,
} from '../../scripts/lib/emergency-market-calendar.mjs'

const date = '2026-10-23'
const rows = [
  { date, market: 'TWSE', refs: ['twse'] },
  { date, market: 'TPEx', refs: ['tpex'] },
]
const records = MARKET_CALENDAR_RECORDS

it('changing only the closure rows changes the benchmark calendar fingerprint', async () => {
  const { computeCalendarFingerprint } =
    await import('../../api/_lib/benchmark-price-return-writer.js')
  const root = process.cwd()
  const before = computeCalendarFingerprint(root, {
    readFile: (file) => {
      const bytes = readFileSync(file)
      if (!file.endsWith('/src/lib/twse-holidays.js')) return bytes
      const source = bytes.toString()
      const removed = source.replace(
        /export const EMERGENCY_MARKET_CLOSURES = \[[\s\S]*?^\]/m,
        'export const EMERGENCY_MARKET_CLOSURES = []'
      )
      expect(removed).not.toBe(source)
      return Buffer.from(removed)
    },
  })
  expect(before?.digest).toMatch(/^[a-f\d]{64}$/)
  expect(computeCalendarFingerprint(root)?.digest).not.toBe(before.digest)
})

it.each([
  [[], 'scheduled-open', 'scheduled-open', 'scheduled-open', true, true, true],
  [[rows[0]], 'unknown', 'closed', 'unknown', true, false, true],
  [[rows[1]], 'unknown', 'unknown', 'closed', true, true, false],
  [rows, 'closed', 'closed', 'closed', false, false, false],
])(
  'classifies and resolves the overlay with %j',
  async (closures, mixed, twse, tpex, trades, twseTrades, tpexTrades) => {
    vi.resetModules()
    vi.doMock('../../src/lib/twse-holidays.js', async (importOriginal) => {
      const actual = await importOriginal()
      const { holidays: TAIWAN_MARKET_HOLIDAYS, ...api } = actual.buildMarketCalendar({
        records,
        closures,
      })
      return { ...actual, ...api, TAIWAN_MARKET_HOLIDAYS }
    })
    try {
      const calendar = await import('../../src/lib/twse-holidays.js')
      const market = await import('../../src/lib/market.js')
      const { nextTradingDay } = await import('../../api/_lib/hpi-runner/runner.js')
      const { resolvePriceReturnObservation } =
        await import('../../api/_lib/benchmark-price-return-writer.js')
      const { computeInstitutionalStreak } = await import('../../src/lib/institutionalStreak.js')
      const { isFocusOwningDay } = await import('../../api/_lib/chips/focus-owning-day.js')
      const { provenClosedMarketStatus } = await import('../../api/_lib/chips/market-closed-day.js')
      const { getDayCacheCoverage } = await import('../../api/_lib/finmind-day-cache.js')
      const { buildMorningNote } = await import('../../src/lib/morningNoteBuilder.js')
      const { computeWeeklyHitRateDetails, pickRecentTradingEntries } =
        await import('../../src/lib/dashboardWeeklyHitRate.js')
      const { buildAccountabilityDigest } = await import('../../src/lib/dailyPrintPayload.js')
      const { chipsRowDayCompleteness } = await import('../../src/lib/chipsDayCompleteness.js')
      const { resolveVerifiedSectorFlow } =
        await import('../../api/_lib/chips/sector-flow-resolver.js')
      const { projectChipsOverview } = await import('../../src/lib/chipsClientLkg.js')
      const { classifyStorageDate } = await import('../../api/_lib/benchmark-lane-verifier.js')
      const { mergeBenchmarkSnapshotForWrite } =
        await import('../../api/_lib/benchmark-price-return-writer.js')
      const { normalizeBenchmarkSnapshot, buildPriceReturnLaneForTarget } =
        await import('../../api/_lib/benchmark-snapshots.js')
      expect(calendar.classifyMarketDate(date)).toEqual({
        status: mixed,
        refs: closures.flatMap((row) => row.refs),
      })
      for (const [name, status, expected] of [
        ['TWSE', twse, twseTrades],
        ['TPEx', tpex, tpexTrades],
      ]) {
        expect(calendar.classifyMarketDateFor(date, name)).toEqual({
          status,
          refs: closures.find((row) => row.market === name)?.refs ?? [],
        })
        expect(market.isTradingDayInMarket(date.replaceAll('-', '/'), name)).toBe(expected)
        for (const [key, trading] of [
          ['2026-10-22', true],
          ['2026-10-24', false],
          ['2026-10-26', false],
          ['2026-10-27', true],
          ['2027-01-01', false],
          ['2028-01-03', true],
        ]) {
          expect(market.isTradingDayInMarket(key.replaceAll('-', '/'), name)).toBe(trading)
        }
      }
      expect(() => calendar.classifyMarketDateFor(date, 'TWSE_listed_only')).toThrow(TypeError)
      expect(market.isTradingDayInMarket('not-a-date', 'TWSE')).toBe(false)
      expect(calendar.TAIWAN_MARKET_HOLIDAYS.has(date)).toBe(!trades)
      expect(market.isTradingDay(date)).toBe(trades)
      expect(isFocusOwningDay(date)).toBe(trades)
      expect(provenClosedMarketStatus(date)).toBe(trades ? null : 'closed')
      expect(market.resolveLastTradingDayKey('2026-10-26')).toBe(trades ? date : '2026-10-22')
      expect(
        market.isMarketDateFallback('2026-10-22', market.resolveLastTradingDayKey('2026-10-26'))
      ).toBe(trades)
      expect(nextTradingDay('2026-10-22')).toBe(trades ? date : '2026-10-27')
      expect(market.countTradingDaysBetween('2026-10-22', '2026-10-27')).toBe(trades ? 2 : 1)
      const buys = ['19', '20', '21', '22', '27', '28', '29'].map((day) => ({
        date: `2026-10-${day}`,
        foreign: 1,
        trust: 0,
        dealer: 0,
      }))
      expect(computeInstitutionalStreak(buys).foreignStreakDays).toBe(trades ? 3 : 7)
      expect(resolvePriceReturnObservation('2026-10-28')).toEqual({
        previous: trades ? date : '2026-10-22',
        target: '2026-10-27',
        reason: null,
      })
      const range = { startDate: date, endDate: date, now: new Date('2026-10-29T06:00:00Z') }
      expect(getDayCacheCoverage('price', [], range).missingDays).toEqual(trades ? [date] : [])
      expect(getDayCacheCoverage('shareholding', [], range).missingDays).toEqual([date])
      expect(buildMorningNote({ today: '2026/10/26' })).toMatchObject({
        resolvedTradingDay: trades ? date : '2026-10-22',
        isFallback: false,
      })
      // The closed row must be removed before windowing, not just from the mean.
      const priorReport = { date: '2026-10-22', hitRate: 0 }
      const closureReport = { date: '2026/10/23', hitRate: 100 }
      const history = [priorReport, closureReport]
      const selectedDay = trades ? date : '2026-10-22'
      expect(computeWeeklyHitRateDetails(history, { recentTradingDays: 1 })).toMatchObject({
        hitRate: trades ? 100 : 0,
        consideredEntries: 1,
        scoredEntries: 1,
        selectedRecordDays: [selectedDay],
        periodStart: selectedDay,
        periodEnd: selectedDay,
        resolvedTradingDay: selectedDay,
      })
      expect(computeWeeklyHitRateDetails(history)).toMatchObject({
        hitRate: trades ? 50 : 0,
        selectedRecordDays: trades ? ['2026-10-22', date] : ['2026-10-22'],
        periodEnd: selectedDay,
        resolvedTradingDay: selectedDay,
      })
      expect(pickRecentTradingEntries(history, 1)).toEqual([trades ? closureReport : priorReport])
      expect(buildAccountabilityDigest(history)).toMatchObject({
        hitRate7d: trades ? 50 : 0,
        hitRate30d: trades ? 50 : 0,
        pastDays: trades ? [{ ratePct: 100 }, { ratePct: 0 }] : [{ ratePct: 0 }],
      })
      const otc = dayRow('5483', date)
      otc.coreBuild.market = 'otc'
      for (const metric of ['institutional', 'margin']) {
        otc.sources[metric].source = 'tpex'
        for (const item of otc.coreBuild.observations[metric]) {
          for (const observation of item.evidence) {
            observation.provider = 'tpex'
            observation.component = `tpex:${metric}`
          }
        }
      }
      expect(chipsRowDayCompleteness(otc, date).state).toBe(trades ? 'complete' : 'invalid')

      const request = '2026-10-27'
      const result = await resolveVerifiedSectorFlow({
        requestedTradingDay: request,
        responseResolvedTradingDay: request,
        responseStatus: 'live',
        listSnapshotDates: async () => [date, '2026-10-22'],
        readSnapshot: async (day) =>
          day === request
            ? null
            : {
                payload: {
                  date: day,
                  generatedAt: `${day}T14:00:00Z`,
                  sectorFlow: {
                    version: 1,
                    asOf: `${day}T14:00:00Z`,
                    rows: [{ sectorCode: '24', sector: 'fixture', amt: 1 }],
                    sectorIndex: { 24: 1 },
                    provenance: { coverage: { mode: 'full' } },
                  },
                },
              },
      })
      expect(result.sectorFlow.resolvedTradingDay).toBe(trades ? date : '2026-10-22')
      if (!trades)
        expect(result.provenance).toMatchObject({
          errorCode: 'SECTOR_FLOW_OWNING_DATE_MISMATCH',
          failedDate: date,
        })

      const incomingChips = { ...dayPayload({ unresolved: true }), date: request, holdings: [] }
      const cachedChips = {
        ...incomingChips,
        sectorFlow: { ...result.sectorFlow, resolvedTradingDay: date },
      }
      const { data } = projectChipsOverview(
        incomingChips,
        { payload: cachedChips, rows: new Map() },
        { requestedCodes: [] }
      )
      if (trades) expect(data.sectorFlow?.resolvedTradingDay).toBe(date)
      else {
        expect(data.sectorFlow).toBeNull()
        expect(data.meta.sections.sectorFlow.historyStatus).toBe('unknown')
      }

      for (const storageDate of [
        '2026-10-24',
        '2026-10-25',
        '2026-10-26',
        '2026-10-27',
        '2026-10-28',
      ]) {
        const pre28 = storageDate !== '2026-10-28'
        const oldPair = pre28
          ? { previous: '2026-10-22', target: date }
          : { previous: date, target: '2026-10-27' }
        const newPair = pre28
          ? { previous: '2026-10-21', target: '2026-10-22' }
          : { previous: '2026-10-22', target: '2026-10-27' }
        const pair = trades ? oldPair : newPair
        expect(resolvePriceReturnObservation(storageDate)).toEqual({ ...pair, reason: null })
        const incoming = normalizeBenchmarkSnapshot({
          schemaVersion: 1,
          date: storageDate,
          basis: 'total-return',
          inputBasis: 'adjusted',
          close: 100,
          prevClose: 100,
          returnPct: 0,
          fetchedAt: '2026-10-28T05:00:00Z',
        })
        const { payload } = mergeBenchmarkSnapshotForWrite({
          incoming,
          lane: null,
          laneReason: 'raw_gap',
          observation: oldPair,
          isCurrentDate: true,
          identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
          attemptAt: '2026-10-28T05:00:00Z',
        })
        expect(
          classifyStorageDate({
            storageDate,
            benchmark: { payload, versionToken: '1' },
            raw: { rows: [] },
          })
        ).toMatchObject({ verdict: 'missing_lane' })

        const rawPair = ({ previous, target }) => [
          { date: previous, close: 100 },
          { date: target, close: 102 },
        ]
        const oldRaw = rawPair(oldPair)
        const { lane: oldLane } = buildPriceReturnLaneForTarget({ ...oldPair, rows: oldRaw })
        const { lane: currentLane } = buildPriceReturnLaneForTarget({
          ...pair,
          rows: rawPair(pair),
        })
        expect(oldLane).not.toBeNull()
        expect(currentLane).not.toBeNull()
        const original = mergeBenchmarkSnapshotForWrite({
          incoming,
          lane: oldLane,
          observation: oldPair,
          isCurrentDate: true,
          identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
          attemptAt: '2026-10-28T05:00:00Z',
        }).payload
        expect(original.priceReturnWrite.laneOrigin).toMatchObject({ releaseSha: 'a'.repeat(40) })
        const updated = mergeBenchmarkSnapshotForWrite({
          existing: original,
          incoming,
          lane: currentLane,
          observation: pair,
          isCurrentDate: true,
          identity: { releaseSha: 'b'.repeat(40), calendarFingerprint: null },
          attemptAt: '2026-10-28T06:00:00Z',
        }).payload
        expect(updated.priceReturn).toEqual(original.priceReturn)
        expect(updated.priceReturnWrite.laneOrigin).toEqual(original.priceReturnWrite.laneOrigin)
        expect(updated.priceReturnWrite.lastAttempt).toMatchObject({
          releaseSha: 'b'.repeat(40),
          ...pair,
        })
        expect(
          classifyStorageDate({
            storageDate,
            benchmark: { payload: updated, versionToken: '2' },
            raw: { rows: oldRaw },
          })
        ).toMatchObject(
          trades
            ? { verdict: 'verified', reason: null }
            : { verdict: 'identity_unknown', reason: 'observation_changed' }
        )
      }
    } finally {
      vi.doUnmock('../../src/lib/twse-holidays.js')
      vi.resetModules()
    }
  }
)

it('returns copies of closure references and appends only sorted dual-market dates', () => {
  const other = rows.map((row) => ({ ...row, date: '2026-11-02' }))
  const calendar = buildMarketCalendar({ records, closures: [...other, ...rows] })
  calendar.classifyMarketDateFor(date, 'TWSE').refs.pop()
  calendar.classifyMarketDate(date).refs.pop()
  expect(calendar.classifyMarketDate(date).refs).toEqual(['twse', 'tpex'])
  expect([...calendar.holidays].slice(-2)).toEqual([date, '2026-11-02'])
})

const config = 'config/market-calendar/emergency'
const slug = (market) => `${market.toLowerCase()}-press-notice-20261023-detail`

it.each([
  ['TWSE', 'missing', 'EMERGENCY_MISSING'],
  ['TPEx', 'missing', 'EMERGENCY_MISSING'],
  ['TWSE', 'sha', 'EMERGENCY_SHA'],
  ['TPEx', 'sha', 'EMERGENCY_SHA'],
  ['TWSE', 'cross-market', 'EMERGENCY_CROSS_MARKET'],
  ['TPEx', 'cross-market', 'EMERGENCY_CROSS_MARKET'],
  ['TPEx', 'class', 'EMERGENCY_CLASS'],
  ['TPEx', 'fake-host', 'EMERGENCY_HOST'],
  ['TPEx', 'receipt', 'EMERGENCY_ACCEPTANCE'],
  ['TPEx', 'owner', 'EMERGENCY_ACCEPTANCE'],
  ['TPEx', 'title-only', 'EMERGENCY_BODY'],
  ['TWSE', 'title-only', 'EMERGENCY_TWSE_DETAIL'],
  ['TPEx', 'wrong-date', 'EMERGENCY_BODY'],
  ['TPEx', 'negated', 'EMERGENCY_BODY'],
  ['TPEx', 'conditional', 'EMERGENCY_BODY'],
  ['TPEx', 'duplicate', 'EMERGENCY_DUPLICATE'],
  ['TPEx', 'annual-closure', 'EMERGENCY_DATE'],
  ['TPEx', 'weekend', 'EMERGENCY_DATE'],
  ['TPEx', 'weekend-listed-open', 'EMERGENCY_DATE'],
])('%s evidence rejects %s with %s', async (market, mutation, code) => {
  const root = mkdtempSync(join(tmpdir(), 'pd-emergency-evidence-'))
  try {
    cpSync(config, join(root, config), { recursive: true })
    const closures = structuredClone(EMERGENCY_MARKET_CLOSURES)
    const row = closures.find((r) => r.market === market)
    const other = closures.find((r) => r.market !== market)
    const file = join(root, config, slug(market))
    const body = `${file}.body`
    const meta = `${file}.meta.json`
    const receipt = JSON.parse(readFileSync(meta))
    if (mutation === 'missing') rmSync(body)
    if (mutation === 'sha') writeFileSync(body, 'tampered bytes')
    if (mutation === 'cross-market') row.refs[0] = other.refs[0]
    if (mutation === 'class') receipt.class = 'tpex-press-list-title'
    if (mutation === 'fake-host')
      receipt.url = 'https://tpex.org.tw.example.invalid/www/zh-tw/news/detail'
    if (mutation === 'receipt') receipt.acquiredAt = null
    if (mutation === 'owner')
      Object.assign(receipt, {
        acquiredAt: null,
        acceptance: {
          kind: 'owner',
          quote: 'fixture',
          date: date,
          sha256: 'unbound',
          reason: 'fixture',
        },
      })
    if (['title-only', 'wrong-date', 'negated', 'conditional'].includes(mutation)) {
      const json = JSON.parse(readFileSync(body))
      if (mutation === 'wrong-date')
        json.data.content = json.data.content.replace('10月23日', '10月22日')
      else if (mutation === 'negated')
        json.data.content = json.data.content.replace('停止交易一日', '不停止交易一日')
      else if (mutation === 'conditional')
        json.data.content = json.data.content.replace('停止交易一日', '若颱風持續則停止交易一日')
      else if (market === 'TPEx') delete json.data.content
      else json.tables[0].data = []
      const bytes = Buffer.from(JSON.stringify(json))
      writeFileSync(body, bytes)
      Object.assign(receipt, {
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
    }
    if (mutation === 'duplicate') closures.push(row)
    if (mutation === 'annual-closure') row.date = '2026-10-26'
    if (mutation === 'weekend') row.date = '2026-10-24'
    let annualRecords = records
    if (mutation === 'weekend-listed-open') {
      row.date = '2026-10-24'
      annualRecords = [...records, { date: row.date, status: 'open', refs: [] }]
      expect(
        buildMarketCalendar({ records: annualRecords, closures: [] }).classifyMarketDate(row.date)
          .status
      ).toBe('scheduled-open')
    }
    writeFileSync(meta, JSON.stringify(receipt))
    await expect(
      checkEmergencyEvidence({ root, records: annualRecords, closures })
    ).rejects.toMatchObject({
      code,
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Minimal real PDF whose page text pdf.js can extract (Type0 font + ToUnicode).
function syntheticPdf(pages) {
  const chars = [...new Set(pages.join(''))]
  const hex = (n) => n.toString(16).padStart(4, '0')
  const unicode = (c) => Buffer.from(c, 'utf16le').swap16().toString('hex')
  const cmap = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    `${chars.length} beginbfchar`,
    ...chars.map((c, i) => `<${hex(i + 1)}> <${unicode(c)}>`),
    'endbfchar endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')
  const stream = (s) => `<< /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type0 /BaseFont /Synthetic /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 5 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Synthetic /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /FontDescriptor 6 0 R >>',
    stream(cmap),
    '<< /Type /FontDescriptor /FontName /Synthetic /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
  ]
  const kids = []
  for (const text of pages) {
    // pdf.js drops glyphs outside the page box, so wrap every 30 characters.
    const lines = [...text].reduce((acc, c, i) => {
      if (i % 30 === 0) acc.push('')
      acc[acc.length - 1] += hex(chars.indexOf(c) + 1)
      return acc
    }, [])
    const shown = lines.map((codes) => `<${codes}> Tj 0 -14 Td`).join(' ')
    objects.push(stream(`BT /F1 12 Tf 20 800 Td ${shown} ET`))
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`
    )
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`
  let out = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = out.length
    out += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

// Text of the archived TWSE notice PDF (page 1), as pdf.js extracts it.
const TWSE_CLOSURE = '115 年10 月 23 日集中交易市場全日休市，當日應屆交割款券順延辦理。'
const TWSE_TEXT =
  '頁 1中華民國 115 年 10 月 22 日交易部臺灣證券交易所集中交易市場115年10月23日休市一天' +
  '臺灣證券交易所表示，由於薔琵颱風來襲，臺北市政府宣布全體公教機關停止上班，' +
  TWSE_CLOSURE
const TPEX_TYPHOON = '「薔琵（CHAMPI）」'

// Rewrites archived evidence in a temp root and recomputes bytes/SHA256, so
// title, publication date, link and hashes stay consistent and any rejection
// must come from the notice content itself.
async function checkMutated({
  pdfPages,
  detail,
  tpex,
  tpexJson,
  closures = EMERGENCY_MARKET_CLOSURES,
}) {
  const root = mkdtempSync(join(tmpdir(), 'pd-emergency-body-'))
  const rewrite = (name, change) => {
    const file = join(root, config, `${name.slice(0, 4)}-press-notice-20261023-${name.slice(5)}`)
    const bytes = change(readFileSync(`${file}.body`))
    writeFileSync(`${file}.body`, bytes)
    const receipt = JSON.parse(readFileSync(`${file}.meta.json`))
    receipt.bytes = bytes.length
    receipt.sha256 = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(`${file}.meta.json`, JSON.stringify(receipt))
  }
  const editJson = (edit) => (bytes) => {
    const json = JSON.parse(bytes)
    edit(json)
    return Buffer.from(JSON.stringify(json))
  }
  try {
    cpSync(config, join(root, config), { recursive: true })
    if (pdfPages) rewrite('twse-pdf', () => syntheticPdf(pdfPages))
    if (detail) rewrite('twse-detail', editJson(detail))
    if (tpex)
      rewrite(
        'tpex-detail',
        editJson((json) => (json.data.content = tpex(json.data.content)))
      )
    if (tpexJson) rewrite('tpex-detail', editJson(tpexJson))
    return await checkEmergencyEvidence({ root, records, closures })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const checkReplacedBody = (market, replace) =>
  checkMutated(market === 'TWSE' ? { pdfPages: replace() } : { tpex: replace })

it('accepts the archived closure notices of both markets', async () => {
  await expect(
    checkEmergencyEvidence({ root: process.cwd(), records, closures: EMERGENCY_MARKET_CLOSURES })
  ).resolves.toBeUndefined()
})

it.each([
  ['TWSE same text in a synthetic PDF', 'TWSE', () => [TWSE_TEXT]],
  ['TWSE blank second page', 'TWSE', () => [TWSE_TEXT, '頁 2']],
])('accepts affirmative notice body: %s', async (_name, market, replace) => {
  await expect(checkReplacedBody(market, replace)).resolves.toBeUndefined()
})

it.each([
  [
    'TWSE conditional closure while trading continues',
    'TWSE',
    () => [
      TWSE_TEXT.replace(
        TWSE_CLOSURE,
        '若台北市政府宣布停止上班，115年10月23日集中交易市場全日休市；目前照常交易。'
      ),
    ],
  ],
  ['TWSE conditional prefix', 'TWSE', () => [TWSE_TEXT.replace('由於', '若由於')]],
  [
    'TWSE closure retracted in the same page',
    'TWSE',
    () => [`${TWSE_TEXT}惟颱風轉向，上述休市取消，115年10月23日集中交易市場照常交易。`],
  ],
  [
    'TWSE closure contradicted on another page',
    'TWSE',
    () => [TWSE_TEXT, '頁 2115年10月23日集中交易市場照常開盤。'],
  ],
  [
    'TWSE other market closes',
    'TWSE',
    () => [TWSE_TEXT.replace('日集中交易市場全日休市', '日櫃檯買賣市場全日休市')],
  ],
  [
    'TWSE other date closes',
    'TWSE',
    () => [TWSE_TEXT.replace('10 月 23 日集中交易市場全日', '10 月 22 日集中交易市場全日')],
  ],
  ['TWSE partial day', 'TWSE', () => [TWSE_TEXT.replace('全日休市', '上午休市')]],
  ['TWSE name swallows condition', 'TWSE', () => [TWSE_TEXT.replace('由於薔琵', '由於若薔琵')]],
  ['TWSE name swallows negation', 'TWSE', () => [TWSE_TEXT.replace('薔琵颱風', '薔琵未颱風')]],
  [
    'TWSE missing publication date',
    'TWSE',
    () => [TWSE_TEXT.replace('10 月 22 日交易部', '交易部')],
  ],
  ['TPEx name swallows condition', 'TPEx', (s) => s.replace(TPEX_TYPHOON, '「若薔琵（CHAMPI）」')],
  ['TPEx name swallows negation', 'TPEx', (s) => s.replace(TPEX_TYPHOON, '「薔琵（CHAMPI）不」')],
  ['TPEx name swallows clause', 'TPEx', (s) => s.replace(TPEX_TYPHOON, '「薔琵，如未」')],
  ['TPEx wrong weekday', 'TPEx', (s) => s.replace('(週五)', '(週四)')],
  [
    'TPEx closure retracted',
    'TPEx',
    (s) => s.replace('順延辦理。', '順延辦理。惟已恢復照常交易。'),
  ],
  [
    'TPEx other market only',
    'TPEx',
    (s) => s.replace('櫃檯買賣股票（含興櫃股票）、', '集中市場股票、'),
  ],
])('rejects notice body with EMERGENCY_BODY: %s', async (_name, market, replace) => {
  await expect(checkReplacedBody(market, replace)).rejects.toMatchObject({
    code: 'EMERGENCY_BODY',
  })
})

const tpexName = (name) => ({ tpex: (s) => s.replace(TPEX_TYPHOON, name) })
const tpexNameOnly = tpexName
const [TWSE_ROW, TPEX_ROW] = ['TWSE', 'TPEx'].map((market) =>
  EMERGENCY_MARKET_CLOSURES.find((row) => row.market === market)
)
const renamed = (twse, tpex) => ({
  pdfPages: [TWSE_TEXT.replace('薔琵', twse)],
  tpex: (s) => s.replace(TPEX_TYPHOON, tpex),
})
// The archived detail has fields text,html,pdf,lang with empty text/html: the
// linked PDF is then the only notice body. Non-blank text/html must restate it.
const detailField = (name, value) => (json) => {
  json.tables[0].data[json.tables[0].fields.indexOf(name)] = value
}
const CORRECTION = '更正：115年10月23日集中交易市場照常交易，不休市。'
const TWSE_PAGE = TWSE_TEXT.replace(/^頁 1/, '')
const TWSE_NOTICE = TWSE_PAGE.slice(TWSE_PAGE.indexOf('臺灣證券交易所表示'))
// A later table that holds a correction while tables[0] and the PDF stay
// unchanged (R5 major 2: only tables[0] used to be read).
const correctionTable = (json) =>
  json.tables.push({
    title: '更正',
    fields: ['text', 'html'],
    data: [CORRECTION, `<p>${CORRECTION}</p>`],
  })

it.each([
  ['both markets renamed to one typhoon', renamed('山陀兒', '「山陀兒（KRATHON）」')],
  ['both markets with a hyphenated Latin name', renamed('康芮', '「康芮（KONG-REY）」')],
  [
    'TPEx-only row with a hyphenated Latin name',
    { tpex: (s) => s.replace(TPEX_TYPHOON, '「康芮（KONG-REY）」'), closures: [TPEX_ROW] },
  ],
  // Contract §2: each market stands on its own notice; the typhoon name is
  // neither proven nor compared across markets (R5 major 1 and minor).
  ['TWSE-only row with the archived originals', { closures: [TWSE_ROW] }],
  [
    'TWSE-only row naming another typhoon',
    { pdfPages: [TWSE_TEXT.replace('薔琵', '山陀兒')], closures: [TWSE_ROW] },
  ],
  ['both markets name different typhoons', renamed('山陀兒', TPEX_TYPHOON)],
  ['TWSE adjective in the name slot', { pdfPages: [TWSE_TEXT.replace('薔琵', '強烈')] }],
  ['TPEx Chinese-only typhoon name', tpexNameOnly('「凱米」')],
  ['TPEx-only row with a Chinese-only name', { ...tpexNameOnly('「凱米」'), closures: [TPEX_ROW] }],
  ['TWSE detail text restates the whole PDF page', { detail: detailField('text', TWSE_PAGE) }],
  [
    'TWSE detail html restates the notice without its header',
    {
      detail: detailField(
        'html',
        `<p>${TWSE_PAGE.slice(TWSE_PAGE.indexOf('臺灣證券交易所集中'))}</p>`
      ),
    },
  ],
  [
    'TWSE detail text and html both restate the notice body',
    {
      detail: (json) => {
        detailField('text', TWSE_NOTICE)(json)
        detailField('html', `<div>${TWSE_NOTICE}</div>`)(json)
      },
    },
  ],
  [
    'TWSE detail fields located by name, not index',
    {
      detail: (json) => {
        const table = json.tables[0]
        table.fields.reverse()
        table.data.reverse()
      },
    },
  ],
])('accepts closure evidence: %s', async (_name, mutation) => {
  await expect(checkMutated(mutation)).resolves.toBeUndefined()
})

// Each rejection names its reason, so a fixture cannot pass by failing early
// for another cause (for example a stale hash or a different gate stage).
const PDF_BODY = /^EMERGENCY_BODY: TWSE 2026-10-23$/
const DETAIL_PROSE = /^EMERGENCY_BODY: TWSE 2026-10-23 detail prose$/
const TPEX_BODY = /^EMERGENCY_BODY: TPEx 2026-10-23$/

it.each([
  [
    'TWSE condition swallowed by the name slot (R4)',
    { pdfPages: [TWSE_TEXT.replace('由於薔琵', '由於只要薔琵')] },
    PDF_BODY,
  ],
  [
    'TWSE name longer than a typhoon name',
    { pdfPages: [TWSE_TEXT.replace('薔琵', '薔琵大型')] },
    PDF_BODY,
  ],
  [
    'TWSE detail text corrects the unchanged PDF',
    { detail: detailField('text', CORRECTION) },
    DETAIL_PROSE,
  ],
  [
    'TWSE detail html corrects the unchanged PDF',
    { detail: detailField('html', `<p>${CORRECTION}</p>`) },
    DETAIL_PROSE,
  ],
  [
    'TWSE detail text and html disagree',
    {
      detail: (json) => {
        detailField('text', CORRECTION)(json)
        detailField('html', '<p>115年10月23日集中交易市場全日休市。</p>')(json)
      },
    },
    DETAIL_PROSE,
  ],
  ['TWSE correction in a later detail table', { detail: correctionTable }, DETAIL_PROSE],
  [
    'TWSE correction in a later table, TWSE-only row',
    { detail: correctionTable, closures: [TWSE_ROW] },
    DETAIL_PROSE,
  ],
  [
    'TWSE archived image table filled with prose',
    { detail: (json) => json.tables[1].data.push(CORRECTION, '') },
    DETAIL_PROSE,
  ],
  [
    'TWSE extra top-level key with a correction',
    { detail: (json) => (json.correction = CORRECTION) },
    DETAIL_PROSE,
  ],
  [
    'TWSE detail text restates the PDF with the date changed',
    { detail: detailField('text', TWSE_PAGE.replace('10 月 23 日集中', '10 月 24 日集中')) },
    DETAIL_PROSE,
  ],
  [
    'TWSE detail text restates the PDF and appends a retraction',
    { detail: detailField('text', `${TWSE_NOTICE}惟上述休市取消。`) },
    DETAIL_PROSE,
  ],
  [
    'TWSE detail html hides a correction in a comment-free span',
    { detail: detailField('html', `<p>${TWSE_NOTICE}</p><span>${CORRECTION}</span>`) },
    DETAIL_PROSE,
  ],
  // agy review (87943ce9) major: every field of the TWSE detail is pinned.
  [
    'TWSE head text carries a correction',
    { detail: (json) => (json['head text'] = CORRECTION) },
    DETAIL_PROSE,
  ],
  [
    'TWSE notice table has an extra notes key',
    { detail: (json) => (json.tables[0].notes = CORRECTION) },
    DETAIL_PROSE,
  ],
  [
    'TWSE lang field carries a correction',
    { detail: detailField('lang', CORRECTION) },
    DETAIL_PROSE,
  ],
  // agy review (87943ce9) minor: TPEx keys and filePath are pinned.
  [
    'TPEx detail has an extra top-level key',
    { tpexJson: (json) => (json.correction = CORRECTION) },
    TPEX_BODY,
  ],
  ['TPEx data has an extra key', { tpexJson: (json) => (json.data.notes = CORRECTION) }, TPEX_BODY],
  [
    'TPEx notice attaches a file',
    { tpexJson: (json) => (json.data.filePath = '/storage/correction.pdf') },
    TPEX_BODY,
  ],
  // agy review (de2fa2da) minor: the TPEx title is pinned to the archived format.
  [
    'TPEx title carries a correction',
    { tpexJson: (json) => (json.data.title += `（${CORRECTION}）`) },
    TPEX_BODY,
  ],
  [
    'TPEx title names another day',
    { tpexJson: (json) => (json.data.title = json.data.title.replace('10月23日', '10月24日')) },
    TPEX_BODY,
  ],
  [
    'TPEx title says trading resumes',
    { tpexJson: (json) => (json.data.title = json.data.title.replace('休市一日', '照常交易')) },
    TPEX_BODY,
  ],
  ['TPEx doubled hyphen', tpexName('「康芮（KONG--REY）」'), TPEX_BODY],
  ['TPEx leading hyphen', tpexName('「康芮（-KONGREY）」'), TPEX_BODY],
  ['TPEx trailing hyphen', tpexName('「康芮（KONG-）」'), TPEX_BODY],
  ['TPEx lowercase Latin', tpexName('「康芮（Kong-Rey）」'), TPEX_BODY],
  ['TPEx condition before a valid name', tpexName('「只要康芮（KONG-REY）」'), TPEX_BODY],
  ['TPEx two-character condition as a name', tpexName('「只要（KONG-REY）」'), TPEX_BODY],
])('rejects closure evidence with EMERGENCY_BODY: %s', async (_name, mutation, message) => {
  const error = await checkMutated(mutation).then(
    () => null,
    (e) => e
  )
  expect(error).toMatchObject({ code: 'EMERGENCY_BODY' })
  expect(error.message).toMatch(message)
})

it.each([
  ['an extra field', (json) => json.tables[0].fields.push('extra')],
  ['a missing pdf field', (json) => (json.tables[0].fields[2] = 'file')],
  ['a duplicated field', (json) => (json.tables[0].fields[3] = 'text')],
])('rejects an unsupported TWSE detail format with %s', async (_name, detail) => {
  await expect(checkMutated({ detail })).rejects.toMatchObject({
    code: 'EMERGENCY_TWSE_DETAIL',
  })
})

it('rejects a renamed private date list outside the exact production exceptions', () => {
  const root = mkdtempSync(join(tmpdir(), 'pd-private-dates-'))
  try {
    for (const d of ['src', 'api', 'scripts', 'agent-bridge-standalone', 'deploy'])
      mkdirSync(join(root, d))
    const list = `const renamed = ['2026-02-01','2026-02-02','2026-02-03','2026-02-04','2026-02-05']`
    writeFileSync(join(root, 'api/example.test.js'), list)
    expect(() => checkPrivateDateLists(root)).not.toThrow()
    writeFileSync(join(root, 'api/example.js'), list)
    expect(() => checkPrivateDateLists(root)).toThrow(/PRIVATE_DATE_LIST: api\/example\.js:1/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
