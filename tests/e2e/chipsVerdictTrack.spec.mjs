import { completeFixture, completeResponse } from '../fixtures/chips-complete-day.js'
import './chipsDayDisplay.mjs'
// @ts-check
// CHIPS LOCK 契約 5／5.1 (#1318): every verdict word renders on one line with its painted
// content inside the cell — desktop 92px track on one line, mobile 64px track with the
// 「推估」 marker wrapping under the word — including 「資料未齊」, the widest content.
// Local-run browser evidence; point PORTFOLIO_BASE_URL at a local dev server.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  saveLocatorScreenshot,
  savePageScreenshot,
} from './support/qaHelpers.mjs'

// This local fixture suite must never fall through to a real API or external host.
test.beforeEach(async ({ context }) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(PORTFOLIO_BASE_URL))
    throw new Error('loopback base URL required')
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.hostname !== '127.0.0.1') return route.abort()
    if (url.pathname.startsWith('/api/') && route.request().resourceType() !== 'script')
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    return route.continue()
  })
})

const codes = ['2330', '2454', '2308', '2317', '6505', '3017']
const names = ['台積電', '聯發科', '台達電', '鴻海', '台塑化', '奇鋐']
const holdings = codes.map((code, i) => ({
  code,
  name: names[i],
  qty: 1,
  price: 100,
  cost: 100,
  value: 100,
  pnl: 0,
  pct: 0,
  type: '股票',
}))
const base = { inst: 1200, margin: -2, big: 1, sources: { institutional: 'ok', margin: 'ok' } }
// 3017 is held but absent from the payload, so it renders 「資料未齊」＋「推估」 (widest content).
const rows = [
  { ...base, code: '2330', verdict: '集中', tone: 'cta', status: 'partial', big: null },
  { ...base, code: '2454', verdict: '背離', tone: 'negative', status: 'partial', big: null },
  { ...base, code: '2308', verdict: '沉澱', tone: 'cta-soft', status: 'ok' },
  { ...base, code: '2317', verdict: '觀察', tone: 'iron', status: 'ok' },
  { ...base, code: '6505', verdict: '鬆動', tone: 'negative', status: 'partial', big: null },
]

