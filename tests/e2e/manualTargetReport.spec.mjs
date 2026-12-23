// @ts-check
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { APPLIED_TRADE_PATCHES_KEY, TRADE_BACKFILL_PATCHES } from '../../src/constants.js'
import { auditGlobalTapTargets } from './helpers/globalTapTargetAudit.mjs'
import { savePageScreenshot } from './support/qaHelpers.mjs'
import { TRADE_WIZARD_LATER_STEPS, advanceTradeWizardTo } from './support/tradeWizardSteps.mjs'
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:5177'
const canonical = JSON.parse(fs.readFileSync('tests/e2e/persona-canonical.json', 'utf8'))
const otherId = Object.keys(canonical).find((key) => key !== 'me')
const day = '2026-10-23'
// Only a row that proves its own report day can conflict (2026-11-24 decision).
const attested = (firm, target) => ({
  code: '1503',
  firm,
  target,
  date: day,
  sourceUrl: `https://reports.example/${target}`,
  provenance: {
    evidenceKind: 'owner-attested',
    ingestionChannel: 'owner-form',
    attestedBy: 'owner',
    attestationId: `fixture-${target}`,
    binding: {
      code: '1503',
      firm,
      target,
      reportDate: day,
      source: `https://reports.example/${target}`,
    },
  },
})
function storage(id, mixed = false) {
  const holding = {
    code: '1503',
    name: '合成資料',
    type: '股票',
    qty: 1000,
    price: 100,
    cost: 80,
    value: 100000,
    asOf: day,
    targetPrice: null,
  }
  const dossier = {
    code: '1503',
    name: '合成資料',
    position: holding,
    targets: [],
    finmind: {},
    freshness: { targets: 'fresh', analyst: 'fresh' },
  }
  const portfolios = [
    { id: 'me', name: '我', isOwner: true, createdAt: day },
    { id: otherId, name: '示範乙', isOwner: false, createdAt: day },
  ]
  const seed = {
    'pf-onboarding-completed-v1': `${day}T00:00:00Z`,
    'pf-portfolios-v1': portfolios,
    'pf-active-portfolio-v1': id,
    'pf-view-mode-v1': 'portfolio',
    'trade-disclaimer-v1-ack-at': `${day}T00:00:00Z`,
    'pf-schema-version': Number(
      fs.readFileSync('src/constants.js', 'utf8').match(/CURRENT_SCHEMA_VERSION\s*=\s*(\d+)/)[1]
    ),
  }
  seed[APPLIED_TRADE_PATCHES_KEY] = TRADE_BACKFILL_PATCHES.map((patch) => patch.id)
  for (const portfolio of portfolios) {
    const prefix = `pf-${portfolio.id}`
    Object.assign(seed, {
      [`${prefix}-holdings-v2`]: [holding],
      [`${prefix}-holding-dossiers-v1`]: [dossier],
      [`${prefix}-watchlist-v1`]: [],
      [`${prefix}-targets-v1`]: {},
      [`${prefix}-fundamentals-v1`]: {},
      [`${prefix}-analyst-reports-v1`]: {},
      [`${prefix}-log-v2`]: [],
      [`${prefix}-reversal-v1`]: {},
      [`${prefix}-notes-v1`]: {},
      [`${prefix}-news-events-v1`]: [],
      [`${prefix}-research-history-v1`]: [],
      [`${prefix}-analysis-history-v1`]: [],
    })
  }
  return { seed, holding, dossier }
}
async function setup(page, id, mixed, snapshotRows = [], stored = {}) {
  await page.clock.setFixedTime(new Date(`${day}T04:00:00Z`))
  const { seed, holding, dossier } = storage(id, mixed)
  Object.assign(seed, stored)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === new URL(base).origin
      ? route.continue()
      : route.abort()
  )
  await page.addInitScript((seed) => {
    if (sessionStorage.getItem('manual-report-seeded')) return
    localStorage.clear()
    sessionStorage.clear()
    sessionStorage.setItem('manual-report-seeded', '1')
    for (const [key, value] of Object.entries(seed))
      localStorage.setItem(
        key,
        key === 'trade-disclaimer-v1-ack-at' ? value : JSON.stringify(value)
      )
  }, seed)
  await page.route('**/api/**', async (route) => {
    if (route.request().resourceType() === 'script') return route.continue()
    const { pathname } = new URL(route.request().url())
    let body = { ok: true }
    if (pathname === '/api/brain') {
      const request = route.request().postDataJSON() || {}
      body =
        request.action === 'load-holdings'
          ? { holdings: [holding], version: 1, degraded: false }
          : { events: [], history: [], brain: null }
    }
    if (pathname === '/api/twse')
      body = {
        msgArray: [
          { c: '1503', n: '合成資料', z: '100', y: '100', d: '20261023', t: '12:00:00', v: '10' },
        ],
      }
    if (pathname === '/api/tracked-stocks') body = { trackedStocks: [] }
    if (pathname === '/api/valuation') body = { valuation: { method: 'insufficient-data' } }
    if (pathname === '/api/target-prices')
      body = {
        code: '1503',
        targets: { reports: snapshotRows, updatedAt: day },
        dossier: { targets: snapshotRows },
      }
    if (pathname === '/api/finmind') body = { data: [], datasets: {}, finmind: {} }
    if (pathname === '/api/daily-snapshot-status')
      body = { ok: true, status: 'ready', snapshots: [] }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
}

async function navigate(page, tab) {
  const target = page.getByTestId(`tab-${tab}`).filter({ visible: true })
  if (!(await target.count())) await page.getByTestId('mobile-tabs-more-toggle').click()
  await page.getByTestId(`tab-${tab}`).filter({ visible: true }).first().click()
}
for (const id of ['me', otherId])
  for (const width of [375, 1280]) {
    test(`manual report natural navigation ${id}-${width}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await setup(page, id, false)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(`${base}/portfolio/${id}/dashboard`)
      await expect(page.getByTestId('header-root')).toBeVisible()
      await navigate(page, 'trade')
      const form = page.getByTestId('manual-target-report-form')
      await expect(form).toBeVisible()
      await expect(page.getByText('手動更新財報 / 營收')).toHaveCount(0)
      expect(
        await page
          .getByTestId('trade-wizard')
          .evaluate((node) =>
            Boolean(
              node.compareDocumentPosition(
                document.querySelector('[data-testid="manual-target-report-form"]')
              ) & 4
            )
          )
      ).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width
      )
      await form.getByLabel('股票代碼', { exact: true }).fill('1503')
      await form.getByLabel('目標價（元）', { exact: true }).fill('120')
      await form.getByLabel('券商', { exact: true }).fill('元大投顧')
      await form.getByLabel('報告發布日（可留空）').fill(day)
      await form.getByLabel('報告來源連結（可留空）').fill('https://reports.example/original')
      await form.getByRole('button', { name: '新增 / 更新目標價' }).click()
      await expect(form.getByTestId('manual-target-report-result')).toHaveText(
        '已保存，已納入券商資料'
      )
      const saved = await page.evaluate(
        (id) => JSON.parse(localStorage.getItem(`pf-${id}-targets-v1`)),
        id
      )
      expect(saved['1503'].reports[0].provenance.binding).toEqual({
        code: '1503',
        firm: '元大投顧',
        target: 120,
        reportDate: day,
        source: 'https://reports.example/original',
      })
      if (width === 375) {
        const codeBox = await form.getByLabel('股票代碼', { exact: true }).boundingBox()
        const targetBox = await form.getByLabel('目標價（元）', { exact: true }).boundingBox()
        expect(targetBox.y).toBeGreaterThan(codeBox.y + codeBox.height)
        expect(Math.abs(codeBox.width - targetBox.width)).toBeLessThan(1)
      }
      const tap = await auditGlobalTapTargets(page, {
        scenarioId: 'route.trade',
        rootSelector: '[data-testid="manual-target-report-form"]',
      })
      expect(tap.violations).toEqual([])
      await form.scrollIntoViewIfNeeded()
      // Synthetic inputs only; output remains under the per-test evidence directory.
      await savePageScreenshot(page, testInfo, `manual-${id}-${width}.png`, { fullPage: false })
      await navigate(page, 'holdings')
      if (id === 'me') {
        await page.getByRole('button', { name: /^合成資料 1503/ }).click()
        await expect(
          page.getByTestId('holding-target-date-status').filter({ hasText: '本人登錄' })
        ).toContainText('2026-10-23(Fri)')
        await expect(page.getByTestId('holding-target-distance')).toContainText('+20')
      }
      expect(errors).toEqual([])
    })
  }

for (const kind of ['undated', 'stale'])
  for (const width of [375, 1280]) {
    test(`manual report ${kind} reference through holdings at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await setup(page, 'me', false)
      await page.goto(`${base}/portfolio/me/dashboard`)
      await navigate(page, 'trade')
      const form = page.getByTestId('manual-target-report-form')
      await form.getByLabel('股票代碼', { exact: true }).fill('1503')
      await form.getByLabel('目標價（元）', { exact: true }).fill('120')
      await form.getByLabel('券商', { exact: true }).fill('元大投顧')
      if (kind === 'stale') await form.getByLabel('報告發布日（可留空）').fill('2026-01-02')
      await form.getByLabel('報告來源連結（可留空）').fill('https://reports.example/original')
      await form.getByRole('button', { name: '新增 / 更新目標價' }).click()
      await expect(form.getByTestId('manual-target-report-result')).toHaveText(
        kind === 'stale' ? '已保存，已納入券商資料' : '已保存為參考，報告日期或來源尚未核對'
      )
      await navigate(page, 'holdings')
      await page.getByRole('button', { name: /^合成資料 1503/ }).click()
      const status = page.getByTestId('holding-target-date-status')
      await expect(status).toContainText(kind === 'stale' ? '本人登錄' : '報告日期不明，已留作參考')
      if (kind === 'stale') await expect(status).toContainText('2026-01-02(Fri)')
      await expect(page.getByTestId('holding-target-distance')).toHaveCount(0)
      await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(1)
      await page.reload()
      await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(1)
      await expect(page.getByTestId('holding-target-date-status')).toContainText(
        kind === 'stale' ? '本人登錄' : '報告日期不明，已留作參考'
      )
    })
  }
