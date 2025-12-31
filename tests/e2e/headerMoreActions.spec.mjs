import { test, expect } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { stubOwnerCloudBootstrap } from './support/qaHelpers.mjs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(base)) throw new Error('Localhost witness only')
const ids = [
  'weekly-export-copy',
  'weekly-export-md',
  'weekly-export-pdf',
  'backup-export',
  'backup-import',
]
const rows = [{ code: '2330', name: '測試台積電', qty: 10, cost: 100, type: '股票' }]
async function setup(page, multi = false) {
  await page.clock.setFixedTime(new Date('2026-09-24T07:00:00.000Z')) // 2026-09-24(Thu)
  await stubOwnerCloudBootstrap(page, { holdings: rows })
  await page.route('**/api/close-price*', (route) => route.fulfill({ status: 503, body: '{}' }))
  await page.addInitScript(
    ([holdings, multiple]) => {
      localStorage.clear()
      sessionStorage.clear()
      const seed = {
        'pf-onboarding-completed-v1': '2026-09-24T00:00:00.000Z',
        'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-09-24' }],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': holdings,
      }
      if (multiple) {
        seed['pf-portfolios-v1'].push({
          id: 'demoinsider',
          name: '示範乙',
          isOwner: false,
          createdAt: '2026-09-24',
        })
        seed['pf-demoinsider-holdings-v2'] = [
          { code: '2308', name: '示範乙測試', qty: 20, cost: 50, type: '股票' },
        ]
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    },
    [rows, multi]
  )
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('2330 · 測試台積電').first()).toBeVisible({ timeout: 15000 })
}
async function pick(page, file) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('backup-import').click()
  await (await chooser).setFiles(file)
}
async function noOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  for (const id of ids) {
    const box = await page.getByTestId(id).boundingBox()
    expect(box.width, id).toBeGreaterThanOrEqual(44)
    expect(box.height, id).toBeGreaterThanOrEqual(44)
    expect(box.x, id).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, id).toBeLessThanOrEqual(await page.evaluate(() => innerWidth))
  }
}
for (const [label, width, height, mobile, touch] of [
  ['desktop', 1280, 900, false, false],
  ['narrow-desktop', 769, 900, false, false],
  ['phone', 375, 812, true, true],
  ['landscape', 844, 390, true, true],
])
  test.describe(label, () => {
    test.use({ viewport: { width, height }, hasTouch: touch })
    test('visible actions, real backup roundtrip and import failures', async ({
      page,
      context,
    }, info) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await setup(page)
      const toggle = page.getByTestId(
        mobile ? 'header-mobile-overflow-toggle' : 'header-desktop-more-toggle'
      )
      await toggle.click()
      await noOverflow(page)
      await page.screenshot(
        guardScreenshotOptions({ path: info.outputPath(`${label}-actions.png`), fullPage: false })
      )
      await page.getByTestId('weekly-export-copy').click()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
        '估值快照尚未就緒'
      )
      const download = page.waitForEvent('download')
      await page.getByTestId('backup-export').click()
      const artifact = await download
      const file = info.outputPath('backup.json')
      await artifact.saveAs(file)
      const payload = JSON.parse(readFileSync(file, 'utf8'))
      expect(payload).toHaveProperty('storage')
      expect(payload.storage['pf-me-holdings-v2']).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: '2330', qty: 10 })])
      )
      // Cancel a genuine native selection session without changing data or messages.
      // Let the preceding export toast expire before measuring cancellation itself.
      await expect(page.getByTestId('header-saved-status')).toHaveText('', { timeout: 10000 })
      const before = await page.evaluate(() => localStorage.getItem('pf-me-holdings-v2'))
      const statusBefore = await page.locator('[data-testid="header-saved-status"]').textContent()
      await pick(page, [])
      await expect(page.getByTestId('backup-import')).toBeFocused()
      expect(await page.evaluate(() => localStorage.getItem('pf-me-holdings-v2'))).toBe(before)
      expect(await page.locator('[data-testid="header-saved-status"]').textContent()).toBe(
        statusBefore
      )
      await pick(page, {
        name: 'invalid.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{broken'),
      })
      await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
      await page.getByRole('button', { name: '下一步', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('匯入失敗')
      await expect(page.getByTestId('backup-import')).toBeFocused()
      if (!mobile) {
        await toggle.click()
        await expect(page.getByTestId('header-desktop-action-result')).toContainText('匯入失敗')
        await toggle.click()
      }
      await pick(page, file)
      await page.getByRole('button', { name: '下一步', exact: true }).click()
      await expect(page.getByRole('dialog', { name: '再次確認匯入內容' })).toBeVisible()
      await page.getByRole('button', { name: '確認匯入', exact: true }).click()
      await expect(page.getByTestId('header-saved-status')).toContainText('已匯入')
      expect(
        JSON.parse(await page.evaluate(() => localStorage.getItem('pf-me-holdings-v2')))
      ).toEqual(payload.storage['pf-me-holdings-v2'])
    })
  })