for (const width of [375, 1280]) {
  test(`#1318 verdict words stay single-line inside their track at ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await stubOwnerCloudBootstrap(page, { holdings })
    await page.addInitScript((holdings) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      localStorage.clear()
      sessionStorage.clear()
      const seed = {
        'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': holdings,
        'pf-me-log-v2': [],
        'pf-me-targets-v1': {},
        'pf-me-watchlist-v1': [],
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    }, holdings)
    await page.route('**/api/chips-overview', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          date: '2026-06-10',
          holdings: rows.map((row) => completeFixture(row, '2026-06-09')),
          sectorFlow: null,
          focusSeries: null,
          provenance: {
            status: 'fallback',
            portfolioId: 'me',
            resolvedTradingDay: '2026-06-09',
            version: 'verdict-track-fixture',
            coverage: { requested: codes.length, resolved: rows.length },
          },
          meta: { status: 'ok', snapshotDate: '2026-06-09', cacheHit: true },
        }),
      })
    )
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    const section = page.getByTestId('chips-holdings-section')
    await expect(section).toBeVisible()
    await expect(page.locator('[data-testid="chip-holding-verdict"]')).toHaveCount(codes.length)
    await expect(page.locator('[data-testid="chip-holding-fallback-hint"]')).toHaveCount(4)
    await expect(page.getByTestId('chip-holding-row-3017')).toContainText('資料未齊')
    // Measure only after web fonts settle; fallback-font metrics are not the page.
    await page.evaluate(async () => {
      await document.fonts.ready
    })

    const cells = await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="chip-holding-verdict"]')].map((cell) => {
        const lineCount = (node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return [...range.getClientRects()].filter((r) => r.width > 0).length
        }
        const word = [...cell.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)
        const hint = cell.querySelector('[data-testid="chip-holding-fallback-hint"]')
        const wordRange = document.createRange()
        if (word) wordRange.selectNodeContents(word)
        const wordRect = word ? wordRange.getBoundingClientRect() : null
        const wordTop = wordRect ? wordRect.top : null
        // flex-wrap makes the dot its own flex item: it must stay on the word's line.
        const dot = cell.querySelector('[data-verdict-dot]')?.getBoundingClientRect()
        const dotCenterMinusWordCenter =
          dot && wordRect ? dot.top + dot.height / 2 - (wordRect.top + wordRect.height / 2) : null
        // The cell is right-aligned, so non-wrapping content spills to the LEFT:
        // scrollWidth ignores start-side overflow and the cell box itself keeps
        // the track width. Measure the painted content (dot + word + marker).
        const row = /** @type {HTMLElement} */ (cell.parentElement)
        const tracks = getComputedStyle(row).gridTemplateColumns.split(' ').map(parseFloat)
        const rect = cell.getBoundingClientRect()
        const content = document.createRange()
        content.selectNodeContents(cell)
        const parts = [...content.getClientRects()].filter((r) => r.width > 0)
        const contentLeft = Math.min(...parts.map((r) => r.left))
        const contentRight = Math.max(...parts.map((r) => r.right))
        const prev = cell.previousElementSibling?.getBoundingClientRect()
        return {
          text: cell.textContent,
          width: rect.width,
          trackWidth: tracks[tracks.length - 1],
          contentInsideLeft: contentLeft - rect.left,
          contentInsideRight: rect.right - contentRight,
          contentGapToPrev: prev ? contentLeft - prev.right : null,
          wordLines: word ? lineCount(word) : 0,
          hintLines: hint ? lineCount(hint) : null,
          dotCenterMinusWordCenter,
          hintTopMinusWordTop:
            hint && wordTop !== null ? hint.getBoundingClientRect().top - wordTop : null,
        }
      })
    )
    testInfo.annotations.push({ type: 'verdict-cells', description: JSON.stringify(cells) })
    for (const cell of cells) {
      expect(cell.width, cell.text).toBeGreaterThan(0)
      expect(cell.wordLines, cell.text).toBe(1)
      expect(cell.dotCenterMinusWordCenter, cell.text).not.toBeNull()
      expect(Math.abs(cell.dotCenterMinusWordCenter), cell.text).toBeLessThan(3)
      if (cell.hintLines !== null) expect(cell.hintLines, cell.text).toBe(1)
      expect(cell.trackWidth, cell.text).toBe(width === 375 ? 64 : 92)
      // Desktop keeps the marker on the word's line; mobile may wrap it below.
      if (width !== 375 && cell.hintTopMinusWordTop !== null)
        expect(Math.abs(cell.hintTopMinusWordTop), cell.text).toBeLessThan(4)
      expect(cell.width, cell.text).toBeLessThanOrEqual(cell.trackWidth + 0.5)
      expect(cell.contentInsideLeft, cell.text).toBeGreaterThanOrEqual(-0.5)
      expect(cell.contentInsideRight, cell.text).toBeGreaterThanOrEqual(-0.5)
      expect(cell.contentGapToPrev, cell.text).toBeGreaterThanOrEqual(0)
    }

    // Header and rows are separate grids: every column edge must line up, so a
    // track changed in one place but not the other fails here.
    const alignment = await page.evaluate(() => {
      const edges = (el) =>
        [...el.children].map((c) => {
          const r = c.getBoundingClientRect()
          return [r.left, r.right]
        })
      const header = edges(document.querySelector('[data-testid="chips-holdings-header"]'))
      const rows = [...document.querySelectorAll('[data-testid^="chip-holding-row-"]')].map(
        (row) => ({ code: row.getAttribute('data-testid'), edges: edges(row) })
      )
      return { header, rows }
    })
    expect(alignment.header.length).toBe(width === 375 ? 4 : 6)
    expect(alignment.rows).toHaveLength(codes.length)
    for (const row of alignment.rows) {
      expect(row.edges.length, row.code).toBe(alignment.header.length)
      row.edges.forEach(([left, right], i) => {
        expect(Math.abs(left - alignment.header[i][0]), `${row.code} col ${i} left`).toBeLessThan(
          0.5
        )
        expect(Math.abs(right - alignment.header[i][1]), `${row.code} col ${i} right`).toBeLessThan(
          0.5
        )
      })
    }

    // LOCK 契約 5: the metric mini-axis stays 64px and every metric cell's painted
    // content stays inside its own cell (the widened verdict track takes room
    // from the 1fr metric columns at 375px).
    const metrics = await page.evaluate(() =>
      [...document.querySelectorAll('[data-metric-cell]')].map((cell) => {
        const box = /** @type {HTMLElement} */ (cell.parentElement).getBoundingClientRect()
        const axis = cell.querySelector('[data-metric-axis]')?.getBoundingClientRect()
        const content = document.createRange()
        content.selectNodeContents(cell)
        const parts = [...content.getClientRects()].filter((r) => r.width > 0)
        return {
          text: cell.textContent,
          axisWidth: axis ? axis.width : 0,
          insideLeft: Math.min(...parts.map((r) => r.left)) - box.left,
          insideRight: box.right - Math.max(...parts.map((r) => r.right)),
        }
      })
    )
    expect(metrics.length).toBe(codes.length * (width === 375 ? 1 : 3))
    for (const metric of metrics) {
      expect(Math.abs(metric.axisWidth - 64), metric.text).toBeLessThan(0.5)
      expect(metric.insideLeft, metric.text).toBeGreaterThanOrEqual(-0.5)
      expect(metric.insideRight, metric.text).toBeGreaterThanOrEqual(-0.5)
    }

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true)
    expect(errors).toEqual([])
    await saveLocatorScreenshot(section, testInfo, `chips-verdict-track-${width}.png`)
  })
}

// #1296: same existing CI-filtered spec, with independent API inputs and the real App entry.
{
  // @ts-check
  // Unit counterpart: tests/fixtures/chipsFlowDisclosure.mjs; keep boundary options aligned.
  // Fixed UI boundary inputs, not market data or proof of producer calendar behavior.
  const REQUEST_DAY = '2026-06-10'
  function attempt(status = 'failed', day = REQUEST_DAY) {
    return {
      schemaVersion: 1,
      attemptId: `ui-${status}-${day}`,
      requestedTradingDay: day,
      attemptedAt: `${day}T10:00:00.000Z`,
      completedAt: `${day}T10:05:00.000Z`,
      status,
      isPartial:
        status === 'partial' ? true : ['unknown', 'failed'].includes(status) ? null : false,
      failedStage: status === 'failed' ? 'catalog' : null,
      errors: [],
      sources: {
        catalog: 'twse:t187ap03_L',
        close: 'finmind:TaiwanStockPrice',
        institutional: 'twse:T86',
      },
    }
  }
  function disclosurePayload({
    status = 'failed',
    sectorDay = REQUEST_DAY,
    history = 'has-history',
    tier = 'tier2',
    overlay = 'ok',
    portfolioId = 'me',
    coverage = null,
    requestDay = REQUEST_DAY,
    coreDay = REQUEST_DAY,
    sourceStatus = tier === 'tier1' ? 'live' : tier === 'tier2' ? 'degraded' : 'window-exhausted',
    responseStatus = tier === 'tier2' ? 'degraded' : 'live',
    contributingDates = undefined,
    calendarUnknownDates = undefined,
  } = {}) {
    const section = {
      tier,
      status: sourceStatus,
      resolvedTradingDay: tier === 'tier3' ? null : sectorDay,
      historyStatus: history,
      latestAttempt: status === 'unconfirmed' ? null : attempt(status, requestDay),
      latestAttemptStatus: status === 'unconfirmed' ? 'unknown' : status,
      buildResult: attempt('ok', sectorDay),
      portfolioOverlay: {
        status: overlay,
        unresolvedCodes: overlay === 'ok' ? [] : ['2330'],
        mappingSource: null,
        errors: [],
      },
      coverage,
      // #1338 optional window fields; absent unless a scenario declares them.
      ...(contributingDates ? { contributingDates } : {}),
      ...(calendarUnknownDates ? { calendarUnknownDates } : {}),
    }
    return {
      date: requestDay,
      holdings:
        /^\d{4}-\d{2}-\d{2}$/.test(coreDay) && Number.isFinite(Date.parse(coreDay))
          ? [
              completeFixture(
                {
                  code: '2330',
                  inst: 123,
                  margin: -1,
                  big: 2,
                  status: 'ok',
                  verdict: '集中',
                  sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
                },
                coreDay
              ),
            ]
          : [],
      sectorFlow:
        tier === 'tier3'
          ? null
          : {
              resolvedTradingDay: sectorDay,
              rows: [
                { sectorCode: '24', sector: '半導體業', amt: 12, held: true },
                { sectorCode: '17', sector: '金融保險業', amt: -3, held: false },
              ],
              heldHero: { inflow: 1, total: 1 },
              provenance: section,
            },
      focusSeries: null,
      provenance: {
        status: responseStatus,
        portfolioId,
        resolvedTradingDay: coreDay,
        version: 'ui-disclosure-v1',
        coverage: { requested: 1, resolved: 1, unavailable: 0 },
      },
      meta: { snapshotDate: coreDay, bigAsOf: '2026-06-05', sections: { sectorFlow: section } },
    }
  }

  const holdings = [
    {
      code: '2330',
      name: '台積電',
      qty: 1,
      price: 100,
      cost: 100,
      value: 100,
      pnl: 0,
      pct: 0,
      type: '股票',
    },
  ]
  const cases = [
    {
      name: 'success-storage-degraded',
      options: { status: 'ok', sourceStatus: 'degraded' },
      label: '可驗證資料 · 降級來源',
    },
    {
      name: 'success-fallback-core-older',
      options: {
        status: 'ok',
        sourceStatus: 'fallback',
        responseStatus: 'fallback',
        coreDay: '2026-06-09',
      },
      label: '可驗證資料',
    },
    {
      name: 'success-fallback-core-same',
      options: { status: 'ok', sourceStatus: 'fallback', responseStatus: 'fallback' },
      label: '可驗證資料 · 備援來源',
    },
    {
      name: 'success-fallback-core-missing',
      options: {
        status: 'ok',
        sourceStatus: 'fallback',
        responseStatus: 'unavailable',
        coreDay: null,
      },
      label: '可驗證資料 · 備援來源',
    },
    {
      name: 'success-fallback-core-nontrading',
      options: {
        status: 'ok',
        sourceStatus: 'fallback',
        responseStatus: 'fallback',
        coreDay: '2026-06-07',
      },
      label: '可驗證資料 · 備援來源',
    },
    {
      name: 'success-fallback-core-unrenderable',
      options: {
        status: 'ok',
        sourceStatus: 'fallback',
        responseStatus: 'fallback',
        coreDay: '2026-02-30',
      },
      label: '可驗證資料 · 備援來源',
    },
    { name: 'future-candidate', options: { sectorDay: '2026-06-11', history: 'zero-history' } },
    { name: 'same-day-failed', options: {}, copy: '本次更新失敗，顯示最近一次成功的資料。' },
    {
      name: 'same-day-empty',
      options: { status: 'empty' },
      copy: '本次沒有可顯示的結果，顯示最近一次成功的資料。',
    },
    {
      name: 'cross-day-empty',
      options: { status: 'empty', sectorDay: '2026-06-09' },
      copy: '本次沒有可顯示的結果，顯示最近一次成功的資料。',
    },
    {
      name: 'skipped',
      options: { status: 'skipped' },
      copy: '本次未完成更新，顯示最近一次成功的資料。',
    },
    {
      name: 'unconfirmed',
      options: { status: 'unconfirmed' },
      copy: '本次更新狀態未確認，顯示最近一次成功的資料。',
    },
    { name: 'zero-history', options: { tier: 'tier3', history: 'zero-history' } },
    { name: 'read-unknown', options: { tier: 'tier3', history: 'unknown' } },
    {
      name: 'overlay-switch',
      options: { tier: 'tier1', status: 'ok', coverage: { mode: 'full' } },
    },
    // #1338 longest coverage copy: UI boundary input only, not producer evidence.
    {
      name: 'coverage-long-copy',
      options: {
        tier: 'tier1',
        status: 'ok',
        coverage: { mode: 'partial_missing_stocks', droppedCodeCount: 123 },
        contributingDates: {
          expected: ['2026-06-04', '2026-06-05', '2026-06-08', '2026-06-09', '2026-06-10'],
          actual: ['2026-06-10'],
          dropped: [
            { date: '2026-06-04', reason: 'upstream_error' },
            { date: '2026-06-05', reason: 'missing_close' },
            { date: '2026-06-08', reason: 'mystery-code' },
            { date: '2026-06-09', reason: 'timeout' },
          ],
        },
        calendarUnknownDates: [],
      },
      coverageCopy:
        '近 5 個交易日只有 1 天有資料（6/4 抓取失敗、6/5 沒有可用資料、6/8 原因不明、6/9 抓取失敗）；本期有 123 檔股票至少一天資料不齊',
    },
  ]

  async function bootstrap(page, options) {
    // Fail closed before navigating: this spec must never fall back to the production default URL.
    const base = new URL(PORTFOLIO_BASE_URL)
    expect(['127.0.0.1', 'localhost']).toContain(base.hostname)
    await page.route('**/api/**', (route) =>
      new URL(route.request().url()).pathname.startsWith('/api/') &&
      route.request().resourceType() !== 'script'
        ? route.fulfill({ json: {} })
        : route.continue()
    )
    await stubOwnerCloudBootstrap(page, { holdings })
    await page.route('**/api/brain**', (route) => {
      const body = route.request().postDataJSON() || {}
      return route.fulfill({
        json:
          body.action === 'load-holdings'
            ? { holdings, version: 'ui-bootstrap-v1' }
            : body.action === 'load-events'
              ? { events: [], version: null }
              : {},
      })
    })
    await page.addInitScript((holdings) => {
      localStorage.clear()
      sessionStorage.clear()
      const seed = {
        'pf-portfolios-v1': [
          { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' },
          { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-01' },
        ],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': holdings,
        'pf-9990-holdings-v2': holdings,
        'pf-me-log-v2': [],
        'pf-me-targets-v1': {},
        'pf-me-watchlist-v1': [],
        'pf-9990-log-v2': [],
        'pf-9990-targets-v1': {},
        'pf-9990-watchlist-v1': [],
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    }, holdings)
    await page.route('**/api/chips-overview', (route) => {
      const request = JSON.parse(route.request().postData() || '{}')
      return route.fulfill({
        json: disclosurePayload({
          ...options,
          portfolioId: request.portfolioId,
          ...(request.portfolioId === '9990' ? { overlay: 'unknown' } : {}),
        }),
      })
    })
    await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    await expect(page.getByTestId('chips-panel')).toBeVisible()
  }

  for (const width of [375, 1280]) {
    for (const scenario of cases) {
      test(`#1296 ${scenario.name} disclosure at ${width}`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 900 })
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await bootstrap(page, scenario.options)
        const panel = page.getByTestId('chips-panel')
        if (scenario.copy) {
          await expect(page.getByTestId('chips-flow-attempt-note')).toHaveText(scenario.copy)
          const olderDay = scenario.name === 'cross-day-empty'
          await expect(page.getByTestId('chips-ink-hero-headline')).toHaveText(
            olderDay
              ? '目前顯示前期資金流，持倉族群方向暫不延伸。'
              : '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
          )
          await expect(panel.locator('.chips-ink-hero-body')).toHaveText(
            olderDay
              ? '這是可驗證的歷史產業資金流，非即時；不將前期資料解讀為本期近 5 個交易日的持倉方向。'
              : '保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。'
          )
          for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg']) {
            await expect(page.getByTestId(id)).toHaveText(
              olderDay ? '可驗證歷史資料 · 降級來源' : '可驗證資料 · 降級來源'
            )
            if (!olderDay) await expect(page.getByTestId(id)).not.toContainText(/前期|歷史/)
          }
          if (!olderDay) {
            await expect(page.getByTestId('chips-ink-hero-headline')).not.toContainText(/前期|歷史/)
            await expect(panel.locator('.chips-ink-hero-body')).not.toContainText(/前期|歷史/)
          }
          await expect(page.getByTestId('chips-flow-coverage-note')).toHaveText(
            '本期資料完整度未確認'
          )
          await expect(page.getByTestId('chips-flow-as-of')).toContainText(
            scenario.name === 'cross-day-empty' ? '資金光譜 · 截至 6/9' : '資金光譜 · 截至 6/10'
          )
          await expect(page.getByTestId('chips-core-as-of')).toHaveText('持倉籌碼 · 截至 6/10')
          await expect(page.getByTestId('chips-ink-hero-stat')).toHaveCount(0)
          if (scenario.name === 'same-day-failed')
            await expect(panel).not.toContainText('停在前一交易日')
        } else if (scenario.label) {
          await expect(page.getByTestId('chips-ink-hero-headline')).toHaveText(
            '目前顯示可驗證資金流，持倉族群方向暫不延伸。'
          )
          for (const id of ['chips-flow-source-lkg', 'chips-ink-hero-source-lkg'])
            await expect(page.getByTestId(id)).toHaveText(scenario.label)
          await expect(panel.locator('.chips-ink-hero-body')).toHaveText(
            '保留可驗證的產業資金流；目前不據此延伸解讀持倉族群方向。'
          )
          await expect(page.getByTestId('chips-flow-spine')).toContainText('半導體業')
          await expect(page.getByTestId('chips-flow-attempt-note')).toHaveCount(0)
          await expect(page.getByTestId('chips-ink-hero-stat')).toHaveCount(0)
          if ([null, '2026-06-07', '2026-02-30'].includes(scenario.options.coreDay))
            await expect(page.getByTestId('chips-core-as-of')).toHaveCount(0)
          else
            await expect(page.getByTestId('chips-core-as-of')).toContainText(
              scenario.options.coreDay === '2026-06-09'
                ? '持倉籌碼 · 截至 6/9'
                : '持倉籌碼 · 截至 6/10'
            )
          expect(
            await page.locator('.daily-ritual-section-kicker').first().textContent()
          ).not.toContain('停在前一交易日')
        } else if (scenario.coverageCopy) {
          const note = page.getByTestId('chips-flow-coverage-note')
          await expect(note).toHaveText(scenario.coverageCopy)
          await expect(panel.locator('.daily-ritual-section-lead').first()).toHaveText(
            '三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。橘點代表你有持倉。'
          )
          await expect(panel).toContainText('大戶資料集保每週五更新')
          await expect(note).toHaveAttribute('role', 'status')
          await expect(page.getByTestId('chips-flow-attempt-note')).toHaveCount(0)
          await expect(page.getByTestId('chips-flow-source-lkg')).toHaveCount(0)
          await expect(page.getByTestId('chips-ink-hero-stat')).toHaveText('1/1')
          await expect(page.getByTestId('chips-flow-spine')).toContainText('半導體業')
        } else if (scenario.name === 'overlay-switch') {
          await expect(page.getByTestId('chips-ink-hero-stat')).toHaveText('1/1')
          await expect(panel.locator('[data-flow-held="true"]')).toHaveCount(1)
          // The real portfolio selector is inside the mobile action drawer. Switch through
          // that entry, then return to the target viewport to verify the same App/query lifecycle.
          if (width === 1280) await page.setViewportSize({ width: 375, height: 900 })
          await page.getByRole('button', { name: '開啟更多操作', exact: true }).click()
          await page.getByTestId('portfolio-select').selectOption('9990')
          await page.keyboard.press('Escape')
          if (width === 1280) await page.setViewportSize({ width, height: 900 })
          await expect(page.getByTestId('chips-ink-hero-headline')).toHaveText(
            '市場資金流已更新，持倉族群判讀暫無資料。'
          )
          await expect(page.getByTestId('chips-ink-hero-stat')).toHaveCount(0)
          await expect(panel.locator('[data-flow-held="true"]')).toHaveCount(0)
          await expect(page.getByTestId('chips-flow-spine')).toContainText('半導體業')
          await expect(page.getByTestId('chips-flow-source-lkg')).toHaveCount(0)
        } else {
          await expect(page.getByTestId('chips-flow-unavailable')).toHaveText(
            scenario.name === 'zero-history'
              ? '市場級資金流暫無可驗證資料。'
              : '資金光譜暫時無法讀取。'
          )
          await expect(page.getByTestId('chips-ink-hero')).toBeVisible()
          await expect(panel.locator('[data-flow-amt], .chips-ink-hero-dot')).toHaveCount(0)
          for (const id of [
            'chips-flow-spine',
            'chips-flow-row',
            'chips-ink-hero-stat',
            'chips-flow-attempt-note',
            'chips-flow-source-mock',
          ])
            await expect(page.getByTestId(id)).toHaveCount(0)
          if (scenario.name === 'read-unknown')
            await expect(panel).not.toContainText(/接通前|接通後|從未接通|暫無可驗證資料/)
        }
        await expect(page.getByTestId('chips-flow-attempt-time')).toHaveCount(0)
        await expect(panel).not.toContainText(/10:00|10:05|T10:|建置時間|build time/)
        await page.evaluate(async () => {
          await document.fonts.ready
        })
        const geometry = await panel.evaluate((panel) => {
          const notes = [
            ...panel.querySelectorAll(
              '[data-testid="chips-flow-attempt-note"], [data-testid="chips-flow-coverage-note"]'
            ),
          ]
          const spine = panel
            .querySelector('[data-testid="chips-flow-spine"]')
            ?.getBoundingClientRect()
          const painted = []
          const walk = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (!node.textContent.trim()) continue
            const parent = node.parentElement
            if (!parent || getComputedStyle(parent).visibility !== 'visible') continue
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const box of range.getClientRects())
              if (box.width && box.height)
                painted.push({
                  left: box.left,
                  right: box.right,
                  text: node.textContent.slice(0, 80),
                })
          }
          // Text ranges catch left-side overflow; painted bar/dot/anchor boxes cover non-text ink.
          for (const element of panel.querySelectorAll(
            '[data-flow-bar-direction], [data-flow-held], [data-testid="chips-flow-spine"], [data-testid="chips-ink-hero"]'
          )) {
            const box = element.getBoundingClientRect()
            if (box.width && box.height)
              painted.push({
                left: box.left,
                right: box.right,
                text: element.getAttribute('data-testid') || 'flow-ink',
              })
          }
          return {
            notes: notes.map((note) => {
              const box = note.getBoundingClientRect()
              const range = document.createRange()
              range.selectNodeContents(note)
              return {
                bottom: box.bottom,
                spineTop: spine?.top,
                fontSize: getComputedStyle(note).fontSize,
                rects: [...range.getClientRects()].map((r) => ({
                  left: r.left,
                  right: r.right,
                  bottom: r.bottom,
                })),
              }
            }),
            painted,
          }
        })
        testInfo.annotations.push({
          type: 'disclosure-painted-geometry',
          description: JSON.stringify(geometry),
        })
        for (const note of geometry.notes) {
          expect(note.fontSize).toBe('13px')
          expect(note.spineTop - note.bottom).toBeGreaterThanOrEqual(0)
          for (const rect of note.rects) {
            expect(rect.left).toBeGreaterThanOrEqual(-0.5)
            expect(rect.right).toBeLessThanOrEqual(width + 0.5)
            expect(rect.bottom).toBeLessThanOrEqual(note.spineTop)
          }
        }
        for (const box of geometry.painted) {
          expect(box.left, box.text).toBeGreaterThanOrEqual(-0.5)
          expect(box.right, box.text).toBeLessThanOrEqual(width + 0.5)
        }
        expect(errors).toEqual([])
        await savePageScreenshot(page, testInfo, `chips-${scenario.name}-${width}.png`)
      })
    }
  }
}

