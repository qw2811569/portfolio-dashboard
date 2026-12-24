import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname))
  throw new Error('Overlay witness requires local fixture server')
test.use({ trace: 'off', video: 'off' })
test('375: Header keyboard feedback exposes new AT messages and synchronous clipboard ownership', async ({
  browser,
}, info) => {
  // Isolate AT feedback from weekday sync and unrelated event-lifecycle quote reads.
  const run = await boot(browser, 375, 'holdings', false, {
      fixedTime: '2026-10-11T10:00:00+08:00',
      newsEvents: [],
    }),
    { page } = run
  try {
    // The weekend cold-start read must settle before either manual sync owns feedback.
    await expect
      .poll(() =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem('pf-market-price-sync-v1'))?.coldStartDay
        )
      )
      .toBe('2026-10-11')
    await page.getByRole('tab', { name: '清單', exact: true }).click()
    await expect(page.locator('[data-testid^="holding-row-"]')).toHaveCount(1)
    await page.getByTestId('header-mobile-overflow-toggle').tap()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText() {
            throw new Error('fixture synchronous denial')
          },
        },
      })
      window.__copySuccess = true
      window.__copyWitness = []
      document.execCommand = () => {
        const node = document.activeElement
        window.__copyWitness.push({
          tag: node.tagName,
          isolated: Boolean(node.closest('[inert]')),
          rootInert: document.getElementById('root').inert,
        })
        return window.__copySuccess
      }
    })
    const copy = page.getByTestId('weekly-export-copy'),
      status = page.getByTestId('header-saved-status')
    const expectMessage = async (expected) => {
      await expect(status).toContainText(expected)
      const message = await status.textContent()
      if (typeof expected === 'string') expect(message).toContain(expected)
      else expect(message).toMatch(expected)
      expect(await page.locator('body').ariaSnapshot()).toContain(message)
      return message
    }
    for (const success of [true, false]) {
      await page.evaluate((value) => {
        window.__copySuccess = value
      }, success)
      await copy.focus()
      await page.keyboard.press('Enter')
      await expect(copy).toBeFocused()
      const text = await expectMessage(success ? '週報素材已複製' : '週報素材複製失敗')
      const nativeAccessibility = await nativeStatusTree(page)
      expect(
        await status.evaluate((node) => node.closest('[inert],[aria-hidden="true"]') === null)
      ).toBe(true)
      run.receipt.steps.push({
        name: `clipboard-${success}`,
        message: text,
        nativeAccessibility,
        ...(await state(page, '[data-testid="header-mobile-actions-drawer"]')),
      })
      await page.screenshot(
        guardScreenshotOptions({ path: info.outputPath(`clipboard-${success}.png`) })
      )
    }
    expect(await page.evaluate(() => window.__copyWitness)).toEqual([
      { tag: 'TEXTAREA', isolated: false, rootInert: true },
      { tag: 'TEXTAREA', isolated: false, rootInert: true },
    ])
    // Real download producer, with only its browser output seam fault-injected.
    const expectedDiagnostics = []
    for (const [label, testid] of [
      ['備份', null],
      ['下載 Markdown', 'weekly-export-md'],
    ]) {
      const button = testid
        ? page.getByTestId(testid)
        : page.getByRole('button', { name: label, exact: true })
      await button.focus()
      const download = page.waitForEvent('download')
      await page.keyboard.press('Enter')
      await download
      await expectMessage(label === '備份' ? '本機備份已匯出' : '已下載')
      await page.evaluate(() => {
        window.__createURL = URL.createObjectURL
        URL.createObjectURL = () => {
          throw new Error('fixture output failure')
        }
      })
      await page.keyboard.press('Enter')
      await expectMessage('失敗')
      expectedDiagnostics.push(
        label === '備份' ? 'backup-export-failed' : 'weekly-report-markdown-failed'
      )
      await expect
        .poll(async () => (await Promise.all(run.errors)).map(diagnosticIdentity))
        .toEqual(expectedDiagnostics.map((kind) => ({ kind, message: kind, level: 'error' })))
      await expect(button).toBeFocused()
      await page.evaluate(() => {
        URL.createObjectURL = window.__createURL
      })
    }
    const sync = page
      .getByTestId('header-mobile-actions-drawer')
      .getByRole('button', { name: '同步收盤價', exact: true })
    await sync.focus()
    await page.keyboard.press('Enter')
    const failedMessage = await expectMessage('⚠️ 收盤價同步失敗')
    expect(failedMessage).toBe('⚠️ 收盤價同步失敗')
    await expect(sync).toBeEnabled()
    run.receipt.steps.push({ name: 'price-sync-failure', message: failedMessage })
    const syncRequests = []
    await page.route('**/api/twse?*', async (route) => {
      const channels = new URL(route.request().url()).searchParams.get('ex_ch') || ''
      const codes = [
        ...new Set(
          channels
            .split('|')
            .map((x) => x.match(/_([A-Z0-9]+)\.tw/)?.[1])
            .filter(Boolean)
        ),
      ]
      syncRequests.push(codes)
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          serverToday: '2026-10-11',
          msgArray: codes.map((c) => ({ c, d: '20261008', t: '13:31:00', z: '950', y: '940' })),
        }),
      })
    })
    await page
      .getByTestId('header-mobile-actions-drawer')
      .getByRole('button', { name: '同步收盤價', exact: true })
      .focus()
    await page.keyboard.press('Enter')
    const syncedMessage = await expectMessage('✅ 已更新到 10/8 收盤（1 檔）')
    expect(syncedMessage).toBe('✅ 已更新到 10/8 收盤（1 檔）')
    expect(syncRequests.some((codes) => codes.includes('3443') && codes.length > 1)).toBe(true)
    const nativeAccessibility = await nativeStatusTree(page)
    expect(
      nativeAccessibility.find((channel) => channel.testid === 'header-saved-status').accessibleText
    ).toContain(syncedMessage)
    run.receipt.steps.push({
      name: 'price-sync-caught-up',
      message: syncedMessage,
      syncRequests,
      nativeAccessibility,
    })
    await page.screenshot(
      guardScreenshotOptions({ path: info.outputPath('price-sync-caught-up.png') })
    )
    for (const id of ['header-saved-status', 'header-price-sync-status'])
      expect(
        await page
          .getByTestId(id)
          .evaluate((node) => node.closest('[inert],[aria-hidden="true"]') === null)
      ).toBe(true)
    await page.keyboard.press('Escape')
    await closed(run, info, 'feedback', page.getByTestId('header-mobile-overflow-toggle'))
  } finally {
    await finish(run, info)
  }
})

