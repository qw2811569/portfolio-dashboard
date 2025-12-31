import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { INIT_HOLDINGS } from '../../src/seedData.js'
import { isSkippedClosePriceInstrument } from '../../src/lib/instrumentTypes.js'
import { stubOwnerCloudBootstrap } from './support/qaHelpers.mjs'

// Manual live-path witness for #1103 PR-D (not wired into CI). Evidence goes to
// WEEKLY_EXPORT_EVIDENCE_DIR when set, otherwise to this test's Playwright output directory.
// macOS uses PDFKit; Linux uses the existing PDF.js/canvas test dependencies.
const base = String(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').trim()
// The seed and the cloud stub both carry the owner fallback list, so whichever source the app
// loads, the holdings are INIT_HOLDINGS and the expectation below is fixed, not chosen from the
// export under test.
const holdings = INIT_HOLDINGS
const events = [
  {
    id: 'closed-fixture',
    date: '2026/09/15',
    title: '已驗證事件',
    status: 'closed',
    correct: true,
  },
  { id: 'pending-fixture', date: '2026/09/25', title: '待驗證事件', status: 'pending' },
]
const watchlist = [{ code: '9999', name: '觀察測試', entryPrice: 60 }]
// Two close snapshots that differ in date, holding close and watchlist close. Each export must
// take all of them from one snapshot, never some from each (#1103 R11: one click, one snapshot).
// The first is a real walk-back (Wed 9/23 while the server is on Thu 9/24); the second is newer,
// so it replaces the first as the last good snapshot.
const SNAPSHOTS = [
  { asOf: '2026-09-23', label: '截至 9/23', fallback: true, holding: 100, watch: 80 },
  { asOf: '2026-09-24', label: '截至 9/24', fallback: false, holding: 110, watch: 90 },
]
const PRICED_CODES = ['2330', '2308', '9999']
const closeBody = ({ asOf, holding, watch }) =>
  JSON.stringify({
    status: 'resolved',
    asOf,
    serverToday: '2026-09-24',
    basis: 'shioaji-raw',
    prices: { 2330: { close: holding }, 2308: { close: holding }, 9999: { close: watch } },
    collectorErrorCount: 0,
    degraded: false,
  })

// Expected coverage and warrant rows, computed from the source list.
function expectedFor(list) {
  const eligible = list.filter((row) => !isSkippedClosePriceInstrument(row))
  const priced = eligible.filter((row) => PRICED_CODES.includes(String(row.code)))
  return {
    coverage: `${priced.length}/${eligible.length} 檔有收盤價`,
    pricedRows: priced.map((row) => `${row.name}(${row.code})`),
    warrants: list.filter(isSkippedClosePriceInstrument).map((row) => `${row.name}(${row.code})`),
  }
}

async function pdfText(path) {
  if (process.platform !== 'darwin') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const doc = await getDocument({ data: new Uint8Array(readFileSync(path)) }).promise
    let text = ''
    for (let i = 1; i <= doc.numPages; i += 1) {
      const content = await (await doc.getPage(i)).getTextContent()
      text += content.items.map((item) => item.str + (item.hasEOL ? '\n' : '')).join('') + '\n'
    }
    await doc.destroy()
    return text
  }
  return execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("PDFKit"); function run(argv) { return $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0])).string.js }',
      path,
    ],
    { encoding: 'utf8' }
  )
}

// Every page of the PDF as a PNG for a person to look at (PDFKit again); returns
// `<pages> <written>` so a page whose PNG failed to write shows up.
async function pdfPages(path, outPrefix) {
  if (process.platform !== 'darwin') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const { createCanvas } = await import('@napi-rs/canvas')
    const doc = await getDocument({ data: new Uint8Array(readFileSync(path)) }).promise
    const pages = doc.numPages
    for (let i = 1; i <= pages; i += 1) {
      const page = await doc.getPage(i)
      const viewport = page.getViewport({ scale: 1.5 })
      const canvas = createCanvas(viewport.width, viewport.height)
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
      writeFileSync(`${outPrefix}-page${i}.png`, canvas.toBuffer('image/png'))
    }
    await doc.destroy()
    return `${pages} ${pages}`
  }
  return execFileSync(
    'osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      'ObjC.import("PDFKit"); ObjC.import("AppKit"); function run(argv) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0])); const n = d.pageCount; let ok = 0; for (let i = 0; i < n; i++) { const img = d.pageAtIndex(i).thumbnailOfSizeForBox($.NSMakeSize(1190, 1684), 0); const rep = $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation); if (rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(argv[1] + "-page" + (i + 1) + ".png", true)) ok++ } return n + " " + ok }',
      path,
      outPrefix,
    ],
    { encoding: 'utf8' }
  ).trim()
}