test('broker form remains after every later wizard step', async ({ page }) => {
  await setup(page, 'me', false)
  await page.goto(`${base}/portfolio/me/trade`)
  for (const step of TRADE_WIZARD_LATER_STEPS) {
    await advanceTradeWizardTo(page, step)
    await expect(page.locator(`[data-trade-step="${step}"]`)).toBeVisible()
    await expect(page.getByTestId('manual-target-report-form')).toBeVisible()
  }
})

test('manual form rejects a same-day conflicting report that only exists in enrichment', async ({
  page,
}) => {
  // A source-matched day is proven, yet nobody has attested it: the row keeps "未核對".
  const source = 'https://reports.example/snapshot'
  const binding = { code: '1503', firm: '元大投顧', target: 150, reportDate: day, source }
  await setup(page, 'me', false, [
    {
      code: '1503',
      firm: '元大投顧',
      target: 150,
      date: day,
      sourceUrl: source,
      provenance: { evidenceKind: 'original-source-matched', binding },
    },
  ])
  await page.goto(`${base}/portfolio/me/holdings?stock=1503`)
  await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(1)
  await page.getByRole('button', { name: /^關閉.*詳情$/ }).click()
  await navigate(page, 'trade')
  const form = page.getByTestId('manual-target-report-form')
  await form.getByLabel('股票代碼', { exact: true }).fill('1503')
  await form.getByLabel('目標價（元）', { exact: true }).fill('120')
  await form.getByLabel('券商', { exact: true }).fill('元大投顧')
  await form.getByLabel('報告發布日（可留空）').fill(day)
  await form.getByLabel('報告來源連結（可留空）').fill('https://reports.example/original')
  await form.getByRole('button', { name: '新增 / 更新目標價' }).click()
  await expect(form.getByTestId('manual-target-report-result')).toContainText(
    '同日報告數值衝突，待釐清'
  )
  const entry = await page.evaluate(
    () => JSON.parse(localStorage.getItem('pf-me-targets-v1'))['1503']
  )
  expect(entry.reports || []).toHaveLength(0)
  expect(entry.targetConflicts).toHaveLength(1)
  await navigate(page, 'holdings')
  await page.getByRole('button', { name: /^合成資料 1503/ }).click()
  await expect(page.getByTestId('holding-target-date-status').first()).toContainText(
    '同日報告數值衝突，待釐清'
  )
  await expect(page.getByTestId('holding-target-date-status').first()).toContainText(
    '原登錄日期（未核對）2026-10-23'
  )
  await expect(page.getByTestId('holding-target-distance')).toHaveCount(0)
})

