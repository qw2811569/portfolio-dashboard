import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) {
  throw new Error('NAV 9 browser witness requires a local server')
}
test.use({ trace: 'off', video: 'off' })

async function frames(page, count = 25) {
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame)
  }, count)
}

async function boot(browser, size, coarse = false) {
  // Each case defines its own viewport/pointer matrix, independent of project device defaults.
  const context = await browser.newContext({
    viewport: size,
    hasTouch: coarse,
    isMobile: false,
    deviceScaleFactor: 1,
  })
  await context.addInitScript(() => {
    localStorage.setItem('pf-onboarding-completed-v1', '2026-10-09T00:00:00.000Z')
  })
  const page = await context.newPage()
  await page.goto(base, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('header-root')).toBeVisible()
  return { context, page }
}

// Layout oracle is independent of the renderer: inspect actual glyph ranges, ancestor clips,
// viewport bounds, opacity and hit-test. A screenshot alone does not establish clickability.
async function visibleHit(locator, minSize = 0) {
  await expect(locator).toBeVisible()
  const evidence = await locator.evaluate((node) => {
    const r = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    const glyphs = []
    while (walker.nextNode()) {
      const text = walker.currentNode
      if (!text.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(text)
      for (const rect of range.getClientRects()) {
        let unclipped = rect.width > 0 && rect.height > 0
        for (let parent = text.parentElement; parent; parent = parent.parentElement) {
          const ps = getComputedStyle(parent),
            pr = parent.getBoundingClientRect()
          if (ps.overflowX !== 'visible')
            unclipped &&= rect.left >= pr.left - 1 && rect.right <= pr.right + 1
          if (ps.overflowY !== 'visible')
            unclipped &&= rect.top >= pr.top - 1 && rect.bottom <= pr.bottom + 1
          unclipped &&=
            ps.visibility === 'visible' && ps.display !== 'none' && Number(ps.opacity) > 0
        }
        glyphs.push({ width: rect.width, height: rect.height, unclipped })
      }
    }
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      right: r.right,
      bottom: r.bottom,
      vw: innerWidth,
      vh: visualViewport?.height || innerHeight,
      visibility: style.visibility,
      opacity: Number(style.opacity),
      fontSize: parseFloat(style.fontSize),
      hit: node === hit || node.contains(hit),
      glyphs,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }
  })
  expect(evidence.width).toBeGreaterThanOrEqual(minSize || 1)
  expect(evidence.height).toBeGreaterThanOrEqual(minSize || 1)
  expect(evidence.x).toBeGreaterThanOrEqual(0)
  expect(evidence.y).toBeGreaterThanOrEqual(0)
  expect(evidence.right).toBeLessThanOrEqual(evidence.vw)
  expect(evidence.bottom).toBeLessThanOrEqual(evidence.vh)
  expect(evidence.visibility).toBe('visible')
  expect(evidence.opacity).toBeGreaterThan(0)
  expect(evidence.fontSize).toBeGreaterThan(0)
  expect(evidence.hit).toBe(true)
  expect(evidence.overflow).toBe(false)
  for (const glyph of evidence.glyphs) expect(glyph.unclipped).toBe(true)
  return evidence
}

async function openMobile(page) {
  const toggle = page.getByTestId('header-mobile-overflow-toggle')
  await visibleHit(toggle, 44)
  await expect(toggle).toHaveAttribute('aria-controls', 'header-mobile-actions-drawer')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const drawer = page.getByTestId('header-mobile-actions-drawer')
  const first = drawer.locator('button, a[href], input, select, [tabindex="0"]').first()
  await expect(first).toHaveAttribute('data-testid', 'header-mobile-search')
  const search = page.getByTestId('header-mobile-search')
  await expect(search).toHaveText('搜尋')
  await expect(search).toHaveAttribute('type', 'button')
  await expect(search).toHaveAttribute('aria-haspopup', 'dialog')
  await visibleHit(search, 44)
  await expect(page.locator('.cmd-k-fab')).toHaveCount(0)
  await search.click()
  await expect(drawer).toHaveCount(0)
  await frames(page)
  await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
  await expect(page.getByRole('dialog', { name: '全局搜尋' })).toBeVisible()
  await expect(page.locator('body')).toHaveClass(/(?:^|\s)drawer-open(?:\s|$)/)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden')
}

