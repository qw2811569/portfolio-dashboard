// @ts-check
import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'

const PUBLIC_DIR = resolve(process.cwd(), 'public')
const COVER_PREF_KEY = 'pf-shun-cover-v1'
const PAYLOAD_PREFIX = 'pf-daily-print-payload-'

let serverProcess = null
let printBaseUrl = ''

const BASE_PRINT_PAYLOAD = {
  schemaVersion: 1,
  reportDate: '2026/05/07',
  reportTime: '15:00',
  portfolioName: '小奎主要投資',
  totalTodayPnl: 5170,
  totalVal: 1234567,
  holdingsCount: 5,
  portfolioReturnPct: 0.4187,
  analysisStageLabel: '資料確認版',
  analysisStage: 't1-confirmed',
  topContributors: [{ code: '2330', name: '台積電', todayPnl: 4200 }],
  topHolding: {
    code: '2330',
    name: '台積電',
    value: 950000,
    weightPct: 76.95,
    industry: '半導體',
  },
  industryAllocation: [
    { industry: '半導體', value: 950000, weightPct: 76.95, count: 2, todayPnl: 4110 },
    { industry: '金融', value: 170000, weightPct: 13.77, count: 2, todayPnl: 820 },
    { industry: '傳產', value: 114567, weightPct: 9.28, count: 1, todayPnl: 240 },
  ],
  changeSummary: { positiveCount: 3, negativeCount: 1, flatCount: 1, alertCount: 2 },
  changes: [
    {
      code: '2330',
      name: '台積電',
      changePct: 4.2,
      todayPnl: 4200,
      type: '股票',
      industry: '半導體',
      value: 950000,
      weightPct: 76.95,
    },
    {
      code: '2454',
      name: '聯發科',
      changePct: -3.5,
      todayPnl: -90,
      type: '股票',
      industry: '半導體',
      value: 240000,
      weightPct: 19.44,
    },
    {
      code: '2881',
      name: '富邦金',
      changePct: 1.2,
      todayPnl: 610,
      type: '股票',
      industry: '金融',
      value: 120000,
      weightPct: 9.72,
    },
  ],
  viewMode: 'retail',
  holdingsPriceIndex: {
    status: 'admitted',
    reason: null,
    latestDate: '2026-05-07',
    previousDate: '2026-05-06',
    portfolioReturnPct: 0.61,
    benchmarkReturnPct: 0.4,
    diffPct: 0.21,
    excludedWarrantCount: 1,
    disclosures: [
      'price_return_only',
      'excludes_dividends_cash_and_flows',
      'excludes_warrants',
      'previous_close_rebalance',
    ],
  },
}

const ROLL_CALL_BUCKETS = [
  { industry: 'IC 設計', industryGroup: 'ai_semi' },
  { industry: '散熱', industryGroup: 'semi_downstream' },
  { industry: '金融', industryGroup: 'finance' },
  { industry: '航運', industryGroup: 'other' },
]

const THEME_GROUPS = [
  { id: 'ai_semi', title: 'AI · 半導體' },
  { id: 'semi_downstream', title: '半導體下游' },
  { id: 'finance', title: '金融' },
  { id: 'other', title: '其他' },
]

function makeRollCallRows(holdingCount) {
  return Array.from({ length: holdingCount }, (_, index) => {
    const bucket = ROLL_CALL_BUCKETS[index % ROLL_CALL_BUCKETS.length]
    const sign = index % 3 === 0 ? -1 : 1
    return {
      code: String(9100 + index),
      name: `測試持股${String(index + 1).padStart(2, '0')}`,
      industry: bucket.industry,
      industryGroup: bucket.industryGroup,
      changePct: sign * (0.15 + (index % 5) * 0.22),
      todayPnl: sign * (80 + index * 17),
      cumulativePnl: (index % 2 === 0 ? 1 : -1) * (500 + index * 137),
      daysHeld: null,
    }
  })
}

function summarizeChangeCounts(changes) {
  return changes.reduce(
    (summary, change) => {
      // SWEEP-45: mirror src — an unknown delta (null/non-finite) is skipped, not counted as 持平.
      if (change?.changePct == null) return summary
      const pct = Number(change.changePct)
      if (!Number.isFinite(pct)) return summary
      if (pct > 0) summary.positiveCount += 1
      else if (pct < 0) summary.negativeCount += 1
      else summary.flatCount += 1
      if (pct > 3 || pct < -3) summary.alertCount += 1
      return summary
    },
    { positiveCount: 0, negativeCount: 0, flatCount: 0, alertCount: 0 }
  )
}

