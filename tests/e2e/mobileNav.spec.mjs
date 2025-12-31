import { test, expect } from '@playwright/test'

const BASE_URL = String(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').trim()

test('mobile header stays single-row and bottom tab bar is visible', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'mobile nav regression is enforced on chromium')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })

  const header = page.locator('[data-testid="header-root"]')
  const bottomTabs = page.locator('[data-testid="mobile-bottom-tab-bar"]')

  await expect(header).toBeVisible({ timeout: 120000 })
  await expect(bottomTabs).toBeVisible()

  const headerHeight = await header.evaluate((node) =>
    Number(node.getBoundingClientRect().height.toFixed(2))
  )
  expect(headerHeight).toBeLessThanOrEqual(64)

  const tabBox = await bottomTabs.boundingBox()
  expect(tabBox).toBeTruthy()
  expect(tabBox.y + tabBox.height).toBeGreaterThan(820)

  // 底列是寫死的 6 欄格（5 個分頁 + ⋯），主列成員見 Header.jsx 的
  // `mobilePrimaryTabKeys`。owner D5 之後 `events` 有了自己的分頁但排在收合抽屜裡——
  // 這支原本斷言 `tab-events` 在底列，那是 D5 之前的形狀。
  for (const key of ['dashboard', 'holdings', 'daily', 'research', 'news']) {
    await expect(bottomTabs.locator(`[data-testid="tab-${key}"]`)).toBeVisible()
  }

  // 收合的那些**不在**底列。少了這條，主列多塞一個就會擠破 6 欄格而沒人發現。
  for (const key of ['watchlist', 'events', 'trade', 'log']) {
    await expect(bottomTabs.locator(`[data-testid="tab-${key}"]`)).toHaveCount(0)
  }

  // 但它們必須到得了：⋯ 打開之後每一個收合的分頁都要出現。「不在底列」與
  // 「進不去」在畫面上長得一樣，只驗前者等於把入口消失當成通過。
  const moreToggle = bottomTabs.locator('[data-testid="mobile-tabs-more-toggle"]')
  await expect(moreToggle).toBeVisible()
  await moreToggle.click()
  for (const key of ['watchlist', 'events', 'trade', 'log']) {
    await expect(page.locator(`[data-testid="tab-${key}"]`).first()).toBeVisible()
  }
})