async function closedAt(page, target, scroll, bodyOverflow) {
  await expect(page.getByRole('dialog', { name: '全局搜尋' })).toHaveCount(0)
  await frames(page)
  // Read after the bounded close lifecycle; focus alone cannot prove body unlock.
  if (bodyOverflow !== undefined) {
    const bodyState = await page.evaluate(() => ({
      drawerOpen: document.body.classList.contains('drawer-open'),
      overflow: document.body.style.overflow,
      computedOverflow: getComputedStyle(document.body).overflow,
    }))
    expect(bodyState).toEqual({ drawerOpen: false, ...bodyOverflow })
  }
  await expect(target).toBeFocused()
  await frames(page, 5)
  await expect(target).toBeFocused()
  await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
  if (scroll !== undefined) expect(await page.evaluate(() => scrollY)).toBe(scroll)
}

for (const [width, height] of [
  [375, 812],
  [844, 390],
]) {
  test(`NAV 9 mobile ${width}×${height}: natural entry, glyph/hit-test, dismiss and focus`, async ({
    browser,
  }) => {
    const { context, page } = await boot(browser, { width, height }, true)
    try {
      // Canonical mobile suppresses shortcuts, including coarse landscape widths above 768px.
      for (const shortcut of ['Control+k', 'Meta+k']) {
        await page.keyboard.press(shortcut)
        await frames(page, 5)
        await expect(page.getByRole('dialog', { name: '全局搜尋' })).toHaveCount(0)
      }
      // Cancel paths must keep an actual nonzero background scroll position.
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollHeight > innerHeight), {
          timeout: 15000,
        })
        .toBe(true)
      await page.evaluate(() => scrollTo(0, 100))
      const scroll = await page.evaluate(() => scrollY)
      expect(scroll).toBeGreaterThan(0)
      const bodyOverflow = await page.evaluate(() => ({
        overflow: document.body.style.overflow,
        computedOverflow: getComputedStyle(document.body).overflow,
      }))
      expect(bodyOverflow.computedOverflow).not.toBe('hidden')
      expect(await page.evaluate(() => document.body.classList.contains('drawer-open'))).toBe(false)
      await openMobile(page)
      const input = page.getByRole('combobox', { name: '搜尋內容' })
      await input.fill('打開')
      const close = page.getByTestId('cmd-k-close')
      const panelBox = await page.getByRole('dialog').boundingBox()
      expect(panelBox.y).toBe(8)
      expect(panelBox.y + panelBox.height).toBe(height - 8)
      // Formula witness: shrink only visualViewport while layout viewport stays unchanged.
      // This distinguishes subtracting overlay padding from a surviving no-padding mutant;
      // it does not claim to reproduce a physical soft keyboard.
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, 'height', {
          configurable: true,
          get: () => innerHeight - 200,
        })
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await expect
        .poll(async () => {
          const box = await page.getByRole('dialog').boundingBox()
          return box.y + box.height
        })
        .toBe(height - 200 - 8)
      await visibleHit(close, 44)
      await page.evaluate(() => {
        delete visualViewport.height
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await expect
        .poll(async () => {
          const box = await page.getByRole('dialog').boundingBox()
          return box.y + box.height
        })
        .toBe(height - 8)
      await expect(close).toHaveText('×')
      await expect(close).toHaveAttribute('type', 'button')
      await expect(close).toHaveAccessibleName('關閉全局搜尋')
      const cr = await visibleHit(close, 44),
        ir = await visibleHit(input)
      expect(cr.bottom).toBeLessThanOrEqual(ir.y)
      await expect(page.getByRole('dialog')).not.toContainText(/Esc/)
      await input.click()
      await expect(page.getByRole('dialog')).toBeVisible()
      const list = page.getByRole('listbox')
      // Empty query exercises the actual scrollable result list, even on portrait.
      await input.fill('')
      expect(await page.getByRole('option').count()).toBeGreaterThan(5)
      await list.evaluate((node) => {
        node.scrollTop = node.scrollHeight
      })
      expect(await list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
      await input.fill('打開')
      await visibleHit(close, 44)
      if (process.env.NAV9_EVIDENCE_DIR) {
        mkdirSync(process.env.NAV9_EVIDENCE_DIR, { recursive: true })
        await page.screenshot(
          guardScreenshotOptions({
            path: resolve(process.env.NAV9_EVIDENCE_DIR, `cmdk-${width}x${height}.png`),
          })
        )
      }
      await close.click()
      const toggle = page.getByTestId('header-mobile-overflow-toggle')
      await closedAt(page, toggle, scroll, bodyOverflow)
      await visibleHit(toggle, 44)
      for (const path of ['Escape', 'backdrop', 'Enter', 'Space']) {
        await openMobile(page)
        if (path === 'backdrop') await page.mouse.click(2, 2)
        else if (path === 'Escape') await page.keyboard.press('Escape')
        else {
          await page.keyboard.press('Shift+Tab')
          await expect(close).toBeFocused()
          await page.keyboard.press('Tab')
          await expect(input).toBeFocused()
          await page.keyboard.press('Shift+Tab')
          await page.keyboard.press(path)
        }
        await closedAt(page, toggle, scroll, bodyOverflow)
      }
      // Emulated viewport reduction is a layout witness, not a physical soft keyboard claim.
      await openMobile(page)
      await page.setViewportSize({ width, height: 260 })
      await input.fill('打開')
      await visibleHit(close, 44)
      await close.click()
      await closedAt(page, toggle, scroll, bodyOverflow)
    } finally {
      await context.close()
    }
  })
}