test('native lifecycle: rapid replacement, non-top unmount, removed trigger, invalid initial targets, delayed parent and cancelled stale retry', async ({
  browser,
}, info) => {
  const run = await boot(browser, 1280),
    { page } = run
  try {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('pf:auth-session-blocked')))
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.evaluate(async () => {
      const { registerOverlay } = await import('/src/lib/overlayIsolation.js')
      document.body.innerHTML =
        '<div id="root"><button id="launch">launch</button><main class="app-shell route-content" tabindex="-1"></main></div><div id="A" tabindex="-1"><button id="B-trigger">B</button></div><div id="B" tabindex="-1"><button id="B-first">first</button></div>'
      window.__register = registerOverlay
      window.__a = registerOverlay(() => ({
        container: () => document.getElementById('A'),
        trigger: () => document.getElementById('launch'),
      }))
      window.__b = registerOverlay(() => ({
        container: () => document.getElementById('B'),
        initialFocus: () => document.getElementById('B-first'),
        trigger: () => document.getElementById('B-trigger'),
      }))
      window.__a()
    })
    await frames(page)
    await expect(page.locator('#B-first')).toBeFocused()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await page.evaluate(() => {
      window.__b()
      document.getElementById('B').remove()
      document.getElementById('A').remove()
      const panel = document.createElement('div')
      panel.id = 'new'
      panel.tabIndex = -1
      panel.innerHTML = '<button id="new-first">new</button>'
      document.body.append(panel)
      window.__new = window.__register(() => ({
        container: () => panel,
        initialFocus: () => document.getElementById('new-first'),
      }))
    })
    await frames(page)
    await expect(page.locator('#new-first')).toBeFocused()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await page.evaluate(() => {
      window.__new()
      document.getElementById('new').remove()
      const target = document.getElementById('launch')
      const realFocus = target.focus.bind(target)
      target.focus = () => {} // genuine deferred retry: target exists but cannot accept focus yet.
      const panel = document.createElement('div')
      panel.id = 'retry'
      panel.tabIndex = -1
      panel.innerHTML = '<button id="retry-first">retry</button>'
      document.body.append(panel)
      const release = window.__register(() => ({
        container: () => panel,
        trigger: () => target,
        strictRestore: true,
      }))
      release()
      panel.remove()
      window.__targetFocus = realFocus
    })
    await frames(page, 2)
    await page.locator('.app-shell.route-content').focus()
    await page.evaluate(() => {
      document.getElementById('launch').focus = window.__targetFocus
    })
    await frames(page)
    await expect(page.locator('.app-shell.route-content')).toBeFocused()
    run.receipt.steps.push({ name: 'lifecycle-settled', ...(await state(page, '#root')) })
    for (const invalid of ['hidden', 'disabled', 'collapse', 'detached']) {
      await page.evaluate((kind) => {
        const panel = document.createElement('div')
        panel.id = 'initial-scope'
        panel.tabIndex = -1
        panel.innerHTML =
          '<button id="invalid-initial">invalid</button><button id="initial-fallback">valid</button>'
        const bad = panel.firstElementChild
        if (kind === 'hidden') bad.hidden = true
        if (kind === 'disabled') bad.disabled = true
        if (kind === 'collapse') bad.style.visibility = 'collapse'
        if (kind === 'detached') bad.remove()
        document.body.append(panel)
        window.__initialRelease = window.__register(() => ({
          container: () => panel,
          initialFocus: () => bad,
        }))
      }, invalid)
      await expect(page.locator('#initial-fallback')).toBeFocused()
      run.receipt.steps.push({
        name: `invalid-initial-${invalid}`,
        ...(await state(page, '#initial-scope')),
      })
      await page.evaluate(() => {
        window.__initialRelease()
        document.getElementById('initial-scope').remove()
      })
      await frames(page)
    }
    await page.evaluate(() => {
      const parent = document.createElement('div')
      parent.id = 'delayed-parent'
      parent.tabIndex = -1
      parent.innerHTML = '<button id="delayed-child-trigger">child</button>'
      const child = document.createElement('div')
      child.id = 'delayed-child'
      child.tabIndex = -1
      child.innerHTML = '<button id="delayed-child-first">first</button>'
      document.body.append(parent, child)
      window.__parentRelease = window.__register(() => ({ container: () => parent }))
      window.__childRelease = window.__register(() => ({
        container: () => child,
        trigger: () => document.getElementById('delayed-child-trigger'),
      }))
      parent.style.display = 'none'
      window.__childRelease()
    })
    await frames(page, 3)
    await page.evaluate(() => {
      document.getElementById('delayed-parent').style.display = ''
    })
    await frames(page)
    await expect(page.locator('#delayed-child-trigger')).toBeFocused()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    run.receipt.steps.push({
      name: 'delayed-parent-restored',
      ...(await state(page, '#delayed-parent')),
    })
    await page.evaluate(() => {
      window.__parentRelease()
      document.getElementById('delayed-parent').remove()
      document.getElementById('delayed-child').remove()
    })
    await frames(page)
  } finally {
    await finish(run, info)
  }
})
const seed = {
  'pf-onboarding-completed-v1': 'done',
  'pf-portfolios-v1': [
    { id: 'me', name: '我', isOwner: true },
    { id: 'overlay-fixture', name: '測試組合' },
  ],
  'pf-active-portfolio-v1': 'me',
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  'pf-me-holdings-v2': [
    { code: '3443', name: '創意', qty: 10, cost: 900, price: 950, type: '股票' },
  ],
  'pf-me-holding-dossiers-v1': [
    {
      code: '3443',
      name: '創意',
      thesis: { text: 'fixture 論述', pillars: [] },
      position: { price: 950 },
    },
  ],
  'pf-me-news-events-v1': [
    {
      id: 'overlay-event',
      title: '創意法說會',
      label: '創意法說會',
      eventDate: '2026-10-11',
      date: '2026-10-11',
      status: 'pending',
      stocks: ['3443 創意'],
      type: '法說',
    },
  ],
  'pf-me-watchlist-v1': [],
}
async function frames(page, count = 25) {
  await page.evaluate(async (n) => {
    for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame)
  }, count)
}
async function boot(browser, width, route = 'holdings', firstLoad = false, fixture = {}) {
  const bootSeed = {
    ...seed,
    'pf-me-news-events-v1': fixture.newsEvents ?? seed['pf-me-news-events-v1'],
  }
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 900 },
    hasTouch: width === 375,
  })
  await context.addInitScript(
    (values) => {
      for (const [key, value] of Object.entries(values))
        localStorage.setItem(key, JSON.stringify(value))
    },
    firstLoad
      ? Object.fromEntries(
          Object.entries(bootSeed).filter(([key]) => key !== 'pf-onboarding-completed-v1')
        )
      : bootSeed
  )
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(Promise.resolve({ pageError: error.message })))
  page.on('console', (message) => {
    if (message.type() === 'error')
      errors.push(
        (async () => {
          const args = await Promise.all(
            message.args().map((arg) => arg.jsonValue().catch(() => null))
          )
          return { text: message.text(), args }
        })()
      )
  })
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url())
    if (request.resourceType() === 'script' || url.pathname.endsWith('.js')) return route.continue()
    let body = { ok: true, snapshots: [], msgArray: [], trackedStocks: [] }
    if (url.searchParams.get('action') === 'events')
      body = { events: bootSeed['pf-me-news-events-v1'] }
    if (url.pathname === '/api/brain') {
      const action = request.postDataJSON()?.action
      body =
        action === 'load-holdings'
          ? { holdings: seed['pf-me-holdings-v2'], version: 'overlay-v1' }
          : action === 'load-events'
            ? { events: bootSeed['pf-me-news-events-v1'] }
            : { holdings: [], events: [], history: [], brain: null }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
  // Playwright installs its full clock: Date stays fixed, elapsed timers keep running.
  if (fixture.fixedTime) await page.clock.setFixedTime(new Date(fixture.fixedTime))
  await page.goto(firstLoad ? `${base}/portfolio/me` : `${base}/portfolio/me/${route}`)
  await expect(page.getByTestId('header-root')).toBeVisible()
  // Legacy CmdK's Zustand source and runtime route source receive the same offline fixture.
  await page.evaluate(async (holdings) => {
    const { useHoldingsStore } = await import('/src/stores/holdingsStore.js')
    useHoldingsStore.setState({ holdings })
  }, seed['pf-me-holdings-v2'])
  return {
    context,
    page,
    errors,
    receipt: {
      viewport: { width, height: width === 375 ? 812 : 900 },
      engine: browser.version(),
      steps: [],
    },
  }
}
// ariaSnapshot is also required by LOCK; CDP separately proves native Chromium AX exposure.
async function nativeStatusTree(page) {
  const client = await page.context().newCDPSession(page)
  try {
    const { root } = await client.send('DOM.getDocument')
    const channels = []
    for (const testid of ['header-saved-status', 'header-price-sync-status']) {
      const { nodeId } = await client.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `[data-testid="${testid}"]`,
      })
      const { node } = await client.send('DOM.describeNode', { nodeId })
      const { nodes } = await client.send('Accessibility.getPartialAXTree', {
        backendNodeId: node.backendNodeId,
        fetchRelatives: true,
      })
      const channel = nodes.find((entry) => entry.backendDOMNodeId === node.backendNodeId)
      expect(channel?.ignored, JSON.stringify({ testid, nodes })).toBe(false)
      expect(channel.role.value).toBe('status')
      const byId = new Map(nodes.map((entry) => [entry.nodeId, entry]))
      const text = (await page.getByTestId(testid).textContent()) || ''
      const descendants = []
      const visit = (entry) => {
        if (!entry) return
        if (!entry.ignored && entry.name?.value) descendants.push(entry.name.value)
        for (const id of entry.childIds || []) visit(byId.get(id))
      }
      visit(channel)
      if (text) expect(descendants.join('\n')).toContain(text)
      channels.push({ testid, text, accessibleText: descendants.join('\n'), nodes })
    }
    return channels
  } finally {
    await client.detach()
  }
}