// Which snapshot an export used, from its holding close alone; -1 if neither.
function snapshotOf(text) {
  return SNAPSHOTS.findIndex((snap) => new RegExp(`現價${snap.holding} `).test(text))
}

const HOLDING_LINE = /^.+\(([0-9A-Z]+)\) \| 股數/
// Every raw holding row of an export, duplicates kept: [code, line].
const rowLines = (text) =>
  text
    .split('\n')
    .map((line) => [line.match(HOLDING_LINE)?.[1], line])
    .filter(([code]) => code)

// What a snapshot's close makes of the priced holdings, computed here from the fixture (quantity,
// cost, close), not read from the export: each priced row's value, P&L and return, and the summary.
const money = (value) => value.toLocaleString('zh-TW')
function valuationOf(snap) {
  const priced = holdings.filter(
    (row) => !isSkippedClosePriceInstrument(row) && PRICED_CODES.includes(String(row.code))
  )
  const rows = new Map(
    priced.map((row) => {
      const value = row.qty * snap.holding
      const cost = row.qty * row.cost
      return [String(row.code), { value, pnl: value - cost, pct: ((value - cost) / cost) * 100 }]
    })
  )
  const value = [...rows.values()].reduce((sum, row) => sum + row.value, 0)
  const cost = priced.reduce((sum, row) => sum + row.qty * row.cost, 0)
  const eligible = holdings.filter((row) => !isSkippedClosePriceInstrument(row)).length
  const scope = priced.length < eligible ? `（僅含 ${priced.length} 檔）` : ''
  const ret = (((value - cost) / cost) * 100).toFixed(2)
  return {
    rows,
    summary: `持股市值：${money(value)}${scope}｜未實現損益：${money(value - cost)}｜未實現報酬率：${ret}%`,
    // The PDF's KPI row and its top contributors / drags lists (name(code) P&L).
    kpi: `持股市值 ${money(value)} 未實現損益 ${money(value - cost)} 未實現報酬率 ${ret}%`,
    // #1186: the gains list holds only P&L > 0 (largest first), the losses list only P&L < 0 (largest loss
    // first), five each at most — computed here from the fixture, not read from the export.
    ...(() => {
      const figures = priced.map((row) => ({ row, pnl: rows.get(String(row.code)).pnl }))
      const line = ({ row, pnl }) => `${row.name}(${row.code}) ${money(pnl)}`
      return {
        gains: figures
          .filter((f) => f.pnl > 0)
          .sort((a, b) => b.pnl - a.pnl)
          .slice(0, 5)
          .map(line),
        losses: figures
          .filter((f) => f.pnl < 0)
          .sort((a, b) => a.pnl - b.pnl)
          .slice(0, 5)
          .map(line),
      }
    })(),
  }
}

// The exact line a ready export prints for a source holding under a snapshot.
function readyLine(row, own) {
  const head = `${row.name}(${row.code}) | 股數${row.qty} | 成本${row.cost} | `
  const type = row.type || '股票'
  if (isSkippedClosePriceInstrument(row)) return `${head}不適用收盤價 | ${type}`
  if (PRICED_CODES.includes(String(row.code))) {
    const want = valuationOf(own).rows.get(String(row.code))
    return `${head}現價${own.holding} | 市值${money(want.value)} | 未實現損益${money(want.pnl)} | 未實現報酬率${want.pct.toFixed(2)}% | ${type}`
  }
  return `${head}無收盤價 | ${type}`
}

// Any valuation figure in the fields an export uses for one: a row field, the KPI row, a summary
// label, or a ranked "name(code) figure" line. Whatever the oracle has checked exactly is removed
// first; anything left that looks like this is a figure nobody checked.
const VALUATION_FIGURE =
  /(\| ?(現價|市值|未實現損益|損益|未實現報酬率|報酬|收盤價) ?[-+]?\d|(持股市值|未實現損益|未實現報酬率|本週市值|本週損益) [-+]?\d|報酬 [-+]?\d|(總市值|持股市值|未實現損益|損益|未實現報酬率|報酬率|報酬|市值)[：:]\s*[-+]?\d|\([0-9A-Z]+\) [-+]?\d)/

