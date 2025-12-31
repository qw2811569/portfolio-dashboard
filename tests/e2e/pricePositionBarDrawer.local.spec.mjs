// Phase 6.4 R2 (Codex R1 push-back) — local browser verification for the
// PricePositionBar wire-up into HoldingDetailPane drawer.
//
// Run with:  npm run dev   (in another terminal)
//            npx playwright test tests/e2e/pricePositionBarDrawer.local.spec.mjs --project=chromium
//
// Hits 127.0.0.1:3002 (local Vite dev server) so this catches stale-bundle /
// hot-reload / CSS-cascade-resolution issues that JSDOM unit tests miss.
// Uses the owner-fallback seed (702157 + 053848) so we don't fight with the
// localStorage hydration order. The wire-up contract is the same regardless
// of which holding code is in the drawer.

import { expect, test } from '@playwright/test'

const LOCAL_BASE = 'http://127.0.0.1:3002'

// Stub only production /api/ paths, not Vite's internal module fetches.
async function stubApiOnly(page) {
  await page.route(/\/api\/[a-z]/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  )
}

test.use({ viewport: { width: 1024, height: 800 } })

test('drawer renders PricePositionBar with real bounding box (Phase 6.4 R2)', async ({ page }) => {
  await stubApiOnly(page)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))

  await page.goto(`${LOCAL_BASE}/portfolio/me/holdings?stock=702157`, {
    waitUntil: 'domcontentloaded',
    timeout: 20000,
  })

  // Drawer mounts (desktop viewport above the mobile breakpoint)
  await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible({ timeout: 15000 })

  // Wire-up contract: bar exists per the data-testid we added in R1.
  const barWrap = page.getByTestId('holding-drawer-price-position-702157')
  await expect(barWrap).toBeVisible()

  // Internal component testid still accessible.
  const innerBar = barWrap.locator('[data-testid="price-position-bar"]')
  await expect(innerBar).toBeVisible()

  // Phase 6.4 R3 (Codex R2 push-back): the inner testid is reused by
  // PricePositionBar's "incomplete fallback" branch (renders 「價格資料不完整」
  // when cost or currentPrice is missing — same testid, same nonzero bbox,
  // same no-pageerror). Without these checks the e2e can false-pass while
  // the bar is in fallback state. Lock the real-render contract:
  //   - data-state ∈ {'up', 'down'} (NOT 'incomplete')
  //   - cost + current marker dots are mounted
  //   - the summary block is visible (only rendered in non-incomplete state)
  await expect(innerBar).toHaveAttribute('data-state', /^(up|down)$/)
  await expect(innerBar.locator('[data-marker="cost"]')).toBeVisible()
  await expect(innerBar.locator('[data-marker="current"]')).toBeVisible()
  await expect(innerBar.locator('[data-testid="price-position-summary"]')).toBeVisible()

  // Real rendered geometry — proves CSS cascade resolved and the bar isn't
  // a 0-height phantom. Width > 100px confirms full drawer width.
  const box = await innerBar.boundingBox()
  expect(box).not.toBeNull()
  expect(box?.height ?? 0).toBeGreaterThan(20)
  expect(box?.width ?? 0).toBeGreaterThan(100)

  // No browser-level errors on render.
  expect(errors).toEqual([])
})