async function state(page, scope) {
  return page.evaluate((selector) => {
    const active = document.activeElement,
      panel = document.querySelector(selector),
      root = document.getElementById('root')
    return {
      activeElement:
        active?.getAttribute('data-testid') ||
        active?.id ||
        `${active?.tagName}:${active?.textContent?.slice(0, 55)}`,
      owner:
        panel?.getAttribute('data-testid') ||
        panel?.getAttribute('aria-label') ||
        panel?.getAttribute('aria-labelledby') ||
        selector,
      inScope: Boolean(panel?.contains(active)),
      rootInert: root?.inert,
      rootAttribute: root?.getAttribute('inert'),
      viewport: { width: innerWidth, height: innerHeight },
      bodyLock: document.body.style.overflow,
      drawerOpen: document.body.classList.contains('drawer-open'),
    }
  }, scope)
}
async function monitorIsolation(page) {
  await page.evaluate(() => {
    window.__unlocks = []
    window.__handoffObserver?.disconnect()
    window.__handoffObserver = new MutationObserver((records) => {
      records.forEach((record, index) => {
        const after =
          index + 1 < records.length
            ? records[index + 1].oldValue
            : record.target.getAttribute('inert')
        if (record.oldValue !== null && after === null)
          window.__unlocks.push({ before: record.oldValue, after })
      })
    })
    window.__handoffObserver.observe(document.getElementById('root'), {
      attributes: true,
      attributeFilter: ['inert'],
      attributeOldValue: true,
    })
  })
}
async function replay(run, scope, info, name) {
  const { page, receipt } = run
  const panel = page.locator(scope)
  await expect(panel).toBeVisible()
  expect((await state(page, scope)).inScope).toBe(true)
  expect(await page.evaluate(() => 'inert' in HTMLElement.prototype)).toBe(true)
  await expect(page.locator('#root')).toHaveAttribute('inert', '')
  await panel.evaluate(async (node) => {
    await Promise.all(
      node
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished)
    )
  })
  await page.screenshot(guardScreenshotOptions({ path: info.outputPath(`${name}-open.png`) }))
  // Independent test oracle: enumerate DOM controls, never import the manager's selector/helper.
  const oracle = await panel.evaluate((node) => {
    const candidates = [
      ...node.querySelectorAll(
        'button, input, textarea, select, a[href], summary, [tabindex], [contenteditable="true"]'
      ),
    ].filter((control) => {
      if (
        control.tabIndex < 0 ||
        control.matches(':disabled') ||
        control.closest('[inert], [hidden], [aria-hidden="true"]') ||
        !control.getClientRects().length
      )
        return false
      for (let parent = control; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility))
          return false
      }
      return true
    })
    candidates.sort((a, b) => {
      if (a.tabIndex === b.tabIndex) return 0
      if (a.tabIndex === 0) return 1
      if (b.tabIndex === 0) return -1
      return a.tabIndex - b.tabIndex
    })
    window.__tabOracle = candidates
    return {
      index: candidates.indexOf(document.activeElement),
      controls: candidates.map(
        (control) =>
          control.getAttribute('data-testid') ||
          control.id ||
          control.getAttribute('aria-label') ||
          control.textContent?.trim() ||
          control.tagName
      ),
    }
  })
  const size = oracle.controls.length
  expect(size, `${name}: natural entry has focusable controls`).toBeGreaterThan(0)
  receipt.steps.push({ name: `${name}-independent-control-oracle`, ...oracle })
  // An integral number of cycles proves wrap, at least two cycles and twenty real presses.
  const count = Math.max(2, Math.ceil(20 / size)) * size
  let index = oracle.index
  for (const key of ['Tab', 'Shift+Tab']) {
    const visited = new Set()
    for (let step = 0; step < count; step++) {
      index = key === 'Tab' ? (index + 1) % size : index <= 0 ? size - 1 : index - 1
      await page.keyboard.press(key)
      const snapshot = await state(page, scope)
      receipt.steps.push({ name, key, step, expectedIndex: index, ...snapshot })
      expect(snapshot.inScope, JSON.stringify(snapshot)).toBe(true)
      expect(
        await page.evaluate(
          (expected) => document.activeElement === window.__tabOracle[expected],
          index
        ),
        `${name} ${key} step ${step}: expected control ${index} (${oracle.controls[index]})`
      ).toBe(true)
      visited.add(index)
      expect(
        await page.evaluate(() => {
          const r = document.activeElement.getBoundingClientRect()
          return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth
        }),
        'keyboard focus is visible in the viewport'
      ).toBe(true)
    }
    expect([...visited].sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, i) => i))
  }
  await page.evaluate(() => document.querySelector('#root button')?.focus())
  expect((await state(page, scope)).inScope).toBe(true)
}
// A runtime prefix alone is insufficient: inspect its structured console argument.
function diagnosticIdentity(observed) {
  const [prefix, entry] = observed.args || []
  if (
    prefix !== `[runtime:${entry?.kind}]` ||
    entry?.error?.name !== 'Error' ||
    entry?.error?.message !== entry?.kind ||
    JSON.stringify(entry?.context) !== JSON.stringify({ errorName: 'Error' })
  )
    return observed
  return { kind: entry.kind, message: entry.error.message, level: entry.level }
}
async function finish(run, info) {
  run.receipt.consoleErrors = await Promise.all(run.errors)
  const expected = info.title.includes('Header keyboard feedback')
    ? ['backup-export-failed', 'weekly-report-markdown-failed'].map((kind) => ({
        kind,
        message: kind,
        level: 'error',
      }))
    : []
  run.receipt.expectedDiagnostics = expected
  try {
    writeFileSync(info.outputPath('replay.json'), JSON.stringify(run.receipt, null, 2))
    await info.attach('overlay replay', {
      path: info.outputPath('replay.json'),
      contentType: 'application/json',
    })
    // Exact order/count: duplicates, unknown runtime kinds and native page errors still fail.
    expect(run.receipt.consoleErrors.map(diagnosticIdentity)).toEqual(expected)
  } finally {
    await run.context.close()
  }
}
async function captureClosed(run, info, name, scope = '#root') {
  run.receipt.steps.push({ name: `${name}-closed`, ...(await state(run.page, scope)) })
  await run.page.screenshot(guardScreenshotOptions({ path: info.outputPath(`${name}-closed.png`) }))
}
async function closed(run, info, name, trigger) {
  await frames(run.page)
  await expect(run.page.locator('#root')).not.toHaveAttribute('inert')
  await expect(trigger).toBeFocused()
  expect(await run.page.evaluate(() => document.body.classList.contains('drawer-open'))).toBe(false)
  run.receipt.steps.push({ name: `${name}-closed`, ...(await state(run.page, '#root')) })
  expect(await run.page.evaluate(() => document.body.style.overflow)).toBe('')
  await run.page.screenshot(guardScreenshotOptions({ path: info.outputPath(`${name}-closed.png`) }))
  await run.page
    .getByTestId(
      run.receipt.viewport.width === 375 ? 'header-mobile-overflow-toggle' : 'tab-holdings'
    )
    .focus()
  await run.page.keyboard.press('Tab')
  expect(
    await run.page.evaluate(
      () => document.activeElement !== document.body && !document.activeElement.closest('[inert]')
    )
  ).toBe(true)
}

