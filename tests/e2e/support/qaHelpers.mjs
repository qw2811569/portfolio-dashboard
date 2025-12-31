import { expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { captureEvidence, guardScreenshotOptions } from './evidenceOutput.mjs'
import { stubResearchHistory } from './researchFixture.mjs'

const ROOT_DIR = process.cwd()
const EVIDENCE_DIR = resolve(ROOT_DIR, '.playwright-artifacts/evidence')
const monitorByTestId = new Map()
const evidenceByTestId = new Map()

export const PORTFOLIO_BASE_URL = process.env.PORTFOLIO_BASE_URL || 'http://34.80.207.76'
export const AGENT_BRIDGE_BASE_URL =
  process.env.AGENT_BRIDGE_BASE_URL || 'https://35.236.155.62.sslip.io/agent-bridge'
export const DEFAULT_UPLOAD_FIXTURE_PATH = resolve(
  ROOT_DIR,
  'docs/portfolio-spec-report/assets/mockup-trade-preview.png'
)

const DEFAULT_IGNORED_RESPONSE_PATTERNS = [/\/api\/target-prices\?code=/]
const DEFAULT_IGNORED_PAGEERROR_PATTERNS = [/\/api\/finmind\?.*due to access control checks\./i]

function buildJsonFulfillOptions(payload, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  }
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function mergeEvidenceState(testId, partial) {
  const current = evidenceByTestId.get(testId) || {}
  const next = { ...current, ...partial }

  if (partial.screenshots) {
    next.screenshots = [...(current.screenshots || []), ...partial.screenshots]
  }

  evidenceByTestId.set(testId, next)
  return next
}

export function installQaMonitor(
  testInfo,
  page,
  {
    ignoredResponsePatterns = DEFAULT_IGNORED_RESPONSE_PATTERNS,
    ignoredPageErrorPatterns = DEFAULT_IGNORED_PAGEERROR_PATTERNS,
  } = {}
) {
  const state = {
    pageErrors: [],
    ignoredPageErrors: [],
    consoleErrors: [],
    responseErrors: [],
    ignoredResponseErrors: [],
  }

  monitorByTestId.set(testInfo.testId, state)

  page.on('pageerror', (error) => {
    if (ignoredPageErrorPatterns.some((pattern) => pattern.test(error.message))) {
      state.ignoredPageErrors.push(error.message)
      return
    }
    state.pageErrors.push(error.message)
  })

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/^Failed to load resource:/i.test(text)) return
    state.consoleErrors.push(text)
  })

  page.on('response', (response) => {
    if (response.status() < 400) return

    const entry = `${response.status()} ${response.request().resourceType()} ${response.url()}`
    if (ignoredResponsePatterns.some((pattern) => pattern.test(response.url()))) {
      state.ignoredResponseErrors.push(entry)
      return
    }

    state.responseErrors.push(entry)
  })

  return state
}

export function mergeQaEvidence(testInfo, partial) {
  return mergeEvidenceState(testInfo.testId, partial)
}

// #18 (decision 2026-10-03-e2e-evidence-output): an evidence screenshot is a per-run artifact under this test's
// Playwright output (`<outputPath>/screenshots/<fileName>`), never a tracked file — `captureEvidence` owns the path,
// the destination guard and the receipt. `fileName` may carry a relative grouping (`ux-06-verify/x.png`).
const recordShot = (testInfo) => (receiptPath) =>
  mergeEvidenceState(testInfo.testId, { screenshots: [receiptPath] })

export async function savePageScreenshot(page, testInfo, fileName, options = {}) {
  return captureEvidence(
    testInfo,
    fileName,
    options,
    (path) => page.screenshot(guardScreenshotOptions({ fullPage: true, ...options, path })),
    recordShot(testInfo),
    { rootDir: ROOT_DIR }
  )
}

export async function saveLocatorScreenshot(locator, testInfo, fileName, options = {}) {
  return captureEvidence(
    testInfo,
    fileName,
    options,
    async (path) => {
      await locator.scrollIntoViewIfNeeded()
      await locator.screenshot(guardScreenshotOptions({ ...options, path }))
    },
    recordShot(testInfo),
    { rootDir: ROOT_DIR }
  )
}