test('desktop keyboard, selection fallback, modal handoff and responsive input identity', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 900 })
  await setup(page)
  const toggle = page.getByTestId('header-desktop-more-toggle')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toBeFocused()
  for (const id of ids) {
    await page.keyboard.press('Tab')
    await expect(page.getByTestId(id)).toBeFocused()
  }
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByTestId('backup-export')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
  await page.keyboard.press('Space')
  // Real execCommand path, independently read using the saved native read method.
  await page.evaluate(() => {
    window.__readClipboard = navigator.clipboard.readText.bind(navigator.clipboard)
    window.__writeClipboard = navigator.clipboard.writeText.bind(navigator.clipboard)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
  })
  await page.getByTestId('weekly-export-copy').click()
  const copied = await page.evaluate(() => window.__readClipboard())
  expect(copied).toContain('估值快照尚未就緒')
  writeFileSync(info.outputPath('fallback-clipboard.md'), copied)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('weekly-export-copy')).toBeFocused()
  expect(await page.locator('body > textarea').count()).toBe(0)
  await expect(page.getByTestId('header-saved-status')).toContainText('已複製')
  // A synchronous API failure must take the same real selection-copy branch.
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText() {
          throw new Error('controlled sync capability failure')
        },
      },
    })
  )
  await page.getByTestId('weekly-export-copy').click()
  expect(await page.evaluate(() => window.__readClipboard())).toBe(copied)
  await expect(page.getByTestId('weekly-export-copy')).toBeFocused()
  // A failed selection copy has a visible failure, with no leftover textarea.
  await page.evaluate(() => {
    window.__execCopy = document.execCommand
    document.execCommand = () => false
  })
  await page.getByTestId('weekly-export-copy').click()
  await expect(page.getByTestId('header-saved-status')).toContainText('複製失敗')
  expect(await page.locator('body > textarea').count()).toBe(0)
  await page.evaluate(() => {
    document.execCommand = window.__execCopy
    navigator.clipboard.writeText = (value) =>
      new Promise((resolve) => {
        window.__finishCopy = async () => {
          await window.__writeClipboard(value)
          resolve()
        }
      })
  })
  await page.getByTestId('weekly-export-copy').click()
  await toggle.click()
  await page.evaluate(() => window.__finishCopy())
  await expect(page.getByTestId('header-desktop-action-result')).toContainText('已複製')
  expect(await page.evaluate(() => window.__readClipboard())).toBe(copied)
  await toggle.click()
  // Picker session remains bound to one input even if the mode changes before change.
  const input = await page.locator('#header-backup-file-input').elementHandle()
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('backup-import').click()
  await page.setViewportSize({ width: 375, height: 812 })
  expect(
    await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
  ).toBe(true)
  await (await chooser).setFiles([])
  await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await pick(page, {
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  })
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('backup-import')).toBeFocused()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog', { name: /全局搜尋/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)
})

test.describe('coarse orientation import owners', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })
  for (const stage of [1, 2])
    test(`confirmation ${stage} retains ownership across mode change`, async ({ page }, info) => {
      await setup(page)
      await page.getByTestId('header-desktop-more-toggle').click()
      const down = page.waitForEvent('download')
      await page.getByTestId('backup-export').click()
      const file = info.outputPath('orientation-backup.json')
      await (await down).saveAs(file)
      const input = await page.locator('#header-backup-file-input').elementHandle()
      await pick(page, file)
      if (stage === 2) await page.getByRole('button', { name: '下一步', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await page.setViewportSize({ width: 768, height: 1024 })
      await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeAttached()
      expect(
        await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
      ).toBe(true)
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(page.locator('.app-shell.route-content')).toBeFocused()
      await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
      await page.setViewportSize({ width: 1024, height: 768 })
      await expect(page.getByTestId('header-desktop-more-toggle')).toHaveAttribute(
        'aria-expanded',
        'false'
      )
      expect(
        await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
      ).toBe(true)
    })
})

