import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

// Real App, synthetic local API replay only. Source fixture date: 2026-09-18(Fri).
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3198'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('Local loopback URL required')
const pid = 'type-1189'
const storageKey = `pf-${pid}-watchlist-v1`
const legacy = [{ code: 'OLD', name: '舊資料', type: 'index' }]
async function seed(context) {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base) return route.abort()
    if (!url.pathname.startsWith('/api/') || route.request().resourceType() === 'script')
      return route.continue()
    let json = { ok: true }
    if (url.pathname === '/api/brain') {
      const action =
        route.request().method() === 'POST'
          ? route.request().postDataJSON()?.action
          : url.searchParams.get('action')
      json =
        action === 'load-holdings'
          ? { holdings: [] }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, history: [] }
    } else if (url.pathname === '/api/research') json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    else if (url.pathname === '/api/close-prices')
      json = {
        status: 'resolved',
        asOf: '2026-09-18',
        serverToday: '2026-09-18',
        basis: 'shioaji-raw',
        prices: { TWI: { close: 500 } },
        collectorErrorCount: 0,
        degraded: false,
      }
    return route.fulfill({ json })
  })
  await context.addInitScript(
    ({ pid, storageKey, legacy }) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      const values = {
        'pf-onboarding-completed-v1': '2026-09-18T00:00:00.000Z',
        'pf-portfolios-v1': [
          { id: 'me', name: '我', isOwner: true },
          { id: pid, name: '類型測試' },
        ],
        'pf-active-portfolio-v1': pid,
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        [storageKey]: legacy,
      }
      for (const [key, value] of Object.entries(values))
        localStorage.setItem(key, JSON.stringify(value))
    },
    { pid, storageKey, legacy }
  )
}
const rows = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), storageKey)
async function edit(page, code) {
  const card = page.getByTestId('watchlist-row-toggle').filter({ hasText: code })
  await card.getByRole('button', { name: '編輯', exact: true }).click()
}
async function overflow(page) {
  // #1184 is pre-existing: desktop export controls are available only in the mobile overflow.
  // Keep the editor/reload at the requested viewport; record this control viewport separately.
  if (page.viewportSize().width >= 768) await page.setViewportSize({ width: 375, height: 900 })
  await page.getByTestId('header-mobile-overflow-toggle').click()
}
for (const width of [375, 1280]) {
  test(`#1189 ${width}px real editor reload, weekly download and backup round trip`, async ({
    browser,
  }, info) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    await seed(context)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date('2026-09-18T07:00:00Z'))
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    try {
      await page.goto(`${base}/portfolio/${pid}/watchlist`)
      await expect(page.getByTestId('watchlist-panel')).toBeVisible()
      // Read-only hydration must not rewrite illegal old declarations.
      expect(await rows(page)).toEqual(legacy)
      await page.getByRole('button', { name: '＋ 新增觀察股' }).click()
      await page.getByLabel('代碼', { exact: true }).fill('TWI')
      await page.getByLabel('名稱', { exact: true }).fill('任意名稱甲')
      await expect(page.getByTestId('watchlist-type-select')).toHaveValue('')
      await page.getByLabel('商品類型').selectOption('指數')
      await page.getByLabel('商品類型').focus()
      await page.keyboard.press('Tab')
      expect(
        await page.getByRole('dialog').evaluate((dialog) => dialog.contains(document.activeElement))
      ).toBe(true)
      await page.screenshot(guardScreenshotOptions({ path: info.outputPath('editor.png') }))
      await page.getByRole('button', { name: '加入觀察', exact: true }).click()
      await expect
        .poll(async () => (await rows(page)).find((r) => r.code === 'TWI')?.type)
        .toBe('指數')
      expect((await rows(page)).find((r) => r.code === 'OLD')).not.toHaveProperty('type')
      await page.reload()
      await expect(page.getByTestId('watchlist-panel')).toBeVisible()
      await edit(page, 'TWI')
      await expect(page.getByLabel('商品類型')).toHaveValue('指數')
      await page.getByLabel('商品類型').selectOption('債券')
      await page.getByRole('button', { name: '儲存變更' }).click()
      await expect
        .poll(async () => (await rows(page)).find((r) => r.code === 'TWI')?.type)
        .toBe('債券')
      await page.reload()
      await expect(page.getByTestId('watchlist-panel')).toBeVisible()
      await edit(page, 'TWI')
      await expect(page.getByLabel('商品類型')).toHaveValue('債券')
      await page.screenshot(
        guardScreenshotOptions({ path: info.outputPath('reloaded-editor.png') })
      )
      await page.getByRole('button', { name: '關閉', exact: true }).click()
      await overflow(page)
      await page.getByTestId('weekly-export-copy').click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
        '任意名稱甲(TWI) | 不適用收盤價（債券）'
      )
      const pdfPromise = page.waitForEvent('download')
      await page.getByTestId('weekly-export-pdf').click()
      const pdfDownload = await pdfPromise
      const pdfPath = info.outputPath('weekly.pdf')
      await pdfDownload.saveAs(pdfPath)
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const pdf = await pdfjs.getDocument({
        data: new Uint8Array(readFileSync(pdfPath)),
        verbosity: 0,
      }).promise
      let pdfText = ''
      try {
        for (let i = 1; i <= pdf.numPages; i++) {
          const content = await (await pdf.getPage(i)).getTextContent()
          pdfText += content.items.map((item) => item.str || '').join('')
        }
      } finally {
        await pdf.destroy()
      }
      expect(pdfText.replace(/\s/g, '')).toContain('任意名稱甲(TWI)|不適用收盤價（債券）')
      writeFileSync(info.outputPath('pdf-text.txt'), pdfText)
      const markdownPromise = page.waitForEvent('download')
      await page.getByTestId('weekly-export-md').click()
      const markdown = await markdownPromise
      const mdPath = info.outputPath('weekly.md')
      await markdown.saveAs(mdPath)
      expect(readFileSync(mdPath, 'utf8')).toContain('任意名稱甲(TWI) | 不適用收盤價（債券）')
      const backupPromise = page.waitForEvent('download')
      await page.getByRole('button', { name: '備份', exact: true }).click()
      const backup = await backupPromise
      const backupPath = info.outputPath('backup.json')
      await backup.saveAs(backupPath)
      const exported = JSON.parse(readFileSync(backupPath, 'utf8'))
      const exportedRows = exported.storage[storageKey]
      expect(exportedRows.find((r) => r.code === 'TWI').type).toBe('債券')
      await page.getByRole('button', { name: '關閉更多操作' }).click()
      await page.setViewportSize({ width, height: 900 })
      // A real edit clears type, then the real import restores the downloaded declaration.
      await edit(page, 'TWI')
      await page.getByLabel('商品類型').selectOption('')
      await page.getByRole('button', { name: '儲存變更' }).click()
      await expect
        .poll(async () => (await rows(page)).find((r) => r.code === 'TWI')?.type)
        .toBeUndefined()
      await overflow(page)
      await page.locator('input[type="file"][accept*="json"]').setInputFiles(backupPath)
      await page.getByRole('button', { name: '下一步', exact: true }).click()
      await page.getByRole('button', { name: '確認匯入', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('已匯入', {
        timeout: 30000,
      })
      await page.getByRole('button', { name: '關閉更多操作' }).click()
      await page.setViewportSize({ width, height: 900 })
      await edit(page, 'TWI')
      await expect(page.getByLabel('商品類型')).toHaveValue('債券')
      expect((await rows(page)).find((r) => r.code === 'TWI').type).toBe('債券')
      expect(errors).toEqual([])
      writeFileSync(
        info.outputPath('receipt.json'),
        JSON.stringify(
          {
            width,
            controlViewport: 375,
            source: 'local real App with synthetic API replay',
            persisted: await rows(page),
            exportedRows,
            errors,
          },
          null,
          2
        )
      )
    } finally {
      await context.close()
    }
  })
}
