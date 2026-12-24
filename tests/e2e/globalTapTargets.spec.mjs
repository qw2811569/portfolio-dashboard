// @ts-check

import { appendFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, test } from '@playwright/test'
import {
  auditGlobalTapTargets,
  formatTapTargetAuditFailure,
} from './helpers/globalTapTargetAudit.mjs'
import {
  CANONICAL_LOG_ROWS,
  CANONICAL_NEWS_EVENTS,
  GLOBAL_TAP_TARGET_READY_STORAGE,
  GLOBAL_TAP_TARGET_DRAWER_REPORTS,
  GLOBAL_TAP_TARGET_RUNTIME_FIXTURES,
  GLOBAL_TAP_TARGET_STATE_ROOTS,
  GLOBAL_TAP_TARGET_WATCHLIST,
  describeCheckpointCoverageMismatch,
  openGlobalTapTargetApp,
  openGlobalTapTargetHarness,
} from './helpers/globalTapTargetFixtures.mjs'
import { TRADE_WIZARD_LATER_STEPS, advanceTradeWizardTo } from './support/tradeWizardSteps.mjs'

test.use({
  trace: 'on-first-retry',
  video: 'off',
})

const VIEWPORTS = [320, 375]
const VIEWPORT_HEIGHT = 844
const DISCLAIMER_STORAGE_KEY = 'trade-disclaimer-v1-ack-at'

const DRAWER_EVENTS = [
  {
    ...CANONICAL_NEWS_EVENTS[0],
    id: 'global-tap-drawer-news',
    ticker: '3443',
    date: '2026-04-28',
    title: '創意法說追蹤',
    source: '公開資訊觀測站',
    link: 'https://example.com/3443',
  },
  ...CANONICAL_NEWS_EVENTS,
]

// 收集器改成 **per-test**（以 testInfo 為 key），不是 module 層單一變數。
// 2026-08-05 拆平行時改的：Playwright 的 worker 是獨立 process，同一個 worker 內
// test 仍是序列的，所以 module 層變數在現況下其實安全。但那個安全性是「剛好」，
// 不是設計出來的——日後有人在同一檔內用 test.step 併發、或改成 fullyParallel，
// 兩個 test 的失敗會互相污染而且不會有人發現（錯誤訊息看起來只是「某個 fixture 壞了」）。
const auditFailuresByTest = new Map()

const failureBucket = () => {
  const info = test.info()
  return info ? auditFailuresByTest.get(info.testId) : null
}

// 每個 test 實際量過哪些 checkpoint（#886 F5）。handler 跑完要剛好等於 fixture 宣告的
// scenarioIds：以前條件式狀態沒出現就略過、或少呼叫一次 audit，都不會有任何東西變紅。
const auditedScenariosByTest = new Map()

const auditedScenarios = () => {
  const info = test.info()
  return info ? auditedScenariosByTest.get(info.testId) : null
}

// 宣告了 stateRoot 的 checkpoint，量之前先確認那個狀態真的出現：根看得到，而且根底下
// 至少量到一個控制項。只量 body 的話，狀態沒出現照樣綠——頁面其他地方還有控制項。
async function expectStateReached(page, scenarioId, stateRoot) {
  await expect(
    page.locator(stateRoot).first(),
    `${scenarioId}: state root ${stateRoot} is not visible; this checkpoint would measure a page that never entered its state`
  ).toBeVisible()
  const scoped = await auditGlobalTapTargets(page, { scenarioId, rootSelector: stateRoot })
  expect(
    scoped.auditedNodeCount,
    `${scenarioId}: no control measured under ${stateRoot}\n${formatTapTargetAuditFailure(scoped)}`
  ).toBeGreaterThan(0)
}

async function audit(page, scenarioId) {
  auditedScenarios()?.push(scenarioId)
  const stateRoot = GLOBAL_TAP_TARGET_STATE_ROOTS[scenarioId]
  if (stateRoot) await expectStateReached(page, scenarioId, stateRoot)
  const result = await auditGlobalTapTargets(page, { scenarioId, rootSelector: 'body' })
  if (result.fatalErrors.length > 0 || result.violations.length > 0) {
    const bucket = failureBucket()
    if (Array.isArray(bucket)) {
      bucket.push(formatTapTargetAuditFailure(result))
    } else {
      throw new Error(formatTapTargetAuditFailure(result))
    }
  }
  return result
}

