# 2026-06-04 Drawer Invariant Matrix · W3 Lane B J reference

**狀態**: ✅ ratified (per workflow-discipline.md §5 gap 13 「blocker for J PR」· J PR 開前必寫到本檔)
**Owner**: Claude (architecture) + Codex (Playwright e2e probe)
**範圍**: 所有 drawer/modal/portal PR (Phase 1 Lane B J + Phase 2 F-1 → F-2 → F-3 → F-4 → F-6) 必 replay 本檔 6 invariants
**Referenced by**: `docs/decisions/2026-06-04-workflow-discipline.md` §3 Class B regression-safety · §5 gap 13 · §8 Phase 2 drawer owner lock

## 0 · 為何寫這份

W1-A R3 thesis hoist (PR #331) 经过 12 modal tests + 10/10/10 mutual QA · live VM 4/5 FAIL (per `feedback_unit_tests_miss_pointer_events`). JSDOM 抓不到 pointer/scroll/focus 真行为 · 必须有 explicit invariant list + real-pointer Playwright probe。

W3 Lane B J (drawer URL/focus invariant) + Phase 2 F-series 都动 `HoldingDetailPane.jsx` + `usePortfolioPanelsContextComposer.js:728 onCloseDetail` · 5+ findings 共享 drawer lifecycle (per reconcile Cluster F + J)。本檔 codify 6 invariants 必 replay。

## 1 · 6 Drawer Invariants (per workflow-discipline.md §3 Class B + §5 gap 13)

### Invariant 1 · URL query 清乾净 on close

**Trigger**: 关 drawer (X button / Escape / backdrop click / history back)
**Drawer-related query keys**: AppShell/composer drawer lifecycle keys are `stock`, `drawer`, `expandedStock`, `expandedHoldingCode` (legacy examples: `stockCode`, `modal=detail`).
**Expected**: AppShell UI close paths (X button / Escape / backdrop click) must use `replaceState` via `setDetailStockCode(null, { replace: true })` and leave the current URL without drawer-related query keys.
**History Back**: browser Back while the drawer is open is a close path; it must close the drawer and land on a no-open-drawer URL (`stock` / `drawer` absent).
**Deferred parity**: route-shell close in `src/hooks/useRouteHoldingsPage.js:108-117` / `:149-150` still uses router `{ replace: false }`; route-shell parity is deferred to F-7 and is not claimed by this J PR.
**Probe** (Playwright):

```js
await page.click('[data-testid="holdings-glance-spectrum-bar-2330"]')
await page.keyboard.press('Escape')
await expect(page).toHaveURL((url) =>
  ['stock', 'drawer', 'expandedStock', 'expandedHoldingCode'].every(
    (key) => !url.searchParams.has(key)
  )
)
```

**Source**: Cluster J `usePortfolioPanelsContextComposer.js:728` onCloseDetail · per reconcile Codex E1

### Invariant 2 · Focus return to trigger element

**Trigger**: 关 drawer
**Expected**: `document.activeElement` 回到打开 drawer 的 trigger element (row / button)
**Scope footnote**: trigger focus return is desktop-only for this PR; mobile focus return is explicitly excluded by `tests/e2e/mobileOverlayContract.spec.mjs:93-100`.
**Deeplink exception**: when the drawer opened without a saved trigger DOM interaction, close focuses `[data-testid="holdings-panel-with-rail"]`.
**Probe** (Playwright + JSDOM unit):

```js
const trigger = page.locator('[data-testid="holdings-glance-spectrum-bar-2330"]')
await trigger.click()
const triggerEl = await trigger.evaluate((el) => el)
await page.keyboard.press('Escape')
await page.waitForFunction((trg) => document.activeElement === trg, triggerEl)
```

**Source**: W1-A thesis modal A2 fix · 跟 J drawer 同 pattern (`feedback_unit_tests_miss_pointer_events`)

### Invariant 3 · Body scroll lock release on close

**Trigger**: 关 drawer
**Expected**: `document.body.style.overflow` 不锁 (== '' or 'auto') · body 不残留 `drawer-open` class
**Probe** (Playwright):

```js
await page.click('[data-testid="holdings-glance-spectrum-bar-2330"]')
await page.waitForFunction(() => document.body.style.overflow === 'hidden')
await page.keyboard.press('Escape')
await page.waitForFunction(() => document.body.style.overflow !== 'hidden')
```

**Source**: W1-A body lock 管理 · 同 drawer pattern · per F-1 chip atomic display scope (re-render race risk)

### Invariant 4 · Scroll position preserved during re-render

**Trigger**: drawer 内部 re-render (e.g. valuation fetch finish · chip status change)
**Expected**: drawer body scrollTop 不归 0 · 用户 scroll position 保留
**Probe** (Playwright):

```js
const drawer = page.locator('[data-testid="holding-detail-pane-overlay"]')
await drawer.evaluate((el) => {
  el.scrollTop = 500
})
// trigger re-render (mock: fire valuation fetch resolve)
await page.evaluate(() => window.dispatchEvent(new CustomEvent('mock-valuation-loaded')))
await page.waitForTimeout(100)
const newScrollTop = await drawer.evaluate((el) => el.scrollTop)
expect(newScrollTop).toBe(500)
```

**Source**: F-2 scroll memory scope · Cluster F-2

### Invariant 5 · Valuation fetch cache invalidation on stock change

**Trigger**: drawer open A · 关 · open B (不同 stockCode)
**Expected**: B 的 valuation 不显示 A 的 stale data · cache key 含 stockCode
**Probe** (Playwright + network mock):

```js
await page.click('[data-testid="holdings-glance-spectrum-bar-2330"]')
const valA = await page.locator('[data-testid="holding-drawer-valuation"]').textContent()
await page.keyboard.press('Escape')
await page.click('[data-testid="holdings-glance-spectrum-bar-2454"]')
const valB = await page.locator('[data-testid="holding-drawer-valuation"]').textContent()
expect(valA).not.toBe(valB) // assuming different stocks have different valuations
```

**Source**: F-3 cache TTL scope · Cluster F-3

### Invariant 6 · Chip atomic display (no flash · no half-state)

**Trigger**: drawer opens with dossier freshness already supplied by `holdingDetailDossier`; delayed valuation may force a drawer re-render (per F-1 chip atomic display scope)
**Expected**: chip row is either explicit `skeleton` or complete `final`; it must not flash mixed 「loading」+「value」 or render final-looking half-state chips from absent/partial freshness.
**Source note**: there is no `/api/holdings/freshness` endpoint in this repo. Tests must use seeded `pf-*-holding-dossiers-v1` data for freshness and may delay `/api/valuation` only to provoke a re-render.
**Risk note**: risk row is optional-final; no-risk is `data-chip-phase="final"` with zero risk chips, not a skeleton state.
**Probe** (Playwright with seeded dossier state + slow valuation re-render):

```js
await page.click('[data-testid="holdings-glance-spectrum-bar-2330"]')
const list = page.getByTestId('holding-drawer-freshness-list')
const states = []
for (let i = 0; i < 10; i += 1) {
  states.push({
    phase: await list.getAttribute('data-chip-phase'),
    ids: await list
      .locator('[data-testid^="holding-drawer-freshness-chip-"]')
      .evaluateAll((chips) => chips.map((chip) => chip.getAttribute('data-testid'))),
  })
  await page.waitForTimeout(50)
}
expect(states.every((state) => ['skeleton', 'final'].includes(state.phase))).toBe(true)
const final = states.find((state) => state.phase === 'final')
expect(final?.ids).toEqual([
  'holding-drawer-freshness-chip-targets',
  'holding-drawer-freshness-chip-fundamentals',
  'holding-drawer-freshness-chip-daily',
  'holding-drawer-freshness-chip-events',
])
expect(await list.textContent()).not.toMatch(/最新\s*待補/)
```

**Source**: F-1 chip atomic scope · Cluster F-1

## 2 · Required Playwright artifact paths

per workflow-discipline.md §3 Class B Required artifacts:

| Artifact                        | Path                                               | Required for                     |
| ------------------------------- | -------------------------------------------------- | -------------------------------- |
| `activeElement before/after`    | `.tmp/<drawer-pr>/active-element-trace.json`       | Invariant 2                      |
| `body scroll-lock before/after` | `.tmp/<drawer-pr>/body-overflow-trace.json`        | Invariant 3                      |
| `URL query before/after`        | `.tmp/<drawer-pr>/url-query-trace.json`            | Invariant 1                      |
| Desktop screenshot (1440×900)   | `.tmp/<drawer-pr>/desktop-drawer-{open,close}.png` | All                              |
| Mobile screenshot (≤768px)      | `.tmp/<drawer-pr>/mobile-drawer-{open,close}.png`  | All (regression-safety coverage) |
| Console error count             | `.tmp/<drawer-pr>/console-errors.log` (must == 0)  | All                              |

## 3 · J PR (Phase 1 Lane B) 特定 invariant ownership

per workflow-discipline.md §7 Lane B:

- **Primary invariant**: Invariant 1 (URL query clean) + Invariant 2 (focus return) — Codex impl 必 hit
- **Inherited invariants** (Phase 2 will re-replay): 3-6
- **Codex 必跑** `npx playwright test tests/e2e/holdingDrawer.invariant.spec.mjs --project=chromium` · 6 invariants 各 1 probe · output 路径 per §2
- **Claude 看** architecture: onCloseDetail 不该破 other invariants
- **Qwen 看** UI hostile: 3 entry path (click outside · Escape · backdrop) + mobile viewport · screen-reader semantic check

## 4 · Phase 2 序列 lock (per §8 Phase 2 drawer owner lock)

每 Phase 2 PR (F-1 → F-3 → F-2 → F-4-split → F-6) 都 replay 本 6 invariants:

- F-1 chip atomic → 新加 Invariant 6 probe
- F-3 cache TTL → 加强 Invariant 5 probe
- F-2 scroll memory → 加强 Invariant 4 probe
- F-4-split a11y → 加 axe-core probe (per §3 Class B a11y dimension)
- F-6 daily aria-live → 加 axe-core probe

## 5 · Cross-reference

- `docs/decisions/2026-06-04-workflow-discipline.md` §3 Class B + §5 gap 13 + §7 Lane B + §8 Phase 2
- `feedback_unit_tests_miss_pointer_events.md` JSDOM 抓不到 pointer/scroll 教训
- `feedback_qa_must_hunt_bugs.md` QA 必主动找 bug 不 verify happy path
- W1-A thesis modal A2 focus return fix (`useHoldingsThesisFormState.js` pendingInvalidateRef)