function summarizeIndustryAllocation(rollCallRows, totalVal) {
  const byIndustry = new Map()
  rollCallRows.forEach((row, index) => {
    const value = 50000 + index * 3000
    const current = byIndustry.get(row.industry) || {
      industry: row.industry,
      value: 0,
      weightPct: 0,
      count: 0,
      todayPnl: 0,
    }
    current.value += value
    current.count += 1
    current.todayPnl += row.todayPnl
    byIndustry.set(row.industry, current)
  })
  return Array.from(byIndustry.values()).map((row) => ({
    ...row,
    weightPct: totalVal > 0 ? (row.value / totalVal) * 100 : 0,
  }))
}

function makeThemeSections(rollCallRows, themeSectionCount) {
  const byGroup = new Map(THEME_GROUPS.map((group) => [group.id, []]))
  rollCallRows.forEach((row) => {
    const bucket = byGroup.get(row.industryGroup) || byGroup.get('other')
    bucket.push(row)
  })
  return THEME_GROUPS.map((group) => {
    const holdings = byGroup.get(group.id) || []
    if (holdings.length === 0) return null
    const groupContribution = holdings.reduce((sum, row) => sum + row.todayPnl, 0)
    const groupReturnPct =
      holdings.reduce((sum, row) => sum + row.changePct, 0) / Math.max(1, holdings.length)
    return {
      id: group.id,
      title: group.title,
      holdings,
      groupContribution,
      groupReturnPct,
      narrative:
        `今天 ${group.title} 群 ${holdings.length} 檔 · 群淨貢獻 ${groupContribution >= 0 ? '+' : ''}${groupContribution}。\n` +
        `領頭: ${holdings[0].name} ${holdings[0].changePct >= 0 ? '+' : ''}${holdings[0].changePct.toFixed(2)}%。`,
    }
  })
    .filter(Boolean)
    .slice(0, themeSectionCount)
}

function makePrintPayload({ holdingCount = 5, themeSectionCount = 3 } = {}) {
  const now = Date.now()
  const rollCallRows = makeRollCallRows(holdingCount)
  const changes = rollCallRows.map((row) => ({
    code: row.code,
    name: row.name,
    changePct: row.changePct,
    todayPnl: row.todayPnl,
    type: '股票',
    industry: row.industry,
    value: 50000,
    weightPct: holdingCount > 0 ? 100 / holdingCount : 0,
  }))
  const totalTodayPnl = changes.reduce((sum, change) => sum + change.todayPnl, 0)
  const topContributor = changes
    .slice()
    .sort((a, b) => Math.abs(b.todayPnl) - Math.abs(a.todayPnl))[0]
  const totalVal = holdingCount > 0 ? 1234567 + holdingCount * 10000 : 0
  return {
    ...BASE_PRINT_PAYLOAD,
    totalTodayPnl,
    totalVal,
    holdingsCount: holdingCount,
    portfolioReturnPct: totalVal > 0 ? (totalTodayPnl / totalVal) * 100 : 0,
    topContributors: topContributor ? [topContributor] : [],
    topHolding: rollCallRows[0]
      ? {
          code: rollCallRows[0].code,
          name: rollCallRows[0].name,
          value: 50000,
          weightPct: holdingCount > 0 ? 100 / holdingCount : 0,
          industry: rollCallRows[0].industry,
        }
      : null,
    industryAllocation: summarizeIndustryAllocation(rollCallRows, totalVal),
    changeSummary: summarizeChangeCounts(changes),
    changes,
    rollCallRows,
    themeSections: makeThemeSections(rollCallRows, themeSectionCount),
    createdAtMs: now,
    expiresAtMs: now + 15 * 60_000,
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

async function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : null
      server.close(() => {
        if (port) resolvePort(port)
        else rejectPort(new Error('Unable to allocate local static server port'))
      })
    })
  })
}

async function waitForServer(url, processRef, getStderr) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (processRef.exitCode !== null) {
      throw new Error(`Static server exited early: ${getStderr()}`)
    }
    try {
      const response = await fetch(url, { method: 'HEAD' })
      if (response.ok) return
    } catch (_err) {
      // Keep polling until Python finishes binding the port.
    }
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${url}: ${getStderr()}`)
}

async function startLocalStaticServer() {
  const port = await findFreePort()
  const proc = spawn(
    'python3',
    ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '-d', PUBLIC_DIR],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  let stderr = ''
  proc.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  await new Promise((resolveSpawn, rejectSpawn) => {
    proc.once('spawn', resolveSpawn)
    proc.once('error', rejectSpawn)
  })
  const baseUrl = `http://127.0.0.1:${port}`
  await waitForServer(`${baseUrl}/daily-report-print.html`, proc, () => stderr)
  serverProcess = proc
  return baseUrl
}

