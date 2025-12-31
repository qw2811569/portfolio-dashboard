// @ts-check
import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('#1526 requires loopback App')
test.use({ trace: 'off', video: 'off' })
const holdings = [{ code: '2454', name: '聯發科', qty: 123, cost: 900, price: 950 }]
const historical = [
  { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, type: '股票' },
  { code: '2454', name: '聯發科', qty: 1, cost: 1000, price: 1000, type: '股票' },
]
const registry = [{ id: 'me', name: '我', isOwner: true }]

async function boot(browser, width, rows) {
  const context = await browser.newContext({ viewport: { width, height: 900 } })
  // Stateful local API replay exposes the real App's outbound cloud-write payloads.
  const writes = []
  let cloudRows = []
  let cloudVersion = null
  let cloudRevision = 0
  await context.route('**/api/**', (route) => {
    if (route.request().resourceType() === 'script') return route.continue()
    const body = route.request().postDataJSON()
    if (new URL(route.request().url()).pathname === '/api/brain') {
      if (body?.action === 'load-holdings')
        return route.fulfill({ json: { holdings: cloudRows, version: cloudVersion } })
      if (body?.action === 'save-holdings') {
        writes.push(body)
        cloudRows = body.data
        cloudVersion = `qa-${++cloudRevision}`
        return route.fulfill({ json: { ok: true, version: cloudVersion } })
      }
    }
    return route.fulfill({
      json: { ok: true, holdings: [], events: [], reports: [], history: [], brain: null },
    })
  })
  await context.addInitScript(
    ({ rows, registry }) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      localStorage.setItem('pf-onboarding-completed-v1', '2026-10-24T00:00:00.000Z')
      localStorage.setItem('pf-portfolios-v1', JSON.stringify(registry))
      localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('me'))
      localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
      localStorage.setItem('pf-schema-version', '3')
      localStorage.setItem('pf-me-holdings-v2', JSON.stringify(rows))
    },
    { rows, registry }
  )
  const page = await context.newPage()
  await page.goto(base + '/portfolio/me/holdings')
  await expect(page.getByTestId('header-root')).toBeVisible({ timeout: 60000 })
  // Existing desktop header exposes file import through the mobile menu; do not alter UI here.
  await page.setViewportSize({ width: 375, height: 900 })
  await page.getByRole('button', { name: '開啟更多操作', exact: true }).click()
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
  await page.setViewportSize({ width, height: 900 })
  return { context, page, writes }
}

async function importRows(page, width, rows, writes) {
  await page.setViewportSize({ width: 375, height: 900 })
  await page.getByRole('button', { name: '開啟更多操作', exact: true }).click()
  writes.length = 0
  const backup = {
    version: 1,
    app: 'portfolio-dashboard',
    storage: {
      'pf-portfolios-v1': registry,
      'pf-active-portfolio-v1': 'me',
      'pf-view-mode-v1': 'portfolio',
      'pf-schema-version': 3,
      'pf-me-holdings-v2': rows,
    },
  }
  await page.locator('input[type="file"][accept*="json"]').setInputFiles({
    name: 'owner-holdings.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  })
  await page.setViewportSize({ width, height: 900 })
  await page.getByRole('button', { name: '下一步', exact: true }).click()
  await page.getByRole('button', { name: '確認匯入', exact: true }).click()
  await expect(page.getByTestId('header-saved-status')).toContainText('已匯入', { timeout: 30000 })
  // Close the existing mobile action menu before the reload/screenshot assertions.
  const close = page.getByRole('button', { name: '關閉更多操作', exact: true })
  await page.setViewportSize({ width: 375, height: 900 })
  if (await close.isVisible()) await close.click()
  await page.setViewportSize({ width, height: 900 })
  return backup
}

async function witness(page, rows, info, name, writes) {
  await expect.poll(() => writes.length, { timeout: 35000 }).toBeGreaterThan(0)
  for (const request of writes) {
    expect.soft(request.data).toHaveLength(rows.length)
    expect.soft(request.data).toMatchObject(rows)
  }
  writeFileSync(info.outputPath(name + '-cloud.json'), JSON.stringify(writes, null, 2))
  const panel = page.getByTestId('holdings-panel')
  await expect(panel).toBeVisible({ timeout: 60000 })
  await panel.getByRole('tab', { name: '清單', exact: true }).click()
  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('pf-me-holdings-v2') || 'null')
  )
  const text = await panel.innerText()
  writeFileSync(
    info.outputPath(name + '.json'),
    JSON.stringify({ viewport: page.viewportSize(), expected: rows, stored, text }, null, 2)
  )
  await page.screenshot(
    guardScreenshotOptions({ path: info.outputPath(name + '.png'), fullPage: true })
  )
  // Soft assertions independently expose both storage corruption and its visible consequence.
  expect.soft(stored).toHaveLength(rows.length)
  expect.soft(stored).toMatchObject(rows)
  for (const row of rows) await expect.soft(panel).toContainText(row.code)
  await expect.soft(panel).not.toContainText('00637L')
}

for (const width of [375, 1280]) {
  test(`#1526 import preserves owner holdings in storage and UI ${width}px`, async ({
    browser,
  }, info) => {
    const { context, page, writes } = await boot(browser, width, [])
    try {
      const backup = await importRows(page, width, holdings, writes)
      writeFileSync(info.outputPath('backup.json'), JSON.stringify(backup, null, 2))
      await witness(page, holdings, info, 'import', writes)
      await page.reload()
      await witness(page, holdings, info, 'reload', writes)
    } finally {
      await context.close()
    }
  })

  test(`#1526 cold boot preserves small local owner holdings ${width}px`, async ({
    browser,
  }, info) => {
    const { context, page, writes } = await boot(browser, width, holdings)
    try {
      await witness(page, holdings, info, 'cold-boot', writes)
    } finally {
      await context.close()
    }
  })

  test(`#1526 historical PR61 data stays recoverable by explicit backup import ${width}px`, async ({
    browser,
  }, info) => {
    const { context, page, writes } = await boot(browser, width, historical)
    try {
      await witness(page, historical, info, 'historical', writes)
      // A distinct, explicitly confirmed 20-position QA backup. It is synthetic,
      // not a market claim and not obtained from the implementation's seed fallback.
      const restored = Array.from({ length: 20 }, (_, i) => ({
        code: String(9000 + i),
        name: `恢復測試${i}`,
        qty: i + 1,
        cost: 100,
        price: 120,
      }))
      await importRows(page, width, restored, writes)
      await witness(page, restored, info, 'explicit-recovery', writes)
      await page.reload()
      await witness(page, restored, info, 'recovery-reload', writes)
    } finally {
      await context.close()
    }
  })
}