// #1374 W3 uses the existing CI-selected browser spec; no workflow mutation.
// route.fulfill is consumer wiring evidence, never server/default/store evidence.
test.describe('#1374 implicit request', () => {
  const holdings = [
    {
      code: '3017',
      name: '奇鋐',
      qty: 1,
      price: 100,
      cost: 100,
      value: 100,
      pnl: 0,
      pct: 0,
      type: '股票',
    },
  ]
  const payload = {
    date: '2026-06-15',
    holdings: [
      {
        code: '3017',
        status: 'ok',
        inst: 1200,
        margin: -2,
        big: 1,
        verdict: '集中',
        tone: 'cta',
        asOf: { inst: '2026-06-11', margin: '2026-06-11', big: '2026-06-05' },
        sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
      },
    ],
    sectorFlow: {
      resolvedTradingDay: '2026-06-12',
      asOf: '2026-06-12T08:00:00.000Z',
      rows: [{ sectorCode: '24', sector: '半導體', amt: 12 }],
      provenance: {
        tier: 'tier2',
        status: 'fallback',
        resolvedTradingDay: '2026-06-12',
        historyStatus: 'has-history',
        coverage: { mode: 'full' },
      },
    },
    provenance: {
      status: 'fallback',
      portfolioId: 'me',
      resolvedTradingDay: '2026-06-11',
      version: 'W3-consumer-fixture',
      coverage: { requested: 1, resolved: 1 },
    },
    meta: { snapshotDate: '2026-06-11', bigAsOf: '2026-06-05', cacheHit: true },
  }
  for (const width of [375, 1280]) {
    test(`#1374 consumer wiring witness: close fails, POST has no date, own-date labels at ${width}`, async ({
      page,
    }, testInfo) => {
      expect(['127.0.0.1', 'localhost']).toContain(new URL(PORTFOLIO_BASE_URL).hostname)
      await page.setViewportSize({ width, height: 900 })
      // Block every API by default; no request reaches a real store/provider.
      await page.route(`${new URL(PORTFOLIO_BASE_URL).origin}/api/**`, (route) =>
        route.request().resourceType() === 'script'
          ? route.fallback()
          : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      )
      await stubOwnerCloudBootstrap(page, { holdings })
      await page.route('**/api/brain**', (route) => {
        const body = route.request().postDataJSON() || {}
        return route.fulfill({
          json:
            body.action === 'load-holdings'
              ? { holdings, version: 'W3-bootstrap' }
              : body.action === 'load-events'
                ? { events: [], version: null }
                : {},
        })
      })
      await page.addInitScript((holdings) => {
        localStorage.clear()
        sessionStorage.clear()
        const seed = {
          'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
          'pf-active-portfolio-v1': 'me',
          'pf-view-mode-v1': 'portfolio',
          'pf-schema-version': 3,
          'pf-me-holdings-v2': holdings,
          'pf-me-log-v2': [],
          'pf-me-targets-v1': {},
          'pf-me-watchlist-v1': [],
        }
        for (const [key, value] of Object.entries(seed))
          localStorage.setItem(key, JSON.stringify(value))
      }, holdings)
      const bodies = []
      let closeFailures = 0
      await page.route('**/api/close-price**', (route) => {
        closeFailures += 1
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"fixture close unavailable"}',
        })
      })
      await page.route('**/api/chips-overview', (route) => {
        expect(route.request().method()).toBe('POST')
        bodies.push(route.request().postDataJSON())
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(completeResponse(payload)),
        })
      })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
      await expect.poll(() => closeFailures, { timeout: 15000 }).toBeGreaterThan(0)
      await page.getByRole('button', { name: '籌碼', exact: true }).click()
      await expect.poll(() => bodies.length, { timeout: 15000 }).toBeGreaterThan(0)
      for (const body of bodies) {
        expect(body).not.toHaveProperty('date')
        expect(body.portfolioId).toBe('me')
        expect(body.codes.length).toBeGreaterThan(0)
      }
      await expect(page.getByTestId('chip-holding-row-3017')).toContainText('集中', {
        timeout: 15000,
      })
      await expect(page.getByTestId('chips-holdings-loading')).toHaveCount(0)
      await expect(page.getByTestId('chips-holdings-error')).toHaveCount(0)
      await expect(page.getByTestId('chips-flow-as-of')).toContainText('截至 6/12')
      await expect(page.getByTestId('chips-core-as-of')).toContainText('截至 6/11')
      expect(errors).toEqual([])
      await saveLocatorScreenshot(
        page.getByTestId('chips-panel'),
        testInfo,
        `w3-consumer-${width}.png`
      )
    })
  }
})

