import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:31336'

async function replayLocalApi(context) {
  await context.route('**/api/**', async (route) => {
    // Some browser-consumed source modules also reside under api/_lib.
    if (route.request().resourceType() === 'script') return route.continue()
    const url = new URL(route.request().url())
    const action = route.request().postDataJSON()?.action
    let json = { ok: true }
    if (url.pathname === '/api/brain') {
      json =
        action === 'load-holdings'
          ? { holdings: [], version: 'fixture-v1' }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, ok: true, version: 'fixture-v1' }
    } else if (url.pathname === '/api/research') json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    await route.fulfill({ status: 200, json })
  })
}

async function storedNotes(page, pid = 'me') {
  return page.evaluate(async (portfolioId) => {
    const { readEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
    const plainKey = `pf-${portfolioId}-notes-v1`
    return {
      plain: localStorage.getItem(plainKey),
      cipher: localStorage.getItem(`${plainKey}.encrypted`),
      decrypted: await readEncryptedPortfolioField({ plainKey, userIdentity: portfolioId }),
    }
  }, pid)
}

async function openActions(page) {
  const toggle = page.getByRole('button', { name: '開啟更多操作', exact: true })
  await expect(toggle).toBeVisible({ timeout: 60000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
}

async function openNotes(page) {
  const viewport = page.viewportSize()
  // Management currently opens from the responsive actions drawer. Keep its real UI path.
  if (viewport.width >= 768) await page.setViewportSize({ width: 375, height: viewport.height })
  await openActions(page)
  await page.getByRole('button', { name: '管理組合', exact: true }).click()
  if (viewport.width >= 768) await page.setViewportSize(viewport)
  await expect(page.getByRole('textbox', { name: '自訂備註', exact: true })).toBeVisible()
}

async function switchPortfolio(page, pid) {
  const viewport = page.viewportSize()
  if (viewport.width >= 768) await page.setViewportSize({ width: 375, height: viewport.height })
  await openActions(page)
  await page.getByTestId('portfolio-select').selectOption(pid)
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  if (viewport.width >= 768) await page.setViewportSize(viewport)
}

for (const width of [1280, 375]) {
  test(`notes boot/edit/switch/foreign edit survives two real App tabs at ${width}px`, async ({
    context,
    page,
    browserName,
  }, testInfo) => {
    test.skip(browserName !== 'chromium', 'Local Chromium witness')
    expect(['127.0.0.1', 'localhost']).toContain(new URL(base).hostname)
    await page.setViewportSize({ width, height: 900 })
    // Replay API boundary; every request stays local and cannot mutate live services.
    await replayLocalApi(context)
    await context.route('**/__1336_seed', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html></html>' })
    )
    await page.goto(`${base}/__1336_seed`)
    const originalCipher = await page.evaluate(async () => {
      const { PORTFOLIO_STORAGE_FIELDS } = await import('/src/constants.js')
      const { writeEncryptedPortfolioField } = await import('/src/lib/localStorageCrypto.js')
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
      localStorage.setItem('pf-schema-version', JSON.stringify(3))
      for (const pid of ['me', 'b'])
        for (const field of PORTFOLIO_STORAGE_FIELDS)
          localStorage.setItem(`pf-${pid}-${field.suffix}`, JSON.stringify(field.emptyFallback()))
      await writeEncryptedPortfolioField({
        plainKey: 'pf-me-notes-v1',
        userIdentity: 'me',
        value: { customNotes: 'boot stored notes' },
        removePlaintext: true,
      })
      return localStorage.getItem('pf-me-notes-v1.encrypted')
    })
    await page.goto(`${base}/portfolio/me/holdings`)
    await openNotes(page)
    const input = page.getByRole('textbox', { name: '自訂備註', exact: true })
    await expect(input).toHaveValue('boot stored notes')
    expect((await storedNotes(page)).cipher).toBe(originalCipher)
    await input.fill('edit after boot')
    await expect
      .poll(async () => (await storedNotes(page)).decrypted.value?.customNotes)
      .toBe('edit after boot')
    const editedCipher = (await storedNotes(page)).cipher
    const second = await context.newPage()
    await second.setViewportSize({ width, height: 900 })
    await second.goto(`${base}/portfolio/me/holdings`)
    await openNotes(second)
    const secondInput = second.getByRole('textbox', { name: '自訂備註', exact: true })
    await expect(secondInput).toHaveValue('edit after boot')
    expect((await storedNotes(second)).cipher).toBe(editedCipher)
    await secondInput.fill('foreign tab writes first')
    await expect(input).toHaveValue('foreign tab writes first')
    await expect
      .poll(async () => (await storedNotes(page)).decrypted.value?.customNotes)
      .toBe('foreign tab writes first')
    const foreignCipher = (await storedNotes(second)).cipher
    expect((await storedNotes(page)).plain).toBeNull()
    expect((await storedNotes(page)).cipher).toBe(foreignCipher)
    await input.fill('local tab edits later')
    await expect(secondInput).toHaveValue('local tab edits later')
    await expect
      .poll(async () => (await storedNotes(page)).decrypted.value?.customNotes)
      .toBe('local tab edits later')
    await switchPortfolio(page, 'b')
    await input.fill('portfolio b edit')
    await expect
      .poll(async () => (await storedNotes(page, 'b')).decrypted.value?.customNotes)
      .toBe('portfolio b edit')
    await switchPortfolio(page, 'me')
    await expect(input).toHaveValue('local tab edits later')
    const beforeReload = await storedNotes(second)
    await second.reload()
    await openNotes(second)
    await expect(secondInput).toHaveValue('local tab edits later')
    expect(await storedNotes(second)).toEqual(beforeReload)
    const screenshotPath = testInfo.outputPath(`notes-${width}px.png`)
    await page.screenshot(guardScreenshotOptions({ path: screenshotPath }))
    await testInfo.attach(`notes-${width}px`, { path: screenshotPath, contentType: 'image/png' })
    const readbackPath = testInfo.outputPath('storage-readback.json')
    await writeFile(
      readbackPath,
      JSON.stringify({ me: await storedNotes(page), b: await storedNotes(page, 'b') }, null, 2)
    )
    await testInfo.attach('storage-readback', {
      path: readbackPath,
      contentType: 'application/json',
    })
    await second.close()
  })
}

for (const width of [1280, 375]) {
  for (const damage of [
    'authentication failure',
    'empty envelope',
    'null envelope',
    'decrypted null',
    'invalid notes field',
  ]) {
    test(`degraded notes repair ${damage}, reload, switch and export backup at ${width}px`, async ({
      context,
      page,
      browserName,
    }, testInfo) => {
      test.skip(browserName !== 'chromium', 'Local Chromium witness')
      expect(['127.0.0.1', 'localhost']).toContain(new URL(base).hostname)
      await page.setViewportSize({ width, height: 900 })
      await replayLocalApi(context)
      await context.route('**/__1336_seed', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<html></html>' })
      )
      await page.goto(`${base}/__1336_seed`)
      const plainBytes = ' {"customNotes":"only readable copy"}\n'
      const badCipher = await page.evaluate(
        async ({ plainBytes, damage }) => {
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
          localStorage.setItem('pf-schema-version', JSON.stringify(3))
          for (const pid of ['me', 'b'])
            for (const field of PORTFOLIO_STORAGE_FIELDS)
              localStorage.setItem(
                `pf-${pid}-${field.suffix}`,
                JSON.stringify(field.emptyFallback())
              )
          const cipher =
            damage === 'empty envelope'
              ? '{}'
              : damage === 'null envelope'
                ? 'null'
                : damage === 'decrypted null' || damage === 'invalid notes field'
                  ? JSON.stringify(
                      await encryptLocalStorageValue(
                        damage === 'decrypted null' ? null : { customNotes: 5 },
                        { userIdentity: 'me', aad: 'pf-me-notes-v1' }
                      )
                    )
                  : '{"iv":"AAAAAAAAAAAAAAAA","data":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}'
          localStorage.setItem('pf-me-notes-v1', plainBytes)
          localStorage.setItem('pf-me-notes-v1.encrypted', cipher)
          localStorage.setItem('pf-b-notes-v1', JSON.stringify({ customNotes: 'separate b notes' }))
          return cipher
        },
        { plainBytes, damage }
      )
      await page.goto(`${base}/portfolio/me/holdings`)
      await openNotes(page)
      const input = page.getByRole('textbox', { name: '自訂備註', exact: true })
      await expect(input).toHaveValue('only readable copy')
      await expect
        .poll(async () => (await storedNotes(page)).decrypted.value?.customNotes)
        .toBe('only readable copy')
      const afterRepair = await storedNotes(page)
      expect(afterRepair.plain).toBeNull()
      expect(afterRepair.cipher).not.toBe(badCipher)
      await page.reload()
      await openNotes(page)
      await expect(input).toHaveValue('only readable copy')
      expect(await storedNotes(page)).toEqual(afterRepair)
      // Export from b so the liveSnapshot override cannot hide broken storage for me.
      await switchPortfolio(page, 'b')
      await expect(input).toHaveValue('separate b notes')
      // Backup uses the same responsive actions drawer as portfolio management.
      if (width >= 768) await page.setViewportSize({ width: 375, height: 900 })
      await openActions(page)
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '備份', exact: true }).click(),
      ])
      const backupPath = testInfo.outputPath('backup.json')
      await download.saveAs(backupPath)
      if (width >= 768) await page.setViewportSize({ width, height: 900 })
      const backup = JSON.parse(await readFile(backupPath, 'utf8'))
      const backupReadback = await page.evaluate(async (storage) => {
        const { readFieldOutcome } = await import('/src/lib/portfolioReadings.js')
        // These fields are JSON values in the actual downloaded backup, including
        // plaintext strings; serialize them exactly as the import writer would.
        const getItem = (key) => (key in storage ? JSON.stringify(storage[key]) : null)
        return {
          me: await readFieldOutcome({
            portfolioId: 'me',
            field: 'portfolioNotes',
            storage: { getItem },
          }),
          b: await readFieldOutcome({
            portfolioId: 'b',
            field: 'portfolioNotes',
            storage: { getItem },
          }),
        }
      }, backup.storage)
      expect(backupReadback.me).toMatchObject({
        status: 'confirmed',
        source: 'encrypted',
        degraded: false,
        value: { customNotes: 'only readable copy' },
      })
      expect(backupReadback.b).toMatchObject({
        status: 'confirmed',
        value: { customNotes: 'separate b notes' },
      })
      expect('pf-me-notes-v1' in backup.storage).toBe(false)
      await switchPortfolio(page, 'me')
      await expect(input).toHaveValue('only readable copy')
      await input.fill('real edit after repair')
      await expect
        .poll(async () => (await storedNotes(page)).decrypted.value?.customNotes)
        .toBe('real edit after repair')
      const edited = await storedNotes(page)
      expect(edited.plain).toBeNull()
      await page.reload()
      await openNotes(page)
      await expect(input).toHaveValue('real edit after repair')
      expect(await storedNotes(page)).toEqual(edited)
      await input.scrollIntoViewIfNeeded()
      const screenshotPath = testInfo.outputPath(`degraded-notes-${width}px.png`)
      await page.screenshot(guardScreenshotOptions({ path: screenshotPath }))
      await testInfo.attach(`degraded-notes-${width}px`, {
        path: screenshotPath,
        contentType: 'image/png',
      })
      const readbackPath = testInfo.outputPath('storage-readback.json')
      await writeFile(
        readbackPath,
        JSON.stringify(
          { damage, plainBytes, badCipher, afterRepair, backupReadback, edited },
          null,
          2
        )
      )
      await testInfo.attach('storage-readback', {
        path: readbackPath,
        contentType: 'application/json',
      })
      await testInfo.attach('downloaded-backup', {
        path: backupPath,
        contentType: 'application/json',
      })
    })
  }
}