for (const width of [769, 1280]) {
  test(`NAV 9 fine desktop ${width}: FAB, Cmd/Ctrl+K and result navigation`, async ({
    browser,
  }) => {
    const { context, page } = await boot(browser, { width, height: 900 })
    try {
      const fab = page.locator('.cmd-k-fab')
      await expect(page.getByTestId('header-mobile-search')).toHaveCount(0)
      await expect(page.getByTestId('header-mobile-overflow-toggle')).toHaveCount(0)
      await visibleHit(fab, 44)
      for (const method of ['fab', 'Control+k', 'Meta+k']) {
        for (const dismiss of ['Escape', 'backdrop']) {
          await test.step(`${method} → ${dismiss}`, async () => {
            if (method === 'fab') await fab.click()
            else await page.keyboard.press(method)
            const input = page.getByRole('combobox', { name: '搜尋內容' })
            const dialog = page.getByRole('dialog', { name: '全局搜尋' })
            await frames(page)
            await expect(input).toBeFocused()
            await expect(dialog).toContainText('Esc')
            await expect(page.getByTestId('cmd-k-close')).toHaveCount(0)
            await input.click()
            await frames(page, 5)
            await expect(dialog).toBeVisible()
            if (dismiss === 'backdrop') {
              // Prove the real pointer lands on this dialog's backdrop, outside its panel.
              expect(
                await dialog.evaluate((node) => {
                  const hit = document.elementFromPoint(2, 2)
                  return hit === node.parentElement && !node.contains(hit)
                })
              ).toBe(true)
              await page.mouse.click(2, 2)
            } else await page.keyboard.press('Escape')
            await closedAt(page, fab)
          })
        }
      }
      await fab.click()
      await page.getByRole('combobox').fill('事件追蹤')
      await page.getByRole('option').filter({ hasText: '事件追蹤' }).first().click()
      await closedAt(page, fab)
      await expect(page.getByTestId('tab-events')).toHaveAttribute('aria-current', 'page')
    } finally {
      await context.close()
    }
  })
}

test('NAV 9 cross mode: preserve query/open, restore latest target at 768 and coarse height 500/501', async ({
  browser,
}) => {
  for (const coarse of [false, true]) {
    const { context, page } = await boot(browser, { width: 375, height: 812 }, coarse)
    try {
      const input = page.getByRole('combobox')
      await openMobile(page)
      await input.fill('保留 query')
      await page.setViewportSize({ width: 769, height: 900 })
      await expect(input).toHaveValue('保留 query')
      await expect(page.getByTestId('cmd-k-close')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await closedAt(page, page.locator('.cmd-k-fab'))
      await page.locator('.cmd-k-fab').click()
      await input.fill('桌機到手機')
      await page.setViewportSize({ width: 375, height: 812 })
      await expect(input).toHaveValue('桌機到手機')
      await page.getByTestId('cmd-k-close').click()
      await closedAt(page, page.getByTestId('header-mobile-overflow-toggle'))
      if (coarse) {
        await page.setViewportSize({ width: 844, height: 500 })
        await openMobile(page)
        await input.fill('高度切換')
        await page.setViewportSize({ width: 844, height: 501 })
        await expect(input).toHaveValue('高度切換')
        await expect(page.getByTestId('cmd-k-close')).toHaveCount(0)
        await page.keyboard.press('Escape')
        await closedAt(page, page.locator('.cmd-k-fab'))
        await page.locator('.cmd-k-fab').click()
        await input.fill('501到500')
        await page.setViewportSize({ width: 844, height: 500 })
        await expect(input).toHaveValue('501到500')
        await page.getByTestId('cmd-k-close').click()
        await closedAt(page, page.getByTestId('header-mobile-overflow-toggle'))
      }
    } finally {
      await context.close()
    }
  }
})