// #1335 PR-C W-B: natural App → 籌碼 → reload with archived real-handler responses
// (tests/e2e/fixtures/chips-core-lkg-responses.json, regenerated byte-for-byte by W-A in
// tests/hooks/api/useChipsOverview.core-lkg.test.jsx). route.fulfill proves the browser hook →
// localStorage → reload → rendered rows; it is not server/store/deploy evidence (W-A covers that).
test.describe('#1335 PR-C client last-good projection', () => {
  const responses = JSON.parse(
    readFileSync(new URL('./fixtures/chips-core-lkg-responses.json', import.meta.url), 'utf8')
  )
  // Same six holdings as the #1318 seed: a one-row seed is treated as the seed fallback and
  // replaced by the default portfolio. Only 2330 (and 2454 in the pair) carry archived rows.
  const allHoldings = () => holdings.map((holding) => ({ ...holding }))
  const LKG_KEY = 'pf-chips-overview-lkg-v1'
  async function boot(page, state) {
    expect(['127.0.0.1', 'localhost']).toContain(new URL(PORTFOLIO_BASE_URL).hostname)
    // `state.holdings` is mutated in place to switch the code scope, so the cloud stub and the
    // local seed always agree.
    await stubOwnerCloudBootstrap(page, { holdings: state.holdings })
    await page.route('**/api/chips-overview', (route) => {
      state.bodies.push(route.request().postDataJSON())
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(responses[state.response]),
      })
    })
    await page.addInitScript((holdings) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      localStorage.clear()
      sessionStorage.clear()
      const seed = {
        'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': holdings,
        'pf-me-log-v2': [],
        'pf-me-targets-v1': {},
        'pf-me-watchlist-v1': [],
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    }, state.holdings)
  }
  async function openChips(page, { reload = false } = {}) {
    if (reload) await page.reload({ waitUntil: 'domcontentloaded' })
    else await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    await expect(page.getByTestId('chips-holdings-section')).toBeVisible({ timeout: 30000 })
  }
  async function switchHoldings(page, state, next) {
    state.holdings.splice(0, state.holdings.length, ...next)
    await page.evaluate(
      (value) => localStorage.setItem('pf-me-holdings-v2', JSON.stringify(value)),
      next
    )
  }
  // The stored entry for exactly this code scope (the hook sorts the identity's codes).
  const storedInst = (page, scope, code) =>
    page.evaluate(
      ([key, suffix, wanted]) => {
        const entries = JSON.parse(localStorage.getItem(key) || '{"entries":{}}').entries
        const hit = Object.entries(entries).find(([id]) => id.endsWith(`:${suffix}`))
        return hit
          ? (hit[1].payload.holdings.find((row) => row.code === wanted)?.inst ?? null)
          : null
      },
      [
        LKG_KEY,
        scope
          .map((holding) => holding.code)
          .sort()
          .join('|'),
        code,
      ]
    )

  for (const width of [375, 1280]) {
    test(`#1335 PR-C C6 stays on screen and in storage over same-slot P6, per identity, at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const full = allHoldings()
      const state = { holdings: allHoldings(), response: 'c6', bodies: [] }
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await boot(page, state)
      await openChips(page)
      const row2330 = page.getByTestId('chip-holding-row-2330')
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      await expect(row2330).not.toContainText('推估')
      await expect.poll(() => storedInst(page, full, '2330')).toBe(600)

      // Same request identity, healthy same-slot partial (480) from the server: C6 stays.
      state.response = 'p6'
      for (const pass of [1, 2]) {
        await openChips(page, { reload: true })
        await expect(row2330).toContainText('+600 張', { timeout: 15000 })
        await expect(row2330).not.toContainText('+480 張')
        await expect(row2330).not.toContainText('推估')
        expect(await storedInst(page, full, '2330')).toBe(600)
        await saveLocatorScreenshot(
          page.getByTestId('chips-holdings-section'),
          testInfo,
          `pr-c-c6-over-p6-${pass}-${width}.png`
        )
      }

      // Different code scope = different identity: no borrowing; the original entry survives.
      const narrower = full.filter((holding) => holding.code !== '3017')
      await switchHoldings(page, state, narrower)
      state.response = 'pairP6'
      await openChips(page, { reload: true })
      await expect(row2330).toContainText('資料未齊', { timeout: 15000 })
      await expect(page.getByTestId('chip-holding-row-2454')).toContainText('資料未齊')
      // #1385: non-DC HTTP rows neither render measured metrics nor enter v4 LKG.
      await expect.poll(() => storedInst(page, narrower, '2330')).toBeNull()
      expect(await storedInst(page, full, '2330')).toBe(600)

      await switchHoldings(page, state, full)
      state.response = 'p6'
      await openChips(page, { reload: true })
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      await expect(page.getByTestId('chip-holding-row-2454')).not.toContainText('+480 張')
      expect(state.bodies.length).toBeGreaterThanOrEqual(5)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      ).toBe(true)
      expect(errors).toEqual([])
      await saveLocatorScreenshot(
        page.getByTestId('chips-panel'),
        testInfo,
        `pr-c-identity-${width}.png`
      )
    })

    test(`#1335 PR-C TDCC-only C5 keeps its LOCK counts over P6 after reload at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const state = { holdings: allHoldings(), response: 'c5', bodies: [] }
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await boot(page, state)
      await openChips(page)
      const footnote = page.getByTestId('chips-holdings-footnote')
      await expect(footnote).toContainText('1 檔大戶資料補齊中（TDCC 週更）。', { timeout: 15000 })
      await expect(footnote).not.toContainText('法人／融資資料未齊')
      state.response = 'p6'
      await openChips(page, { reload: true })
      await expect(page.getByTestId('chip-holding-row-2330')).toContainText('+600 張', {
        timeout: 15000,
      })
      await expect(footnote).toContainText('1 檔大戶資料補齊中（TDCC 週更）。')
      await expect(footnote).not.toContainText('法人／融資資料未齊')
      expect(await storedInst(page, allHoldings(), '2330')).toBe(600)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      ).toBe(true)
      expect(errors).toEqual([])
      await saveLocatorScreenshot(
        page.getByTestId('chips-holdings-section'),
        testInfo,
        `pr-c-c5-over-p6-${width}.png`
      )
    })

    test(`#1437 raw c5Short no-LKG never dates 本期; finite 0 does, at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const state = { holdings: allHoldings(), response: 'c5Short', bodies: [] }
      await boot(page, state)
      await openChips(page)
      const panel = page.getByTestId('chips-panel')
      await expect(page.getByTestId('chip-holding-row-2330')).toContainText('+600 張')
      await expect(panel).not.toContainText('（本期')
      await saveLocatorScreenshot(panel, testInfo, `1437-raw-c5short-${width}.png`)
      // Remove the LKG before loading the finite-zero producer response as a raw control.
      await page.evaluate((key) => localStorage.removeItem(key), LKG_KEY)
      state.response = 'c6'
      await openChips(page, { reload: true })
      await expect(panel).toContainText('持倉籌碼 · 大戶資料集保每週五更新（本期 09 / 18）')
      expect(responses.c6.holdings[0].big).toBe(0)
      if (width === 1280)
        await expect(page.getByTestId('chip-holding-row-2330')).toContainText('0pp')
      await saveLocatorScreenshot(panel, testInfo, `1437-raw-zero-${width}.png`)
    })

    // Codex R1-F4: the real builder stamps asOf.big from a two-week TDCC table while big stays
    // null (c5Short). Once that row is the projected one, no 本期 may be printed for it.
    test(`#1335 PR-C a projected C5 without a finite 大戶 metric never dates 本期; finite 0 does, at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      const state = { holdings: allHoldings(), response: 'c5Short', bodies: [] }
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await boot(page, state)
      await openChips(page)
      const panel = page.getByTestId('chips-panel')
      const row2330 = page.getByTestId('chip-holding-row-2330')
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      state.response = 'p6'
      await openChips(page, { reload: true })
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      await expect(panel).toContainText('持倉籌碼 · 大戶資料集保每週五更新')
      await expect(panel).not.toContainText('（本期')
      expect(await storedInst(page, allHoldings(), '2330')).toBe(600)
      // Whole panel: the §3 kicker that carries 本期 sits above the holdings section.
      await saveLocatorScreenshot(panel, testInfo, `pr-c-c5short-over-p6-${width}.png`)

      // Control: a C6 whose big is a finite 0 dates its week once it is the projected row.
      state.response = 'c6'
      await openChips(page, { reload: true })
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      state.response = 'p6'
      await openChips(page, { reload: true })
      await expect(row2330).toContainText('+600 張', { timeout: 15000 })
      await expect(row2330).not.toContainText('+480 張')
      await expect(panel).toContainText('持倉籌碼 · 大戶資料集保每週五更新（本期 09 / 18）')
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
      ).toBe(true)
      expect(errors).toEqual([])
      // Whole panel: the §3 kicker that carries 本期 sits above the holdings section.
      await saveLocatorScreenshot(panel, testInfo, `pr-c-c6-over-p6-big-${width}.png`)
    })
  }
})

