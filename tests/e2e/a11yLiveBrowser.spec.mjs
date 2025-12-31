// @ts-check
import { expect, test } from '@playwright/test'
import { PORTFOLIO_BASE_URL } from './support/qaHelpers.mjs'

/**
 * Evidence boundary (tier 2: live browser accessibility tree):
 * Playwright ARIA snapshots exercise a real browser's computed accessibility
 * tree and the pointer test below sends a real mouse event. They do NOT run
 * VoiceOver, JAWS, or NVDA and therefore do NOT prove that any screen reader
 * spoke an announcement, chose the expected queue priority, or behaved the
 * same across AT/browser combinations. Those outcomes remain tier-3 real-AT
 * smoke-test follow-ups.
 *
 * Local run pattern (same source-harness approach as dailyLiveRegion.spec.mjs):
 *   npm run dev
 *   PORTFOLIO_BASE_URL=http://127.0.0.1:3002 \
 *     npx playwright test tests/e2e/a11yLiveBrowser.spec.mjs --project=chromium
 */

const SERVICE_BANNER = {
  kind: 'service',
  headline: '資料源暫時卡住',
  body: '系統先沿用前一版數字。',
  action: 'retry',
  actionLabel: '重新檢查',
}

const AUTH_BANNER = {
  kind: 'auth',
  headline: '登入已失效',
  body: '需要重新登入。',
  action: 'login',
  actionLabel: '前往登入',
}

const RESULTS = [
  { id: 'r1', title: '台積電', subtitle: '2330', source: '持股' },
  { id: 'r2', title: '聯發科', subtitle: '2454', source: '持股' },
  { id: 'r3', title: '籌碼', subtitle: '頁面', source: '指令' },
]

const baseUrl = new URL(PORTFOLIO_BASE_URL)
const isLocalBaseUrl = ['127.0.0.1', 'localhost'].includes(baseUrl.hostname)

// This spec imports source modules from the same local Vite process it tests.
// Trace/video files are normally written inside the worktree, where Vite sees
// them and reloads the harness mid-test. Keep this one deterministic by not
// creating those watched artifacts.
test.use({ trace: 'off', video: 'off' })

function readDepHash(source, depFile) {
  const escaped = depFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`${escaped}\\.js\\?v=([a-zA-Z0-9_-]+)`))
  if (!match) throw new Error(`Unable to resolve Vite dep hash for ${depFile}`)
  return match[1]
}

async function readViteSource(page, path) {
  const response = await page.request.get(new URL(path, PORTFOLIO_BASE_URL).toString())
  if (!response.ok()) throw new Error(`Unable to read ${path}: ${response.status()}`)
  return response.text()
}

async function stubApis(page) {
  await page.route('**/api/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{}',
    })
  })
}