// A priced export's rows, one per source holding, each exactly what its snapshot allows: a warrant
// says the close does not apply, a code the snapshot has no close for says so, and the priced
// holding shows that snapshot's close and value.
function expectReadyRows(text, own, label) {
  const rows = rowLines(text)
  expect(rows.map(([code]) => code).sort(), `${label}: one row per holding`).toEqual(
    holdings.map((row) => String(row.code)).sort()
  )
  const byCode = new Map(holdings.map((row) => [String(row.code), row]))
  for (const [code, line] of rows)
    expect(line, `${label}: row ${code}`).toBe(readyLine(byCode.get(code), own))
}

// One export's own oracle: every snapshot-derived value from the same snapshot and none from the
// other, the exact coverage of the source list, and each of its warrants labelled as not covered.
function expectOneSnapshot(text, which, expected, label, { pdf = false } = {}) {
  const own = SNAPSHOTS[which]
  const other = SNAPSHOTS[1 - which]
  expect(text, `${label}: date and basis`).toContain(`收盤快照｜${own.label}｜shioaji-raw｜`)
  expect(text, `${label}: not the other date`).not.toContain(`收盤快照｜${other.label}｜`)
  expect(text, `${label}: exact coverage`).toContain(expected.coverage)
  if (own.fallback) expect(text, `${label}: walk-back marked`).toContain('停在前一交易日')
  else expect(text, `${label}: no walk-back mark`).not.toContain('停在前一交易日')
  for (const row of expected.pricedRows)
    expect(text, `${label}: priced row ${row}`).toMatch(
      new RegExp(
        `${row.replace(/[()]/g, '\\$&')} \\| 股數\\d+ \\| 成本[^|]+ \\| 現價${own.holding} `
      )
    )
  expect(text, `${label}: no holding close from the other snapshot`).not.toMatch(
    new RegExp(`現價${other.holding} `)
  )
  expect(text, `${label}: watchlist close`).toContain(
    `觀察測試(9999) | 收盤價${own.watch}（截至 ${own.asOf}）`
  )
  expect(text, `${label}: no watchlist close from the other snapshot`).not.toContain(
    `收盤價${other.watch}（`
  )
  // #1191: each warrant of the source list says the close does not apply. Count first, so an
  // export that lost its warrant rows cannot pass by having none to check.
  const warrantLines = text.split('\n').filter((line) => /\| 權證\s*$/.test(line))
  expect(warrantLines.length, `${label}: warrant rows`).toBe(expected.warrants.length)
  for (const row of expected.warrants)
    expect(text, `${label}: warrant ${row}`).toMatch(
      new RegExp(
        `${row.replace(/[()]/g, '\\$&')} \\| 股數\\d+ \\| 成本[^|]+ \\| 不適用收盤價 \\| 權證`
      )
    )
  expect(text, `${label}: summary`).toContain(valuationOf(own).summary)
  expect(text, `${label}: not the other snapshot's summary`).not.toContain(
    valuationOf(other).summary
  )
  if (pdf) {
    expect(text, `${label}: pdf KPI row`).toContain(valuationOf(own).kpi)
    expect(text, `${label}: not the other snapshot's KPI row`).not.toContain(valuationOf(other).kpi)
  }
  expectReadyRows(text, own, label)
  // The PDF's two rank lists, each read from its own section and compared whole; an empty list prints 無.
  // Before #1186 the builder listed a losing holding under both.
  if (pdf) {
    const section = (head, next) => {
      const from = text.indexOf(`${head}\n`)
      const to = text.indexOf(`\n${next}`, from)
      expect(from >= 0 && to > from, `${label}: ${head} section`).toBe(true)
      return text
        .slice(from + head.length + 1, to)
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    }
    expect(section('未實現獲利前 5', '未實現虧損前 5'), `${label}: 未實現獲利前 5`).toEqual(
      valuationOf(own).gains.length ? valuationOf(own).gains : ['無']
    )
    expect(section('未實現虧損前 5', '已結束事件'), `${label}: 未實現虧損前 5`).toEqual(
      valuationOf(own).losses.length ? valuationOf(own).losses : ['無']
    )
    // The event tables' third column is the event's status, never an amount: the old shared table printed
    // money(row.pnl) — 0 — on every event row. The seed data has both closed and pending events.
    const eventLines = [
      ...section('已結束事件', '待處理事件'),
      ...section('待處理事件', 'Weekly narrative'),
    ]
    expect(eventLines.length, `${label}: event tables have rows`).toBeGreaterThan(0)
    expect(
      eventLines.filter((line) => /(^|\s)0$/u.test(line)),
      `${label}: no fake 0 in the event tables`
    ).toEqual([])
    expect(eventLines.join('\n'), `${label}: closed events show a verification status`).toMatch(
      /驗證命中|驗證失準|未驗證/u
    )
    expect(eventLines.join('\n'), `${label}: pending events show 待處理`).toContain('待處理')
  }
  // Closure: every piece checked exactly above appears exactly as often as the export prints it
  // (a missing or doubled piece fails here), then is removed; no valuation figure may be left.
  const checked = [
    [valuationOf(own).summary, 2, 'summary (header and narrative)'],
    ...(pdf
      ? [
          [valuationOf(own).kpi, 1, 'pdf KPI row'],
          ...[...valuationOf(own).gains, ...valuationOf(own).losses].map((line) => [
            line,
            1,
            `ranked ${line} (its own list only)`,
          ]),
        ]
      : []),
    ...holdings.map((row) => [readyLine(row, own), 1, `row ${row.code}`]),
    [`觀察測試(9999) | 收盤價${own.watch}（截至 ${own.asOf}）`, 1, 'watchlist row'],
  ]
  for (const [piece, times, name] of checked)
    expect(text.split(piece).length - 1, `${label}: ${name} count`).toBe(times)
  // Order and place: the provenance line exactly, and every line that carries a valuation figure,
  // in the order the export prints them, equal to the sequence built from the fixture. A figure
  // line moved, doubled in one place and missing from another, or added anywhere fails here.
  const lines = text.split('\n').map((line) => line.trim())
  expect(lines, `${label}: provenance line`).toContain(
    `收盤快照｜${own.label}｜shioaji-raw｜${expected.coverage}${own.fallback ? ' · 停在前一交易日' : ''}`
  )
  const value = valuationOf(own)
  const pricedLines = holdings
    .filter((row) => PRICED_CODES.includes(String(row.code)) && !isSkippedClosePriceInstrument(row))
    .map((row) => readyLine(row, own))
  const watchLine = `觀察測試(9999) | 收盤價${own.watch}（截至 ${own.asOf}） | 進場60 | 狀態：觀察中`
  const sequence = pdf
    ? [
        value.summary,
        value.kpi,
        ...pricedLines,
        watchLine,
        ...value.gains,
        ...value.losses,
        value.summary,
      ]
    : [value.summary, `1. ${value.summary}`, ...pricedLines, watchLine]
  expect(
    lines.filter((line) => VALUATION_FIGURE.test(line)),
    `${label}: valuation lines in order`
  ).toEqual(sequence)
  // Place: each block starts right after a heading or line that appears exactly once, and holds
  // exactly the lines built from the fixture (holdings in the source list's order).
  const after = (anchor, block, name) => {
    const at = lines.indexOf(anchor)
    expect(at >= 0 && lines.indexOf(anchor, at + 1) === -1, `${label}: ${name} anchor once`).toBe(
      true
    )
    expect(lines.slice(at + 1, at + 1 + block.length), `${label}: ${name}`).toEqual(block)
  }
  const provenanceLine = `收盤快照｜${own.label}｜shioaji-raw｜${expected.coverage}${own.fallback ? ' · 停在前一交易日' : ''}`
  const rowsBlock = holdings.map((row) => readyLine(row, own))
  after(provenanceLine, [value.summary], 'summary under provenance')
  if (pdf) {
    after(
      '持股清單資料日未知。本匯出按收盤快照重算，可能與畫面報價口徑不同。',
      [
        value.kpi,
        '持倉明細',
        ...rowsBlock,
        '觀察股',
        watchLine,
        '未實現獲利前 5',
        ...(value.gains.length ? value.gains : ['無']),
        '未實現虧損前 5',
        ...(value.losses.length ? value.losses : ['無']),
        '已結束事件',
      ],
      'KPI, holdings, watchlist and rank lists'
    )
    after('Weekly narrative', [value.summary], 'summary under Weekly narrative')
  } else {
    after('## Weekly Narrative', [`1. ${value.summary}`], 'summary under Weekly Narrative')
    after('## 持倉明細', [...rowsBlock, '## 觀察股', watchLine], 'holdings and watchlist')
  }
  const rest = checked.reduce((left, [piece]) => left.split(piece).join(''), text)
  expect(
    rest.match(VALUATION_FIGURE)?.[0] ?? null,
    `${label}: unchecked valuation figure`
  ).toBeNull()
}