for (const width of [375, 1280])
  test(`an old-format snapshot response does not block the owner report at ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    // The three fields a snapshot stored before #1808; the GET may still come from HTTP cache.
    await setup(page, 'me', false, [{ firm: '元大投顧', target: 120, date: '2026/10/23' }])
    await page.goto(`${base}/portfolio/me/holdings?stock=1503`)
    await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(1)
    await page.getByRole('button', { name: /^關閉.*詳情$/ }).click()
    await navigate(page, 'trade')
    const form = page.getByTestId('manual-target-report-form')
    await form.getByLabel('股票代碼', { exact: true }).fill('1503')
    await form.getByLabel('目標價（元）', { exact: true }).fill('140')
    await form.getByLabel('券商', { exact: true }).fill('元大投顧')
    await form.getByLabel('報告發布日（可留空）').fill(day)
    await form.getByLabel('報告來源連結（可留空）').fill('https://reports.example/original')
    await form.getByRole('button', { name: '新增 / 更新目標價' }).click()
    await expect(form.getByTestId('manual-target-report-result')).toHaveText(
      '已保存，已納入券商資料'
    )
    const entry = await page.evaluate(
      () => JSON.parse(localStorage.getItem('pf-me-targets-v1'))['1503']
    )
    expect(entry.reports.map((row) => row.target)).toEqual([140])
    expect(entry.targetConflicts).toBeUndefined()
    await navigate(page, 'holdings')
    await page.getByRole('button', { name: /^合成資料 1503/ }).click()
    await expect(
      page.getByTestId('holding-target-date-status').filter({ hasText: '本人登錄' })
    ).toContainText('2026-10-23(Fri)')
    await expect(page.getByTestId('holding-target-distance')).toContainText('+40')
    await expect(page.getByText('同日報告數值衝突，待釐清')).toHaveCount(0)
    await savePageScreenshot(page, testInfo, `old-snapshot-${width}.png`, { fullPage: false })
  })

for (const width of [375, 1280])
  test(`old stored rows and conflict records keep the owner report at ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const automatic = {
      code: '1503',
      firm: '凱基投顧',
      target: 120,
      date: day,
      publishedAt: day,
      tags: ['rss-merged'],
      sourceUrl: 'https://news.example/1',
    }
    const bare = { firm: '元大投顧', target: 125, date: '2026/10/23' }
    const record = (firm, observations) => ({
      key: JSON.stringify(['1503', firm, day]),
      code: '1503',
      firm,
      date: day,
      resolved: false,
      observations,
    })
    const reports = [bare, attested('元大投顧', 140), automatic, attested('凱基投顧', 140)]
    const disputed = [attested('富邦投顧', 150), attested('富邦投顧', 160)]
    const oldRecord = record('凱基投顧', [automatic, attested('凱基投顧', 140)])
    const { dossier } = storage('me')
    await setup(page, 'me', false, [], {
      'pf-me-targets-v1': {
        1503: { reports: [...reports, ...disputed], targetConflicts: [oldRecord] },
      },
      // What an older build saved: marks on every row and a record derived from the bare row.
      'pf-me-holding-dossiers-v1': [
        {
          ...dossier,
          targets: [...reports, ...disputed].map((row) => ({ ...row, conflict: true })),
          targetConflicts: [
            oldRecord,
            record('元大投顧', [bare, attested('元大投顧', 140)]),
            record('富邦投顧', disputed),
          ],
        },
      ],
    })
    await page.goto(`${base}/portfolio/me/holdings?stock=1503`)
    await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(6)
    await expect(page.getByTestId('holding-target-distance').first()).toContainText('+40')
    const status = page.getByTestId('holding-target-date-status')
    await expect(status.filter({ hasText: '本人登錄' })).toHaveCount(2)
    await expect(status.filter({ hasText: '同日報告數值衝突，待釐清' })).toHaveCount(2)
    await expect(status.filter({ hasText: '報告日期不明，已留作參考' })).toHaveCount(2)
    const entry = await page.evaluate(
      () => JSON.parse(localStorage.getItem('pf-me-targets-v1'))['1503']
    )
    expect(entry.reports[0]).toEqual(bare)
    expect(entry.targetConflicts).toEqual([
      { ...oldRecord, resolved: true, resolvedReason: 'automatic-report-date' },
    ])
    await savePageScreenshot(page, testInfo, `old-stored-${width}.png`, { fullPage: false })
  })