test('natural overview switch exports the current portfolio and keeps whole-browser backup scope', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1280, height: 900 })
  await setup(page, true)
  const toggle = page.getByTestId('header-desktop-more-toggle')
  await toggle.click()
  await page.getByTestId('weekly-export-copy').click()
  const first = await page.evaluate(() => navigator.clipboard.readText())
  expect(first).toContain('測試台積電(2330)')
  expect(first).not.toContain('示範乙測試(2308)')
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('後台總覽')
  await page.getByRole('option', { name: '後台總覽 切換到後台總覽 頁面', exact: true }).click()
  await expect(page.getByRole('button', { name: '打開這組', exact: true })).toHaveCount(2)
  await toggle.click()
  for (const id of ids) await expect(page.getByTestId(id)).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByTestId('backup-export').click()
  const file = info.outputPath('all-portfolios.json')
  await (await download).saveAs(file)
  const storage = JSON.parse(readFileSync(file, 'utf8')).storage
  expect(storage['pf-me-holdings-v2'][0].code).toBe('2330')
  expect(storage['pf-demoinsider-holdings-v2'][0].code).toBe('2308')
  await toggle.click()
  await page.getByRole('button', { name: '打開這組', exact: true }).nth(1).click()
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('pf-active-portfolio-v1'))))
    .toBe('demoinsider')
  await expect(page.getByTestId('header-root')).not.toContainText('正在讀取組合資料')
  await toggle.click()
  await page.getByTestId('weekly-export-copy').click()
  const second = await page.evaluate(() => navigator.clipboard.readText())
  expect(second).toContain('示範乙測試(2308)')
  expect(second).not.toContain('測試台積電(2330)')
  const md = page.waitForEvent('download')
  await page.getByTestId('weekly-export-md').click()
  const mdFile = info.outputPath('current-portfolio.md')
  await (await md).saveAs(mdFile)
  const markdown = readFileSync(mdFile, 'utf8')
  expect(markdown).toContain('示範乙測試(2308) | 股數20 | 成本50 | 當期估值未取得 | 股票')
  expect(markdown).not.toContain('測試台積電(2330)')
})

test('desktop disclosure and result do not change header or content layout', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await setup(page)
  const header = page.getByTestId('header-root')
  const before = await header.boundingBox()
  const contentTop = await page
    .locator('.app-shell.route-content')
    .evaluate((node) => node.getBoundingClientRect().top + scrollY)
  const toggle = page.getByTestId('header-desktop-more-toggle')
  await toggle.click()
  expect((await header.boundingBox()).height).toBe(before.height)
  await expect(page.getByTestId('weekly-export-copy')).toBeVisible()
  await page.getByTestId('weekly-export-copy').click()
  await toggle.click()
  expect((await header.boundingBox()).height).toBe(before.height)
  await expect(page.getByTestId('header-desktop-action-result')).toBeVisible()
  expect(
    await page
      .locator('.app-shell.route-content')
      .evaluate((node) => node.getBoundingClientRect().top + scrollY)
  ).toBe(contentTop)
})

test('selection after a mode change does not invent a new confirmation launcher', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await setup(page)
  await page.getByTestId('header-desktop-more-toggle').click()
  const input = await page.locator('#header-backup-file-input').elementHandle()
  const chooser = page.waitForEvent('filechooser')
  await page.getByTestId('backup-import').click()
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeAttached()
  expect(
    await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
  ).toBe(true)
  await (
    await chooser
  ).setFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
  await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.app-shell.route-content')).toBeFocused()
  await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
})

for (const finish of ['cancel', 'confirm'])
  test(`second import confirmation ${finish} restores the live import control`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await setup(page)
    const toggle = page.getByTestId('header-desktop-more-toggle')
    await toggle.click()
    const download = page.waitForEvent('download')
    await page.getByTestId('backup-export').click()
    const file = info.outputPath('second-confirm.json')
    await (await download).saveAs(file)
    await pick(page, file)
    await page.getByRole('button', { name: '下一步', exact: true }).click()
    const second = page.getByRole('dialog', { name: '再次確認匯入內容' })
    await expect(second).toBeVisible()
    await second
      .getByRole('button', { name: finish === 'cancel' ? '取消' : '確認匯入', exact: true })
      .click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('backup-import')).toBeFocused()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

test.describe('mode handoff without picker or dialog', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })
  test('desktop control hands focus to mobile toggle and reverse uses route owner', async ({
    page,
  }) => {
    await setup(page)
    await page.getByTestId('header-desktop-more-toggle').click()
    await page.getByTestId('weekly-export-copy').focus()
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeFocused()
    await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
    await page.getByTestId('header-mobile-overflow-toggle').click()
    await page.getByTestId('backup-import').focus()
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect(page.locator('.app-shell.route-content')).toBeFocused()
    await expect(page.getByTestId('header-desktop-more-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
  })
  test('oversized selection after coarse rotation has a focus target without a confirmation owner', async ({
    page,
  }) => {
    await setup(page)
    await page.getByTestId('header-desktop-more-toggle').click()
    const input = await page.locator('#header-backup-file-input').elementHandle()
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('backup-import').click()
    await page.setViewportSize({ width: 768, height: 1024 })
    expect(
      await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
    ).toBe(true)
    await (
      await chooser
    ).setFiles({
      name: 'oversized.json',
      mimeType: 'application/json',
      buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 32),
    })
    await expect(page.getByTestId('header-saved-status')).toContainText('匯入失敗')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeFocused()
  })
})

