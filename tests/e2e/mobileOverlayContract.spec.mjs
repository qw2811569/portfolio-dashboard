import { expect, test } from '@playwright/test'
import { PORTFOLIO_BASE_URL } from './support/qaHelpers.mjs'

const PORTFOLIO_ID = 'me'
const DISCLAIMER_STORAGE_KEY = 'trade-disclaimer-v1-ack-at'

const BASE_SEED = {
  'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
  'pf-active-portfolio-v1': PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-onboarding-completed-v1': '2026-04-26T00:00:00.000Z',
  'pf-schema-version': 3,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [
    { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
  ],
  [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [
    {
      code: '2330',
      name: '台積電',
      price: 950,
      target: 1000,
      status: '觀察中',
      catalyst: '法說追蹤',
      note: '等營收確認',
      scKey: 'info',
      createdAt: '2026-04-24T00:00:00.000Z',
    },
  ],
  [`pf-${PORTFOLIO_ID}-news-events-v1`]: [],
  [`pf-${PORTFOLIO_ID}-daily-report-v1`]: null,
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [],
  [`pf-${PORTFOLIO_ID}-research-history-v1`]: [],
}

function routeUrl(path) {
  return `${PORTFOLIO_BASE_URL.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

async function seedStorage(page, extra = {}) {
  await page.addInitScript(
    ({ seed, extraSeed }) => {
      window.localStorage.clear()
      window.sessionStorage.clear()
      for (const [key, value] of Object.entries({ ...seed, ...extraSeed })) {
        window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
      }
    },
    { seed: BASE_SEED, extraSeed: extra }
  )
}

async function expectBottomNavVisibility(page, visibility) {
  const bottomTabs = page.getByTestId('mobile-bottom-tab-bar')
  await expect(bottomTabs).toHaveCSS('visibility', visibility)
  return bottomTabs
}

test('trade disclaimer portal owns CTA hit-test and blocks mobile nav', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedStorage(page)
  await page.goto(routeUrl('/portfolio/me/trade'), { waitUntil: 'domcontentloaded' })

  const modal = page.getByTestId('trade-disclaimer-modal')
  const cta = page.getByTestId('trade-disclaimer-enter-btn')
  await expect(modal).toBeVisible()
  await expectBottomNavVisibility(page, 'hidden')

  const hitTestId = await cta.evaluate((button) => {
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return hit?.closest('[data-testid]')?.getAttribute('data-testid') || ''
  })
  expect(hitTestId).toBe('trade-disclaimer-enter-btn')

  await page.getByTestId('trade-disclaimer-checkbox').check()
  await cta.click()
  await expect(modal).toBeHidden()
  await expectBottomNavVisibility(page, 'visible')
})

// Phase 8a (Phase 5-10 charter consensus) — holding drawer overlay contract.
// Per `feedback_unit_tests_miss_pointer_events`: JSDOM/RTL tests cannot prove
// the drawer's pointer-events / portal / close behavior at a real mobile
// viewport. This test pins the exact production failure modes the memory
// documents:
//   1. Drawer must portal to document.body (not nested in #root) so
//      `body.drawer-open #root { pointer-events: none }` doesn't block clicks
//   2. `body.drawer-open` class is set (CSS pointer-guard activates)
//   3. `elementFromPoint` on drawer title returns drawer-owned element
//   4. Drawer close button click succeeds (positive pointer-events control)
//   5. Escape closes drawer + restores body state (keyboard close)
//
// Focus restoration to the URL-trigger is NOT tested here — URL-open has no
// trigger DOM. The DESKTOP row→CTA focus-return path is covered by
// `holdingDetailPane.spec.mjs:194-202`; the MOBILE row→CTA focus-return is
// NOT yet covered there (closes via top button without asserting focus).
// Phase 8b will close the CTA-intercept bug (sticky mobile header swallows
// the CTA tap after row expansion) and Phase 8c can then add the mobile
// focus-restoration assertion that the production component currently
// lacks.
//
// @e2e-live · depends on live VM at PORTFOLIO_BASE_URL (jcv-dev).
// The drawer requires a fully-hydrated `holding-dossiers-v1` entry to
// render. The deterministic approach (full seed mirroring
// `holdingDetailPane.spec.mjs`) is out of Phase 8a scope; this test
// uses the cloud-hydrated `702157` dossier which is consistently
// available on jcv-dev. The VM-reachability probe below skips when the
// host is unreachable, but does NOT detect dossier-data drift — if the
// VM is up but `702157` dossier disappears, this test hard-fails on the
// `expect(canonicalCode).toContainText('702157')` assertion. That is
// acceptable for an `@e2e-live` contract (the data drift IS the bug
// signal); Phase 8c may add a dossier-presence pre-check if needed.
test('holding detail drawer overlay contract at mobile 390x844 (@e2e-live)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedStorage(page, { [DISCLAIMER_STORAGE_KEY]: '2026-04-24T00:00:00.000Z' })
  // VM reachability probe — skip if jcv-dev is unreachable (CI flakiness guard
  // per Codex/Qwen R1 #5)
  let vmReachable = true
  try {
    const probe = await page.request.get(PORTFOLIO_BASE_URL, { timeout: 5000 })
    if (!probe.ok()) vmReachable = false
  } catch {
    vmReachable = false
  }
  test.skip(!vmReachable, 'VM unreachable; skipping live overlay contract test')

  // Open the drawer via `?stock=702157` URL param. `702157` is selected
  // because the live VM consistently has its full dossier; this test
  // bypasses the row → CTA tap sequence (Phase 8a separately found the
  // sticky mobile header intercepts the CTA click — recorded as 8b).
  await page.goto(routeUrl('/portfolio/me/holdings?stock=702157'), {
    waitUntil: 'domcontentloaded',
  })

  // Drawer must mount + be visible
  const drawer = page.getByTestId('holding-detail-pane-mobile')
  await expect(drawer).toBeVisible({ timeout: 20000 })

  // Verify drawer opened for the RIGHT stock (per Codex/Qwen R1 P1 — proves
  // the URL param actually resolved, not "any drawer happened to be open").
  // R3 (Codex R2 P2): also pin the canonical code so another 華星光-named
  // instrument cannot satisfy the title check.
  const title = page.getByTestId('holding-drawer-canonical-title')
  await expect(title).toBeVisible()
  await expect(title).toContainText('華星光')
  const canonicalCode = page.getByTestId('holding-drawer-canonical-code')
  await expect(canonicalCode).toContainText('702157')

  // Verification 1: overlay backdrop is direct child of document.body
  // (closes the `body.drawer-open #root { pointer-events: none }` swallowing)
  const overlay = page.getByTestId('holding-detail-pane-overlay')
  await expect(overlay).toBeVisible()
  const overlayIsPortaledToBody = await overlay.evaluate(
    (el) => el.parentElement === document.body
  )
  expect(overlayIsPortaledToBody).toBe(true)

  // Verification 2: body.drawer-open class set (CSS pointer-guard active)
  const bodyHasDrawerOpen = await page.evaluate(() =>
    document.body.classList.contains('drawer-open')
  )
  expect(bodyHasDrawerOpen).toBe(true)

  // Verification 3: elementFromPoint on drawer title returns drawer content
  // (unconditional per Codex/Qwen R1 P2 — F1 silent-pass gap closed)
  const titleHitTestId = await title.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return hit?.closest('[data-testid]')?.getAttribute('data-testid') || ''
  })
  expect(titleHitTestId).toBe('holding-drawer-canonical-title')

  // Verification 4: positive pointer-events control — drawer close button
  // click actually fires. This is the real bug class proof — buttons inside
  // a non-portaled drawer would inherit `pointer-events: none` from #root.
  // Per Codex/Qwen R1 P1 #2: closes the "no positive click control" gap.
  const closeBtn = page.getByTestId('holding-detail-pane-close-top')
  await expect(closeBtn).toBeVisible()
  await closeBtn.click()
  await expect(drawer).toBeHidden({ timeout: 5000 })
  const bodyAfterClose = await page.evaluate(() =>
    document.body.classList.contains('drawer-open')
  )
  expect(bodyAfterClose).toBe(false)

  // Verification 5: Escape close path (re-open via URL, then Escape)
  await page.goto(routeUrl('/portfolio/me/holdings?stock=702157'), {
    waitUntil: 'domcontentloaded',
  })
  await expect(drawer).toBeVisible({ timeout: 20000 })
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden({ timeout: 5000 })
  const bodyAfterEscape = await page.evaluate(() =>
    document.body.classList.contains('drawer-open')
  )
  expect(bodyAfterEscape).toBe(false)
})

