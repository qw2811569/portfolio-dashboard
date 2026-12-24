import { expect, test } from '@playwright/test'

const BASE_URL = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
const PORTFOLIO_ID = 'me'
const TAP_TARGET_SIZE_PX = 44
const TAP_TARGET_GAP_PX = 4
const VIEWPORTS = [320, 375]
const HOLDING_COUNTS = [1, 8, 10, 20]
const LAYOUT_CASES = [
  ...VIEWPORTS.flatMap((viewportWidth) =>
    HOLDING_COUNTS.map((holdingCount) => ({
      viewportWidth,
      holdingCount,
      expectHorizontalScroll: false,
    }))
  ),
  {
    viewportWidth: 1024,
    holdingCount: 50,
    expectHorizontalScroll: true,
  },
]

function routeUrl(path) {
  return `${BASE_URL.replace(/\/+$/u, '')}/${path.replace(/^\/+/u, '')}`
}

function buildHoldings(count) {
  return Array.from({ length: count }, (_, index) => {
    const price = 80 + index * 2
    return {
      // Owner repair treats <=3 entirely unfamiliar codes as a corrupt partial seed.
      // Keep one canonical owner code so the N=1 fixture remains authoritative.
      code: index === 0 ? '00637L' : String(1100 + index),
      name: `測試股${index + 1}`,
      qty: 100,
      cost: 100,
      price,
      value: price * 100,
      type: '股票',
    }
  })
}

function buildStorage(count) {
  const holdings = buildHoldings(count)
  return {
    'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-07-26' }],
    'pf-active-portfolio-v1': PORTFOLIO_ID,
    'pf-view-mode-v1': 'portfolio',
    'pf-onboarding-completed-v1': '2026-07-26T00:00:00.000Z',
    'pf-schema-version': 3,
    [`pf-${PORTFOLIO_ID}-holdings-v2`]: holdings,
    [`pf-${PORTFOLIO_ID}-holding-dossiers-v1`]: [],
    [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [],
    [`pf-${PORTFOLIO_ID}-news-events-v1`]: [],
    [`pf-${PORTFOLIO_ID}-daily-report-v1`]: null,
    [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [],
    [`pf-${PORTFOLIO_ID}-research-history-v1`]: [],
  }
}

async function seedSpectrumStorage(page, count) {
  await page.addInitScript(
    ({ storage, portfolioId }) => {
      window.localStorage.clear()
      window.sessionStorage.clear()
      for (const [key, value] of Object.entries(storage)) {
        window.localStorage.setItem(key, JSON.stringify(value))
      }
      window.localStorage.setItem(`pf-${portfolioId}-holdings-view-v1`, 'spectrum')
      window.localStorage.setItem(`pf-${portfolioId}-holdings-view-mobile-v2`, 'spectrum')
      window.localStorage.setItem(`pf-${portfolioId}-holdings-metric-v1`, 'cumulative')
    },
    { storage: buildStorage(count), portfolioId: PORTFOLIO_ID }
  )
}