async function setViewport(page, width) {
  await page.setViewportSize({ width, height: VIEWPORT_HEIGHT })
}

const fixtureHandlers = {
  async 'shell-chrome'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/dashboard',
      marker: '[data-testid="header-root"]',
      captureState: { tab: 'dashboard' },
    })
    await audit(page, 'shell.base')
    await audit(page, 'shell.mobile-tabs')

    await page.getByTestId('header-mobile-overflow-toggle').click()
    await page.getByTestId('header-mobile-actions-drawer').waitFor({ state: 'visible' })
    await audit(page, 'shell.mobile-actions')
  },

  async 'shell-cmdk'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/dashboard',
      marker: '[data-testid="header-root"]',
      captureState: { tab: 'dashboard' },
    })
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cmdk:open')))
    const input = page.getByLabel('搜尋內容')
    await input.waitFor({ state: 'visible' })
    await input.fill('zz-no-matching-control')
    await page.getByText('找不到符合結果').waitFor({ state: 'visible' })
    await audit(page, 'shell.cmdk.empty')

    await input.fill('看板')
    await page.getByText('切換到看板', { exact: true }).waitFor({ state: 'visible' })
    await audit(page, 'shell.cmdk.results')
  },

  async 'shell-onboarding'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me',
      marker: '[data-testid="header-root"]',
      captureState: { tab: 'dashboard' },
    })
    await page.getByTestId('header-mobile-overflow-toggle').click()
    await page.getByTestId('onboarding-help').click()
    await page.getByTestId('onboarding-tour').waitFor({ state: 'visible' })

    for (let step = 1; step <= 4; step += 1) {
      await audit(page, `shell.onboarding.step${step}`)
      if (step < 4) {
        await page.getByTestId('onboarding-next').click()
        await page.getByText(`${step + 1} / 4`, { exact: true }).waitFor({ state: 'visible' })
      }
    }
  },

  async 'shell-system-surfaces'(page) {
    const surfaces = [
      ['sync-conflict', 'shell.sync-conflict', '[data-testid="holdings-sync-conflict"]'],
      ['upstream-health', 'shell.upstream-health', '[data-testid="upstream-health-banner"]'],
      ['auth-expired', 'shell.auth-expired', '[role="alertdialog"]'],
      ['data-error', 'shell.data-error', '[data-error="fixture"]'],
      ['confirm-dialog', 'shell.confirm-dialog', '[role="dialog"]'],
      ['text-dialog', 'shell.text-dialog', '[role="dialog"]'],
    ]
    for (const [fixture, scenarioId, marker] of surfaces) {
      await openGlobalTapTargetHarness(page, fixture)
      await page.locator(marker).waitFor({ state: 'visible' })
      await audit(page, scenarioId)
    }
  },

  async 'route-matrix'(page) {
    const routes = [
      {
        scenarioId: 'route.dashboard',
        pathname: '/portfolio/me/dashboard',
        tab: 'dashboard',
        marker: '[data-testid="dashboard-poster-hero"]',
      },
      {
        scenarioId: 'route.overview',
        pathname: '/overview',
        tab: 'dashboard',
        // the headline can be absent (OVERVIEW LOCK contract 5); the summary grid is in the header of both
        // the data and the empty branch once loading ends
        marker:
          '[data-testid="overview-summary-metrics-grid"], [data-testid="overview-empty-state"]',
        jsonStorage: { 'pf-view-mode-v1': 'overview' },
      },
      {
        scenarioId: 'route.holdings',
        pathname: '/portfolio/me/holdings',
        tab: 'holdings',
        marker: '[data-testid="holdings-panel"]',
      },
      {
        scenarioId: 'route.news',
        pathname: '/portfolio/me/news',
        tab: 'news',
        marker: '[data-testid="news-panel"]',
      },
      {
        scenarioId: 'route.daily',
        pathname: '/portfolio/me/daily',
        tab: 'daily',
        marker: '[data-testid="daily-panel"]',
        dailyState: 'ready',
      },
      {
        scenarioId: 'route.trade',
        pathname: '/portfolio/me/trade',
        tab: 'trade',
        marker: '[data-testid="trade-panel"]',
      },
      {
        scenarioId: 'route.log',
        pathname: '/portfolio/me/log',
        tab: 'log',
        marker: '[data-testid="trade-log-panel"]',
      },
      {
        scenarioId: 'route.watchlist',
        pathname: '/portfolio/me/watchlist',
        tab: 'watchlist',
        marker: '[data-testid="watchlist-panel"]',
      },
      {
        scenarioId: 'route.events',
        pathname: '/portfolio/me/events',
        tab: 'events',
        marker: '[data-testid="events-panel"]',
      },
      {
        scenarioId: 'route.research',
        pathname: '/portfolio/me/research',
        tab: 'research',
        marker: '[data-testid="chips-panel"]',
      },
    ]

    for (const [index, route] of routes.entries()) {
      const routePage = index === 0 ? page : await page.context().newPage()
      await setViewport(routePage, page.viewportSize()?.width || 375)
      try {
        await openGlobalTapTargetApp(routePage, {
          pathname: route.pathname,
          marker: route.marker,
          captureState: {
            tab: route.tab,
            dailyState: route.dailyState || 'ready',
          },
          jsonStorage: route.jsonStorage,
          keepScreenshotParityState: route.keepScreenshotParityState,
        })
        await audit(routePage, route.scenarioId)
      } finally {
        if (routePage !== page) await routePage.close()
      }
    }
  },

  async 'holdings-views'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/holdings',
      marker: '[data-testid="holdings-panel"]',
      captureState: { tab: 'holdings' },
      rawStorage: {
        'pf-me-holdings-view-v1': 'list',
        'pf-me-holdings-view-mobile-v2': 'list',
      },
    })
    await page.getByTestId('holdings-glance-view-switcher-list').waitFor({ state: 'visible' })
    await audit(page, 'holdings.list')

    await page.getByTestId('holdings-glance-view-switcher-agate').click()
    await page.getByTestId('holdings-glance-agate').waitFor({ state: 'visible' })
    await audit(page, 'holdings.agate')

    await page.getByTestId('holdings-glance-view-switcher-spectrum').click()
    await page.getByTestId('holdings-glance-spectrum').waitFor({ state: 'visible' })
    await audit(page, 'holdings.spectrum')
  },

  async 'holdings-drawer'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/holdings?stock=3443',
      marker: '[data-testid="holding-drawer-canonical-title"]',
      captureState: { tab: 'holdings' },
      rawStorage: {
        'pf-me-holdings-view-v1': 'list',
        'pf-me-holdings-view-mobile-v2': 'list',
      },
      jsonStorage: { 'pf-me-news-events-v1': DRAWER_EVENTS },
      events: DRAWER_EVENTS,
      targetReports: GLOBAL_TAP_TARGET_DRAWER_REPORTS,
    })
    const targetSource = page.locator('[data-testid="holding-target-source"] a[href^="http"]')
    await expect(targetSource.first()).toBeVisible()
    await targetSource.first().scrollIntoViewIfNeeded()
    await audit(page, 'holdings.drawer.base')

    const relatedNews = page.getByTestId('holding-drawer-related-events')
    await relatedNews.waitFor({ state: 'visible' })
    await relatedNews.scrollIntoViewIfNeeded()
    await audit(page, 'holdings.drawer.news')

    await page.goto(
      new URL('/portfolio/me/holdings?stock=3443&filter=winners', page.url()).toString(),
      { waitUntil: 'domcontentloaded' }
    )
    await page.getByTestId('holding-drawer-hidden-filter-banner').waitFor({ state: 'visible' })
    await audit(page, 'holdings.drawer.hidden-filter')
  },

  async 'holdings-thesis'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/holdings?stock=3443',
      marker: '[data-testid="holding-drawer-edit-thesis-primary"]',
      captureState: { tab: 'holdings' },
      rawStorage: {
        'pf-me-holdings-view-v1': 'list',
        'pf-me-holdings-view-mobile-v2': 'list',
      },
    })
    await page.getByTestId('holding-drawer-edit-thesis-primary').click()
    await page.getByTestId('holding-thesis-quick-form-modal').waitFor({
      state: 'visible',
    })
    await audit(page, 'holdings.thesis-modal')
  },

  async 'news-empty'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/news',
      marker: '[data-testid="news-layout"]',
      captureState: { tab: 'news', newsView: 'stream' },
      jsonStorage: { 'pf-me-news-events-v1': [] },
      events: [],
    })
    await audit(page, 'news.empty')
  },

  async 'news-populated'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/news?newsView=stream',
      marker: '[data-testid="news-layout"]',
      captureState: { tab: 'news', newsView: 'stream' },
    })
    await page.getByTestId('news-canonical-title').waitFor({ state: 'visible' })
    await audit(page, 'news.populated')
  },

  async 'news-timeline'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/news?newsView=stream',
      marker: '[data-testid="news-layout"]',
      captureState: { tab: 'news', newsView: 'stream' },
    })

    // 說明泡泡只在行動版、CTA 橫幅收起之後才有（CanonicalNewsSurface：isMobile && ctaBannerDismissed），
    // 兩步都是必經。舊寫法是 isVisible 分支，任一步沒出現就略過，tooltip 這格照樣量整頁。
    const ctaBanner = page.getByTestId('info-cta-banner')
    await ctaBanner.waitFor({ state: 'visible' })
    await ctaBanner.getByRole('button').click()
    await ctaBanner.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '查看說明' }).first().click()
    await page.locator('.info-cta-tooltip').first().waitFor({ state: 'visible' })
    await audit(page, 'news.timeline.tooltip')

    await page.getByTestId('information-view-switch').getByText('時間軸', { exact: true }).click()
    await page.getByTestId('information-timeline').waitFor({ state: 'visible' })
    await audit(page, 'news.timeline.lanes')

    const windows = [
      ['九日視野', 'news.timeline.window.editorial-9d'],
      ['近一週', 'news.timeline.window.week'],
      ['近一個月', 'news.timeline.window.month'],
      ['近一季', 'news.timeline.window.quarter'],
      ['不限日期', 'news.timeline.window.all'],
    ]
    for (const [label, scenarioId] of windows) {
      await page.getByTestId('timeline-window-switch').getByText(label, { exact: true }).click()
      await audit(page, scenarioId)
    }

    const eventCard = page.getByTestId('information-timeline-mobile-event').first()
    await eventCard.waitFor({ state: 'visible' })
    await eventCard.click()
    await page.getByTestId('information-event-drawer').waitFor({ state: 'visible' })
    await audit(page, 'news.event-drawer')
  },

  async 'daily-waiting'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/daily?dailyDemoState=waiting',
      marker: '[data-testid="daily-waiting-state"]',
      captureState: { tab: 'daily', dailyState: 'waiting' },
    })
    await audit(page, 'daily.waiting')
  },

  async 'daily-partial'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/daily?dailyDemoState=partial',
      marker: '[data-testid="daily-partial-state"]',
      captureState: { tab: 'daily', dailyState: 'partial' },
    })
    await audit(page, 'daily.partial')
  },

  async 'daily-ready'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/daily?capture=canonical&dailyDemoToggle=1&dailyDemoState=ready',
      marker: '[data-testid="daily-ready-state"]',
      captureState: { tab: 'daily', dailyState: 'ready' },
      keepScreenshotParityState: true,
      jsonStorage: GLOBAL_TAP_TARGET_READY_STORAGE,
    })
    await audit(page, 'daily.ready')

    // 7 天歷史收在「查看儀式後設」的 <details> 裡（DailyReadyMetaDisclosure），預設關著。
    // 舊寫法用 isVisible 分支：關著的 details 內容不算 visible，320／375 都直接略過，
    // daily.archive 量到的其實是跟 daily.ready 同一個畫面（#886 F5）。
    await page.getByTestId('daily-ready-meta-disclosure').locator('summary').click()
    const archive = page.getByTestId('daily-archive-timeline')
    await archive.waitFor({ state: 'visible' })
    await archive.scrollIntoViewIfNeeded()
    await audit(page, 'daily.archive')

    const collapsed = page.getByTestId('stock-breakdown-collapsed')
    await collapsed.waitFor({ state: 'visible' })
    await collapsed.scrollIntoViewIfNeeded()
    await audit(page, 'daily.breakdown.collapsed')

    // 等展開後才有的清單；stock-breakdown-section 一直都在，等它等於沒等。
    await page.getByTestId('stock-breakdown-expand-button').click()
    await page.getByTestId('stock-breakdown-collapsed-list').waitFor({ state: 'visible' })
    await audit(page, 'daily.breakdown.expanded')
  },

  async 'trade-wizard'(page) {
    const disclaimerPage = await page.context().newPage()
    await setViewport(disclaimerPage, page.viewportSize()?.width || 375)
    try {
      await openGlobalTapTargetApp(disclaimerPage, {
        pathname: '/portfolio/me/trade',
        marker: '[data-testid="trade-disclaimer-modal"]',
        captureState: { tab: 'trade' },
        removeStorage: [DISCLAIMER_STORAGE_KEY],
      })
      await audit(disclaimerPage, 'trade.disclaimer')
    } finally {
      await disclaimerPage.close()
    }

    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/trade',
      marker: '[data-testid="trade-wizard-upload-zone"]',
      captureState: { tab: 'trade' },
    })
    await audit(page, 'trade.step1.file')
    await page.getByTestId('trade-wizard-text-input').focus()
    await audit(page, 'trade.step1.text')
    await page.getByTestId('manual-trade-entry').scrollIntoViewIfNeeded()
    await audit(page, 'trade.step1.manual')

    // No AI key: the notice, its two buttons and the kept picture only exist after a failed read.
    await page.route('**/api/parse', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'screenshot_reading_unavailable', error: '' }),
      })
    )
    await page.getByTestId('trade-wizard-file-input').setInputFiles({
      name: 'made-up.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      ),
    })
    await page.getByRole('button', { name: '解析截圖' }).click()
    await page.getByTestId('trade-screenshot-unavailable').waitFor({ state: 'visible' })
    await expect(page.getByRole('img', { name: '上傳的截圖 made-up.png' })).toBeVisible()
    await audit(page, 'trade.step1.screenshot-unavailable')

    const scenarioIds = { parse: 'trade.step2', preview: 'trade.step3', done: 'trade.step4' }
    for (const step of TRADE_WIZARD_LATER_STEPS) {
      await advanceTradeWizardTo(page, step)
      await audit(page, scenarioIds[step])
    }
  },

  async 'log-states'(page) {
    const emptyPage = await page.context().newPage()
    await setViewport(emptyPage, page.viewportSize()?.width || 375)
    try {
      await openGlobalTapTargetApp(emptyPage, {
        pathname: '/portfolio/me/log',
        marker: '[data-testid="trade-log-empty"]',
        captureState: { tab: 'log' },
        jsonStorage: { 'pf-me-log-v2': [] },
      })
      await audit(emptyPage, 'log.empty')
    } finally {
      await emptyPage.close()
    }

    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/log',
      marker: '[data-testid="trade-log-list"]',
      captureState: { tab: 'log', selectedLogId: CANONICAL_LOG_ROWS[0].id },
    })
    await audit(page, 'log.populated')

    await page.getByTestId('trade-log-search').fill('奇鋐')
    await audit(page, 'log.search')
    await page.getByTestId('trade-log-search').fill('')

    await page.getByTestId('trade-log-filter-buy').click()
    await audit(page, 'log.filter')

    await page.getByTestId('trade-log-entry-button').first().click()
    await page.getByTestId('trade-log-detail').waitFor({ state: 'visible' })
    await audit(page, 'log.selected-row')
  },

  async 'watchlist-empty'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/watchlist',
      marker: '[data-testid="watchlist-panel"]',
      captureState: { tab: 'watchlist' },
      jsonStorage: { 'pf-me-watchlist-v1': [] },
    })
    await audit(page, 'watchlist.empty')
  },

  async 'watchlist-populated'(page) {
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/watchlist',
      marker: '[data-testid="watchlist-row-toggle"]',
      captureState: { tab: 'watchlist' },
      jsonStorage: { 'pf-me-watchlist-v1': GLOBAL_TAP_TARGET_WATCHLIST },
    })
    await audit(page, 'watchlist.populated')

    await page.getByTestId('watchlist-row-toggle').first().click()
    await audit(page, 'watchlist.expanded')

    await page.getByRole('button', { name: '編輯', exact: true }).first().click()
    await page.getByTestId('watchlist-editor-card').waitFor({ state: 'visible' })
    await audit(page, 'watchlist.editor')
    await page.getByTestId('watchlist-editor-card').getByRole('button', { name: '關閉' }).click()

    await page.getByRole('button', { name: '刪除', exact: true }).first().click()
    await page.getByRole('dialog', { name: '刪除觀察股' }).waitFor({ state: 'visible' })
    await audit(page, 'watchlist.delete-confirm')
  },
}