async function stopLocalStaticServer() {
  if (!serverProcess || serverProcess.exitCode !== null) return
  const proc = serverProcess
  serverProcess = null
  proc.kill()
  await Promise.race([new Promise((resolveExit) => proc.once('exit', resolveExit)), sleep(1000)])
}

function countPdfPages(pdfBuffer) {
  const text = pdfBuffer.toString('latin1')
  return (text.match(/\/Type\s*\/Page\b/g) || []).length
}

async function seedAndOpenPrintPage(
  page,
  { cover = 'c', holdingCount = 5, themeSectionCount = 3, hpiUnavailable = false } = {}
) {
  const payloadKey = `page-count-${cover}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await page.addInitScript(
    ({ coverPrefKey, coverValue, payloadStorageKey, payloadValue }) => {
      if (coverValue === 'd') window.localStorage.setItem(coverPrefKey, 'd')
      else window.localStorage.removeItem(coverPrefKey)
      window.localStorage.setItem(payloadStorageKey, JSON.stringify(payloadValue))
    },
    {
      coverPrefKey: COVER_PREF_KEY,
      coverValue: cover,
      payloadStorageKey: `${PAYLOAD_PREFIX}${payloadKey}`,
      payloadValue: {
        ...makePrintPayload({ holdingCount, themeSectionCount }),
        ...(hpiUnavailable
          ? {
              portfolioId: 'p-900',
              holdingsPriceIndex: {
                status: 'unavailable',
                reason: 'portfolio_not_scoped',
                portfolioReturnPct: null,
                benchmarkReturnPct: null,
                diffPct: null,
              },
            }
          : {}),
      },
    }
  )
  await page.goto(`${printBaseUrl}/daily-report-print.html?payloadKey=${payloadKey}`, {
    waitUntil: 'domcontentloaded',
  })
  await page.waitForFunction(() => document.querySelectorAll('.page').length === 9)
  await page.waitForFunction(() => !document.fonts || document.fonts.status === 'loaded', null, {
    timeout: 10000,
  })
  await page.emulateMedia({ media: 'print' })
}

async function collectPrintMetrics(page) {
  return page.evaluate(() => {
    const probe = document.createElement('div')
    probe.style.cssText =
      'position:absolute;left:-9999px;top:-9999px;width:210mm;height:297mm;pointer-events:none;'
    document.body.appendChild(probe)
    const a4 = probe.getBoundingClientRect()
    probe.remove()

    const pages = Array.from(document.querySelectorAll('.page')).map((el) => {
      const style = window.getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      const visible = style.display !== 'none' && style.visibility !== 'hidden'
      const heightDelta = visible ? Math.max(0, rect.height - a4.height) : 0
      const scrollDelta = visible ? Math.max(0, el.scrollHeight - el.clientHeight) : 0
      return {
        id: el.id || null,
        className: el.className,
        visible,
        height: rect.height,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        overflowDelta: Math.max(heightDelta, scrollDelta),
      }
    })

    return {
      blankText: document.querySelector('.daily-print-blank')?.textContent || null,
      totalPageNodes: pages.length,
      visiblePageCount: pages.filter((entry) => entry.visible).length,
      visibleCoverIds: pages
        .filter((entry) => entry.visible && /^cover-[cd]$/.test(entry.id || ''))
        .map((entry) => entry.id),
      maxOverflowDelta: Math.max(
        0,
        ...pages.filter((entry) => entry.visible).map((entry) => entry.overflowDelta)
      ),
      rollCallRowCount: document.querySelectorAll(
        '[data-print-list="roll-call-rows"] .industry-row'
      ).length,
      rollCallCollapseText:
        document.querySelector('[data-print-list="roll-call-rows"] .industry-row.is-collapsed')
          ?.textContent || '',
      hpiComparison:
        document.querySelector('[data-print-bind="hpi-comparison"]')?.textContent || '',
      hpiDisclosures: Array.from(
        { length: 4 },
        (_, i) =>
          document.querySelector(`[data-print-bind="hpi-disclosure-${i}"]`)?.textContent || ''
      ),
      kpiSub: document.querySelector('[data-print-bind="kpi-today-pnl-sub"]')?.textContent || '',
      pages,
    }
  })
}

async function renderPdfCase(
  browser,
  {
    cover = 'c',
    abortFonts = false,
    holdingCount = 5,
    themeSectionCount = 3,
    hpiUnavailable = false,
  } = {}
) {
  const page = await browser.newPage()
  try {
    if (abortFonts) {
      await page.route('**/fonts/**', (route) => route.abort())
    }
    await seedAndOpenPrintPage(page, { cover, holdingCount, themeSectionCount, hpiUnavailable })
    const metrics = await collectPrintMetrics(page)
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
    })
    return {
      cover,
      pdfPageCount: countPdfPages(pdf),
      ...metrics,
    }
  } finally {
    await page.close()
  }
}

test.describe('daily-report-print.html PDF page-count contract', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium-only PDF generation')

  test.beforeAll(async () => {
    printBaseUrl = process.env.DAILY_PRINT_BASE_URL
      ? process.env.DAILY_PRINT_BASE_URL.replace(/\/+$/, '')
      : await startLocalStaticServer()
  })

  test.afterAll(async () => {
    await stopLocalStaticServer()
  })

  for (const cover of ['c', 'd']) {
    test(`${cover.toUpperCase()} cover exports exactly 8 A4 PDF pages`, async ({ browser }) => {
      const result = await renderPdfCase(browser, { cover })
      expect(result.blankText).toBeNull()
      expect(result.totalPageNodes).toBe(9)
      expect(result.visiblePageCount).toBe(8)
      expect(result.visibleCoverIds).toEqual([`cover-${cover}`])
      expect(result.maxOverflowDelta).toBeLessThanOrEqual(1)
      expect(result.pdfPageCount).toBe(8)
      expect(result.hpiComparison).toBe('持股 +0.61%｜0050 +0.40%｜差 +0.21pp')
      expect(result.hpiDisclosures).toEqual([
        '只看持股價格',
        '不含股息、現金與入出金',
        '權證 1 檔不計入',
        '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
      ])
      expect(result.kpiSub).not.toContain('0050')
    })
  }

  for (const holdingCount of [0, 1, 5, 20, 30]) {
    test(`P7 exports exactly 8 A4 PDF pages with ${holdingCount} holdings`, async ({ browser }) => {
      const result = await renderPdfCase(browser, { cover: 'c', holdingCount })
      expect(result.blankText).toBeNull()
      expect(result.totalPageNodes).toBe(9)
      expect(result.visiblePageCount).toBe(8)
      expect(result.visibleCoverIds).toEqual(['cover-c'])
      expect(result.maxOverflowDelta).toBeLessThanOrEqual(1)
      expect(result.pdfPageCount).toBe(8)
      if (holdingCount === 30) {
        expect(result.rollCallCollapseText).toContain('+')
        expect(result.rollCallRowCount).toBeLessThanOrEqual(20)
      }
    })
  }

  for (const themeSectionCount of [1, 2, 3, 4]) {
    test(`P3-P5 exports exactly 8 A4 PDF pages with ${themeSectionCount} theme sections`, async ({
      browser,
    }) => {
      const result = await renderPdfCase(browser, {
        cover: 'c',
        holdingCount: 12,
        themeSectionCount,
      })
      expect(result.blankText).toBeNull()
      expect(result.totalPageNodes).toBe(9)
      expect(result.visiblePageCount).toBe(8)
      expect(result.visibleCoverIds).toEqual(['cover-c'])
      expect(result.maxOverflowDelta).toBeLessThanOrEqual(1)
      expect(result.pdfPageCount).toBe(8)
    })
  }

  test('#900 p-* HPI unavailable still exports PDF without fabricated performance', async ({
    browser,
  }) => {
    const result = await renderPdfCase(browser, { hpiUnavailable: true })
    expect(result.blankText).toBeNull()
    expect(result.pdfPageCount).toBe(8)
    expect(result.hpiComparison).toBe('持股 vs 0050：列印當下尚無可核對的價格比較。')
    expect(result.hpiDisclosures).toEqual(['', '', '', ''])
    expect(result.hpiComparison).not.toContain('%')
    expect(result.kpiSub).not.toContain('0050')
  })

  test('keeps the 8-page PDF contract when self-hosted fonts fail', async ({ browser }) => {
    const result = await renderPdfCase(browser, { cover: 'c', abortFonts: true })
    expect(result.blankText).toBeNull()
    expect(result.visiblePageCount).toBe(8)
    expect(result.maxOverflowDelta).toBeLessThanOrEqual(1)
    expect(result.pdfPageCount).toBe(8)
  })
})