export function finalizeQaEvidence(testInfo) {
  mkdirSync(EVIDENCE_DIR, { recursive: true })

  const monitor = monitorByTestId.get(testInfo.testId) || {
    pageErrors: [],
    ignoredPageErrors: [],
    consoleErrors: [],
    responseErrors: [],
    ignoredResponseErrors: [],
  }
  const evidence = evidenceByTestId.get(testInfo.testId) || {}
  const blockingErrors = [
    ...monitor.pageErrors.map((message) => `pageerror: ${message}`),
    ...monitor.consoleErrors.map((message) => `console: ${message}`),
    ...monitor.responseErrors.map((message) => `response: ${message}`),
  ]

  const payload = {
    project: testInfo.project.name,
    title: testInfo.title,
    status: testInfo.status,
    scenario: evidence.scenario || slugify(testInfo.title),
    screenshots: evidence.screenshots || [],
    blockingErrorCount: blockingErrors.length,
    ignoredPageErrorCount: monitor.ignoredPageErrors.length,
    ignoredResponseErrorCount: monitor.ignoredResponseErrors.length,
    blockingErrors,
    ignoredPageErrors: monitor.ignoredPageErrors,
    ignoredResponseErrors: monitor.ignoredResponseErrors,
  }

  const evidencePath = resolve(
    EVIDENCE_DIR,
    `${slugify(testInfo.project.name)}-${payload.scenario || slugify(testInfo.title)}.json`
  )
  writeFileSync(evidencePath, `${JSON.stringify(payload, null, 2)}\n`)
  return payload
}

export function expectNoBlockingQaErrors(testInfo) {
  const payload = finalizeQaEvidence(testInfo)
  expect(payload.blockingErrors).toEqual([])
  return payload
}

export async function stubOwnerCloudBootstrap(
  page,
  { holdings = [], events = [], history = [], reports = [], brain = null } = {}
) {
  await page.route('**/api/brain**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())

    if (method === 'GET') {
      const action = url.searchParams.get('action')
      if (action === 'brain') {
        await route.fulfill(buildJsonFulfillOptions({ brain }))
        return
      }
      if (action === 'history') {
        await route.fulfill(buildJsonFulfillOptions({ history }))
        return
      }
    }

    if (method === 'POST') {
      let action = ''
      try {
        action = JSON.parse(request.postData() || '{}')?.action || ''
      } catch {
        action = ''
      }

      if (action === 'load-holdings') {
        await route.fulfill(buildJsonFulfillOptions({ holdings }))
        return
      }
      if (action === 'load-events') {
        await route.fulfill(buildJsonFulfillOptions({ events }))
        return
      }
      if (['save-holdings', 'save-events', 'save-brain'].includes(action)) {
        await route.fulfill(buildJsonFulfillOptions({ ok: true }))
        return
      }
    }

    await route.continue()
  })

  await stubResearchHistory(page, { reports })
}

// #882: the local dev server has no data credentials, so target-prices / tracked-stocks fail there and
// two failures fold every per-section error and gate into one UpstreamHealthBanner
// (`shouldCollapseBanners`, src/hooks/useUpstreamHealth.js). These answer healthy-but-empty: target-prices
// with api/target-prices.js's no-snapshot body, tracked-stocks with api/tracked-stocks.js's success body,
// FinMind with no rows (fundamentals stay missing) and TWSE with the fixture's own quote. A route the test
// registers later for the same URL wins, so a scenario can still fail one of them on purpose.
export async function stubQuietHoldingUpstreams(page, { holdings = [], marketDate = '' } = {}) {
  await page.route('**/api/target-prices*', async (route) => {
    const code = new URL(route.request().url()).searchParams.get('code') || ''
    await route.fulfill(
      buildJsonFulfillOptions({
        code,
        missing: true,
        totalFound: 0,
        targets: { source: 'none', coverageState: 'none', reports: [], updatedAt: null },
        analystReports: { items: [], fetchedAt: null },
      })
    )
  })
  await page.route('**/api/twse*', async (route) => {
    await route.fulfill(
      buildJsonFulfillOptions({
        msgArray: holdings.map((holding) => ({
          c: String(holding.code),
          n: holding.name,
          z: String(holding.price),
          y: String(holding.price),
          d: String(marketDate).replaceAll('-', ''),
          t: '13:30:00',
          v: '1',
        })),
      })
    )
  })
  await page.route('**/api/finmind*', async (route) => {
    await route.fulfill(buildJsonFulfillOptions({ data: [] }))
  })
  await page.route('**/api/tracked-stocks*', async (route) => {
    await route.fulfill(
      buildJsonFulfillOptions({
        updated: true,
        totalTracked: holdings.length,
        lastSyncedAt: new Date().toISOString(),
        portfolioId: 'me',
      })
    )
  })
}
