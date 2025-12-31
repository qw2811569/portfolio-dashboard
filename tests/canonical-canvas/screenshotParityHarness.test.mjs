// @ts-check

import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildTargetUrl,
  captureScreenshotParity,
  classifyRequestFailure,
  DEFAULT_MATRIX_PATH,
  DEFAULT_OUTPUT_DIR,
  DEFAULT_REPORT_PATH,
  loadMatrix,
  normalizeBrowserMatrix,
  normalizeScreenshotRows,
  parseArgs,
  resolveScreenshotTargets,
} from '../../scripts/capture-screenshot-parity.mjs'
import {
  CANONICAL_DRAWER_STOCK,
  CANONICAL_HOLDINGS,
  CANONICAL_LOG_ROWS,
  CANONICAL_NEWS_EVENTS,
  CANONICAL_TRADE_ROWS,
  getScreenshotParitySurface,
  listScreenshotParitySurfaceIds,
} from '../visual/screenshot-parity/fixtures.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/capture-screenshot-parity.mjs')

describe('screenshot parity harness', () => {
  it('classifies only superseded document navigation aborts as expected', () => {
    const expectedPageUrl = 'http://127.0.0.1:3002/portfolio/me/holdings?capture=canonical'

    expect(
      classifyRequestFailure(
        {
          url: 'http://127.0.0.1:3002/portfolio/me/dashboard',
          method: 'GET',
          resource_type: 'document',
          is_navigation_request: true,
          error_text: 'net::ERR_ABORTED',
        },
        { expectedPageUrl, finalPageUrl: expectedPageUrl }
      )
    ).toMatchObject({
      classification: 'expected-superseded-navigation',
      expected: true,
    })

    expect(
      classifyRequestFailure(
        {
          url: 'http://127.0.0.1:3002/api/research',
          method: 'POST',
          resource_type: 'fetch',
          is_navigation_request: false,
          error_text: 'net::ERR_ABORTED',
        },
        { expectedPageUrl, finalPageUrl: expectedPageUrl }
      )
    ).toMatchObject({
      classification: 'unexpected-aborted-request',
      expected: false,
    })

    expect(
      classifyRequestFailure(
        {
          url: 'http://127.0.0.1:3002/assets/app.js',
          method: 'GET',
          resource_type: 'script',
          is_navigation_request: false,
          error_text: 'net::ERR_CONNECTION_REFUSED',
        },
        { expectedPageUrl, finalPageUrl: expectedPageUrl }
      )
    ).toMatchObject({
      classification: 'unexpected-request-failure',
      expected: false,
    })

    const plannedNavigation = {
      kind: 'receipt-route-navigation',
      from_url: 'http://127.0.0.1:3002/portfolio/me/dashboard',
      to_url: expectedPageUrl,
      landed: true,
    }
    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/daily-snapshot-status',
        method: 'GET',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        request_page_url_at_start: plannedNavigation.from_url,
        started_during_planned_navigation: true,
        planned_navigation: plannedNavigation,
        replacement_succeeded: true,
      })
    ).toMatchObject({
      classification: 'expected-navigation-cancellation',
      expected: true,
    })
    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/daily-snapshot-status',
        method: 'GET',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        request_page_url_at_start: plannedNavigation.from_url,
        started_during_planned_navigation: true,
        planned_navigation: plannedNavigation,
        replacement_succeeded: false,
      })
    ).toMatchObject({
      classification: 'unexpected-aborted-request',
      expected: false,
    })
    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/research',
        method: 'POST',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        request_page_url_at_start: plannedNavigation.from_url,
        started_during_planned_navigation: true,
        planned_navigation: plannedNavigation,
      })
    ).toMatchObject({
      classification: 'unexpected-aborted-request',
      expected: false,
    })

    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/daily-snapshot-status',
        method: 'GET',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        request_page_url_at_start: plannedNavigation.to_url,
        started_during_planned_navigation: false,
        planned_navigation: plannedNavigation,
      })
    ).toMatchObject({
      classification: 'unexpected-aborted-request',
      expected: false,
    })

    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/status-datasets',
        method: 'GET',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        lifecycle_phase: 'verified-page-close',
        surface_verified: true,
      })
    ).toMatchObject({
      classification: 'expected-page-teardown-cancellation',
      expected: true,
    })

    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/daily-snapshot-status',
        method: 'GET',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        replacement_succeeded: true,
      })
    ).toMatchObject({
      classification: 'expected-superseded-read-request',
      expected: true,
    })
    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/chips-overview',
        method: 'POST',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        replacement_succeeded: true,
      })
    ).toMatchObject({
      classification: 'unexpected-aborted-request',
      expected: false,
    })
    expect(
      classifyRequestFailure({
        url: 'http://127.0.0.1:3002/api/chips-overview',
        method: 'POST',
        resource_type: 'fetch',
        is_navigation_request: false,
        error_text: 'net::ERR_ABORTED',
        replacement_succeeded: true,
        semantically_idempotent_read: true,
      })
    ).toMatchObject({
      classification: 'expected-superseded-read-request',
      expected: true,
    })
  })

  it('ships a CLI with dry-run, target filters, and missing-state reporting flags', () => {
    expect(existsSync(SCRIPT_PATH)).toBe(true)
    expect(parseArgs([])).toEqual({
      matrixPath: DEFAULT_MATRIX_PATH,
      baseUrl: 'http://127.0.0.1:3002',
      outputDir: DEFAULT_OUTPUT_DIR,
      reportPath: DEFAULT_REPORT_PATH,
      surfaces: [],
      browsers: [],
      dryRun: false,
      includeNonBlocking: false,
      allowMissing: false,
      quiet: false,
    })
    expect(
      parseArgs([
        '--dry-run',
        '--allow-missing',
        '--surface',
        '/daily-ready',
        '--browser',
        'webkit',
      ])
    ).toMatchObject({
      dryRun: true,
      allowMissing: true,
      surfaces: ['/daily-ready'],
      browsers: ['webkit'],
    })

    const source = readFileSync(SCRIPT_PATH, 'utf8')
    expect(source).toContain('seedScreenshotParityState')
    expect(source).toContain('assessRuntimeState')
    expect(source).toContain('state-mismatch')
    expect(source).toContain('trade-disclaimer-modal')
    expect(source).toContain('onboarding-tour')
    expect(source).toContain('cmd-k-fab')
  })

  it('turns the T0 matrix into the 24 active screenshot targets', async () => {
    const matrix = await loadMatrix(DEFAULT_MATRIX_PATH)
    const rows = normalizeScreenshotRows(matrix)
    const viewports = normalizeBrowserMatrix(matrix.browser_matrix)
    const targets = resolveScreenshotTargets(rows, viewports, '.tmp/test-screenshot-parity')

    expect(rows.map((row) => row.surfaceId)).toEqual([
      '/holdings-list',
      '/holdings-drawer',
      '/daily-waiting',
      '/daily-partial',
      '/daily-ready',
      '/news-stream',
      '/news-timeline',
      '/trade-upload',
      '/trade-parse',
      '/trade-preview',
      '/trade-done',
      '/trade-log',
    ])
    expect(viewports.map((viewport) => `${viewport.browser}/${viewport.viewportLabel}`)).toEqual([
      'chromium/desktop-1280x800',
      'webkit/mobile-390x844',
    ])
    expect(targets).toHaveLength(24)
    expect(targets[0].printedOutputPath).toBe(
      '.tmp/test-screenshot-parity/chromium/holdings-list--chromium--desktop-1280x800.png'
    )
    expect(targets.at(-1)?.printedOutputPath).toBe(
      '.tmp/test-screenshot-parity/webkit/trade-log--webkit--mobile-390x844.png'
    )
  })

  it('keeps non-screenshot rows out of the blocking harness by default', async () => {
    const matrix = await loadMatrix(DEFAULT_MATRIX_PATH)
    const blockingRows = normalizeScreenshotRows(matrix)
    const allRows = normalizeScreenshotRows(matrix, { includeNonBlocking: true })

    expect(blockingRows).toHaveLength(12)
    expect(allRows.map((row) => row.surfaceId)).toContain('/dashboard-overview')
    expect(allRows.map((row) => row.surfaceId)).toContain('/research-overview')
    expect(allRows.map((row) => row.surfaceId)).toContain('/news-event-drawer')
    expect(blockingRows.map((row) => row.surfaceId)).not.toContain('/research-overview')
  })

  it('has one fixture entry for every active screenshot row', async () => {
    const matrix = await loadMatrix(DEFAULT_MATRIX_PATH)
    const rows = normalizeScreenshotRows(matrix)
    const fixtureIds = listScreenshotParitySurfaceIds()

    expect(fixtureIds).toHaveLength(12)
    for (const row of rows) {
      const fixture = getScreenshotParitySurface(row.surfaceId)
      expect(fixture, row.surfaceId).toBeTruthy()
      expect(fixture?.expectedSelectors.length, row.surfaceId).toBeGreaterThan(0)
      expect(fixture?.expectedText.length, row.surfaceId).toBeGreaterThan(0)
      expect(row.screenshotReference.desktop && existsSync(row.screenshotReference.desktop)).toBe(
        true
      )
      expect(row.screenshotReference.mobile && existsSync(row.screenshotReference.mobile)).toBe(
        true
      )
    }
  })

  it('centralizes canonical data for holdings, drawer, news, trade wizard, and log states', () => {
    const kindCounts = CANONICAL_HOLDINGS.reduce((acc, holding) => {
      acc[holding.kind] = (acc[holding.kind] || 0) + 1
      return acc
    }, /** @type {Record<string, number>} */ ({}))
    const pnlCounts = CANONICAL_HOLDINGS.reduce(
      (acc, holding) => {
        if (holding.pnl > 0) acc.win += 1
        else if (holding.pnl < 0) acc.loss += 1
        else acc.flat += 1
        return acc
      },
      { win: 0, loss: 0, flat: 0 }
    )

    expect(CANONICAL_HOLDINGS).toHaveLength(20)
    expect(kindCounts).toEqual({ warrant: 3, stock: 16, etf: 1 })
    expect(pnlCounts).toEqual({ win: 11, loss: 8, flat: 1 })
    expect(CANONICAL_DRAWER_STOCK).toMatchObject({
      code: '702157',
      name: '華星光元大58購',
      pnl: 8240,
      pct: 159.69,
    })
    expect(CANONICAL_NEWS_EVENTS).toHaveLength(23)
    expect(CANONICAL_NEWS_EVENTS.map((event) => event.id).slice(0, 6)).toEqual([
      'e01',
      'e02',
      'e03',
      'e04',
      'e05',
      'e06',
    ])
    expect(CANONICAL_TRADE_ROWS).toHaveLength(2)
    expect(CANONICAL_LOG_ROWS.map((row) => row.id)).toEqual(['l1', 'l2', 'l3', 'l4', 'l5', 'l6'])
  })

  it('preserves matrix production URLs when building capture targets', async () => {
    const matrix = await loadMatrix(DEFAULT_MATRIX_PATH)
    const rows = normalizeScreenshotRows(matrix)
    const timeline = rows.find((row) => row.surfaceId === '/news-timeline')
    const tradeParse = rows.find((row) => row.surfaceId === '/trade-parse')

    expect(buildTargetUrl('http://127.0.0.1:3002', timeline)).toBe(
      'http://127.0.0.1:3002/portfolio/me/news?capture=canonical&newsView=timeline'
    )
    expect(buildTargetUrl('http://127.0.0.1:3002/', tradeParse)).toBe(
      'http://127.0.0.1:3002/portfolio/me/trade?capture=canonical&tradeStep=parse'
    )
  })

  it('dry-run writes a complete report without launching browsers', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-parity-harness-'))
    const reportPath = path.join(tempDir, 'report.json')
    try {
      const report = await captureScreenshotParity({
        dryRun: true,
        outputDir: path.join(tempDir, 'current'),
        reportPath,
      })
      const written = JSON.parse(await readFile(reportPath, 'utf8'))

      expect(report.status).toBe('dry-run')
      expect(report.targets).toHaveLength(24)
      expect(written.status).toBe('dry-run')
      expect(written.surfaces).toHaveLength(12)
      expect(written.targets.every((target) => target.status === 'dry-run')).toBe(true)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
