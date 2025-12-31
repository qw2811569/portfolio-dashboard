import { expect, test } from '@playwright/test'

const BASE_URL = String(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').trim()
const ONBOARDING_STORAGE_KEY = 'pf-onboarding-completed-v1'
const SEEDED_COMPLETED_AT = '2026-04-26T00:00:00.000Z'

async function seedCompletedOnboarding(page) {
  await page.addInitScript(
    ({ storageKey, completedAt }) => {
      window.localStorage.setItem(storageKey, completedAt)
    },
    { storageKey: ONBOARDING_STORAGE_KEY, completedAt: SEEDED_COMPLETED_AT }
  )
}

async function openOnboardingFromHeader(page) {
  await page.setViewportSize({ width: 375, height: 844 })
  await page.getByTestId('header-mobile-overflow-toggle').click()
  await page.getByTestId('onboarding-help').click()
  await expect(page.getByTestId('onboarding-tour')).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(page.getByTestId('onboarding-tour')).toBeVisible()
  await expect(page.getByTestId('header-mobile-actions-drawer')).toHaveCount(0)
}

test('manual replay opens onboarding and walks four steps', async ({ page }) => {
  await seedCompletedOnboarding(page)
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
  await openOnboardingFromHeader(page)

  await page.getByTestId('onboarding-next').click()
  await page.getByTestId('onboarding-next').click()
  await page.getByTestId('onboarding-next').click()
  await page.getByTestId('onboarding-next').click()

  await expect(page.getByTestId('onboarding-tour')).toBeHidden()
  await expect
    .poll(() =>
      page.evaluate((storageKey) => localStorage.getItem(storageKey), ONBOARDING_STORAGE_KEY)
    )
    .toMatch(/^\d{4}-\d{2}-\d{2}T/)
  await expect
    .poll(() =>
      page.evaluate((storageKey) => localStorage.getItem(storageKey), ONBOARDING_STORAGE_KEY)
    )
    .not.toBe(SEEDED_COMPLETED_AT)
})

test('mobile first-run onboarding locks background scroll and hides bottom chrome', async ({
  page,
}) => {
  await seedCompletedOnboarding(page)
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
  await openOnboardingFromHeader(page)
  await page.setViewportSize({ width: 375, height: 844 })

  const tour = page.getByTestId('onboarding-tour')
  await expect(tour).toBeVisible()
  await expect(page.getByTestId('mobile-bottom-tab-bar')).toHaveCSS('visibility', 'hidden')

  await expect
    .poll(() =>
      page.evaluate(() => ({
        drawerOpen: document.body.classList.contains('drawer-open'),
        overflow: document.body.style.overflow,
      }))
    )
    .toEqual({ drawerOpen: true, overflow: 'hidden' })

  await page.evaluate(() => {
    const filler = document.createElement('div')
    filler.dataset.testid = 'onboarding-scroll-filler'
    filler.style.height = '2200px'
    filler.style.pointerEvents = 'none'
    document.querySelector('.route-content')?.appendChild(filler)
    window.scrollTo(0, 0)
  })

  const beforeScrollY = await page.evaluate(() => window.scrollY)
  await tour.hover()
  await page.mouse.wheel(0, 700)
  await page.waitForTimeout(100)

  expect(await page.evaluate(() => window.scrollY)).toBe(beforeScrollY)
})

test('onboarding dialog caps its height + scrolls internally on a short viewport (deep-scan R5)', async ({
  page,
}) => {
  await seedCompletedOnboarding(page)
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
  await openOnboardingFromHeader(page)
  // Very short viewport (landscape phone / iOS Safari with the URL bar + keyboard up). Without
  // maxHeight the centered dialog (title + body + counter + 2 buttons) is taller than this and,
  // because the overlay suppresses page scroll, its title clips above the top unrecoverably.
  await page.setViewportSize({ width: 760, height: 160 })

  const dialog = page.getByRole('dialog', { name: /歡迎/ })
  await expect(dialog).toBeVisible()

  // Behavioral teeth: the dialog must be capped to the viewport (without the fix it overflows),
  // must actually be scrollable internally, and its title must stay reachable.
  const box = await dialog.boundingBox()
  expect(box.height).toBeLessThanOrEqual(160)
  const { overflowY, scrollable } = await dialog.evaluate((el) => ({
    overflowY: getComputedStyle(el).overflowY,
    scrollable: el.scrollHeight > el.clientHeight,
  }))
  expect(overflowY).toBe('auto')
  expect(scrollable).toBe(true)
  await dialog.evaluate((el) => {
    el.scrollTop = 0
  })
  await expect(page.locator('#onboarding-title')).toBeVisible()
})