test('375: both Header natural entries, close controls, bottom strip, synthetic trigger, stable AT channels', async ({
  browser,
}, info) => {
  const run = await boot(browser, 375),
    { page } = run
  try {
    await page.evaluate(() => {
      window.__status = [
        ...document.querySelectorAll(
          '[data-testid="header-saved-status"],[data-testid="header-price-sync-status"]'
        ),
      ]
    })
    for (const [toggle, scope, close, initial] of [
      [
        'mobile-tabs-more-toggle',
        '[data-testid="mobile-tabs-drawer"]',
        'mobile-tabs-drawer-close',
        'tab-watchlist',
      ],
      [
        'header-mobile-overflow-toggle',
        '[data-testid="header-mobile-actions-drawer"]',
        'header-mobile-actions-close',
        'header-mobile-search',
      ],
    ]) {
      const trigger = page.getByTestId(toggle)
      await trigger.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId(initial)).toBeFocused()
      await replay(run, scope, info, toggle)
      if (toggle === 'mobile-tabs-more-toggle')
        expect(
          await page.evaluate(() => window.__tabOracle.at(-1)?.getAttribute('data-testid'))
        ).toBe('mobile-tabs-drawer-close')
      const box = await page.getByTestId(close).boundingBox()
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      // Walk the verified sequence to close; direct focus would bypass LOCK contract 3.
      const route = await page.evaluate(
        (id) => ({
          current: window.__tabOracle.indexOf(document.activeElement),
          close: window.__tabOracle.indexOf(document.querySelector(`[data-testid="${id}"]`)),
          count: window.__tabOracle.length,
        }),
        close
      )
      expect(route.close).toBeGreaterThanOrEqual(0)
      let current = route.current
      for (let step = 0; current !== route.close && step < route.count; step++) {
        current = (current + 1) % route.count
        await page.keyboard.press('Tab')
        expect(
          await page.evaluate((i) => document.activeElement === window.__tabOracle[i], current)
        ).toBe(true)
      }
      await expect(page.getByTestId(close)).toBeFocused()
      await page.keyboard.press(toggle === 'mobile-tabs-more-toggle' ? 'Enter' : 'Space')
      await closed(run, info, toggle, trigger)
      // Real pointer bottom-strip hit must consume the activation and preserve the current route.
      await trigger.click()
      const url = page.url()
      const hit = await page.evaluate(() =>
        document.elementFromPoint(25, 790)?.getAttribute('data-testid')
      )
      expect(hit).toBe(
        toggle === 'mobile-tabs-more-toggle'
          ? 'header-mobile-tabs-portal'
          : 'header-mobile-actions-portal'
      )
      await page.mouse.click(25, 790)
      expect(page.url()).toBe(url)
      await closed(run, info, `${toggle}-bottom`, trigger)
      await page.evaluate((id) => {
        document.activeElement.blur()
        document
          .querySelector(`[data-testid="${id}"]`)
          .dispatchEvent(new MouseEvent('click', { bubbles: true }))
      }, toggle)
      await expect(page.getByTestId(initial)).toBeFocused()
      await page.keyboard.press('Escape')
      await closed(run, info, `${toggle}-synthetic`, trigger)
    }
    expect(
      await page.evaluate(() =>
        window.__status.every(
          (node) =>
            node.isConnected &&
            node === document.querySelector(`[data-testid="${node.dataset.testid}"]`) &&
            !node.closest('[inert],[aria-hidden="true"]')
        )
      )
    ).toBe(true)
  } finally {
    await finish(run, info)
  }
})

for (const width of [375, 1280]) {
  test(`${width}: AGATE and SPECTRUM thesis handoff restores the actual row registry`, async ({
    browser,
  }, info) => {
    const run = await boot(browser, width),
      { page } = run
    try {
      await page.getByRole('tab', { name: '清單', exact: true }).click()
      await expect(page.locator('[data-testid^="holding-row-"]')).toHaveCount(1)
      for (const [label, id] of [
        ['報紙', 'holdings-glance-agate-row-3443'],
        ['光譜', 'holdings-glance-spectrum-bar-3443'],
      ]) {
        await page.getByRole('tab', { name: label, exact: true }).click()
        const trigger = page.getByTestId(id)
        await trigger.click()
        // On a phone the first tap on a spectrum bar shows its name, the second opens it.
        if (width === 375 && label === '光譜') await trigger.click()
        await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
        await page.getByTestId('holding-drawer-edit-thesis-primary').click()
        await expect(
          page.getByTestId('holding-thesis-quick-form-modal').locator('textarea').first()
        ).toBeFocused()
        await expect(page.locator('#root')).toHaveAttribute('inert', '')
        await page.keyboard.press('Escape')
        await closed(run, info, `thesis-${label}`, trigger)
      }
    } finally {
      await finish(run, info)
    }
  })
}

for (const width of [375, 1280]) {
  test(`${width}: detail, nested CmdK same-page result, resize, navigation parent unmount, thesis handoff, collapsed inert`, async ({
    browser,
  }, info) => {
    const run = await boot(browser, width),
      { page } = run
    try {
      await page.getByRole('tab', { name: '清單', exact: true }).click()
      await expect(page.locator('[data-testid^="holding-row-"]')).toHaveCount(1, { timeout: 30000 })
      await expect(page.getByTestId('holding-row-3443')).toBeVisible()
      const expand = page.getByTestId('holding-row-3443')
      if ((await expand.getAttribute('aria-expanded')) !== 'true') await expand.click()
      await expect(expand).toHaveAttribute('aria-expanded', 'true')
      const trigger = page.getByTestId('holding-expanded-detail-3443')
      await expect(trigger).toBeVisible()
      const collapsed = await page.locator('.holding-acc').evaluateAll((nodes) =>
        nodes.map((node) => ({
          id: node.getAttribute('data-testid'),
          inert: node.getAttribute('inert'),
        }))
      )
      await trigger.focus()
      await page.keyboard.press('Enter')
      const scope = `[data-testid="holding-detail-pane-${width === 375 ? 'mobile' : 'desktop'}"]`
      await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
      await replay(run, scope, info, 'holding-detail')
      if (width === 1280) {
        await page.getByTestId('holding-detail-pane-close-top').focus()
        await page.keyboard.press('Control+k')
        await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
        await expect(page.locator(scope)).not.toHaveAttribute('aria-modal')
        const client = await page.context().newCDPSession(page)
        try {
          const { root } = await client.send('DOM.getDocument')
          const { nodeId } = await client.send('DOM.querySelector', {
            nodeId: root.nodeId,
            selector: scope,
          })
          const { node } = await client.send('DOM.describeNode', { nodeId })
          const { nodes } = await client.send('Accessibility.getPartialAXTree', {
            backendNodeId: node.backendNodeId,
            fetchRelatives: false,
          })
          expect(
            nodes.find((entry) => entry.backendDOMNodeId === node.backendNodeId)?.ignored
          ).toBe(true)
          run.receipt.steps.push({ name: 'underlying-detail-modal-withdrawn', nodes })
        } finally {
          await client.detach()
        }
        await replay(run, '[role="dialog"][aria-label="全局搜尋"]', info, 'cmdk-nested')
        await page.getByRole('combobox', { name: '搜尋內容' }).fill('3443')
        await expect(page.getByRole('option').filter({ hasText: '3443 創意' })).toBeVisible()
        await page.keyboard.press('Enter')
        await frames(page)
        await expect(page.locator(scope)).toBeVisible()
        await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
        await expect(page.locator('#root')).toHaveAttribute('inert', '')
        await expect(page.locator(scope)).toHaveAttribute('aria-modal', 'true')
        await captureClosed(run, info, 'cmdk-nested', scope)
        await page.keyboard.press('Meta+k')
        await page.setViewportSize({ width: 375, height: 812 })
        await replay(run, '[role="dialog"][aria-label="全局搜尋"]', info, 'cmdk-resized-mobile')
        await page.getByRole('combobox', { name: '搜尋內容' }).fill('3443')
        await expect(page.getByRole('option').filter({ hasText: '3443 創意' })).toBeVisible()
        await page.keyboard.press('Enter')
        await frames(page)
        await expect(page.locator('[data-testid="holding-detail-pane-mobile"]')).toContainText(
          '創意'
        )
        expect(
          await page.evaluate(() =>
            Boolean(
              document
                .querySelector('[data-testid="holding-detail-pane-mobile"]')
                .contains(document.activeElement)
            )
          )
        ).toBe(true)
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.keyboard.press('Control+k')
        await page.getByRole('combobox', { name: '搜尋內容' }).fill('情報')
        await page.getByRole('option').filter({ hasText: '頁面' }).click()
        await frames(page)
        await expect(page.locator('#root')).not.toHaveAttribute('inert')
        await expect(page.locator('.cmd-k-fab')).toBeFocused()
        await page.getByTestId('tab-holdings').click()
        // Existing detail URL intentionally reopens the same pane on return to holdings.
        await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible()
        await page.getByTestId('holding-detail-pane-close-top').click()
        await frames(page)
        await page.getByRole('tab', { name: '清單', exact: true }).click()
        const row = page.getByTestId('holding-row-3443')
        if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
        await page.getByTestId('holding-expanded-detail-3443').click()
      }
      await page.getByTestId('holding-detail-pane-close-top').click()
      await closed(run, info, 'detail', page.getByTestId('holding-expanded-detail-3443'))
      expect(
        await page.locator('.holding-acc').evaluateAll((nodes) =>
          nodes.map((node) => ({
            id: node.getAttribute('data-testid'),
            inert: node.getAttribute('inert'),
          }))
        )
      ).toEqual(collapsed)
      await page.getByTestId('holding-expanded-detail-3443').click()
      await page.evaluate(() => {
        window.__unlocks = []
        window.__handoffObserver = new MutationObserver((records) => {
          records.forEach((record, index) => {
            const after =
              index + 1 < records.length
                ? records[index + 1].oldValue
                : record.target.getAttribute('inert')
            if (record.oldValue !== null && after === null)
              window.__unlocks.push({ before: record.oldValue, after })
          })
        })
        window.__handoffObserver.observe(document.getElementById('root'), {
          attributes: true,
          attributeFilter: ['inert'],
          attributeOldValue: true,
        })
      })
      await page.getByTestId('holding-drawer-edit-thesis-primary').click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await replay(run, '[data-testid="holding-thesis-quick-form-modal"]', info, 'thesis')
      expect(await page.evaluate(() => window.__unlocks)).toEqual([])
      await page.evaluate(() => window.__handoffObserver.disconnect())
      await page.keyboard.press('Escape')
      await closed(run, info, 'thesis', page.getByTestId('holding-expanded-detail-3443'))
      if (width === 375) {
        await page.getByTestId('holding-expanded-detail-3443').tap()
        await page.getByTestId('holding-detail-pane-drag-handle').hover()
        const handle = await page.getByTestId('holding-detail-pane-drag-handle').boundingBox()
        await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
        await page.mouse.down()
        await page.mouse.move(handle.x + handle.width / 2, handle.y + 190, { steps: 10 })
        await page.mouse.up()
        await closed(run, info, 'detail-drag', page.getByTestId('holding-expanded-detail-3443'))
        expect(new URL(page.url()).searchParams.has('detail')).toBe(false)
      }
    } finally {
      await finish(run, info)
    }
  })
}