for (const width of [1280, 375])
  test(`second confirmation inherits the import launcher before the pending restore frame at ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await setup(page)
    const toggle = page.getByTestId(
      width === 1280 ? 'header-desktop-more-toggle' : 'header-mobile-overflow-toggle'
    )
    await toggle.click()
    const down = page.waitForEvent('download')
    await page.getByTestId('backup-export').click()
    const file = info.outputPath('frame-race.json')
    await (await down).saveAs(file)
    await pick(page, file)
    await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
    await page.evaluate(() => {
      const request = window.requestAnimationFrame.bind(window),
        cancel = window.cancelAnimationFrame.bind(window)
      const frames = new Map()
      let next = 1000000
      window.requestAnimationFrame = (callback) => {
        const id = next++
        frames.set(id, callback)
        return id
      }
      window.cancelAnimationFrame = (id) => {
        if (!frames.delete(id)) cancel(id)
      }
      window.__releaseRestoreFrames = () => {
        window.requestAnimationFrame = request
        window.cancelAnimationFrame = cancel
        for (const callback of frames.values()) request(callback)
        frames.clear()
      }
    })
    await page.getByRole('button', { name: '下一步', exact: true }).click()
    const second = page.getByRole('dialog', { name: '再次確認匯入內容' })
    await expect(second).toBeVisible()
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__releaseRestoreFrames())
    await expect(page.getByTestId('backup-import')).toBeFocused()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

test.describe('coarse picker selection continuity', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })
  test('one stable input delivers one change per selection across rotation and same-file reselection', async ({
    page,
  }, info) => {
    await setup(page)
    await page.getByTestId('header-desktop-more-toggle').click()
    const down = page.waitForEvent('download')
    await page.getByTestId('backup-export').click()
    const file = info.outputPath('same-file.json')
    await (await down).saveAs(file)
    const input = await page.locator('#header-backup-file-input').elementHandle()
    await input.evaluate((node) => {
      window.__importChanges = 0
      node.addEventListener('change', () => {
        window.__importChanges += 1
      })
    })
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('backup-import').click()
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(page.getByTestId('header-mobile-overflow-toggle')).toBeAttached()
    expect(
      await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
    ).toBe(true)
    await (await chooser).setFiles(file)
    await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
    expect(await page.evaluate(() => window.__importChanges)).toBe(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('.app-shell.route-content')).toBeFocused()
    await page.getByTestId('header-mobile-overflow-toggle').click()
    await pick(page, file)
    await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
    expect(await page.evaluate(() => window.__importChanges)).toBe(2)
    expect(
      await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
    ).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('backup-import')).toBeFocused()
  })
})

test.describe('reverse coarse picker handoff', () => {
  test.use({ hasTouch: true, viewport: { width: 768, height: 1024 } })
  for (const outcome of ['cancel', 'select'])
    test(`mobile picker rotates to desktop before ${outcome}`, async ({ page }, info) => {
      await setup(page)
      await page.getByTestId('header-mobile-overflow-toggle').click()
      const down = page.waitForEvent('download')
      await page.getByTestId('backup-export').click()
      const file = info.outputPath('reverse.json')
      await (await down).saveAs(file)
      const input = await page.locator('#header-backup-file-input').elementHandle()
      const chooser = page.waitForEvent('filechooser')
      await page.getByTestId('backup-import').click()
      await page.setViewportSize({ width: 1024, height: 768 })
      const toggle = page.getByTestId('header-desktop-more-toggle')
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      expect(
        await input.evaluate((node) => node === document.getElementById('header-backup-file-input'))
      ).toBe(true)
      const before = await page.getByTestId('header-saved-status').textContent()
      await (await chooser).setFiles(outcome === 'cancel' ? [] : file)
      if (outcome === 'cancel') {
        await expect(toggle).toBeFocused()
        expect(await page.getByTestId('header-saved-status').textContent()).toBe(before)
      } else {
        await expect(page.getByRole('dialog', { name: '匯入本機備份' })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.locator('.app-shell.route-content')).toBeFocused()
      }
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    })
})