// Phase 8b CTA-intercept regression contract:
// Pre-fix — when `scrollIntoView` (or keyboard nav) placed
// `holding-expanded-detail-<code>` flush at viewport top OR bottom, mobile
// fixed chrome intercepted the pointer event:
//   - Top:    mobile top header (Header.jsx:1722-1731, position:fixed,
//             zIndex:10) — measured ~64px box; the `header-scroll-zone`
//             flow spacer below it reserves 68px separately
//   - Bottom: mobile-bottom-tab-bar (Header.jsx:1456-1482, position:fixed,
//             zIndex:50, with safe-area inset applied as nav-internal padding)
// Fix — inline `scrollMarginTop`/`scrollMarginBottom` referencing CSS
// custom properties (--cta-scroll-safe-margin-top / -bottom) so scrollIntoView
// targets land between the top header and bottom nav.
//
// Two-tier coverage:
//   (A) deterministic local — stubs all `/api/**` calls + seeds 2 holdings.
//       Picks the LAST seeded row (deterministic non-auto-expanded). Fails
//       (does not skip) if the row → CTA path is intercepted, regardless of
//       VM state. This is the strict pre-merge regression gate.
//   (B) `@e2e-live` canary — exercises the same path against live VM data.
//       Acceptable to skip when the VM is unreachable or data is sparse.
//       Post-deploy canary, not a gate.
//
// Scope — both tests cover the top + bottom fixed-chrome interceptors.
// Sibling-row pointer interception is a separate concern (different
// mechanism, different fix) and is intentionally NOT covered here.

