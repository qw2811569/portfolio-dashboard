import { describe, expect, it } from 'vitest'
import { useAppRuntimeHeaderProps } from '../../src/hooks/useAppRuntimeHeaderProps.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * ⚠️ 這支是**輔助 lint，不是權威**。
 *
 * 它掃的是原始碼形狀（有沒有 shorthand、有沒有 `const key =`）。這一類檢查已經
 * 被同一個 semantic class 穿過兩次：
 *
 *   1. 在 `useAppRuntime.js` 把解構改成別名，再用 `let holdingAlertCount = 0`
 *      遮蔽原名——完全合法，18/18 全綠，而真 app 的徽章全部消失。
 *   2. 在 producer 把 `todayAlertItems.length` 改成 `... * 0`——同樣全綠。
 *
 * 兩者都由 `tests/hooks/badgeReachesHeaderDom.test.jsx` 從真 runtime 到 DOM 抓到。
 * 那支才是這條鏈的權威；這支留著只因為它的失敗訊息會直接指到是哪一段的形狀
 * 變了，定位比較快。**新增守備請加到 runtime 那支，不要往這裡加 regex。**
 */
function headerPropsWith(tabs) {
  return useAppRuntimeHeaderProps({
    theme: { C: { bg: '#fff' }, pc: () => '#000' },
    sync: {
      cloudSync: true,
      saved: '',
      refreshPrices: () => {},
      refreshing: false,
      copyWeeklyReport: () => {},
      downloadWeeklyReportMarkdown: () => {},
      exportLocalBackup: () => {},
      backupFileInputRef: { current: null },
      importLocalBackup: () => {},
      priceSyncStatusTone: 'ok',
      priceSyncStatusLabel: '同步',
      activePriceSyncAt: null,
      lastUpdate: null,
    },
    pnl: { displayedTotalPnl: 12, displayedRetPct: 1.5 },
    portfolio: {
      activePortfolioId: 'me',
      switchPortfolio: () => {},
      ready: true,
      portfolioSwitching: false,
      portfolioSummaries: [],
      createPortfolio: () => {},
      viewMode: 'portfolio',
      exitOverview: () => {},
      openOverview: () => {},
      showPortfolioManager: false,
      setShowPortfolioManager: () => {},
      renamePortfolio: () => {},
      deletePortfolio: () => {},
    },
    overview: { overviewTotalValue: 200 },
    notes: { portfolioNotes: {}, setPortfolioNotes: () => {} },
    dialogs: {},
    constants: {},
    tabs,
  })
}

describe('badge counts survive the composer hop', () => {
  it('puts each count on its own tab when the runtime forwards both', () => {
    const props = headerPropsWith({ holdingAlertCount: 2, pendingEventsTodayCount: 3 })
    const byKey = Object.fromEntries(props.TABS.map((item) => [item.k, item.label]))
    expect(byKey.holdings).toBe('持倉 · 2')
    expect(byKey.events).toBe('事件追蹤 · 3')
    expect(byKey.news).toBe('情報')
  })

  it('renders no badge when the runtime forwards nothing — the shape of the bug', () => {
    // This is exactly what `useAppRuntime` was handing over: a `tabs` object with
    // neither count in it. The builder defaults to 0 and the badges vanish, with
    // every focused test still green.
    const props = headerPropsWith({ analyzing: false, researching: false })
    const byKey = Object.fromEntries(props.TABS.map((item) => [item.k, item.label]))
    expect(byKey.holdings).toBe('持倉')
    expect(byKey.events).toBe('事件追蹤')
  })

  it.each([
    [0, '持倉', '事件追蹤'],
    [1, '持倉 · 1', '事件追蹤 · 1'],
    [99, '持倉 · 99', '事件追蹤 · 99'],
    [100, '持倉 · 99+', '事件追蹤 · 99+'],
    [999, '持倉 · 99+', '事件追蹤 · 99+'],
  ])('caps at 99+ through the composer — count %s', (count, held, events) => {
    const props = headerPropsWith({ holdingAlertCount: count, pendingEventsTodayCount: count })
    const byKey = Object.fromEntries(props.TABS.map((item) => [item.k, item.label]))
    expect(byKey.holdings).toBe(held)
    expect(byKey.events).toBe(events)
  })

  it.each([[0], [1], [99], [100], [999]])(
    'keeps the standalone badge field in lockstep with the label — count %s',
    (count) => {
      // The badge rides as its own field so the Header's label shortener can
      // compose instead of replace. Two representations of one number can drift:
      // a mutation that printed a raw ` · 100` in the field while the label kept
      // `99+` passed 21 tests (Codex UI review R3).
      const props = headerPropsWith({ holdingAlertCount: count, pendingEventsTodayCount: count })
      for (const key of ['holdings', 'events']) {
        const tab = props.TABS.find((item) => item.k === key)
        const badge = tab.badge || ''
        expect(tab.label.endsWith(badge)).toBe(true)
        if (badge) expect(tab.label).toBe(`${tab.label.slice(0, -badge.length)}${badge}`)
      }
    }
  )
})

