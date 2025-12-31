// @ts-check
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { APPLIED_TRADE_PATCHES_KEY, TRADE_BACKFILL_PATCHES } from '../../src/constants.js'
import {
  installQaMonitor,
  expectNoBlockingQaErrors,
  savePageScreenshot,
  mergeQaEvidence,
} from './support/qaHelpers.mjs'
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:5177'
const canonical = JSON.parse(fs.readFileSync('tests/e2e/persona-canonical.json', 'utf8'))
const otherId = Object.keys(canonical).find((key) => key !== 'me')
const day = '2026-10-10'
function report(firm, target, date = day) {
  const sourceUrl = `https://reports.example/1503/${firm}`
  return {
    firm,
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: firm,
      binding: { code: '1503', firm, target, reportDate: date, source: sourceUrl },
    },
  }
}
function storage(id, mixed = false) {
  const holding = {
    code: '1503',
    name: '合成資料',
    type: '股票',
    qty: 1000,
    price: 100,
    cost: 80,
    value: 100000,
    asOf: day,
    targetPrice: 160,
  }
  const unknown = {
    firm: '參考報告',
    target: 500,
    date: '',
    sourceUrl: 'https://reports.example/reference',
    updatedAt: day,
  }
  const dossier = {
    code: '1503',
    name: '合成資料',
    position: holding,
    targets: mixed ? [report('合格甲', 120), report('合格乙', 140), unknown] : [unknown],
    finmind: {},
    freshness: { targets: 'fresh', analyst: 'fresh' },
  }
  const portfolios = [
    { id: 'me', name: '我', isOwner: true, createdAt: day },
    { id: otherId, name: '示範乙', isOwner: false, createdAt: day },
  ]
  const seed = {
    'pf-onboarding-completed-v1': `${day}T00:00:00Z`,
    'pf-portfolios-v1': portfolios,
    'pf-active-portfolio-v1': id,
    'pf-view-mode-v1': 'portfolio',
    'pf-schema-version': Number(
      fs.readFileSync('src/constants.js', 'utf8').match(/CURRENT_SCHEMA_VERSION\s*=\s*(\d+)/)[1]
    ),
  }
  seed[APPLIED_TRADE_PATCHES_KEY] = TRADE_BACKFILL_PATCHES.map((patch) => patch.id)
  for (const portfolio of portfolios) {
    const prefix = `pf-${portfolio.id}`
    Object.assign(seed, {
      [`${prefix}-holdings-v2`]: [holding],
      [`${prefix}-holding-dossiers-v1`]: [dossier],
      [`${prefix}-watchlist-v1`]: [],
      [`${prefix}-targets-v1`]: {},
      [`${prefix}-fundamentals-v1`]: {},
      [`${prefix}-analyst-reports-v1`]: {},
      [`${prefix}-log-v2`]: [],
      [`${prefix}-reversal-v1`]: {},
      [`${prefix}-notes-v1`]: {},
      [`${prefix}-news-events-v1`]: [],
      [`${prefix}-research-history-v1`]: [],
      [`${prefix}-analysis-history-v1`]: [],
    })
  }
  return { seed, holding, dossier }
}
async function setup(page, id, mixed) {
  await page.clock.setFixedTime(new Date(`${day}T04:00:00Z`))
  const { seed, holding, dossier } = storage(id, mixed)
  await page.addInitScript((seed) => {
    localStorage.clear()
    sessionStorage.clear()
    for (const [key, value] of Object.entries(seed))
      localStorage.setItem(key, JSON.stringify(value))
  }, seed)
  await page.route('**/api/**', async (route) => {
    if (route.request().resourceType() === 'script') return route.continue()
    const { pathname } = new URL(route.request().url())
    let body = { ok: true }
    if (pathname === '/api/brain') {
      const request = route.request().postDataJSON() || {}
      body =
        request.action === 'load-holdings'
          ? { holdings: [holding], version: 1, degraded: false }
          : { events: [], history: [], brain: null }
    }
    if (pathname === '/api/twse')
      body = {
        msgArray: [
          { c: '1503', n: '合成資料', z: '100', y: '100', d: '20261010', t: '12:00:00', v: '10' },
        ],
      }
    if (pathname === '/api/tracked-stocks') body = { trackedStocks: [] }
    if (pathname === '/api/valuation') body = { valuation: { method: 'insufficient-data' } }
    if (pathname === '/api/target-prices')
      body = {
        code: '1503',
        targets: { reports: dossier.targets },
        dossier: { targets: dossier.targets },
      }
    if (pathname === '/api/finmind') body = { data: [], datasets: {}, finmind: {} }
    if (pathname === '/api/daily-snapshot-status')
      body = { ok: true, status: 'ready', snapshots: [] }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
}
async function measureAndMask(page, testInfo, label) {
  const target = label.endsWith('-tail')
    ? page.getByTestId('holding-target-reference-row').last()
    : page.getByTestId('holding-target-consensus')
  if (await target.count()) await target.scrollIntoViewIfNeeded()
  const geometry = await page.evaluate(() => {
    const rows = [
      ...document.querySelectorAll(
        '[data-testid="holding-target-reference-row"], [data-testid="holding-target-consensus"]'
      ),
    ]
    return rows.map((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      const rectangles = [...range.getClientRects()].filter(
        (rect) => rect.width > 0 && rect.height > 0
      )
      return {
        left: Math.min(...rectangles.map((rect) => rect.left)),
        right: Math.max(...rectangles.map((rect) => rect.right)),
        viewport: innerWidth,
        textLines: rectangles.length,
      }
    })
  })
  for (const row of geometry) {
    expect(row.left).toBeGreaterThanOrEqual(-1)
    expect(row.right).toBeLessThanOrEqual(row.viewport + 1)
  }
  mergeQaEvidence(testInfo, {
    targetProvenanceGeometry: geometry,
    verificationScope: 'natural-route-local-replay',
  })
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT),
      masks = []
    while (walker.nextNode()) {
      const node = walker.currentNode
      if (['SCRIPT', 'STYLE'].includes(node.parentElement?.tagName)) continue
      for (const match of node.textContent.matchAll(/\d[\d,.]*/g)) {
        const range = document.createRange()
        range.setStart(node, match.index)
        range.setEnd(node, match.index + match[0].length)
        for (const rect of range.getClientRects())
          if (
            rect.width &&
            rect.height &&
            rect.top < innerHeight &&
            rect.bottom > 0 &&
            rect.left < innerWidth &&
            rect.right > 0
          )
            masks.push({
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            })
      }
    }
    for (const rect of masks) {
      const mask = document.createElement('div')
      mask.dataset.priceMask = 'true'
      Object.assign(mask.style, {
        position: 'fixed',
        ...Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, `${v}px`])),
        background: '#d9d2c4',
        zIndex: 2147483647,
        pointerEvents: 'none',
      })
      document.body.append(mask)
    }
    for (const input of document.querySelectorAll('input[type=number]'))
      input.style.color = 'transparent'
  })
  await savePageScreenshot(page, testInfo, `${label}-masked.png`, { fullPage: false })
  await page.evaluate(() =>
    document.querySelectorAll('[data-price-mask]').forEach((node) => node.remove())
  )
}
for (const id of ['me', otherId])
  for (const width of [375, 1280]) {
    test(`natural ${id === 'me' ? 'owner' : '示範乙'} reference-only at ${width}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      installQaMonitor(testInfo, page)
      await setup(page, id, false)
      await page.goto(`${base}/portfolio/${id}/holdings?stock=1503`)
      if (id !== 'me') {
        await expect(page.getByRole('region', { name: '組合層級概覽' })).toBeVisible()
        await expect(page.getByTestId('holding-target-consensus')).toHaveCount(0)
        await expect(page.getByTestId('holding-target-distance')).toHaveCount(0)
        await measureAndMask(page, testInfo, `${id}-${width}-compressed`)
        await expectNoBlockingQaErrors(testInfo)
        return
      }
      await expect(page.getByTestId('holding-target-consensus')).toContainText(
        '目前無可核對的券商共識'
      )
      await expect(page.getByTestId('holding-target-reference-row').first()).toContainText(
        '報告日期不明，已留作參考'
      )
      await expect(page.getByTestId('holding-target-distance')).toHaveCount(0)
      await expect(page.getByTestId('holding-drawer-freshness-list')).toHaveAttribute(
        'data-chip-phase',
        'final'
      )
      await expect(page.getByTestId('holding-drawer-freshness-chip-targets')).toContainText(
        '報告日期不明'
      )
      await expect(page.getByTestId('holding-drawer-valuation-empty')).toHaveCount(0)
      expect(await page.locator('body').innerText()).not.toContain('NaN')
      await measureAndMask(page, testInfo, `${id}-${width}-drawer`)
      await expectNoBlockingQaErrors(testInfo)
    })
  }
test('natural mixed eligible plus undated source uses only two distinct bound firms', async ({
  page,
}, testInfo) => {
  installQaMonitor(testInfo, page)
  await setup(page, 'me', true)
  await page.goto(`${base}/portfolio/me/holdings?stock=1503`)
  await expect(page.getByTestId('holding-target-consensus')).toContainText('含本人登錄 2 家')
  await expect(page.getByTestId('holding-target-distance')).toContainText('+30')
  await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(3)
  await measureAndMask(page, testInfo, 'mixed-drawer')
  await measureAndMask(page, testInfo, 'mixed-drawer-tail')
  await expectNoBlockingQaErrors(testInfo)
})
