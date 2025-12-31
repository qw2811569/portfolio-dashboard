import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname))
  throw new Error('#1370 witness requires local App')
test.use({ trace: 'off', video: 'off' })
const history = [{ id: 'a-fallback', aiInsight: 'A 保留明文', date: '2026-10-09' }]
const notes = { customNotes: 'A 保留明文', extension: '未知欄位保留' }
const newerHistory = [{ id: 'a-new-cipher', aiInsight: 'A 新密文', date: '2026-10-09' }]
const newerNotes = { customNotes: 'A 新密文', extension: '未知欄位保留' }
const hKey = 'pf-a-1-analysis-history-v1',
  nKey = 'pf-a-1-notes-v1'

async function boot(browser, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  await context.route('**/api/**', (route) => {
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
    return route.fulfill({ json })
  })
  await context.addInitScript(() => {
    if (localStorage.getItem('pf-portfolios-v1')) return
    localStorage.setItem('pf-onboarding-completed-v1', '2026-10-09T00:00:00.000Z')
    localStorage.setItem(
      'pf-portfolios-v1',
      JSON.stringify([
        { id: 'me', name: '我', isOwner: true },
        { id: 'a-1', name: 'A 未開啟' },
        { id: 'b-2', name: 'B 現役' },
      ])
    )
    localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('b-2'))
    localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
    localStorage.setItem('pf-schema-version', '3')
    localStorage.setItem(
      'pf-b-2-analysis-history-v1',
      JSON.stringify([{ id: 'b-active', aiInsight: 'B 畫面資料', date: '2026-10-09' }])
    )
    localStorage.setItem('pf-b-2-notes-v1', JSON.stringify({ customNotes: 'B 畫面資料' }))
  })
  const page = await context.newPage()
  await page.goto(base + '/portfolio/b-2/holdings', { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('header-root')).toBeVisible({ timeout: 60000 })
  await openBackup(page)
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  await expect(page.getByTestId('portfolio-select')).toHaveValue('b-2', { timeout: 60000 })
  await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
  await page.setViewportSize(viewport)
  return { context, page }
}
async function openBackup(page) {
  // Desktop Header currently exposes backup only through its mobile actions.
  // Match the existing dailyReport witness, and record this control viewport.
  const viewport = page.viewportSize()
  if (viewport.width >= 768) await page.setViewportSize({ width: 375, height: viewport.height })
  const toggle = page.getByRole('button', { name: '開啟更多操作', exact: true })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  const backup = page.getByRole('button', { name: '備份', exact: true })
  await expect(backup).toBeVisible()
  return backup
}
async function readInactive(page) {
  return page.evaluate(async () => {
    const { readFieldOutcome } = await import('/src/lib/portfolioReadings.js')
    const h = await readFieldOutcome({ portfolioId: 'a-1', field: 'analysisHistory' })
    const n = await readFieldOutcome({ portfolioId: 'a-1', field: 'portfolioNotes' })
    return {
      history: h.value,
      notes: n.value,
      status: [h.status, n.status],
      active: JSON.parse(localStorage.getItem('pf-active-portfolio-v1')),
    }
  })
}

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1280, height: 900 },
]) {
  for (const damage of [
    'gcm',
    'malformed',
    '{}',
    'null',
    'invalid-decrypted',
    'no-crypto',
    'pending',
    'new-cipher',
    'empty-cipher',
  ]) {
    test(`#1370 real App ${viewport.width}px ${damage}: download/import/archive`, async ({
      browser,
    }, info) => {
      const { context, page } = await boot(browser, viewport)
      try {
        const fixture = await page.evaluate(
          async ({ damage, history, notes, newerHistory, newerNotes, hKey, nKey }) => {
            const { encryptLocalStorageValue } = await import('/src/lib/localStorageCrypto.js')
            const raw = {}
            for (const [key, plain, newer, invalid, empty] of [
              [hKey, history, newerHistory, [1], []],
              [nKey, notes, newerNotes, { riskProfile: 3 }, {}],
            ]) {
              localStorage.setItem(key, JSON.stringify(plain))
              if (damage === 'pending') {
                localStorage.removeItem(key + '.encrypted')
                continue
              }
              const value =
                damage === 'invalid-decrypted' ? invalid : damage === 'empty-cipher' ? empty : newer
              const envelope = await encryptLocalStorageValue(value, {
                userIdentity: damage === 'gcm' ? 'wrong-pid' : 'a-1',
                aad: key,
              })
              raw[key + '.encrypted'] =
                damage === 'malformed'
                  ? ' \r\n{broken'
                  : ['{}', 'null'].includes(damage)
                    ? ` \r\n${damage}\r\n`
                    : ` \r\n${JSON.stringify(envelope)}\r\n\t`
              localStorage.setItem(key + '.encrypted', raw[key + '.encrypted'])
            }
            // Controlled platform fixture after real boot; this is not a production HTTP claim.
            if (damage === 'no-crypto')
              Object.defineProperty(window, 'crypto', { value: {}, configurable: true })
            return {
              raw,
              before: Object.fromEntries(
                [hKey, hKey + '.encrypted', nKey, nKey + '.encrypted'].map((key) => [
                  key,
                  localStorage.getItem(key),
                ])
              ),
            }
          },
          { damage, history, notes, newerHistory, newerNotes, hKey, nKey }
        )
        const backup = await openBackup(page)
        const downloadPromise = page.waitForEvent('download')
        await backup.click()
        const download = await downloadPromise
        const file = info.outputPath('download.json')
        await download.saveAs(file)
        const exported = JSON.parse(readFileSync(file, 'utf8'))
        await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
        await page.setViewportSize(viewport)
        const sourceAfter = await page.evaluate(
          ([h, n]) =>
            Object.fromEntries(
              [h, h + '.encrypted', n, n + '.encrypted'].map((key) => [
                key,
                localStorage.getItem(key),
              ])
            ),
          [hKey, nKey]
        )
        expect(sourceAfter).toEqual(fixture.before)
        expect(exported.storage['pf-active-portfolio-v1']).toBe('b-2')
        expect(exported.storage['pf-b-2-analysis-history-v1']).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: 'b-active', aiInsight: 'B 畫面資料' }),
          ])
        )
        expect(exported.storage['pf-b-2-notes-v1'].customNotes).toBe('B 畫面資料')
        const cipherWins = ['new-cipher', 'empty-cipher'].includes(damage)
        const expectedH = damage === 'empty-cipher' ? [] : cipherWins ? newerHistory : history
        const expectedN = damage === 'empty-cipher' ? {} : cipherWins ? newerNotes : notes
        for (const [key, expected, field] of [
          [hKey, expectedH, 'analysisHistory'],
          [nKey, expectedN, 'portfolioNotes'],
        ]) {
          if (cipherWins) {
            expect(exported.storage[key]).toBeUndefined()
            expect(exported.storage[key + '.encrypted']).toBeDefined()
          } else expect(exported.storage[key]).toEqual(expected)
          if (!cipherWins && damage !== 'pending') {
            expect(exported.storage[key + '.encrypted']).toBeUndefined()
            expect(exported.unverifiedEncryptedSidecars[key + '.encrypted'].raw).toBe(
              fixture.raw[key + '.encrypted']
            )
            expect(exported.warnings).toContainEqual(
              expect.objectContaining({ portfolioId: 'a-1', field, fallbackMayBeOlder: true })
            )
          }
        }
        await page.screenshot(guardScreenshotOptions({ path: info.outputPath('download-ui.png') }))
        const restored = await boot(browser, viewport)
        try {
          await openBackup(restored.page)
          await restored.page.locator('input[type="file"][accept*="json"]').setInputFiles(file)
          await restored.page.getByRole('button', { name: '下一步', exact: true }).click()
          await restored.page.getByRole('button', { name: '確認匯入', exact: true }).click()
          await expect(restored.page.getByTestId('header-saved-status')).toContainText('已匯入', {
            timeout: 30000,
          })
          await restored.page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
          await restored.page.setViewportSize(viewport)
          const readback = await readInactive(restored.page)
          expect(readback.history).toEqual(expectedH)
          expect(readback.notes).toEqual(expectedN)
          expect(readback.status).toEqual(['confirmed', 'confirmed'])
          expect(readback.active).toBe('b-2')
          let recovered = null
          if (damage === 'no-crypto') {
            recovered = await restored.page.evaluate(
              async ({ archive, hKey, nKey }) => {
                const { readPortfolioFieldWithMigration } =
                  await import('/src/lib/localStorageCrypto.js')
                // Explicit manual archive read: the real import above must keep selecting plain.
                const storage = { getItem: (key) => archive[key]?.raw ?? null }
                const h = await readPortfolioFieldWithMigration({
                  storage,
                  plainKey: hKey,
                  userIdentity: 'a-1',
                })
                const n = await readPortfolioFieldWithMigration({
                  storage,
                  plainKey: nKey,
                  userIdentity: 'a-1',
                })
                return { history: h.value, notes: n.value, status: [h.status, n.status] }
              },
              { archive: exported.unverifiedEncryptedSidecars, hKey, nKey }
            )
            expect(recovered).toEqual({
              history: newerHistory,
              notes: newerNotes,
              status: ['decrypted', 'decrypted'],
            })
            expect((await readInactive(restored.page)).history).toEqual(history)
          }
          await restored.page.screenshot(
            guardScreenshotOptions({ path: info.outputPath('import-ui.png') })
          )
          writeFileSync(
            info.outputPath('receipt.json'),
            JSON.stringify(
              {
                viewport,
                controlViewport: { width: 375, height: viewport.height },
                damage,
                method: 'local real App with synthetic API replay',
                fixture,
                sourceAfter,
                readback,
                recovered,
              },
              null,
              2
            )
          )
        } finally {
          await restored.context.close()
        }
      } finally {
        await context.close()
      }
    })
  }
}

