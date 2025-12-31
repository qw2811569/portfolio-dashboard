import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { GOOD_DAILY_REPORT_2026_05_12 } from '../fixtures/dailyReports.js'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:31356'
const report = (id) => ({
  ...GOOD_DAILY_REPORT_2026_05_12,
  id,
  date: '2026/10/09',
  marketDate: '2026-10-09',
  displayDate: '2026/10/09',
  aiInsight: id,
})
async function replay(context) {
  expect(['127.0.0.1', 'localhost']).toContain(new URL(base).hostname)
  await context.route('**/api/**', async (route) => {
    if (route.request().resourceType() === 'script') return route.continue()
    const url = new URL(route.request().url())
    const action = route.request().postDataJSON()?.action
    let json = { ok: true }
    if (url.pathname === '/api/brain')
      json =
        action === 'load-holdings'
          ? { holdings: [], version: 'replay-v1' }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, ok: true, version: 'replay-v1' }
    else if (url.pathname === '/api/research') json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    await route.fulfill({ status: 200, json })
  })
  await context.route('**/__1356_seed', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<html></html>' })
  )
}
async function seed(page, damage = null, noCrypto = false) {
  await page.goto(`${base}/__1356_seed`)
  return page.evaluate(
    async ({ a, b, damage, noCrypto }) => {
      const { PORTFOLIO_STORAGE_FIELDS } = await import('/src/constants.js')
      const { encryptLocalStorageValue } = await import('/src/lib/localStorageCrypto.js')
      localStorage.clear()
      localStorage.setItem(
        'pf-portfolios-v1',
        JSON.stringify([
          { id: 'me', name: '我', isOwner: true },
          { id: 'b', name: '測試組合 B' },
        ])
      )
      localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('me'))
      localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
      localStorage.setItem('pf-schema-version', '3')
      for (const pid of ['me', 'b']) {
        for (const field of PORTFOLIO_STORAGE_FIELDS)
          localStorage.setItem(`pf-${pid}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
        localStorage.setItem(`pf-${pid}-daily-report-v1`, JSON.stringify(pid === 'me' ? a : b))
        localStorage.setItem(
          `pf-${pid}-analysis-history-v1`,
          JSON.stringify([pid === 'me' ? a : b])
        )
      }
      const key = 'pf-me-daily-report-v1'
      let cipher = JSON.stringify(
        await encryptLocalStorageValue(a, {
          userIdentity: damage === 'gcm' ? 'wrong' : 'me',
          aad: key,
        })
      )
      if (damage === '{}') cipher = '{}'
      if (damage === 'null') cipher = 'null'
      localStorage.setItem(key + '.encrypted', cipher)
      if (!damage && !noCrypto) localStorage.removeItem(key)
      return cipher
    },
    { a: report('original A report'), b: report('separate B report'), damage, noCrypto }
  )
}
async function actions(page) {
  const viewport = page.viewportSize()
  if (viewport.width >= 768) await page.setViewportSize({ width: 375, height: viewport.height })
  const toggle = page.getByRole('button', { name: '開啟更多操作', exact: true })
  await expect(toggle).toBeVisible({ timeout: 60000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  return viewport
}
async function switchTo(page, pid) {
  const viewport = await actions(page)
  await page.getByTestId('portfolio-select').selectOption(pid)
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  await page.setViewportSize(viewport)
}
async function stored(page, pid = 'me') {
  return page.evaluate(async (pid) => {
    const { readPortfolioFieldWithMigration } = await import('/src/lib/localStorageCrypto.js')
    const key = `pf-${pid}-daily-report-v1`
    return {
      plain: localStorage.getItem(key),
      cipher: localStorage.getItem(key + '.encrypted'),
      read: await readPortfolioFieldWithMigration({ plainKey: key, userIdentity: pid }),
    }
  }, pid)
}
async function exportBackup(page, testInfo) {
  const viewport = await actions(page)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '備份', exact: true }).click(),
  ])
  const path = testInfo.outputPath('backup.json')
  await download.saveAs(path)
  await page.setViewportSize(viewport)
  return JSON.parse(await readFile(path, 'utf8'))
}

async function showReport(page, pid, insight) {
  await page.goto(`${base}/portfolio/${pid}/daily`)
  const marker = page.getByText(insight, { exact: true }).first()
  await expect(marker).toBeVisible({ timeout: 60000 })
  await marker.scrollIntoViewIfNeeded()
  await expect(marker).toBeInViewport()
}

for (const width of [1280, 375]) {
  for (const entry of ['boot', 'switch-in']) {
    test(`${entry} old decrypt does not overwrite newer cipher in two real App tabs at ${width}px (API replay)`, async ({
      context,
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await replay(context)
      await seed(page)
      const second = await context.newPage()
      await second.setViewportSize({ width, height: 900 })
      await second.goto(`${base}/portfolio/me/holdings`)
      const viewport = await actions(second)
      await second.setViewportSize(viewport)
      if (entry === 'switch-in') {
        await page.goto(`${base}/portfolio/me/holdings`)
        await switchTo(page, 'b')
      }
      const traceStorage = () => {
        window.__1356Trace = []
        const set = Storage.prototype.setItem,
          remove = Storage.prototype.removeItem
        Storage.prototype.setItem = function (k, v) {
          window.__1356Trace.push(['set', k, v])
          return set.call(this, k, v)
        }
        Storage.prototype.removeItem = function (k) {
          window.__1356Trace.push(['remove', k])
          return remove.call(this, k)
        }
        localStorage.setItem('__1356trace-probe', 'installed')
        localStorage.removeItem('__1356trace-probe')
      }
      if (entry === 'boot') await page.addInitScript(traceStorage)
      else await page.evaluate(traceStorage)
      let signal
      const reached = new Promise((r) => {
        signal = r
      })
      await page.exposeBinding('__1356Reached', () => signal())
      const pause = () => {
        const original = crypto.subtle.decrypt.bind(crypto.subtle)
        let once = true
        crypto.subtle.decrypt = async (...args) => {
          const stack = new Error().stack
          const value = await original(...args)
          if (
            once &&
            !sessionStorage.getItem('__1356paused') &&
            stack.includes('readEncryptedPortfolioField')
          ) {
            sessionStorage.setItem('__1356paused', 'yes')
            once = false
            await new Promise((release) => {
              window.__1356Release = release
              window.__1356Reached()
            })
          }
          return value
        }
      }
      if (entry === 'boot') await page.addInitScript(pause)
      else await page.evaluate(pause)
      const navigation =
        entry === 'boot' ? page.goto(`${base}/portfolio/me/holdings`) : switchTo(page, 'me')
      await reached
      const newerCipher = await second.evaluate(async (value) => {
        const { writeEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
        await writeEncryptedPortfolioField({
          plainKey: 'pf-me-daily-report-v1',
          userIdentity: 'me',
          value,
        })
        return localStorage.getItem('pf-me-daily-report-v1.encrypted')
      }, report('foreign newer A report'))
      await page.evaluate(() => {
        window.__1356ReleaseTraceIndex = window.__1356Trace.length
        window.__1356Release()
      })
      await navigation
      const v = await actions(page)
      await page.setViewportSize(v)
      expect((await stored(page)).cipher).toBe(newerCipher)
      expect((await stored(page)).plain).toBeNull()
      const trace = await page.evaluate(() => ({
        all: window.__1356Trace,
        releaseIndex: window.__1356ReleaseTraceIndex,
        afterRelease: window.__1356Trace.slice(window.__1356ReleaseTraceIndex),
      }))
      expect(trace.all).toContainEqual(['set', '__1356trace-probe', 'installed'])
      expect(trace.all).toContainEqual(['remove', '__1356trace-probe'])
      expect(trace.releaseIndex).toBeGreaterThanOrEqual(2)
      expect(
        trace.afterRelease.filter(
          ([operation, key]) =>
            (operation === 'remove' && key === 'pf-me-daily-report-v1.encrypted') ||
            (operation === 'set' && key === 'pf-me-daily-report-v1')
        )
      ).toEqual([])
      await page.reload()
      const restored = await actions(page)
      await page.setViewportSize(restored)
      expect((await stored(page)).read.value.aiInsight).toBe('foreign newer A report')
      await showReport(page, 'me', 'foreign newer A report')
      await page.screenshot(
        guardScreenshotOptions({ path: testInfo.outputPath(`daily-${entry}-${width}.png`) })
      )
      await writeFile(
        testInfo.outputPath('storage-readback.json'),
        JSON.stringify(
          {
            method: 'local real App two tabs / API replay',
            trace,
            a: await stored(page),
            b: await stored(page, 'b'),
          },
          null,
          2
        )
      )
      await second.close()
    })
  }
  for (const damage of ['gcm', '{}', 'null', 'no-crypto', 'pending-migration']) {
    test(`retained/repair ${damage}, switch B and real UI backup preserves inactive A at ${width}px (API replay)`, async ({
      context,
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await replay(context)
      const bad = await seed(
        page,
        damage === 'pending-migration' ? '{}' : damage === 'no-crypto' ? null : damage,
        damage === 'no-crypto'
      )
      if (damage === 'no-crypto')
        await page.addInitScript(() =>
          Object.defineProperty(crypto, 'subtle', { value: undefined, configurable: true })
        )
      if (damage === 'pending-migration')
        await page.addInitScript(() => {
          const original = crypto.subtle.encrypt.bind(crypto.subtle)
          crypto.subtle.encrypt = async (...args) => {
            if (new Error().stack.includes('migratePortfolioField'))
              await new Promise((r) => {
                window.__1356MigrationRelease = r
              })
            return original(...args)
          }
        })
      await page.goto(`${base}/portfolio/me/holdings`)
      const v = await actions(page)
      await page.setViewportSize(v)
      expect((await stored(page)).read.value.aiInsight).toBe('original A report')
      await switchTo(page, 'b')
      if (['gcm', '{}', 'null'].includes(damage))
        await page.evaluate(
          ({ cipher, value }) => {
            localStorage.setItem('pf-me-daily-report-v1', JSON.stringify(value))
            localStorage.setItem('pf-me-daily-report-v1.encrypted', cipher)
          },
          { cipher: bad, value: report('original A report') }
        )
      const before = await stored(page)
      const backup = await exportBackup(page, testInfo)
      const readback = await page.evaluate(async (storage) => {
        const { readPortfolioFieldWithMigration } = await import('/src/lib/localStorageCrypto.js')
        const captured = {
          getItem: (key) => (key in storage ? JSON.stringify(storage[key]) : null),
        }
        return {
          a: await readPortfolioFieldWithMigration({
            storage: captured,
            plainKey: 'pf-me-daily-report-v1',
            userIdentity: 'me',
          }),
          b: await readPortfolioFieldWithMigration({
            storage: captured,
            plainKey: 'pf-b-daily-report-v1',
            userIdentity: 'b',
          }),
        }
      }, backup.storage)
      expect(readback.a.value.aiInsight).toBe('original A report')
      expect(readback.b.value.aiInsight).toBe('separate B report')
      expect(await stored(page)).toEqual(before)
      if (damage === 'no-crypto') {
        expect(backup.storage['pf-me-daily-report-v1.encrypted']).toBeUndefined()
        expect((await stored(page)).cipher).toBe(bad)
        expect(backup.unverifiedEncryptedSidecars['pf-me-daily-report-v1.encrypted'].raw).toBe(bad)
        expect(backup.warnings).toContainEqual(
          expect.objectContaining({ portfolioId: 'me', reason: 'unsupported' })
        )
      }
      await showReport(page, 'b', 'separate B report')
      await page.screenshot(
        guardScreenshotOptions({ path: testInfo.outputPath(`daily-backup-${damage}-${width}.png`) })
      )
      await writeFile(
        testInfo.outputPath('backup-readback.json'),
        JSON.stringify(
          { method: 'real UI download / API replay', readback, before, after: await stored(page) },
          null,
          2
        )
      )
    })
  }
}