test('native manager boundary harness: zero controls, positive tabindex, owned portals, dynamic nodes, root replacement, nested cleanup and stale restoration', async ({
  page,
  browser,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const errors = []
  const steps = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.route('**/api/**', (route) =>
    route.request().resourceType() === 'script'
      ? route.continue()
      : route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, msgArray: [], snapshots: [] }),
        })
  )
  await page.goto(base)
  await expect(page.getByTestId('header-root')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('pf:auth-session-blocked')))
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await page.evaluate(async () => {
    // No product entry exists for these DOM replacement boundaries.
    const { registerOverlay, ownOverlayPortal } = await import('/src/lib/overlayIsolation.js')
    document.body.innerHTML =
      '<div id="root"><button id="background">背景</button></div><div id="scope" tabindex="-1"><button id="first">首</button><button id="collapsed" style="visibility:collapse">不可見</button><button id="positive" tabindex="1">正</button><button id="last">尾</button></div>'
    window.__release = registerOverlay(() => ({
      container: () => document.getElementById('scope'),
      initialFocus: () => document.getElementById('first'),
      trigger: () => document.getElementById('background'),
    }))
    const portal = document.createElement('div')
    portal.innerHTML = '<button id="owned">owned</button>'
    window.__ownedRelease = ownOverlayPortal(portal)
    document.body.append(portal)
    const rootControl = document.createElement('button')
    rootControl.id = 'owned-root'
    rootControl.textContent = 'owned root'
    window.__ownedRootRelease = ownOverlayPortal(rootControl)
    document.body.append(rootControl)
  })
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#positive')).toBeFocused()
  steps.push({ key: 'Shift+Tab', ...(await state(page, '#scope')) })
  await page.keyboard.press('Tab')
  await expect(page.locator('#first')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('#last')).toBeFocused()
  steps.push({ key: 'Tab-skip-collapsed', ...(await state(page, '#scope')) })
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#first')).toBeFocused()
  steps.push({ key: 'Shift+Tab-skip-collapsed', ...(await state(page, '#scope')) })
  await page.locator('#owned').focus()
  await expect(page.locator('#owned')).toBeFocused()
  steps.push({
    key: 'owned.focus()',
    ...(await state(page, '#owned')),
    owner: '#scope',
    ownedScope: '#owned',
  })
  await page.keyboard.press('Tab')
  await expect(page.locator('#owned-root')).toBeFocused()
  steps.push({
    key: 'Tab-owned-root',
    ...(await state(page, '#owned-root')),
    owner: '#scope',
    ownedScope: '#owned-root',
  })
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#owned')).toBeFocused()
  steps.push({
    key: 'Shift+Tab-owned-root',
    ...(await state(page, '#owned')),
    owner: '#scope',
    ownedScope: '#owned',
  })
  const order = ['positive', 'first', 'last', 'owned', 'owned-root']
  let position = 3 // The owned descendant above is focused.
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let step = 0; step < 20; step++) {
      position = (position + (key === 'Tab' ? 1 : -1) + order.length) % order.length
      await page.keyboard.press(key)
      await expect(page.locator(`#${order[position]}`)).toBeFocused()
      steps.push({
        key,
        step,
        ...(await state(page, `#${order[position]}`)),
        owner: '#scope',
        ownedScope: order[position],
      })
    }
  }
  await page.evaluate(() => {
    const foreign = document.createElement('div')
    foreign.innerHTML = '<button id="foreign">foreign</button>'
    document.body.append(foreign)
    const old = document.getElementById('root')
    const root = document.createElement('div')
    root.id = 'root'
    root.innerHTML = '<button id="replacement">new</button>'
    old.replaceWith(root)
  })
  await expect(page.locator('#root')).toHaveAttribute('inert', '')
  await page.evaluate(() => document.getElementById('replacement').focus())
  await expect(page.locator('#replacement')).not.toBeFocused()
  steps.push({ key: 'replacement.focus()', ...(await state(page, '#scope')) })
  await page.evaluate(() => {
    window.__ownedRelease()
    document.getElementById('owned').parentElement.remove()
    window.__ownedRootRelease()
    document.getElementById('owned-root').remove()
    document.getElementById('scope').replaceChildren()
  })
  await page.keyboard.press('Tab')
  await expect(page.locator('#scope')).toBeFocused()
  steps.push({ key: 'Tab-zero', ...(await state(page, '#scope')) })
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#scope')).toBeFocused()
  steps.push({ key: 'Shift+Tab-zero', ...(await state(page, '#scope')) })
  await page.evaluate(() => {
    window.__release()
    window.__release()
  })
  await frames(page)
  await expect(page.locator('#root')).not.toHaveAttribute('inert')
  expect(errors).toEqual([])
  writeFileSync(
    info.outputPath('boundary.json'),
    JSON.stringify(
      {
        viewport: page.viewportSize(),
        engine: browser.version(),
        steps,
        consoleErrors: errors,
        final: await state(page, '#scope'),
      },
      null,
      2
    )
  )
  await info.attach('boundary', {
    body: JSON.stringify({
      viewport: page.viewportSize(),
      engine: browser.version(),
      steps,
      consoleErrors: errors,
      final: await state(page, '#scope'),
    }),
    contentType: 'application/json',
  })
})