const HOLDINGS_REGRESSION_SEED = {
  ...BASE_SEED,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [
    { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
    { code: '2454', name: '聯發科', qty: 4, cost: 1180, price: 1250, type: '股票' },
  ],
}

async function stubHoldingsApis(page) {
  // Stub all /api/** calls with empty-but-valid responses so cloud
  // hydration cannot inject extra holdings or steal the deterministic
  // ordering. Anything not matched gets an empty JSON object — that's
  // enough for the dashboard shell to mount and render rows from
  // seeded localStorage.
  await page.route('**/api/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    })
  })
}

test('row → CTA tap reaches `holding-expanded-detail` with deterministic 2-row seed (local pre-merge gate)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await stubHoldingsApis(page)
  await page.addInitScript((seed) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed)) {
      window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
    }
  }, { ...HOLDINGS_REGRESSION_SEED, [DISCLAIMER_STORAGE_KEY]: '2026-04-24T00:00:00.000Z' })

  await page.goto(routeUrl('/portfolio/me/holdings'), { waitUntil: 'domcontentloaded' })

  const rows = page.locator('[data-testid^="holding-row-"]')
  // Hard-assert the seed actually rendered two rows. If hydration fails or
  // cloud data leaks in, this fails LOUDLY rather than degrading to a skip.
  await expect(rows).toHaveCount(2, { timeout: 20000 })

  // resolveDefaultExpandedCode picks sortedHoldings[0] (2330). Click the
  // SECOND seeded row (2454) so the click always opens, never collapses,
  // and the CTA lands near the bottom-nav fixed chrome — exercising the
  // `scrollMarginBottom` offset path that R1 originally missed.
  const targetRow = page.getByTestId('holding-row-2454')
  await targetRow.scrollIntoViewIfNeeded()
  await targetRow.click()

  const detailCta = page.getByTestId('holding-expanded-detail-2454')
  await expect(detailCta).toBeVisible({ timeout: 10000 })

  // Phase 8b R3-R4 (Codex+Qwen finding): the surrounding HTML may be served
  // by a stale bundle (the VM deploys from `main`; this test can run on a
  // feature branch that has NOT yet merged). Without an explicit CSS
  // assertion, the click below could pass on OLD code that never had the
  // scroll-margin fix. Assert the resolved computed style matches the
  // expected token output so a stale-bundle scenario fails LOUDLY here,
  // not after merge+deploy.
  //   - top: --cta-scroll-safe-margin-top resolves to 96px.
  //   - bottom: --cta-scroll-safe-margin-bottom resolves to
  //     `calc(88px + env(safe-area-inset-bottom, 0px))`. Chromium
  //     headless without notch → 88px. iOS Safari project with notch →
  //     typically 122px (88 + 34). Regex accepts either.
  await expect(detailCta).toHaveCSS('scroll-margin-top', '96px')
  await expect(detailCta).toHaveCSS('scroll-margin-bottom', /^(88|1\d\d)px$/)

  await detailCta.click({ timeout: 10000 })

  const drawer = page.getByTestId('holding-detail-pane-mobile')
  await expect(drawer).toBeVisible({ timeout: 10000 })
})

