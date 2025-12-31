// @vitest-environment jsdom
// @ts-check

import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 徽章從 producer 一路到 Header DOM。
 *
 * 為什麼不能再用 source-shape gate：舊的 `badge-production-hop.test.js` 掃的是
 * 各檔案的原始碼形狀（有沒有 shorthand、有沒有 `const key =`）。Codex UI review
 * R5 用一個完全合法的寫法穿過去——在 `useAppRuntime.js` 把 derived 的解構改成
 * 別名，再用
 *
 *     let holdingAlertCount = 0
 *     let pendingEventsTodayCount = 0
 *
 * 遮蔽原名。結果 badge-production-hop 18/18 PASS、更廣的 9 檔 107 個測試也
 * PASS，而真 app 在 375 與 1280 的持倉／事件徽章**全部消失**。另一種
 * `todayAlertItems.length * 0` 也躲得過「行尾 numeric literal」的檢查。
 *
 * 同一個 semantic class 連續穿過兩次修法，就不該再補 regex（鐵律 16）。這裡改成
 * 跑真的 runtime：真的 `useAppRuntime()` → 真的 `headerProps` → 真的 `Header`
 * → 讀 DOM。
 *
 * **這支證明什麼、不證明什麼**：它證明「producer 交出來的數字有沒有走到畫面
 * 上」。producer 自己算得對不對是另一件事，由 `usePortfolioDerivedData` 自己的
 * 測試守——這裡在那個邊界注入已知的數字，其餘整條鏈都是真的。
 */

/** 可變的注入值：mock factory 會被 hoist，所以閉包抓一個物件，逐 case 改它。 */
const injected = { holdingAlertCount: 0, pendingEventsTodayCount: 0 }

vi.mock('../../src/hooks/usePortfolioDerivedData.js', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  return {
    ...actual,
    usePortfolioDerivedData: (/** @type {any[]} */ ...args) => ({
      ...actual.usePortfolioDerivedData(...args),
      holdingAlertCount: injected.holdingAlertCount,
      pendingEventsTodayCount: injected.pendingEventsTodayCount,
    }),
  }
})

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
})

afterEach(() => {
  cleanup()
})

/**
 * @param {{holdingAlertCount: number, pendingEventsTodayCount: number}} counts
 * @returns {Promise<string>} 導覽區的 textContent
 */
async function renderHeaderWithCounts(counts) {
  injected.holdingAlertCount = counts.holdingAlertCount
  injected.pendingEventsTodayCount = counts.pendingEventsTodayCount
  const { useAppRuntime } = await import('../../src/hooks/useAppRuntime.js')
  const { default: Header } = await import('../../src/components/Header.jsx')
  const { result } = renderHook(() => useAppRuntime())
  const headerProps = /** @type {any} */ (result.current).headerProps
  expect(headerProps, 'useAppRuntime 沒有交出 headerProps').toBeTruthy()
  render(<Header {...headerProps} />)
  return screen.getByTestId('header-root').textContent || ''
}

describe('徽章從 producer 走到 Header DOM', () => {
  // 這個斷點的 label 被 `normalizeDesktopLabel` 縮過（事件追蹤 → 事件）。
  // 期望值用**畫面上真正印的字**，不是 builder 的原始 label——徽章能不能穿過
  // 那層縮寫，正是先前壞掉的地方（縮寫用 key→label map 整串覆蓋，builder 給的
  // 徽章因此永遠到不了 DOM）。
  it.each([
    [0, 0, { holdings: '持倉', events: '事件' }],
    [1, 0, { holdings: '持倉 · 1', events: '事件' }],
    [0, 1, { holdings: '持倉', events: '事件 · 1' }],
    [99, 99, { holdings: '持倉 · 99', events: '事件 · 99' }],
    [100, 100, { holdings: '持倉 · 99+', events: '事件 · 99+' }],
  ])(
    'holdingAlertCount=%s / pendingEventsTodayCount=%s 在畫面上印出正確的徽章',
    async (holdingAlertCount, pendingEventsTodayCount, expected) => {
      const text = await renderHeaderWithCounts({ holdingAlertCount, pendingEventsTodayCount })
      expect(text, `畫面上找不到「${expected.holdings}」`).toContain(expected.holdings)
      expect(text, `畫面上找不到「${expected.events}」`).toContain(expected.events)
    }
  )

  it('數字掉在半路上時，畫面會少掉徽章 —— 這是這支測試存在的理由', async () => {
    // 正向對照：非零的 count 必須真的變成畫面上的字。上面的 0/0 case 單獨看是
    // 通不過任何東西的——把整條鏈換成常數 0 它也會綠。這一條把「有數字」與
    // 「沒數字」兩種結果釘在一起，所以鏈斷掉時一定有 case 變紅。
    const withBadge = await renderHeaderWithCounts({
      holdingAlertCount: 5,
      pendingEventsTodayCount: 8,
    })
    cleanup()
    const withoutBadge = await renderHeaderWithCounts({
      holdingAlertCount: 0,
      pendingEventsTodayCount: 0,
    })
    expect(withBadge).toContain('持倉 · 5')
    expect(withBadge).toContain('事件 · 8')
    expect(withoutBadge).not.toContain('持倉 · ')
    expect(withoutBadge).not.toContain('事件 · ')
  })
})