for (const width of [375, 1280]) {
  test(`${width}: portfolio dialog and onboarding nested from Header, watchlist editor, trade disclaimer natural consumers`, async ({
    browser,
  }, info) => {
    const run = await boot(browser, width),
      { page } = run
    try {
      const mobile = width === 375
      if (mobile) {
        await page.getByTestId('header-mobile-overflow-toggle').click()
        await monitorIsolation(page)
        const create = page.getByRole('button', { name: '＋ 新組合', exact: true })
        await create.click()
        await replay(run, '[role="dialog"][aria-label="建立新組合"]', info, 'portfolio-create')
        await page.keyboard.press('Escape')
        await frames(page)
        if (mobile) {
          await expect(page.getByTestId('header-mobile-actions-drawer')).toBeVisible()
          await expect(create).toBeFocused()
          await expect(page.locator('#root')).toHaveAttribute('inert', '')
        } else await expect(create).toBeFocused()
        await captureClosed(
          run,
          info,
          'portfolio-create',
          '[data-testid="header-mobile-actions-drawer"]'
        )
        await create.evaluate((node) => {
          document.activeElement.blur()
          node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        })
        await expect(
          page.getByRole('dialog', { name: '建立新組合' }).locator('input').first()
        ).toBeFocused()
        await page.keyboard.press('Escape')
        await frames(page)
        await expect(create).toBeFocused()
        expect(await page.evaluate(() => window.__unlocks)).toEqual([])
        await page.getByRole('button', { name: '管理組合', exact: true }).click()
        for (const [label, title] of [
          ['改名', '重新命名組合'],
          ['刪除', '刪除組合'],
        ]) {
          const trigger = page.getByRole('button', { name: label, exact: true }).first()
          await trigger.click()
          await replay(run, `[role="dialog"][aria-label="${title}"]`, info, `portfolio-${label}`)
          await page.keyboard.press('Escape')
          await frames(page)
          await expect(trigger).toBeFocused()
          await expect(page.getByTestId('header-mobile-actions-drawer')).toBeVisible()
          await expect(page.locator('#root')).toHaveAttribute('inert', '')
          await captureClosed(
            run,
            info,
            `portfolio-${label}`,
            '[data-testid="header-mobile-actions-drawer"]'
          )
        }
        expect(await page.evaluate(() => window.__unlocks)).toEqual([])
        await page.getByTestId('onboarding-help').click()
        await replay(run, '[role="dialog"][aria-labelledby="onboarding-title"]', info, 'onboarding')
        await page.keyboard.press('Escape')
        await frames(page)
        await expect(page.getByTestId('onboarding-help')).toBeFocused()
        await captureClosed(run, info, 'onboarding', '[data-testid="header-mobile-actions-drawer"]')
        expect(await page.evaluate(() => window.__unlocks)).toEqual([])
        await page.evaluate(() => window.__handoffObserver.disconnect())
        await page.keyboard.press('Escape')
      } else {
        // No desktop launcher is rendered: use the real mobile entry, then resize the live tour.
        await page.setViewportSize({ width: 375, height: 812 })
        await page.getByTestId('header-mobile-overflow-toggle').click()
        await page.getByTestId('onboarding-help').click()
        await page.setViewportSize({ width: 1280, height: 900 })
        await replay(
          run,
          '[role="dialog"][aria-labelledby="onboarding-title"]',
          info,
          'onboarding-natural-resize'
        )
        await page.keyboard.press('Escape')
        await frames(page)
        await captureClosed(run, info, 'onboarding-natural-resize')
        // Desktop has no new/manager launch buttons. Open the real mobile controls,
        // resize each live dialog, and verify its desktop scope plus persistent-main fallback.
        for (const [label, title] of [
          ['＋ 新組合', '建立新組合'],
          ['改名', '重新命名組合'],
          ['刪除', '刪除組合'],
        ]) {
          await page.setViewportSize({ width: 375, height: 812 })
          const toggle = page.getByTestId('header-mobile-overflow-toggle')
          // matchMedia updates React after setViewportSize; wait for the actual mode render.
          await expect(toggle).toBeVisible()
          if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
          if (
            label !== '＋ 新組合' &&
            !(await page.getByRole('button', { name: label, exact: true }).count())
          )
            await page.getByRole('button', { name: '管理組合', exact: true }).click()
          await page.getByRole('button', { name: label, exact: true }).first().click()
          await page.setViewportSize({ width: 1280, height: 900 })
          await replay(
            run,
            `[role="dialog"][aria-label="${title}"]`,
            info,
            `portfolio-resized-${label}`
          )
          await page.keyboard.press('Escape')
          await frames(page)
          await expect(page.locator('#root')).not.toHaveAttribute('inert')
          // The mobile trigger was removed by Header's actual mode render.
          await expect(page.locator('.app-shell.route-content')).toBeFocused()
          await captureClosed(run, info, `portfolio-resized-${label}`)
        }
      }
      await frames(page)
      // The actual navigation entry, not a standalone modal fixture.
      if (mobile) await page.getByTestId('mobile-tabs-more-toggle').click()
      await page.getByTestId('tab-watchlist').click()
      const add = page.getByRole('button', { name: /新增觀察股|新增觀察/ }).first()
      await add.click()
      await replay(run, '[data-testid="watchlist-editor-card"]', info, 'watchlist')
      await page.keyboard.press('Escape')
      await frames(page)
      await expect(add).toBeFocused()
      await expect(page.locator('#root')).not.toHaveAttribute('inert')
      await captureClosed(run, info, 'watchlist')
      if (mobile) await page.getByTestId('mobile-tabs-more-toggle').click()
      await page.getByTestId('tab-trade').click()
      await replay(run, '[data-testid="trade-disclaimer-dialog"]', info, 'trade-disclaimer')
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('trade-disclaimer-checkbox')).toBeFocused()
      await page.getByTestId('trade-disclaimer-cancel-btn').click()
      await frames(page)
      await expect(page.locator('#root')).not.toHaveAttribute('inert')
      await captureClosed(run, info, 'trade-disclaimer')
    } finally {
      await finish(run, info)
    }
  })
}