async function mountA11yHarness(page) {
  await stubApis(page)
  await page.goto(PORTFOLIO_BASE_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  })

  const [bannerSource, mainSource] = await Promise.all([
    readViteSource(page, '/src/components/common/UpstreamHealthBanner.jsx'),
    readViteSource(page, '/src/main.jsx'),
  ])
  const reactHash = readDepHash(bannerSource, 'react')
  const reactDomClientHash = readDepHash(mainSource, 'react-dom_client')

  await page.evaluate(() => {
    document.body.innerHTML = '<div id="round-3-a11y-harness"></div>'
    document.body.className = ''
    document.body.style.overflow = ''
    document.documentElement.style.overflow = ''

    let nextFrameId = 1
    const queuedFrames = new Map()

    window.requestAnimationFrame = (callback) => {
      const frameId = nextFrameId
      nextFrameId += 1
      queuedFrames.set(frameId, callback)
      return frameId
    }
    window.cancelAnimationFrame = (frameId) => {
      queuedFrames.delete(frameId)
    }
    window.__ROUND_3_PENDING_FRAME_COUNT__ = () => queuedFrames.size
    window.__ROUND_3_FLUSH_FRAME__ = () => {
      const callbacks = Array.from(queuedFrames.values())
      queuedFrames.clear()
      const frameTime = performance.now()
      for (const callback of callbacks) callback(frameTime)
      return callbacks.length
    }
  })

  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactDomClientHash}";
      import { OverlayProvider } from "/src/components/common/AppOverlay.jsx";
      import CmdKPalette from "/src/components/common/CmdKPalette.jsx";
      import { UpstreamHealthBanner } from "/src/components/common/UpstreamHealthBanner.jsx";

      const { StrictMode, createElement: h, useEffect, useState } = React;
      const { createRoot } = ReactDOMClient;
      const serviceBanner = ${JSON.stringify(SERVICE_BANNER)};
      const authBanner = ${JSON.stringify(AUTH_BANNER)};
      const results = ${JSON.stringify(RESULTS)};

      function Harness() {
        const [banner, setBanner] = useState(serviceBanner);
        const [open, setOpen] = useState(true);
        const [query, setQuery] = useState("test");
        const [activeIndex, setActiveIndex] = useState(0);
        const [selectedTitle, setSelectedTitle] = useState("");

        useEffect(() => {
          window.__ROUND_3_SET_BANNER__ = (kind) => {
            setBanner(kind === "auth" ? authBanner : serviceBanner);
          };
          window.__ROUND_3_HARNESS_READY__ = true;
        }, []);

        return h(
          OverlayProvider,
          null,
          h(
            "main",
            { "aria-label": "Round 3 accessibility browser harness" },
            h(UpstreamHealthBanner, {
              banner,
              onRetryAll: () => {},
              enableLogin: true,
              loginHref: "/login",
            }),
            h(
              "p",
              { role: "note", "aria-label": "Palette selection result" },
              selectedTitle ? \`已選擇 \${selectedTitle}\` : "尚未選擇"
            ),
            h(CmdKPalette, {
              open,
              query,
              results,
              activeIndex,
              onQueryChange: setQuery,
              onKeyDown: () => {},
              onHoverItem: setActiveIndex,
              onSelectItem: (item) => {
                setSelectedTitle(item.title);
                setOpen(false);
              },
              onClose: () => setOpen(false),
            })
          )
        );
      }

      createRoot(document.getElementById("round-3-a11y-harness")).render(
        h(StrictMode, null, h(Harness))
      );
    `,
  })

  await page.waitForFunction(
    () => window.__ROUND_3_HARNESS_READY__ === true && window.__ROUND_3_PENDING_FRAME_COUNT__() > 0,
    null,
    { polling: 10 }
  )
}

async function flushAnnouncementFrame(page) {
  const flushedFrameCount = await page.evaluate(() => window.__ROUND_3_FLUSH_FRAME__())
  expect(flushedFrameCount).toBeGreaterThan(0)
}

test('tier-2 browser tree and real pointer lock live regions + CmdK semantics', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Round 3 tier-2 contract is pinned to Chromium AX output')
  test.skip(!isLocalBaseUrl, 'Set PORTFOLIO_BASE_URL to the local Vite server for source testing')

  await mountA11yHarness(page)

  const politeRegion = page.getByRole('status')
  const assertiveRegion = page.getByRole('alert')
  await expect(politeRegion).toHaveCount(1)
  await expect(assertiveRegion).toHaveCount(1)

  // 1. The browser accessibility tree sees permanent empty regions before
  // the deliberately gated requestAnimationFrame publishes initial content.
  const initialPoliteTree = (await politeRegion.ariaSnapshot()).trim()
  const initialAssertiveTree = (await assertiveRegion.ariaSnapshot()).trim()
  expect(initialPoliteTree).toBe('- status')
  expect(initialAssertiveTree).toBe('- alert')

  await flushAnnouncementFrame(page)
  await expect
    .poll(() => politeRegion.ariaSnapshot())
    .toContain('資料源暫時卡住 系統先沿用前一版數字。')
  const servicePoliteTree = (await politeRegion.ariaSnapshot()).trim()
  expect(servicePoliteTree).toContain('- status: 資料源暫時卡住 系統先沿用前一版數字。')
  expect((await assertiveRegion.ariaSnapshot()).trim()).toBe('- alert')

  // 2. service → auth clears the old status tree first, keeps both roles
  // fixed, then publishes only the new alert text in the following frame.
  await page.evaluate(() => window.__ROUND_3_SET_BANNER__('auth'))
  await page.waitForFunction(() => window.__ROUND_3_PENDING_FRAME_COUNT__() > 0, null, {
    polling: 10,
  })
  await expect.poll(() => politeRegion.ariaSnapshot()).toBe('- status')
  expect((await assertiveRegion.ariaSnapshot()).trim()).toBe('- alert')

  await flushAnnouncementFrame(page)
  await expect.poll(() => assertiveRegion.ariaSnapshot()).toContain('登入已失效 需要重新登入。')
  const switchedPoliteTree = (await politeRegion.ariaSnapshot()).trim()
  const switchedAssertiveTree = (await assertiveRegion.ariaSnapshot()).trim()
  expect(switchedPoliteTree).toBe('- status')
  expect(switchedAssertiveTree).toContain('- alert: 登入已失效 需要重新登入。')
  expect(`${switchedPoliteTree}\n${switchedAssertiveTree}`).not.toContain('資料源暫時卡住')

  // 3. CmdK's combobox/listbox/options are present in the computed browser
  // accessibility tree. The aria-activedescendant value equals the id of a
  // real role=option node that is selected in that tree.
  const dialog = page.getByRole('dialog', { name: '全局搜尋' })
  const combobox = page.getByRole('combobox', { name: '搜尋內容' })
  const listbox = page.getByRole('listbox', { name: '搜尋結果' })
  await expect(dialog).toBeVisible()
  const paletteTree = await dialog.ariaSnapshot()
  expect(paletteTree).toContain('- combobox "搜尋內容" [expanded]')
  expect(paletteTree).toContain('- listbox "搜尋結果":')
  expect(paletteTree).toContain('- option "台積電 2330 持股" [selected]')

  const activeDescendantId = await combobox.getAttribute('aria-activedescendant')
  expect(activeDescendantId).toBeTruthy()
  const activeOption = page.getByRole('option', { name: '台積電 2330 持股', exact: true })
  await expect(activeOption).toHaveCount(1)
  expect(await activeOption.getAttribute('id')).toBe(activeDescendantId)
  const activeOptionTree = (await activeOption.ariaSnapshot()).trim()
  expect(activeOptionTree).toBe('- option "台積電 2330 持股" [selected]')
  expect(await listbox.ariaSnapshot()).toContain(activeOptionTree)

  // 4. The palette is portaled to body; elementFromPoint resolves the actual
  // option at its center; page.mouse.click sends a real pointer event and the
  // selection completes instead of being swallowed by the overlay.
  const paletteIsPortaledToBody = await dialog.evaluate(
    (element) => element.closest('[data-overlay-kind="blocking"]')?.parentElement === document.body
  )
  expect(paletteIsPortaledToBody).toBe(true)

  const pointerTarget = page.getByRole('option', { name: '聯發科 2454 持股', exact: true })
  const targetBox = await pointerTarget.boundingBox()
  expect(targetBox).not.toBeNull()
  const targetCenter = {
    x: targetBox.x + targetBox.width / 2,
    y: targetBox.y + targetBox.height / 2,
  }
  const hitRole = await page.evaluate(({ x, y }) => {
    return document.elementFromPoint(x, y)?.closest('[role]')?.getAttribute('role') || ''
  }, targetCenter)
  expect(hitRole).toBe('option')

  await page.mouse.click(targetCenter.x, targetCenter.y)
  await expect(dialog).toHaveCount(0)
  const selectionResult = page.getByRole('note', { name: 'Palette selection result' })
  const selectionTree = (await selectionResult.ariaSnapshot()).trim()
  expect(selectionTree).toContain('已選擇 聯發科')

  console.log(
    '[tier-2 a11y evidence]',
    JSON.stringify(
      {
        initialPoliteTree,
        initialAssertiveTree,
        servicePoliteTree,
        switchedPoliteTree,
        switchedAssertiveTree,
        activeOptionTree,
        pointerHitRole: hitRole,
        selectionTree,
      },
      null,
      2
    )
  )
})
