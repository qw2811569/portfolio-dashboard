import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useCmdK } from '../../src/hooks/useCmdK.js'
import { buildPortfolioTabs } from '../../src/lib/navigationTabs.js'

/**
 * 全局搜尋的目的地清單曾經是手抄的第二份導覽定義。手抄的失效模式是靜默的：
 * 導覽新增一個分頁、搜尋面板到不了它，而兩邊各自看起來都正常，沒有任何東西變紅。
 * owner D5 把觀察股與事件追蹤還成獨立分頁之後，這正是 Codex UI review R5 指出的
 * 缺口。
 *
 * 所以這裡不驗「PANEL_ITEMS 長什麼樣」（那是實作），驗的是**每一個導覽分頁都
 * 搜得到**——把清單改回手抄並漏掉任何一個分頁，這支就會紅。
 */
describe('全局搜尋涵蓋每一個導覽分頁', () => {
  const renderPalette = () =>
    renderHook(() =>
      useCmdK({ headerProps: {}, panelsActions: {}, panelRootRef: { current: null } })
    )

  it.each(buildPortfolioTabs().map((tab) => [tab.k, tab.label]))(
    '搜尋「%s」的 label 找得到那個分頁（%s）',
    (key, label) => {
      const { result } = renderPalette()
      act(() => result.current.openPalette())
      act(() => result.current.setQuery(label))
      const hit = result.current.results.find(
        (item) => item.type === 'tab' && item.payload?.key === key
      )
      expect(hit, `搜尋「${label}」到不了 ${key} 分頁`).toBeTruthy()
    }
  )

  it.each(buildPortfolioTabs().map((tab) => [tab.k]))(
    '用英文 key「%s」也搜得到——不能只有 label 一個入口',
    (key) => {
      // item 的 keywords 是 `${tab.keywords} ${tab.label}`，label 被接了進去，
      // 所以「keywords 非空」這種斷言對漏掉關鍵字的分頁一樣會綠。改成搜一個
      // **不是 label** 的字串：每個目的地的關鍵字都以它的英文 key 開頭，漏填
      // 就找不到。
      const { result } = renderPalette()
      act(() => result.current.openPalette())
      act(() => result.current.setQuery(key))
      const hit = result.current.results.find(
        (item) => item.type === 'tab' && item.payload?.key === key
      )
      expect(hit, `搜尋「${key}」到不了 ${key} 分頁——關鍵字漏了`).toBeTruthy()
    }
  )

  it('搜尋結果不帶 badge —— 那個數字屬於導覽，不屬於搜尋', () => {
    const { result } = renderPalette()
    act(() => result.current.openPalette())
    act(() => result.current.setQuery('持倉'))
    const hit = result.current.results.find(
      (item) => item.type === 'tab' && item.payload?.key === 'holdings'
    )
    expect(hit?.title).toBe('持倉')
    expect(hit?.title).not.toMatch(/·\s*\d/)
  })
})
