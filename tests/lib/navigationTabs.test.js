// @ts-check
import { describe, expect, it } from 'vitest'
import { buildPortfolioTabs, CHIPS_NAV_LABEL } from '../../src/lib/navigationTabs.js'

describe('lib/navigationTabs · buildPortfolioTabs', () => {
  it('uses 籌碼 as the canonical label for the legacy research navigation key', () => {
    expect(CHIPS_NAV_LABEL).toBe('籌碼')
    expect(buildPortfolioTabs().find((tab) => tab.k === 'research')?.label).toBe('籌碼')
  })

  it('不認得的參數不會變成 badge —— urgentCount 已經不是這支的介面', () => {
    // 舊版傳 `urgentCount` 進來，而 builder 早就換成兩個 per-destination 的計數。
    // 傳一個它不認得的參數等於什麼都沒傳，斷言落在走不到的路徑上；這裡改成
    // 直接釘住「不認得就沒有 badge」，而且要在數字很大的時候也成立。
    const tabs = buildPortfolioTabs({ urgentCount: 7 })
    expect(tabs.find((tab) => tab.k === 'news')?.label).toBe('情報')
    expect(tabs.find((tab) => tab.k === 'holdings')?.label).toBe('持倉')
    expect(tabs.find((tab) => tab.k === 'events')?.label).toBe('事件追蹤')
  })

  it('情報 never carries a count, because it owns neither half', () => {
    // This used to assert the OPPOSITE: the sum of holding alerts and today's
    // events rode on 情報. Once 事件追蹤 owned a tab that became a wrong signpost
    // — the number sent you to a page the items are not on (Codex UI review).
    const tabs = buildPortfolioTabs({ holdingAlertCount: 5, pendingEventsTodayCount: 5 })
    expect(tabs.find((tab) => tab.k === 'news')?.label).toBe('情報')
  })

  it('shows each count on the tab that owns it', () => {
    const tabs = buildPortfolioTabs({ holdingAlertCount: 2, pendingEventsTodayCount: 5 })
    expect(tabs.find((tab) => tab.k === 'holdings')?.label).toBe('持倉 · 2')
    expect(tabs.find((tab) => tab.k === 'events')?.label).toBe('事件追蹤 · 5')
  })

  it.each([
    ['holdings', 'holdingAlertCount', '持倉'],
    ['events', 'pendingEventsTodayCount', '事件追蹤'],
  ])('caps the %s badge at 99+ to avoid narrow-mobile overflow', (key, prop, base) => {
    const labelFor = (n) => buildPortfolioTabs({ [prop]: n }).find((t) => t.k === key)?.label
    expect(labelFor(99)).toBe(`${base} · 99`)
    expect(labelFor(100)).toBe(`${base} · 99+`)
    expect(labelFor(999)).toBe(`${base} · 99+`)
  })

  it.each([
    ['holdings', 'holdingAlertCount', '持倉'],
    ['events', 'pendingEventsTodayCount', '事件追蹤'],
  ])('負數不會變成 %s 的 badge', (key, prop, base) => {
    expect(buildPortfolioTabs({ [prop]: -1 }).find((t) => t.k === key)?.label).toBe(base)
  })
})