// ⚠ 不要用 module 層的 Set 收集 workerIndex 再在 afterAll 斷言。
// Playwright 的 worker 是**獨立 process**，module 狀態互不相通，
// 每個 worker 只看得到自己那一個 index，size 永遠是 1——那條斷言在任何情況下都會紅。
// 2026-08-05 CI 實測正好證明：`Running 39 tests using 2 workers` / `37 passed (6.7m)`，
// 平行化成功了，卻被自己的 witness 判失敗兩次。
//
// 改成 append 到共用檔（跨 process 可見），跑完由 scripts/check-parallel-workers-used.mjs 驗。
const WORKER_LOG =
  process.env.TAP_TARGET_WORKER_LOG ?? path.join(os.tmpdir(), 'global-tap-target-workers.log')

test.describe('global tap-target gate', () => {
  // 2026-08-05：這 84 個 case 原本 1 worker 跑 13.1 分鐘，是 verify-local 裡
  // 單一最慢的 step（整個 job 33 分鐘的 40%）。Playwright 自己在 log 裡就印
  // `Consider running tests from slow files in parallel`。
  //
  // 安全性前提：worker 是獨立 process，失敗收集器已改成 per-test（見上），
  // 沒有跨 test 的共用可變狀態。
  test.describe.configure({ mode: 'parallel' })

  test.skip(({ browserName }) => browserName !== 'chromium', 'authoritative bbox gate is Chromium')

  for (const width of VIEWPORTS) {
    for (const fixture of GLOBAL_TAP_TARGET_RUNTIME_FIXTURES) {
      test(`${width}px · ${fixture.id}`, async ({ page }) => {
        test.setTimeout(300000)
        await setViewport(page, width)
        const handler = fixtureHandlers[fixture.id]
        expect(handler, `missing runtime fixture handler for ${fixture.id}`).toBeTruthy()
        const testId = test.info().testId
        auditFailuresByTest.set(testId, [])
        auditedScenariosByTest.set(testId, [])
        // 平行化的 barrier witness：把實際用到的 workerIndex 寫進**跨 process 可見**的檔。
        // 只設 mode:'parallel' 不保證真的分到多個 worker（--workers=1 照樣綠），
        // 那會是「以為加速了、其實沒有」的假象。
        appendFileSync(WORKER_LOG, `${test.info().workerIndex}\n`)
        try {
          await handler(page)
          const failures = auditFailuresByTest.get(testId) ?? []
          const coverage = describeCheckpointCoverageMismatch(
            fixture.id,
            fixture.scenarioIds,
            auditedScenariosByTest.get(testId) ?? []
          )
          if (coverage) failures.push(coverage)
          if (failures.length > 0) {
            throw new Error(failures.join('\n\n'))
          }
        } finally {
          auditFailuresByTest.delete(testId)
          auditedScenariosByTest.delete(testId)
        }
      })
    }
  }
})