/**
 * 上面那組在 producer 的**輸出邊界**注入數字，所以 producer 自己把數字算成 0
 * 的那一刀它守不到。實測：把 `holdingAlertCount = todayAlertItems.length` 改成
 * `* 0`，四個提到這個名字的測試檔 47/47 全綠——整條鏈上**沒有任何東西**在守
 * producer 的計算。
 *
 * 這一段補上那個缺口，用真的（未 mock 的）hook。
 */
describe('producer：holdingAlertCount 就是有 alert 的持股數', () => {
  /** @param {number} withAlert @param {number} withoutAlert */
  const holdingsFixture = (withAlert, withoutAlert) => [
    ...Array.from({ length: withAlert }, (_, index) => ({
      code: `A${index}`,
      name: `有提醒${index}`,
      qty: 1000,
      price: 100,
      alert: '⚡ 已到出場區間',
    })),
    ...Array.from({ length: withoutAlert }, (_, index) => ({
      code: `B${index}`,
      name: `沒提醒${index}`,
      qty: 1000,
      price: 100,
    })),
  ]

  it.each([
    [0, 3],
    [1, 2],
    [3, 0],
  ])('%s 檔有 alert、%s 檔沒有 → count 是前者', async (withAlert, withoutAlert) => {
    const actual = /** @type {any} */ (
      await vi.importActual('../../src/hooks/usePortfolioDerivedData.js')
    )
    const { PORTFOLIO_DERIVED_HELPERS, PORTFOLIO_DERIVED_CONSTANTS } = await import(
      '../../src/hooks/useAppRuntime.js'
    )
    const { result } = renderHook(() =>
      actual.usePortfolioDerivedData({
        helpers: PORTFOLIO_DERIVED_HELPERS,
        constants: PORTFOLIO_DERIVED_CONSTANTS,
        holdings: holdingsFixture(withAlert, withoutAlert),
        watchlist: [],
        sortBy: 'code',
        holdingDossiers: {},
        targets: {},
        fundamentals: {},
        analystReports: {},
        theses: {},
        newsEvents: [],
        researchHistory: [],
        strategyBrain: null,
        marketPriceCache: {},
        marketPriceSync: null,
        activePortfolioId: 'test',
      })
    )
    expect(result.current.holdingAlertCount).toBe(withAlert)
  })

  it('空白的 alert 字串不算一件提醒', async () => {
    const actual = /** @type {any} */ (
      await vi.importActual('../../src/hooks/usePortfolioDerivedData.js')
    )
    const { PORTFOLIO_DERIVED_HELPERS, PORTFOLIO_DERIVED_CONSTANTS } = await import(
      '../../src/hooks/useAppRuntime.js'
    )
    const { result } = renderHook(() =>
      actual.usePortfolioDerivedData({
        helpers: PORTFOLIO_DERIVED_HELPERS,
        constants: PORTFOLIO_DERIVED_CONSTANTS,
        holdings: [
          { code: 'A', name: '空白', qty: 1000, price: 100, alert: '   ' },
          { code: 'B', name: '只有閃電', qty: 1000, price: 100, alert: '⚡' },
          { code: 'C', name: '真的有', qty: 1000, price: 100, alert: '⚡ 已到出場區間' },
        ],
        watchlist: [],
        sortBy: 'code',
        holdingDossiers: {},
        targets: {},
        fundamentals: {},
        analystReports: {},
        theses: {},
        newsEvents: [],
        researchHistory: [],
        strategyBrain: null,
        marketPriceCache: {},
        marketPriceSync: null,
        activePortfolioId: 'test',
      })
    )
    expect(result.current.holdingAlertCount).toBe(1)
  })
})