describe('the tabs contract between useAppRuntime and the header composer', () => {
  /**
   * Every key the composer READS from `tabs` must be a key the runtime PUTS in
   * `tabs`. This is the invariant the badge bug broke, and it is the one thing a
   * fixture-driven test structurally cannot check: any test that hands the
   * composer a `tabs` object it built itself starts BELOW the broken hop.
   *
   * Four fixes in a row landed one layer short here, each with green tests.
   */
  const runtime = readFileSync(resolve(process.cwd(), 'src/hooks/useAppRuntime.js'), 'utf8')
  const composer = readFileSync(
    resolve(process.cwd(), 'src/hooks/useAppRuntimeHeaderProps.js'),
    'utf8'
  )

  /** Keys inside the `tabs: { ... }` literal the runtime returns. */
  function runtimeTabsKeys() {
    const start = runtime.indexOf('    tabs: {')
    expect(start, 'useAppRuntime no longer returns a `tabs: {` literal').toBeGreaterThan(-1)
    const end = runtime.indexOf('\n    },', start)
    expect(end, 'unterminated tabs literal').toBeGreaterThan(start)
    return new Set(
      runtime
        .slice(start, end)
        .split('\n')
        .map((line) => line.trim().match(/^([A-Za-z_$][\w$]*)\s*[,:]/))
        .filter(Boolean)
        .map((match) => match[1])
    )
  }

  it('supplies every tabs key the composer reads', () => {
    const reads = [...composer.matchAll(/\btabs\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
    expect(reads.length, 'composer reads nothing from tabs — this test would prove nothing').toBeGreaterThan(0)
    const supplied = runtimeTabsKeys()
    const missing = [...new Set(reads)].filter((key) => !supplied.has(key))
    expect(missing).toEqual([])
  })

  it('actually finds the badge counts in the runtime tabs literal', () => {
    // Named explicitly so a refactor that renames them cannot pass the generic
    // check above by making BOTH sides drop the counts together.
    const supplied = runtimeTabsKeys()
    expect(supplied.has('holdingAlertCount')).toBe(true)
    expect(supplied.has('pendingEventsTodayCount')).toBe(true)
  })

  it.each([['holdingAlertCount'], ['pendingEventsTodayCount']])(
    'passes %s by REFERENCE, not as a literal',
    (key) => {
      // A key-set check proves the key exists, not that a value flows through it.
      // Codex defeated the earlier version by writing `holdingAlertCount: 0` into
      // the literal: both keys present, 129 tests green, production badges gone.
      //
      // Shorthand (`holdingAlertCount,`) can only mean the in-scope binding — the
      // one destructured from the derived data. An explicit `key: <anything>` is
      // rejected outright rather than parsed: this checker has no way to prove an
      // arbitrary expression reaches the producer, so it refuses to guess.
      const start = runtime.indexOf('    tabs: {')
      const end = runtime.indexOf('\n    },', start)
      const line = runtime
        .slice(start, end)
        .split('\n')
        .map((text) => text.trim())
        .find((text) => text.startsWith(key))
      expect(line, `${key} not found in the tabs literal`).toBeDefined()
      expect(line, `${key} must be shorthand, got: ${line}`).toBe(`${key},`)
    }
  )

  it.each([['holdingAlertCount'], ['pendingEventsTodayCount']])(
    'carries %s by reference along every hop, and computes it at the top',
    (key) => {
      // Shorthand alone is not enough: it is equally satisfied by a local
      // `const holdingAlertCount = 0`. So walk the real chain and require that
      // each intermediate hop only FORWARDS the name, and that the one file
      // allowed to define it actually derives it from something.
      const shorthand = new RegExp(`\\n\\s*${key},`)
      const definition = new RegExp(`\\bconst\\s+${key}\\s*=`)

      // 真正的 Header 鏈是 usePortfolioDerivedData → useAppRuntime →
      // useAppRuntimeHeaderProps → buildPortfolioTabs → Header DOM。
      // 這裡原本還列了 `useAppRuntimeWorkflows.js`，那是一條 sibling 支線
      // （count 進 panels args，panel composer 並沒有把它們送回 Header），
      // 也就是 topology 寫錯了——而且那條轉發沒有任何消費者，只因為這支測試
      // 要求它存在而活著。轉發已刪，這裡也跟著改回真的那條（Codex UI review R5）。
      const forwarders = {
        'src/hooks/useAppRuntime.js': runtime,
      }
      for (const [file, text] of Object.entries(forwarders)) {
        expect(text, `${file} does not forward ${key}`).toMatch(shorthand)
        expect(text, `${file} defines ${key} locally instead of forwarding it`).not.toMatch(
          definition
        )
      }

      // The only file allowed to define it — and it must be a derivation, not a
      // literal. `= 0` / `= 3` would satisfy「defined here」while killing the
      // production value, which is exactly the mutation that beat the earlier
      // version of this test.
      const derived = readFileSync(
        resolve(process.cwd(), 'src/hooks/usePortfolioDerivedData.js'),
        'utf8'
      )
      const defLine = derived.split('\n').find((line) => definition.test(line))
      expect(defLine, `${key} is never defined in usePortfolioDerivedData`).toBeDefined()
      expect(defLine, `${key} is assigned a constant: ${defLine}`).not.toMatch(
        new RegExp(`=\\s*-?\\d+\\s*$`)
      )
      expect(derived, `${key} is never handed back`).toMatch(shorthand)
    }
  )
})
