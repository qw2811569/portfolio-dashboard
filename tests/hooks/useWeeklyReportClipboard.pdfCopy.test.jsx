// @vitest-environment jsdom
//
// #1188 R33 F4：hook 層的複本見證（規格 §5 第 2 項）。這支**不 mock** `weeklyPdfBuilder.js`：hook 走真的
// `downloadWeeklyPdf` → 字型載入（fetch 換成讀 public/fonts）→ schema → prepare → `createPdf(structuredClone(…))`，
// 只把 pdfmake 的 `createPdf` 換成「會改寫它拿到的定義」的 mock。hook 回傳的 definition 不能被改到。

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, renderHook } from '@testing-library/react'
import pdfMakeModule from 'pdfmake/build/pdfmake.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWeeklyReportClipboard } from '../../src/hooks/useWeeklyReportClipboard.js'
import { APP_TOAST_MESSAGES } from '../../src/lib/appMessages.js'

const pdfMake = pdfMakeModule.default || pdfMakeModule
const instant = Date.parse('2026-09-24T07:00:00Z')
const closeResponse = {
  status: 'resolved',
  asOf: '2026-09-24',
  serverToday: '2026-09-24',
  basis: 'shioaji-raw',
  prices: { 2330: { close: 100 } },
  collectorErrorCount: 0,
  degraded: false,
}

/** pdfmake 真的會在傳進去的定義上加 `_inlines`、`positions` 等欄位（R17）；這個 mock 連共用的 defaultStyle／styles 一起改 */
const mutate = (definition) => {
  definition._inlines = true
  definition.content.push({ text: '被改了' })
  definition.defaultStyle.fontSize = 99
  for (const style of Object.values(definition.styles ?? {})) style.fontSize = 99
}

let createPdfArgs
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(instant)
  createPdfArgs = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      if (String(url).endsWith('.woff2')) {
        const bytes = readFileSync(path.join(process.cwd(), 'public', String(url)))
        return {
          ok: true,
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        }
      }
      return { status: 200, json: async () => closeResponse }
    })
  )
  vi.spyOn(pdfMake, 'createPdf').mockImplementation((definition) => {
    createPdfArgs.push(definition)
    mutate(definition)
    return { download: () => {} }
  })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('hook 走真的下載函式：createPdf 改寫它拿到的定義，hook 回傳的 definition 不受影響；重試一樣', async () => {
  const flashSaved = vi.fn()
  const { result } = renderHook(() =>
    useWeeklyReportClipboard({
      activePortfolioId: 'p1',
      portfolios: [{ id: 'p1', name: '測試組合', compliance_mode: 'insider-compressed' }],
      holdings: [{ code: '2330', name: '台積電', qty: 2, cost: 50, price: 999 }],
      watchlist: [],
      flashSaved,
      now: () => new Date(Date.now()),
    })
  )
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  const download = async () => {
    let definition
    await act(async () => {
      definition = await result.current.downloadWeeklyReportPdf()
    })
    return definition
  }
  const first = await download()
  const second = await download()

  // 兩次都真的走到 createPdf，成功 toast
  expect(createPdfArgs).toHaveLength(2)
  expect(flashSaved.mock.calls.map(([message]) => message)).toEqual([
    APP_TOAST_MESSAGES.weeklyReportDownloaded('pdf'),
    APP_TOAST_MESSAGES.weeklyReportDownloaded('pdf'),
  ])
  // 改寫發生在 createPdf 拿到的複本上
  for (const [index, returned] of [first, second].entries()) {
    expect(createPdfArgs[index]).not.toBe(returned)
    expect(createPdfArgs[index]._inlines).toBe(true)
    expect(createPdfArgs[index].defaultStyle.fontSize).toBe(99)
    // hook 回傳的 definition 沒被改到（連共用的 defaultStyle／styles）
    expect(returned._inlines).toBeUndefined()
    expect(returned.defaultStyle.fontSize).toBe(10)
    expect(Object.values(returned.styles).map((style) => style.fontSize)).not.toContain(99)
    expect(JSON.stringify(returned.content)).not.toContain('被改了')
  }
  // 重試：第二次從頭組的定義跟第一次一模一樣（第一次的沒被改過）
  expect(second).toEqual(first)
  // 對照：同一個改寫直接作用在回傳的 definition 上就會改到（這不是空轉）
  const control = structuredClone(first)
  mutate(control)
  expect(control).not.toEqual(first)
}, 60000)