test('a date-only manual reference retains its unverified date when the broker is isolated', async ({
  page,
}) => {
  await setup(
    page,
    'me',
    false,
    [140, 150].map((target) => attested('元大投顧', target))
  )
  await page.goto(`${base}/portfolio/me/holdings?stock=1503`)
  await expect(page.getByTestId('holding-target-reference-row')).toHaveCount(2)
  await page.getByRole('button', { name: /^關閉.*詳情$/ }).click()
  await navigate(page, 'trade')
  const form = page.getByTestId('manual-target-report-form')
  await form.getByLabel('股票代碼', { exact: true }).fill('1503')
  await form.getByLabel('目標價（元）', { exact: true }).fill('125')
  await form.getByLabel('券商', { exact: true }).fill('元大投顧')
  await form.getByLabel('報告發布日（可留空）').fill('2026-10-22')
  await form.getByRole('button', { name: '新增 / 更新目標價' }).click()
  await expect(form.getByTestId('manual-target-report-result')).toHaveText(
    '已保存為參考，報告日期或來源尚未核對'
  )
  await navigate(page, 'holdings')
  await page.getByRole('button', { name: /^合成資料 1503/ }).click()
  const row = page.getByTestId('holding-target-reference-row').filter({ hasText: '125' })
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('holding-target-date-status')).toContainText(
    '同日報告數值衝突，待釐清'
  )
  await expect(row.getByTestId('holding-target-date-status')).toContainText(
    '原登錄日期（未核對）2026-10-22'
  )
  await expect(page.getByTestId('holding-target-distance')).toHaveCount(0)
})
