// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { buildFixedClosingReport } from '../../src/lib/fixedClosingReport.js'
import { normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'

const TEMPLATE_HTML = fs
  .readFileSync(path.resolve('public/daily-report-print.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<link[^>]*>/g, '')
const RENDERER_JS = fs.readFileSync(path.resolve('public/daily-print-render.js'), 'utf8')

const HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
  { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
]

function renderTemplate(payload) {
  const dom = new JSDOM(TEMPLATE_HTML, { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window
  w.eval(RENDERER_JS)
  w.renderDailyPrint(payload)
  return { dom, w }
}

function collectUnboundTexts(w) {
  const visible = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (w.getComputedStyle(e).display === 'none') return false
    }
    return true
  }
  const tw = w.document.createTreeWalker(w.document.body, 4)
  const out = []
  let node
  while ((node = tw.nextNode())) {
    const text = node.textContent.replace(/\s+/g, ' ').trim()
    if (!text || !visible(node.parentElement)) continue
    if (node.parentElement.closest('[data-print-bind], [data-print-list]')) continue
    out.push(text)
  }
  return out
}

const BANNED_MOCKUP_PATTERNS = [
  /A Tailwind Day/i,
  /\b047\b/,
  /No\.\s*XLVII/i,
  /半導體替你扛了大半/,
  /96\s*億/,
  /41%/,
  /73%/,
  /順之日/,
  /5\s*日累積/,
  /1\.24/,
  /0\.88%/,
  /60%/,
  /22%/,
  /12%/,
]

describe('daily-report-print.html contains zero hardcoded fake numbers or conclusions', () => {
  it('renders fixed-format summary and missing items in P2 without mockup text', () => {
    const report = buildFixedClosingReport({
      dataDate: '2026-12-23',
      holdings: HOLDINGS,
      holdingsSource: 'local-holdings',
      closePrices: {
        2330: { close: 1020, previousClose: 1000, change: 20, asOf: '2026-12-23' },
        2317: { close: 190, previousClose: 185, change: 5, asOf: '2026-12-23' },
      },
      chips: null,
      chipsDate: null,
      valuations: {},
      newsItems: null,
      events: [],
      eventsStatus: 'empty',
      id: 1,
      time: '22:35',
      generatedAt: '2026-12-23T22:35:00+08:00',
    })
    const payload = normalizeDailyPrintPayload({
      dailyReport: report,
      holdings: HOLDINGS,
      portfolioName: '測試組合',
    })
    const { w } = renderTemplate(payload)
    const brief = w.document.querySelector('[data-print-bind="p2-fixed-brief"]').textContent
    expect(brief).toContain('沒有用 AI')
    expect(brief).toContain('這份缺什麼')
    expect(brief).toContain('缺少')

    const unbound = collectUnboundTexts(w).join('\n')
    for (const pattern of BANNED_MOCKUP_PATTERNS) {
      expect(unbound, `found banned mockup pattern ${pattern}`).not.toMatch(pattern)
    }
    expect(unbound).toContain('今天的三個數字')
  })

  it('leaves P2 fixed brief empty for AI reports and has no mockup text either', () => {
    const payload = normalizeDailyPrintPayload({
      dailyReport: {
        id: 2,
        date: '2026/12/23',
        time: '22:35',
        totalTodayPnl: 1000,
        changes: [{ code: '2330', name: '台積電', price: 1020, changePct: 2, todayPnl: 1000 }],
        aiInsight: 'AI 結論',
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
      },
      holdings: HOLDINGS,
      portfolioName: '測試組合',
    })
    const { w } = renderTemplate(payload)
    const brief = w.document.querySelector('[data-print-bind="p2-fixed-brief"]').textContent.trim()
    expect(brief).toBe('')
    const unbound = collectUnboundTexts(w).join('\n')
    for (const pattern of BANNED_MOCKUP_PATTERNS) {
      expect(unbound, `found banned mockup pattern ${pattern}`).not.toMatch(pattern)
    }
  })
})