async function isolateSpectrumFixture(page) {
  // A live local cloud snapshot can replace the exact N fixture during bootstrap.
  // Return an unavailable (versionless) snapshot so production arbitration keeps localStorage.
  await page.route('**/api/brain**', async (route) => {
    const url = new URL(route.request().url())
    const action = url.searchParams.get('action')
    const payload =
      route.request().method() === 'GET'
        ? action === 'history'
          ? { history: [] }
          : { brain: null }
        : { holdings: [], events: [], history: [], brain: null }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

for (const { viewportWidth, holdingCount, expectHorizontalScroll } of LAYOUT_CASES) {
  test(`spectrum N=${holdingCount} has disjoint tap-target boxes at ${viewportWidth}px${
    expectHorizontalScroll ? ' and intentionally scrolls on dense desktop' : ''
  }`, async ({ page }) => {
    await page.setViewportSize({ width: viewportWidth, height: 800 })
    await seedSpectrumStorage(page, holdingCount)
    await isolateSpectrumFixture(page)
    await page.goto(routeUrl(`/portfolio/${PORTFOLIO_ID}/holdings`), {
      waitUntil: 'domcontentloaded',
    })

    const spectrum = page.getByTestId('holdings-glance-spectrum')
    const items = spectrum.locator('.holdings-glance-spectrum-item')
    await expect(spectrum).toBeVisible({ timeout: 30000 })
    await expect(items).toHaveCount(holdingCount, { timeout: 30000 })
    await page.addStyleTag({
      content: '.holdings-glance-spectrum-item { transition: none !important; }',
    })
    await spectrum.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve))
        })
    )

    const geometry = await spectrum.evaluate((node) => {
      const track = node.querySelector('.holdings-glance-spectrum-track')
      const boxes = Array.from(node.querySelectorAll('.holdings-glance-spectrum-item'))
        .map((item) => {
          const rect = item.getBoundingClientRect()
          const style = getComputedStyle(item)
          return {
            code: item.getAttribute('data-code'),
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            computedWidth: Number.parseFloat(style.width),
            computedMinWidth: Number.parseFloat(style.minWidth),
          }
        })
        .sort((left, right) => left.left - right.left)

      return {
        clientWidth: node.clientWidth,
        scrollWidth: node.scrollWidth,
        overflowX: getComputedStyle(node).overflowX,
        trackWidth: track?.getBoundingClientRect().width ?? 0,
        boxes,
      }
    })

    expect(geometry.boxes).toHaveLength(holdingCount)
    for (const box of geometry.boxes) {
      expect(box.computedWidth, `${box.code} computed width`).toBeGreaterThanOrEqual(
        TAP_TARGET_SIZE_PX
      )
      expect(box.computedMinWidth, `${box.code} computed min-width`).toBeGreaterThanOrEqual(
        TAP_TARGET_SIZE_PX
      )
      expect(box.width, `${box.code} target width`).toBeGreaterThanOrEqual(
        TAP_TARGET_SIZE_PX - 0.01
      )
      expect(box.height, `${box.code} target height`).toBeGreaterThanOrEqual(
        TAP_TARGET_SIZE_PX - 0.01
      )
    }

    const gaps = []
    for (let index = 1; index < geometry.boxes.length; index += 1) {
      const previous = geometry.boxes[index - 1]
      const current = geometry.boxes[index]
      const gap = current.left - previous.right
      gaps.push(gap)
      expect(
        previous.right,
        `${previous.code}/${current.code} bounding boxes must not intersect`
      ).toBeLessThanOrEqual(current.left)
    }

    const requiredTrackWidth =
      TAP_TARGET_SIZE_PX + Math.max(0, holdingCount - 1) * (TAP_TARGET_SIZE_PX + TAP_TARGET_GAP_PX)
    expect(geometry.trackWidth).toBeGreaterThanOrEqual(requiredTrackWidth - 0.01)
    let scrollLeftAfterEnd = 0
    if (expectHorizontalScroll) {
      expect(requiredTrackWidth).toBeGreaterThan(geometry.clientWidth)
      expect(geometry.overflowX).toBe('auto')
      expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth)
      scrollLeftAfterEnd = await spectrum.evaluate((node) => {
        node.scrollLeft = node.scrollWidth
        return node.scrollLeft
      })
      expect(scrollLeftAfterEnd).toBeGreaterThan(0)
    } else if (requiredTrackWidth > geometry.clientWidth) {
      expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth)
    }

    console.log(
      JSON.stringify({
        viewportWidth,
        holdingCount,
        targetWidth: geometry.boxes[0]?.width ?? 0,
        minGap: gaps.length > 0 ? Math.min(...gaps) : null,
        clientWidth: geometry.clientWidth,
        scrollWidth: geometry.scrollWidth,
        overflowX: geometry.overflowX,
        scrollLeftAfterEnd,
        layoutBehavior: expectHorizontalScroll ? 'horizontal-scroll' : 'responsive',
      })
    )
  })
}
