import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:31463'
const plainKey = 'pf-me-analysis-history-v1'
const encryptedKey = `${plainKey}.encrypted`

for (const width of [1280, 375]) {
  test(`history boot preserves newer ciphertext from another tab at ${width}px (API replay)`, async ({
    context,
    page,
  }, testInfo) => {
    expect(new URL(base).hostname).toBe('127.0.0.1')
    await page.setViewportSize({ width, height: 900 })
    // Browser traffic stays on loopback; no local API implementation or live data is used.
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== new URL(base).origin) return route.abort()
      if (request.resourceType() === 'script') return route.continue()
      if (url.pathname === '/__1463_seed')
        return route.fulfill({ contentType: 'text/html', body: '<html></html>' })
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const action = request.postDataJSON()?.action
      let json = { ok: true }
      if (url.pathname === '/api/brain') {
        json =
          action === 'load-holdings'
            ? { holdings: [], version: 'replay-v1' }
            : action === 'load-events'
              ? { events: [] }
              : { brain: null, history: [] }
      } else if (url.pathname === '/api/research') json = { reports: [] }
      await route.fulfill({ status: 200, json })
    })
    const foreign = await context.newPage()
    await foreign.goto(`${base}/__1463_seed`)
    await foreign.evaluate(async () => {
      const { PORTFOLIO_STORAGE_FIELDS } = await import('/src/constants.js')
      const { writeEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
      localStorage.clear()
      localStorage.setItem(
        'pf-portfolios-v1',
        JSON.stringify([{ id: 'me', name: '我', isOwner: true }])
      )
      localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('me'))
      localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
      localStorage.setItem('pf-schema-version', JSON.stringify(3))
      localStorage.setItem('pf-cloud-sync-at', String(Date.now()))
      for (const field of PORTFOLIO_STORAGE_FIELDS)
        localStorage.setItem(`pf-me-${field.suffix}`, JSON.stringify(field.emptyFallback()))
      await writeEncryptedPortfolioField({
        plainKey: 'pf-me-analysis-history-v1',
        userIdentity: 'me',
        value: [{ id: 'older-boot-history', date: '2026-10-08', aiInsight: 'older' }],
        removePlaintext: true,
      })
    })
    let signal
    const reached = new Promise((resolve) => {
      signal = resolve
    })
    await page.exposeBinding('__1463Reached', () => signal())
    await page.addInitScript(() => {
      // A background tab may receive storage events after hydration. Delay that
      // notification so this witness tests the stale projection's own writer.
      window.addEventListener(
        'storage',
        (event) => {
          if (event.key?.startsWith('pf-me-analysis-history-v1')) event.stopImmediatePropagation()
        },
        true
      )
      window.__1463Trace = []
      const set = Storage.prototype.setItem
      const remove = Storage.prototype.removeItem
      Storage.prototype.setItem = function (key, value) {
        window.__1463Trace.push(['set', key, value])
        return set.call(this, key, value)
      }
      Storage.prototype.removeItem = function (key) {
        window.__1463Trace.push(['remove', key])
        return remove.call(this, key)
      }
      const decrypt = crypto.subtle.decrypt.bind(crypto.subtle)
      let once = true
      crypto.subtle.decrypt = async (...args) => {
        const value = await decrypt(...args)
        const decoded = new TextDecoder().decode(value)
        if (once && decoded.includes('older-boot-history')) {
          once = false
          // The reader already captured old bytes. Hold that read while a real tab writes.
          await new Promise((release) => {
            window.__1463Release = release
            window.__1463Reached()
          })
        }
        return value
      }
    })
    const navigation = page.goto(`${base}/portfolio/me/holdings`)
    await reached
    const newer = [{ id: 'foreign-newer-history', date: '2026-10-09', aiInsight: 'newer' }]
    const cipher = await foreign.evaluate(async (value) => {
      const { writeEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
      await writeEncryptedPortfolioField({
        plainKey: 'pf-me-analysis-history-v1',
        userIdentity: 'me',
        value,
        removePlaintext: true,
      })
      return localStorage.getItem('pf-me-analysis-history-v1.encrypted')
    }, newer)
    await page.evaluate(() => window.__1463Release())
    await navigation
    await expect(page.getByRole('main', { name: '持倉工作台主內容', exact: true })).toBeVisible({
      timeout: 60000,
    })
    await page.getByRole('tab', { name: '清單', exact: true }).click()
    // Wait for hydration and its passive effects, observed outside the application.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
    const readback = await page.evaluate(async () => {
      const { readEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
      const plainKey = 'pf-me-analysis-history-v1'
      return {
        plain: localStorage.getItem(plainKey),
        cipher: localStorage.getItem(`${plainKey}.encrypted`),
        stored: await readEncryptedPortfolioField({ plainKey, userIdentity: 'me' }),
        trace: window.__1463Trace,
      }
    })
    await writeFile(
      testInfo.outputPath('storage-readback.json'),
      JSON.stringify({ expectedCipher: cipher, ...readback }, null, 2)
    )
    expect(readback.cipher).toBe(cipher)
    expect(readback.plain).toBeNull()
    expect(readback.stored.value).toEqual(newer)
    expect(readback.trace.filter(([, key]) => [plainKey, encryptedKey].includes(key))).toEqual([])
    await foreign.close()
  })
}