// #1387: active-portfolio backup authority, overwrite review and owner-reader rehydrate.
// Local real App with synthetic API replay. "Controlled no-crypto" removes crypto.subtle in
// an init script on 127.0.0.1; it is not the production HTTP origin.
const ME_NOTES_C = { riskProfile: '積極', customNotes: 'E2E-ME-NOTES-CIPHER' }
const ME_HIST_C = [{ id: 'e2e-h1', date: '2026-10-01', aiInsight: 'E2E-ME-HISTORY-CIPHER' }]
const ME_DAILY_C = { id: 'e2e-d1', date: '2026-10-09', aiInsight: 'E2E-ME-DAILY-CIPHER' }
const ME_KEYS = ['pf-me-notes-v1', 'pf-me-analysis-history-v1', 'pf-me-daily-report-v1']
const GLOBAL_KEYS = ['pf-portfolios-v1', 'pf-active-portfolio-v1', 'pf-view-mode-v1']
const REGISTRY_1387 = [
  { id: 'me', name: '我', isOwner: true },
  { id: 'b-2', name: 'B 現役' },
]

async function replay1387(context) {
  await context.route('**/api/**', (route) => {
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
    return route.fulfill({ json })
  })
}
async function meCipherFixture(browser) {
  const context = await browser.newContext()
  await replay1387(context)
  try {
    const page = await context.newPage()
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
    return await page.evaluate(
      async ({ notes, history, daily }) => {
        const { encryptLocalStorageValue } = await import('/src/lib/localStorageCrypto.js')
        const raw = {}
        for (const [key, value] of [
          ['pf-me-notes-v1', notes],
          ['pf-me-analysis-history-v1', history],
          ['pf-me-daily-report-v1', daily],
        ])
          raw[key + '.encrypted'] = JSON.stringify(
            await encryptLocalStorageValue(value, { userIdentity: 'me', aad: key })
          )
        return raw
      },
      { notes: ME_NOTES_C, history: ME_HIST_C, daily: ME_DAILY_C }
    )
  } finally {
    await context.close()
  }
}
async function boot1387(browser, viewport, { seed, noCrypto = false, pid = 'me' }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  await replay1387(context)
  await context.addInitScript(
    ({ seed, noCrypto }) => {
      if (!localStorage.getItem('pf-portfolios-v1')) {
        localStorage.setItem('pf-onboarding-completed-v1', '2026-10-09T00:00:00.000Z')
        for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value)
      }
      if (noCrypto)
        Object.defineProperty(crypto, 'subtle', { value: undefined, configurable: true })
    },
    { seed, noCrypto }
  )
  const page = await context.newPage()
  await page.goto(`${base}/portfolio/${pid}/holdings`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('header-root')).toBeVisible({ timeout: 60000 })
  await openBackup(page)
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  await expect(page.getByTestId('portfolio-select')).toHaveValue(pid, { timeout: 60000 })
  await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
  await page.setViewportSize(viewport)
  return { context, page }
}
const dumpKeys = (page, keys) =>
  page.evaluate(
    (keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
    keys
  )
const withCiphers = (keys) => keys.flatMap((key) => [key, key + '.encrypted'])
async function clickBackupDownload(page, info, name) {
  const backup = await openBackup(page)
  const downloadPromise = page.waitForEvent('download')
  await backup.click()
  const download = await downloadPromise
  const file = info.outputPath(name)
  await download.saveAs(file)
  await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
  return { file, payload: JSON.parse(readFileSync(file, 'utf8')) }
}
async function chooseImportFile(page, viewport, file) {
  await openBackup(page)
  await page.locator('input[type="file"][accept*="json"]').setInputFiles(file)
  await page.setViewportSize(viewport)
  await page.getByRole('button', { name: '下一步', exact: true }).click()
}
async function expectReachable(page, viewport, name) {
  const button = page.getByRole('button', { name, exact: true })
  await button.scrollIntoViewIfNeeded()
  const box = await button.boundingBox()
  expect(box, name).not.toBeNull()
  expect(box.x, name).toBeGreaterThanOrEqual(0)
  expect(box.y, name).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width, name).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height, name).toBeLessThanOrEqual(viewport.height)
  return box
}

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1280, height: 900 },
]) {
  test(`#1387 real App ${viewport.width}px controlled no-crypto: download keeps the active cipher and re-import keeps its bytes`, async ({
    browser,
  }, info) => {
    const raw = await meCipherFixture(browser)
    const seed = {
      'pf-portfolios-v1': JSON.stringify(REGISTRY_1387),
      'pf-active-portfolio-v1': JSON.stringify('me'),
      'pf-view-mode-v1': JSON.stringify('portfolio'),
      'pf-schema-version': '3',
      ...raw,
    }
    const { context, page } = await boot1387(browser, viewport, { seed, noCrypto: true })
    try {
      const platform = await page.evaluate(() => ({
        isSecureContext: window.isSecureContext,
        subtle: typeof crypto.subtle,
      }))
      expect(platform).toEqual({ isSecureContext: true, subtle: 'undefined' })
      const keys = withCiphers(ME_KEYS)
      const before = await dumpKeys(page, keys)
      for (const key of ME_KEYS) {
        expect(before[key], key).toBeNull()
        expect(before[key + '.encrypted'], key).toBe(raw[key + '.encrypted'])
      }
      const { file, payload } = await clickBackupDownload(page, info, 'download.json')
      await page.setViewportSize(viewport)
      await page.screenshot(guardScreenshotOptions({ path: info.outputPath('download-ui.png') }))
      expect(await dumpKeys(page, keys)).toEqual(before)
      for (const key of ME_KEYS) {
        expect(payload.storage, key).not.toHaveProperty(key)
        expect(payload.storage[key + '.encrypted'], key).toEqual(
          JSON.parse(raw[key + '.encrypted'])
        )
        expect(payload.unverifiedEncryptedSidecars, key).not.toHaveProperty(key + '.encrypted')
      }
      expect(payload.warnings.filter((warning) => warning.portfolioId === 'me')).toEqual([])

      await chooseImportFile(page, viewport, file)
      await page.getByRole('button', { name: '確認匯入', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('已匯入', {
        timeout: 30000,
      })
      const afterImport = await dumpKeys(page, keys)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await expect(page.getByTestId('header-root')).toBeVisible({ timeout: 60000 })
      const afterReload = await dumpKeys(page, keys)
      for (const after of [afterImport, afterReload])
        for (const key of ME_KEYS) {
          expect(after[key], key).toBeNull()
          expect(after[key + '.encrypted'], key).toBe(raw[key + '.encrypted'])
        }
      const decoder = await browser.newContext()
      await replay1387(decoder)
      let decoded
      try {
        const decoderPage = await decoder.newPage()
        await decoderPage.goto(base + '/', { waitUntil: 'domcontentloaded' })
        decoded = await decoderPage.evaluate(async (stored) => {
          const { readPortfolioFieldWithMigration } = await import('/src/lib/localStorageCrypto.js')
          const storage = { getItem: (key) => stored[key] ?? null }
          const out = {}
          for (const plainKey of [
            'pf-me-notes-v1',
            'pf-me-analysis-history-v1',
            'pf-me-daily-report-v1',
          ])
            out[plainKey] = await readPortfolioFieldWithMigration({
              storage,
              plainKey,
              userIdentity: 'me',
            })
          return out
        }, afterReload)
      } finally {
        await decoder.close()
      }
      expect(decoded['pf-me-notes-v1']).toMatchObject({
        status: 'decrypted',
        value: { riskProfile: '積極', customNotes: 'E2E-ME-NOTES-CIPHER' },
      })
      expect(decoded['pf-me-analysis-history-v1']).toMatchObject({
        status: 'decrypted',
        value: [{ id: 'e2e-h1', date: '2026-10-01', aiInsight: 'E2E-ME-HISTORY-CIPHER' }],
      })
      expect(decoded['pf-me-daily-report-v1']).toMatchObject({
        status: 'decrypted',
        value: { id: 'e2e-d1', date: '2026-10-09', aiInsight: 'E2E-ME-DAILY-CIPHER' },
      })
      writeFileSync(
        info.outputPath('receipt.json'),
        JSON.stringify(
          {
            viewport,
            controlViewport: { width: 375, height: viewport.height },
            method: 'local real App, controlled no-crypto, synthetic API replay',
            platform,
            fixtureRaw: raw,
            before,
            exported: Object.fromEntries(
              withCiphers(ME_KEYS).map((key) => [key, payload.storage[key] ?? null])
            ),
            afterImport,
            afterReload,
            decoded,
          },
          null,
          2
        )
      )
    } finally {
      await context.close()
    }
  })

  test(`#1387 real App ${viewport.width}px old placeholder backup: concrete review, cancel keeps storage, confirm replaces`, async ({
    browser,
  }, info) => {
    const raw = await meCipherFixture(browser)
    const seed = {
      'pf-portfolios-v1': JSON.stringify(REGISTRY_1387),
      'pf-active-portfolio-v1': JSON.stringify('me'),
      'pf-view-mode-v1': JSON.stringify('portfolio'),
      'pf-schema-version': '3',
      ...raw,
    }
    const { context, page } = await boot1387(browser, viewport, { seed, noCrypto: true })
    try {
      const oldFile = info.outputPath('old-p2-placeholders.json')
      writeFileSync(
        oldFile,
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': REGISTRY_1387,
            'pf-active-portfolio-v1': 'me',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            'pf-me-notes-v1': { riskProfile: '', preferences: '', customNotes: '' },
            'pf-me-analysis-history-v1': [],
            'pf-me-daily-report-v1': null,
          },
        })
      )
      const keys = [...withCiphers(ME_KEYS), ...GLOBAL_KEYS]
      const before = await dumpKeys(page, keys)
      await chooseImportFile(page, viewport, oldFile)
      const dialog = page.getByRole('dialog').filter({ hasText: '再次確認匯入內容' })
      await expect(dialog).toContainText('・我：筆記、分析歷史、日報')
      await expect(dialog).toContainText(
        '其中 「我／筆記」、「我／分析歷史」、「我／日報」 在備份檔裡是空的。'
      )
      const boxes = {
        confirm: await expectReachable(page, viewport, '覆蓋這些欄位並匯入'),
        cancel: await expectReachable(page, viewport, '取消，保留本機'),
      }
      await page.screenshot(
        guardScreenshotOptions({ path: info.outputPath('conflict-review.png') })
      )
      await page.getByRole('button', { name: '取消，保留本機', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      const afterCancel = await dumpKeys(page, keys)
      expect(afterCancel).toEqual(before)
      await page.screenshot(guardScreenshotOptions({ path: info.outputPath('after-cancel.png') }))

      await chooseImportFile(page, viewport, oldFile)
      await page.getByRole('button', { name: '覆蓋這些欄位並匯入', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('已匯入', {
        timeout: 30000,
      })
      await page.screenshot(guardScreenshotOptions({ path: info.outputPath('after-confirm.png') }))
      const afterConfirm = await dumpKeys(page, keys)
      expect(JSON.parse(afterConfirm['pf-me-notes-v1'])).toEqual({
        riskProfile: '',
        preferences: '',
        customNotes: '',
      })
      expect(JSON.parse(afterConfirm['pf-me-analysis-history-v1'])).toEqual([])
      expect(afterConfirm['pf-me-daily-report-v1']).toBe('null')
      for (const key of ME_KEYS) expect(afterConfirm[key + '.encrypted'], key).toBeNull()
      writeFileSync(
        info.outputPath('receipt.json'),
        JSON.stringify(
          {
            viewport,
            method: 'local real App, controlled no-crypto, synthetic API replay',
            before,
            afterCancel,
            afterConfirm,
            buttonBoxes: boxes,
          },
          null,
          2
        )
      )
    } finally {
      await context.close()
    }
  })

  test(`#1387 real App ${viewport.width}px secure: import then backup without reload downloads the imported values`, async ({
    browser,
  }, info) => {
    const seed = {
      'pf-portfolios-v1': JSON.stringify(REGISTRY_1387),
      'pf-active-portfolio-v1': JSON.stringify('b-2'),
      'pf-view-mode-v1': JSON.stringify('portfolio'),
      'pf-schema-version': '3',
      'pf-b-2-notes-v1': JSON.stringify({ customNotes: 'PRE-IMPORT-NOTES' }),
      'pf-b-2-analysis-history-v1': JSON.stringify([
        { id: 'pre', aiInsight: 'PRE-IMPORT-HISTORY', date: '2026-10-01' },
      ]),
    }
    const { context, page } = await boot1387(browser, viewport, { seed, pid: 'b-2' })
    try {
      // Precondition: the secure App already migrated the active notes into a cipher.
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('pf-b-2-notes-v1.encrypted')), {
          timeout: 30000,
        })
        .not.toBeNull()
      const importFile = info.outputPath('import.json')
      writeFileSync(
        importFile,
        JSON.stringify({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-portfolios-v1': REGISTRY_1387,
            'pf-active-portfolio-v1': 'b-2',
            'pf-view-mode-v1': 'portfolio',
            'pf-schema-version': 3,
            'pf-b-2-notes-v1': { customNotes: 'IMPORTED-NOTES' },
            'pf-b-2-analysis-history-v1': [
              { id: 'new', aiInsight: 'IMPORTED-HISTORY', date: '2026-10-02' },
            ],
          },
        })
      )
      await chooseImportFile(page, viewport, importFile)
      await expect(page.getByRole('dialog').filter({ hasText: '再次確認匯入內容' })).toContainText(
        '・B 現役：筆記'
      )
      await page.getByRole('button', { name: '覆蓋這些欄位並匯入', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('已匯入', {
        timeout: 30000,
      })
      await page.screenshot(guardScreenshotOptions({ path: info.outputPath('import-ui.png') }))
      const storageRaw = await page.evaluate(async () => {
        const { readPortfolioFieldWithMigration } = await import('/src/lib/localStorageCrypto.js')
        const notes = await readPortfolioFieldWithMigration({
          plainKey: 'pf-b-2-notes-v1',
          userIdentity: 'b-2',
        })
        return {
          notes: notes.value,
          history: JSON.parse(localStorage.getItem('pf-b-2-analysis-history-v1')),
        }
      })
      expect(storageRaw.notes).toEqual({ customNotes: 'IMPORTED-NOTES' })
      expect(storageRaw.history.map((row) => row.aiInsight)).toEqual(['IMPORTED-HISTORY'])

      const { payload } = await clickBackupDownload(page, info, 'after-import.json')
      expect(payload.storage['pf-b-2-notes-v1']).toEqual({ customNotes: 'IMPORTED-NOTES' })
      expect(payload.storage['pf-b-2-analysis-history-v1'].map((row) => row.aiInsight)).toEqual([
        'IMPORTED-HISTORY',
      ])

      // Normalized UI, then a real UI edit: the App autosaves it, so this proves the O path
      // end to end but cannot tell O from C (the hook tests do that).
      await openBackup(page)
      await page.getByRole('button', { name: '管理組合', exact: true }).click()
      const custom = page.getByRole('textbox', { name: '自訂備註' })
      await expect(custom).toHaveValue('IMPORTED-NOTES')
      await custom.fill('E2E-EDITED-NOTES')
      await page.getByRole('button', { name: '收合管理', exact: true }).click()
      await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
      const edited = await clickBackupDownload(page, info, 'after-edit.json')
      expect(edited.payload.storage['pf-b-2-notes-v1']).toEqual({
        customNotes: 'E2E-EDITED-NOTES',
      })
      writeFileSync(
        info.outputPath('receipt.json'),
        JSON.stringify(
          {
            viewport,
            controlViewport: { width: 375, height: viewport.height },
            method: 'local real App, secure 127.0.0.1, synthetic API replay',
            storageRaw,
            exportedAfterImport: {
              notes: payload.storage['pf-b-2-notes-v1'],
              history: payload.storage['pf-b-2-analysis-history-v1'],
            },
            exportedAfterEdit: edited.payload.storage['pf-b-2-notes-v1'],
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