for (const width of [375, 1280]) {
  test(`${width}: information natural event trigger, nested palette, cold daily navigation`, async ({
    browser,
  }, info) => {
    const run = await boot(browser, width, 'news?newsView=timeline&window=all'),
      { page } = run
    try {
      // Explicit page navigation preserves the query-selected timeline.
      await page.getByTestId('tab-news').click()
      const timeline = page.getByRole('button', { name: /時間軸/ }).first()
      if (await timeline.count()) await timeline.click()
      const trigger = page.locator('.event-card').first()
      await expect(trigger).toBeVisible()
      await trigger.focus()
      await page.keyboard.press('Enter')
      await expect(page.getByTestId('information-event-drawer')).toBeFocused()
      await replay(run, '[data-testid="information-event-drawer"]', info, 'information')
      if (width === 1280) {
        await page.getByTestId('information-event-drawer-close').focus()
        await page.keyboard.press('Control+k')
        await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
        await page.keyboard.press('Escape')
        await frames(page)
        await expect(page.getByTestId('information-event-drawer-close')).toBeFocused()
        await expect(page.locator('#root')).toHaveAttribute('inert', '')
      }
      await page.getByTestId('information-event-drawer-close').click()
      await closed(run, info, 'information', trigger)
      await trigger.evaluate((node) => {
        document.activeElement.blur()
        node.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      await expect(page.getByTestId('information-event-drawer')).toBeFocused()
      let delayed = false
      await page.route('**/src/components/reports/DailyReportPanel.jsx*', async (route) => {
        delayed = true
        await new Promise((resolve) => setTimeout(resolve, 1500))
        await route.continue()
      })
      await page.getByRole('button', { name: /查看收盤分析/ }).click()
      await frames(page)
      await expect(page.locator('.app-shell.route-content')).toBeFocused()
      await page.waitForTimeout(1800)
      await frames(page)
      await expect(page.locator('.app-shell.route-content')).toBeFocused()
      expect(delayed, 'cold daily module was genuinely intercepted').toBe(true)
    } finally {
      await finish(run, info)
    }
  })
}

test('auth replacement releases detail and stale restoration; login controls retain focus and pointer', async ({
  browser,
}, info) => {
  const run = await boot(browser, 1280),
    { page } = run
  try {
    await page.getByRole('tab', { name: '清單', exact: true }).click()
    await expect(page.locator('[data-testid^="holding-row-"]')).toHaveCount(1)
    const row = page.getByTestId('holding-row-3443')
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
    await page.getByTestId('holding-expanded-detail-3443').click()
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('pf:auth-session-blocked')))
    await frames(page)
    await expect(page.locator('#root')).not.toHaveAttribute('inert')
    const alert = page.getByRole('alertdialog')
    await expect(alert).toBeVisible()
    const button = alert.getByRole('button').first()
    await button.focus()
    await expect(button).toBeFocused()
    const hit = await button.evaluate((node) => {
      const r = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(hit).toBe(true)
    await page.screenshot(guardScreenshotOptions({ path: info.outputPath('auth-replacement.png') }))
    run.receipt.steps.push({ name: 'auth-alert', ...(await state(page, '[role="alertdialog"]')) })
    // App's AuthSessionBoundary uses window.location.reload; the document is localhost.
    const origin = new URL(base).origin
    const localDocument = page.waitForResponse(
      (response) =>
        response.request().isNavigationRequest() &&
        response.request().frame() === page.mainFrame() &&
        new URL(response.url()).origin === origin &&
        response.status() === 200
    )
    await button.click()
    await localDocument
    await expect(page.getByTestId('header-root')).toBeVisible({ timeout: 30000 })
    expect(new URL(page.url()).origin).toBe(origin)
    run.receipt.steps.push({ name: 'auth-local-pointer-retry', ...(await state(page, '#root')) })
    await page.screenshot(guardScreenshotOptions({ path: info.outputPath('auth-local-retry.png') }))
  } finally {
    await finish(run, info)
  }
})

// Separate natural-entry witnesses supplement the unchanged mutation oracles above.
for (const width of [375, 1280]) {
  test(`${width}: blocking parents natural palette result and cross-mode cancellation`, async ({
    browser,
  }, info) => {
    for (const parent of ['holding', 'information']) {
      const run = await boot(
        browser,
        width,
        parent === 'holding' ? 'holdings' : 'news?newsView=timeline&window=all'
      )
      const { page } = run
      const { mkdirSync } = await import('node:fs')
      mkdirSync(info.outputPath(parent), { recursive: true })
      const evidence = {
        title: info.title,
        outputPath: (...parts) => info.outputPath(parent, ...parts),
        attach: (name, options) => info.attach(`${parent} ${name}`, options),
      }
      const parentSelector = () =>
        parent === 'holding'
          ? `[data-testid="holding-detail-pane-${page.viewportSize().width === 375 ? 'mobile' : 'desktop'}"]`
          : '[data-testid="information-event-drawer"]'
      const close = page.getByTestId(
        parent === 'holding' ? 'holding-detail-pane-close-top' : 'information-event-drawer-close'
      )
      try {
        if (parent === 'holding') {
          await page.getByRole('tab', { name: '清單', exact: true }).click()
          const row = page.getByTestId('holding-row-3443')
          await expect(row).toBeVisible()
          if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
          await page.getByTestId('holding-expanded-detail-3443').click()
        } else {
          await page.getByTestId('tab-news').click()
          await page
            .getByRole('button', { name: /時間軸/ })
            .first()
            .click()
          await page.locator('.event-card').first().click()
        }
        await expect(page.locator(parentSelector())).toBeVisible()
        if (width === 375 && parent === 'holding') {
          // No product entry creates this parent/other-modal combination; manager boundary only.
          await page.evaluate(async () => {
            // Vite HMR versions module URLs after mutation; join the app's actual singleton.
            const moduleURLs = [
              ...new Set(
                performance
                  .getEntriesByType('resource')
                  .map((entry) => entry.name)
                  .filter((url) => new URL(url).pathname === '/src/lib/overlayIsolation.js')
              ),
            ]
            if (moduleURLs.length !== 1) throw new Error('Expected one loaded app overlay manager')
            const { registerOverlay, getOverlayDialogs } =
              await import('/tests/e2e/support/overlayBoundaryHarness.mjs')
            if (!getOverlayDialogs().at(-1)?.matches('[data-testid="holding-detail-pane-mobile"]'))
              throw new Error('Boundary harness must join the active product manager')
            window.__shortcutManagerURL = moduleURLs[0]
            const node = document.createElement('div')
            node.setAttribute('role', 'dialog')
            node.setAttribute('data-testid', 'shortcut-blocker')
            node.style.cssText = 'position:fixed;inset:20px;z-index:99999;background:white'
            node.innerHTML = '<button>Boundary blocker</button>'
            document.body.append(node)
            window.__shortcutBlocker = () => {
              window.__shortcutRelease()
              node.remove()
            }
            window.__shortcutRelease = registerOverlay(() => ({ container: () => node }))
          })
          await page.keyboard.press('Control+k')
          await expect(page.getByRole('combobox', { name: '搜尋內容' })).toHaveCount(0)
          await expect(page.getByRole('button', { name: 'Boundary blocker' })).toBeFocused()
          run.receipt.steps.push({
            name: 'other-top-modal-refuses-shortcut',
            managerModuleURL: await page.evaluate(() => window.__shortcutManagerURL),
            ...(await state(page, '[data-testid="shortcut-blocker"]')),
          })
          await page.evaluate(() => window.__shortcutBlocker())
          await frames(page)
        }
        await close.focus()
        await page.keyboard.press('Control+k')
        await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
        await replay(
          run,
          '[role="dialog"][aria-label="全局搜尋"]',
          evidence,
          'palette-natural-parent'
        )
        await page
          .getByRole('combobox', { name: '搜尋內容' })
          .fill(parent === 'holding' ? '3443' : '情報')
        if (parent === 'holding') {
          await expect(page.getByRole('option').filter({ hasText: '3443 創意' })).toBeVisible()
          await page.keyboard.press('Enter')
        } else await page.getByRole('option').filter({ hasText: '頁面' }).click()
        await frames(page)
        await expect(page.locator(parentSelector())).toBeVisible()
        await expect(close).toBeFocused()
        await expect(page.locator('#root')).toHaveAttribute('inert', '')
        await captureClosed(run, evidence, 'palette-natural-parent', parentSelector())

        // The old DOM trigger itself determines whether mode switching removed it.
        // Expected targets are the exact original close control or the current parent container.
        if (width === 375) {
          // Preserve the DOM launcher whose restoration may still be pending at reopen.
          await page.evaluate(() => {
            window.__rapidPendingLauncher = document.activeElement
          })
          await page.keyboard.press('Control+k')
          await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
          await page.evaluate(() => {
            // Observe DOM focus until the new palette takes ownership. A pending
            // restoration may still change the opener after keydown.
            window.__rapidReopen = { opener: null, captures: 0, scopeEntries: 0 }
            const capture = (event) => {
              if (!event.metaKey || event.key.toLowerCase() !== 'k') return
              window.__rapidReopen.opener = event.target
              window.__rapidReopen.captures += 1
              window.removeEventListener('keydown', capture, true)
            }
            const handoff = (event) => {
              if (window.__rapidReopen.captures !== 1) return
              if (event.target.closest('[role="dialog"][aria-label="全局搜尋"]')) {
                window.__rapidReopen.scopeEntries += 1
                document.removeEventListener('focusin', handoff, true)
              } else window.__rapidReopen.opener = event.target
            }
            window.addEventListener('keydown', capture, true)
            document.addEventListener('focusin', handoff, true)
          })
          await page.keyboard.press('Control+k')
          await page.keyboard.press('Meta+k')
          await frames(page)
          await expect(page.getByRole('combobox', { name: '搜尋內容' })).toBeFocused()
          await page.keyboard.press('Meta+k')
          await frames(page)
          // Expected identity comes from the DOM handoff, not the product manager.
          const rapidFocus = await page.evaluate((selector) => {
            const parent = document.querySelector(selector)
            const observed = window.__rapidReopen
            const opener = observed.opener
            const available = (node) =>
              Boolean(
                node instanceof HTMLElement &&
                node.isConnected &&
                parent?.contains(node) &&
                node.matches(
                  'a[href],button,input,textarea,select,[tabindex],summary,[contenteditable="true"]'
                ) &&
                (node.tabIndex >= 0 || node.getAttribute('tabindex') === '-1') &&
                !node.matches(':disabled') &&
                !node.closest('[inert],[hidden],[aria-hidden="true"]') &&
                node.getClientRects().length > 0 &&
                getComputedStyle(node).visibility === 'visible'
              )
            const pendingLauncher = window.__rapidPendingLauncher
            const expected = available(opener)
              ? opener
              : available(pendingLauncher)
                ? pendingLauncher
                : parent
            const active = document.activeElement
            return {
              captures: observed.captures,
              scopeEntries: observed.scopeEntries,
              opener: opener?.getAttribute('data-testid') || opener?.tagName,
              pendingLauncher:
                pendingLauncher?.getAttribute('data-testid') || pendingLauncher?.tagName,
              expected: expected?.getAttribute('data-testid') || expected?.tagName,
              active: active?.getAttribute('data-testid') || active?.tagName,
              valid: available(expected) && active === expected,
            }
          }, parentSelector())
          run.receipt.steps.push({
            name: 'rapid-shortcut-reopen',
            ...rapidFocus,
            ...(await state(page, parentSelector())),
          })
          expect(rapidFocus, JSON.stringify(rapidFocus)).toMatchObject({
            captures: 1,
            scopeEntries: 1,
            valid: true,
          })
          await expect(page.locator('#root')).toHaveAttribute('inert', '')
        }
        const original = await page.evaluateHandle(() => document.activeElement)
        await page.keyboard.press('Meta+k')
        await page.setViewportSize({
          width: width === 375 ? 1280 : 375,
          height: width === 375 ? 900 : 812,
        })
        await expect(page.locator(parentSelector())).toBeVisible()
        await replay(
          run,
          '[role="dialog"][aria-label="全局搜尋"]',
          evidence,
          'palette-cross-mode-parent'
        )
        await page.keyboard.press('Escape')
        await frames(page)
        const connected = await original.evaluate((node) => node.isConnected)
        if (connected)
          expect(await original.evaluate((node) => document.activeElement === node)).toBe(true)
        else await expect(page.locator(parentSelector())).toBeFocused()
        await expect(page.locator('#root')).toHaveAttribute('inert', '')
        run.receipt.steps.push({
          name: 'cross-mode-original-trigger',
          connected,
          expected: connected ? 'original close control' : parentSelector(),
          ...(await state(page, parentSelector())),
        })
        await captureClosed(run, evidence, 'palette-cross-mode-parent', parentSelector())
        await close.click()
        await frames(page)
        await expect(page.locator('#root')).not.toHaveAttribute('inert')
        await captureClosed(run, evidence, 'parent-final')
      } finally {
        await finish(run, evidence)
      }
    }
  })
}

test('native pending-owner handoff preserves exact launchers and parent fallback', async ({
  page,
}, info) => {
  // Manager boundary only: no product entry can deterministically hold two commits in one task.
  const url = `${base}/overlay-handoff-witness`
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Overlay handoff</title>',
    })
  )
  await page.goto(url)
  const receipts = []
  for (const scenario of ['pending', 'active', 'removed', 'disabled', 'hidden', 'settled']) {
    await page.evaluate(async (scenario) => {
      const { registerOverlay } = await import('/src/lib/overlayIsolation.js')
      document.body.innerHTML =
        '<div id="root"><button>Background</button></div><div id="parent" tabindex="-1"><button id="initial">Initial</button><button id="launcher">Launcher</button><button id="new-target">New target</button></div><div id="first"><button>First child</button></div><div id="second"><button>Second child</button></div>'
      const parent = document.getElementById('parent')
      const launcher = document.getElementById('launcher')
      const target = document.getElementById('new-target')
      const releaseParent = registerOverlay(() => ({
        container: () => parent,
        initialFocus: () => document.getElementById('initial'),
      }))
      launcher.focus()
      if (document.activeElement !== launcher) throw new Error('Noninitial launcher must own focus')
      const releaseFirst = registerOverlay(() => ({
        container: () => document.getElementById('first'),
      }))
      releaseFirst()
      document.getElementById('first').remove()
      if (document.activeElement !== document.body)
        throw new Error('Pending handoff must start at BODY')
      if (scenario === 'removed') launcher.remove()
      if (scenario === 'disabled') launcher.disabled = true
      if (scenario === 'hidden') launcher.hidden = true
      window.__pendingHandoff = {
        expected: ['removed', 'disabled', 'hidden'].includes(scenario)
          ? parent
          : scenario === 'active'
            ? target
            : launcher,
        releaseParent,
      }
      window.__startSuccessor = () => {
        if (scenario === 'active') target.focus()
        const releaseSecond = registerOverlay(() => ({
          container: () => document.getElementById('second'),
        }))
        releaseSecond()
        document.getElementById('second').remove()
      }
      // One browser task prevents rAF or MutationObserver from repairing the missing launcher.
      if (scenario !== 'settled') window.__startSuccessor()
    }, scenario)
    if (scenario === 'settled') {
      await frames(page)
      await expect(page.locator('#launcher')).toBeFocused()
      await page.evaluate(() => window.__startSuccessor())
    }
    await frames(page)
    const receipt = await page.evaluate(() => ({
      expected: window.__pendingHandoff.expected.id,
      actual: document.activeElement.id,
      exactIdentity: document.activeElement === window.__pendingHandoff.expected,
      rootInert: document.getElementById('root').inert,
    }))
    receipts.push({ scenario, ...receipt })
    expect(receipt, JSON.stringify({ scenario, ...receipt })).toMatchObject({
      exactIdentity: true,
      rootInert: true,
    })
    await page.evaluate(() => window.__pendingHandoff.releaseParent())
    await frames(page)
    await expect(page.locator('#root')).not.toHaveAttribute('inert')
  }
  await info.attach('pending-owner DOM identities', {
    body: JSON.stringify(receipts, null, 2),
    contentType: 'application/json',
  })
})

for (const width of [375, 1280]) {
  test(`${width}: history reopen has no row trigger and returns to LOCK panel fallback`, async ({
    browser,
  }, info) => {
    const run = await boot(browser, width),
      { page } = run
    try {
      await page.getByRole('tab', { name: '清單', exact: true }).click()
      const row = page.getByTestId('holding-row-3443')
      await expect(row).toBeVisible({ timeout: 30000 })
      if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
      const trigger = page.getByTestId('holding-expanded-detail-3443')
      await trigger.click()
      const close = page.getByTestId('holding-detail-pane-close-top')
      await expect(close).toBeFocused()
      expect(await close.evaluate((node) => node.matches(':focus-visible'))).toBe(true)
      await page.goBack()
      await expect(close).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await page.goForward()
      await expect(close).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.locator('#root')).not.toHaveAttribute('inert')
      await expect(page.getByTestId('holdings-panel-with-rail')).toBeFocused()
      await captureClosed(run, info, 'history-fallback')
      // A subsequent explicit activation must establish a fresh row-return opening.
      await trigger.click()
      await expect(close).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
    } finally {
      await finish(run, info)
    }
  })
}