test.describe('global tap-target detector mutation acceptance', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'detector acceptance is Chromium')

  test('44→43 mutations fail for page and overlay root families', async ({ page }) => {
    await page.setContent(`
      <div id="root">
        <button data-testid="page-probe" style="width:43px;height:44px;padding:0">page</button>
      </div>
    `)
    const pageResult = await auditGlobalTapTargets(page, { scenarioId: 'mutation.page' })
    expect(pageResult.violations.map((item) => item.testId)).toContain('page-probe')
    expect(pageResult.violations[0].attribution.surfaceRoot).toBe('page')

    await page.setContent(`
      <div id="root"></div>
      <div data-overlay-kind="blocking" data-testid="mutation-overlay">
        <button data-testid="overlay-probe" style="width:44px;height:43px;padding:0">overlay</button>
      </div>
    `)
    const overlayResult = await auditGlobalTapTargets(page, {
      scenarioId: 'mutation.overlay',
    })
    expect(overlayResult.violations.map((item) => item.testId)).toContain('overlay-probe')
    expect(overlayResult.violations[0].attribution.surfaceRoot).toBe('overlay')

    await page.setContent(`
      <div id="root">
        <div role="option" data-testid="option-probe"
          style="width:43px;height:44px;padding:0">option</div>
      </div>
    `)
    const optionResult = await auditGlobalTapTargets(page, {
      scenarioId: 'mutation.aria-option',
    })
    expect(optionResult.violations.map((item) => item.testId)).toContain('option-probe')
  })

  test('new unsized controls, root-null, and 0-node states are red', async ({ page }) => {
    await page.setContent('<div id="root"><button data-testid="new-unsized">new</button></div>')
    const unsized = await auditGlobalTapTargets(page, { scenarioId: 'mutation.unsized' })
    expect(unsized.violations.map((item) => item.testId)).toContain('new-unsized')

    const rootNull = await auditGlobalTapTargets(page, {
      scenarioId: 'mutation.root-null',
      rootSelector: '#missing-root',
    })
    expect(rootNull.fatalErrors).toEqual(['root-null: selector "#missing-root" did not resolve'])

    await page.setContent('<div id="root">no controls</div>')
    const zeroNode = await auditGlobalTapTargets(page, { scenarioId: 'mutation.zero-node' })
    expect(zeroNode.fatalErrors[0]).toContain('0-node')
  })

  test('uses real bbox for full-width inputs and only real label associations as proxies', async ({
    page,
  }) => {
    await page.setContent(`
      <style>*{box-sizing:border-box}body{margin:0}</style>
      <div id="root" style="width:320px">
        <input data-testid="full-width" style="width:100%;height:44px;min-width:auto">
        <label data-testid="file-label" for="associated-file"
          style="display:inline-flex;width:44px;height:44px;align-items:center">
          File
        </label>
        <input id="associated-file" data-testid="associated-file" type="file"
          style="position:absolute;width:1px;height:1px;padding:0">
      </div>
    `)
    const passing = await auditGlobalTapTargets(page, { scenarioId: 'mutation.proxy-pass' })
    expect(passing.violations).toHaveLength(0)
    expect(passing.proxyPassCount).toBe(1)
    expect(passing.passes.find((item) => item.testId === 'full-width')?.rect.width).toBe(320)

    await page.getByTestId('file-label').evaluate((node) => {
      node.style.height = '43px'
    })
    const shortLabel = await auditGlobalTapTargets(page, {
      scenarioId: 'mutation.proxy-43',
    })
    expect(shortLabel.violations.map((item) => item.testId)).toContain('associated-file')

    await page.setContent(`
      <div id="root">
        <div style="width:120px;height:80px">
          <input data-testid="orphan-file" type="file"
            style="position:absolute;width:1px;height:1px;padding:0">
        </div>
      </div>
    `)
    const orphan = await auditGlobalTapTargets(page, { scenarioId: 'mutation.orphan-file' })
    expect(orphan.violations.map((item) => item.testId)).toContain('orphan-file')
    expect(orphan.violations[0].labelProxies).toHaveLength(0)
  })
})