for (const width of [375, 1280]) {
  test(`#1525 kicker painted extents at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`${PORTFOLIO_BASE_URL}/tests/fixtures/chipsKicker.html`)
    await expect(page.locator('.chips-ink-hero-kicker').first()).toHaveText('近 5 個交易日判讀')
    await page.evaluate(() => document.fonts.ready)
    const geometry = await page.evaluate(() => {
      const box = (node) => {
        const r = node.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
      }
      const painted = (node) => {
        const r = document.createRange()
        r.selectNodeContents(node)
        return [...r.getClientRects()]
          .filter((r) => r.width > 0)
          .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }))
      }
      const hero = document.querySelector('.chips-ink-hero')
      const kicker = document.querySelector('.chips-ink-hero-kicker')
      const source = document.querySelector('[data-testid="kicker-fixture-source"]')
      const dot = document.querySelector('.chips-ink-hero-dot')
      return {
        hero: box(hero),
        kicker: painted(kicker),
        adjacent: [
          ...painted(source),
          box(dot),
          box(document.querySelector('.chips-ink-hero-headline')),
        ],
        font: getComputedStyle(kicker).fontSize,
        fontFamily: getComputedStyle(kicker).fontFamily,
        fontStatus: document.fonts.status,
        loadedFonts: [...document.fonts]
          .filter((f) => f.status === 'loaded')
          .map((f) => ({ family: f.family, weight: f.weight })),
        ancestors: [kicker, kicker.parentElement, kicker.parentElement.parentElement, hero].map(
          box
        ),
      }
    })
    for (const r of geometry.kicker) {
      for (const b of geometry.ancestors) {
        expect(r.left).toBeGreaterThanOrEqual(b.left - 0.5)
        expect(r.right).toBeLessThanOrEqual(b.right + 0.5)
        expect(r.top).toBeGreaterThanOrEqual(b.top - 0.5)
        expect(r.bottom).toBeLessThanOrEqual(b.bottom + 0.5)
      }
      for (const b of geometry.adjacent)
        expect(
          r.right <= b.left || b.right <= r.left || r.bottom <= b.top || b.bottom <= r.top
        ).toBe(true)
    }
    testInfo.annotations.push({
      type: 'kicker-painted-extents',
      description: JSON.stringify({ width, ...geometry }),
    })
    const dir = '.tmp/wo-1525/code-shots'
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      `${dir}/kicker-${testInfo.project.name}-${width}.json`,
      JSON.stringify(geometry, null, 2)
    )
    // Capture buffer, then store under the authorized ignored evidence directory.
    writeFileSync(`${dir}/kicker-${testInfo.project.name}-${width}.png`, await page.screenshot())
  })
}