test('row → CTA tap reaches `holding-expanded-detail` without fixed-chrome interception (@e2e-live canary)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedStorage(page, { [DISCLAIMER_STORAGE_KEY]: '2026-04-24T00:00:00.000Z' })
  let vmReachable = true
  try {
    const probe = await page.request.get(PORTFOLIO_BASE_URL, { timeout: 5000 })
    if (!probe.ok()) vmReachable = false
  } catch {
    vmReachable = false
  }
  test.skip(!vmReachable, 'VM unreachable; live canary skipped (gate is the local test above)')

  await page.goto(routeUrl('/portfolio/me/holdings'), { waitUntil: 'domcontentloaded' })

  const rows = page.locator('[data-testid^="holding-row-"]')
  await expect(rows.first()).toBeVisible({ timeout: 20000 })
  const rowCount = await rows.count()
  test.skip(rowCount < 2, 'live holdings data has <2 rows; canary skipped (gate is the local test above)')

  const targetRow = rows.nth(rowCount - 1)
  const targetTestid = await targetRow.getAttribute('data-testid')
  const targetCode = targetTestid?.replace(/^holding-row-/, '')
  expect(targetCode, 'target row must expose `holding-row-<code>` testid').toBeTruthy()
  await targetRow.scrollIntoViewIfNeeded()
  await targetRow.click()

  const detailCta = page.getByTestId(`holding-expanded-detail-${targetCode}`)
  await expect(detailCta).toBeVisible({ timeout: 10000 })
  await detailCta.click({ timeout: 10000 })

  const drawer = page.getByTestId('holding-detail-pane-mobile')
  await expect(drawer).toBeVisible({ timeout: 10000 })
})

test('stacked watchlist overlays keep mobile nav hidden until parent closes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedStorage(page, { [DISCLAIMER_STORAGE_KEY]: '2026-04-24T00:00:00.000Z' })
  await page.goto(routeUrl('/portfolio/me/watchlist'), { waitUntil: 'domcontentloaded' })

  await expect(page.getByTestId('watchlist-panel')).toBeVisible()
  await page.getByRole('button', { name: '編輯' }).first().click()

  const editor = page.getByTestId('watchlist-editor-overlay')
  await expect(editor).toBeVisible()
  await expectBottomNavVisibility(page, 'hidden')

  await editor.getByRole('button', { name: '刪除' }).click()
  const confirmDialog = page.getByRole('dialog', { name: '刪除觀察股' })
  await expect(confirmDialog).toBeVisible()
  await expectBottomNavVisibility(page, 'hidden')

  await confirmDialog.getByRole('button', { name: '取消' }).click()
  await expect(confirmDialog).toBeHidden()
  await expect(editor).toBeVisible()
  await expectBottomNavVisibility(page, 'hidden')

  await editor.getByRole('button', { name: '關閉' }).click()
  await expect(editor).toBeHidden()
  await expectBottomNavVisibility(page, 'visible')
})