for (const [label, width] of [
  ['mobile', 375],
  ['desktop', 1280],
]) {
  test(`weekly live buttons ${label}`, async ({ page, context }, testInfo) => {
    const evidence = process.env.WEEKLY_EXPORT_EVIDENCE_DIR || testInfo.outputPath('weekly-export')
    mkdirSync(evidence, { recursive: true })
    await page.setViewportSize({ width, height: 860 })
    await page.clock.setFixedTime(new Date('2026-09-24T07:00:00.000Z')) // 2026-09-24(Thu)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await stubOwnerCloudBootstrap(page, { holdings, events })
    let served = 0
    let which = 0
    // Each snapshot's answers are held until the test releases them, so the copies made before
    // that are real outputs of the not-ready and the in-between states.
    const release = []
    const gates = SNAPSHOTS.map((_, i) => new Promise((resolve) => (release[i] = resolve)))
    await page.route('**/api/close-price*', async (route) => {
      served += 1
      const snapshot = which
      await gates[snapshot]
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: closeBody(SNAPSHOTS[snapshot]),
      })
    })
    // The watchlist row is a market row only with a dated quote; this is the app's own quote path.
    await page.route('**/api/twse*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          msgArray: [
            { c: '9999', n: '觀察測試', z: '70', y: '69', d: '20260924', o: '69', h: '71' },
          ],
        }),
      })
    )
    await page.addInitScript(
      ([rows, watch, eventRows]) => {
        localStorage.clear()
        sessionStorage.clear()
        const seed = {
          'pf-onboarding-completed-v1': '2026-09-24T00:00:00.000Z',
          'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-09-24' }],
          'pf-active-portfolio-v1': 'me',
          'pf-view-mode-v1': 'portfolio',
          'pf-schema-version': 3,
          'pf-me-holdings-v2': rows,
          'pf-me-watchlist-v1': watch,
          'pf-me-news-events-v1': eventRows,
        }
        for (const [key, value] of Object.entries(seed))
          localStorage.setItem(key, JSON.stringify(value))
      },
      [holdings, watchlist, events]
    )
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await page
      .getByTestId(
        label === 'desktop' ? 'header-desktop-more-toggle' : 'header-mobile-overflow-toggle'
      )
      .click()
    await expect(page.getByTestId('weekly-export-copy')).toBeVisible()
    await page.screenshot(
      guardScreenshotOptions({ path: join(evidence, `${label}-before.png`), fullPage: false })
    )

    await expect.poll(() => served, { message: 'close price fetched on mount' }).toBeGreaterThan(0)
    const copy = async () => {
      await page.getByTestId('weekly-export-copy').click()
      return page.evaluate(() => navigator.clipboard.readText())
    }
    const expected = expectedFor(holdings)
    // Readiness is read from the product's own output, not a sleep: copy every 250 ms (up to 15 s)
    // until the clipboard shows the wanted snapshot, and check every copy on the way.
    const copyUntil = async (want, checkOnTheWay) => {
      const seen = []
      await expect
        .poll(
          async () => {
            const text = await copy()
            seen.push(text)
            return snapshotOf(text)
          },
          { timeout: 15000, intervals: [250], message: `clipboard reaches snapshot ${want}` }
        )
        .toBe(want)
      seen.slice(0, -1).forEach(checkOnTheWay)
      return seen[seen.length - 1]
    }
    // Before the hook has a certified snapshot, a copy says so and carries no valuation number at
    // all. Rather than list the numbers it must not show, each holding row must be exactly the
    // not-ready row built from the source list (name, code, quantity, cost, the not-ready label,
    // type), compared code by code; no total / P&L / return figure may appear; and the watchlist
    // row shows no close.
    const holdingRow = /^.+\(([0-9A-Z]+)\) \| 股數/
    const notReadyRows = new Map(
      holdings.map((row) => [
        String(row.code),
        `${row.name}(${row.code}) | 股數${row.qty} | 成本${row.cost} | ${
          isSkippedClosePriceInstrument(row) ? '不適用收盤價' : '當期估值未取得'
        } | ${row.type || '股票'}`,
      ])
    )
    const notReady = (text, i) => {
      expect(text, `initial copy ${i}: says the snapshot is not ready`).toContain(
        '估值快照尚未就緒'
      )
      // Every raw row line, duplicates kept: one code per expected row, no more, no fewer.
      const rows = text
        .split('\n')
        .map((line) => [line.match(holdingRow)?.[1], line])
        .filter(([code]) => code)
      expect(rows.map(([code]) => code).sort(), `initial copy ${i}: one row per holding`).toEqual(
        [...notReadyRows.keys()].sort()
      )
      for (const [code, line] of rows)
        expect(line, `initial copy ${i}: not-ready row ${code}`).toBe(notReadyRows.get(code))
      expect(text, `initial copy ${i}: no total, P&L or return figure`).not.toMatch(
        /(總市值|持股市值|損益|報酬率|報酬)[：:]?\s*[-+]?\d/
      )
      expect(text, `initial copy ${i}: no watchlist close`).not.toMatch(/\| 收盤價\d/)
    }
    // Held: two copies must be the not-ready export. Then release the first snapshot.
    for (const [i, text] of [await copy(), await copy()].entries()) notReady(text, `held ${i}`)
    release[0]()
    const clipboard = await copyUntil(0, notReady)
    writeFileSync(join(evidence, `${label}-clipboard.md`), clipboard)
    expectOneSnapshot(clipboard, 0, expected, 'clipboard 1')

    // Switch the snapshot and make the hook fetch again (it refetches when the page becomes
    // visible). Every copy on the way to the second snapshot must be wholly the first.
    which = 1
    const before = served
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => served, { message: 'close price refetched' }).toBeGreaterThan(before)
    // Held: two copies must still be wholly the first snapshot. Then release the second.
    for (const [i, text] of [await copy(), await copy()].entries())
      expectOneSnapshot(text, 0, expected, `held transition ${i}`)
    release[1]()
    const latest = await copyUntil(1, (text, i) =>
      expectOneSnapshot(text, 0, expected, `transition copy ${i}`)
    )
    writeFileSync(join(evidence, `${label}-clipboard-2.md`), latest)
    expectOneSnapshot(latest, 1, expected, 'clipboard 2')

    const mdPromise = page.waitForEvent('download')
    await page.getByTestId('weekly-export-md').click()
    const mdDownload = await mdPromise
    const mdPath = join(evidence, `${label}-${mdDownload.suggestedFilename()}`)
    await mdDownload.saveAs(mdPath)
    expectOneSnapshot(readFileSync(mdPath, 'utf8'), 1, expected, 'markdown')

    const pdfPromise = page.waitForEvent('download', { timeout: 30000 })
    await page.getByTestId('weekly-export-pdf').click()
    const pdfDownload = await pdfPromise
    const pdfPath = join(evidence, `${label}-${pdfDownload.suggestedFilename()}`)
    await pdfDownload.saveAs(pdfPath)
    expect(readFileSync(pdfPath).subarray(0, 5).toString()).toBe('%PDF-')
    const pdf = await pdfText(pdfPath)
    writeFileSync(join(evidence, `${label}-pdf.txt`), pdf)
    expectOneSnapshot(pdf, 1, expected, 'pdf', { pdf: true })
    const [pages, written] = (await pdfPages(pdfPath, join(evidence, `${label}-pdf`)))
      .split(' ')
      .map(Number)
    expect(pages, 'pdf pages').toBeGreaterThan(0)
    expect(written, 'every pdf page written as png').toBe(pages)
    await page.screenshot(
      guardScreenshotOptions({ path: join(evidence, `${label}-after.png`), fullPage: false })
    )
  })
}
