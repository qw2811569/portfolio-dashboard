import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FORBIDDEN,
  runCheck,
  scanSource,
  WEEKLY_EXPORT_FILES,
} from '../../scripts/check-weekly-export-cumulative-labels.mjs'

// #1187（2026-10-01）：週報把目前持股的累計數字標成「本週」。下面每一句都是改名前原檔裡真的有的字面。
const ORIGINALS = {
  'weekly-market-value': 'const a = `本週市值 ${money(totalVal)}，損益／報酬率無法計算。`',
  'weekly-pnl': "const b = '本週損益 無法計算'",
  'weekly-portfolio':
    "const c = '本週組合大致持平，narrative 重點是確認市場並沒有默默改寫原本的交易前提。'",
  'ranking-gains': "const d = { text: 'Top contributors', style: 'section' }",
  'ranking-losses': "const e = table('Top drags', data.topDrags)",
  'weekly-holdings-count':
    'const f = `本週有 ${weeklyMissingCostCount} 檔持股缺成本，組合損益／報酬無法計算；narrative 不得解讀為持平。`',
  'weekly-event-count': 'const g = `狀態：本週 ${closedCount} 件事件已結束；無新待追蹤事件。`',
}

describe('check-weekly-export-cumulative-labels', () => {
  it('每一條規則都抓得到它對應的原句（字串與模板字面）', () => {
    expect(Object.keys(ORIGINALS).sort()).toEqual(FORBIDDEN.map((rule) => rule.id).sort())
    for (const [id, source] of Object.entries(ORIGINALS)) {
      const hits = scanSource(source, 'fixture.js')
      expect(
        hits.map((hit) => hit.id),
        id
      ).toContain(id)
      expect(hits[0].line, id).toBe(1)
    }
  })

  it('另外兩個原句形狀：「本週 ${n} 檔持股」與「本週有 ${n} 件待追蹤事件」', () => {
    const holdings = scanSource(
      'const x = `本週 ${n} 檔持股皆無收盤價，市值／損益／報酬無法計算`',
      'fixture.js'
    )
    expect(holdings.map((hit) => hit.id)).toContain('weekly-holdings-count')
    const events = scanSource(
      "const y = `狀態：本週有 ${activeCount} 件待追蹤事件${closedCount > 0 ? '，另有' : ''}。`",
      'fixture.js'
    )
    expect(events.map((hit) => hit.id)).toContain('weekly-event-count')
  })

  it('巢狀模板裡的字面也掃得到', () => {
    const hits = scanSource('const z = `外層 ${cond ? `本週有 ${n} 檔持股` : ""}`', 'fixture.js')
    expect(hits.map((hit) => hit.id)).toContain('weekly-holdings-count')
  })

  it('註解裡的舊字不算（歷史說明可以照寫）', () => {
    const source = [
      '// pre-fix: 本週市值 1，損益 1，報酬 +1.00% 與 Top contributors／Top drags',
      '/* 本週組合大致持平；本週有 ${n} 檔持股缺成本 */',
      "const ok = '持股市值 840'",
    ].join('\n')
    expect(scanSource(source, 'fixture.js')).toEqual([])
  })

  it('新標籤不會被誤擋', () => {
    const source = [
      "const kpi = ['持股市值 840', '未實現損益 40', '未實現報酬率 5.00%']",
      "const titles = ['未實現獲利前 5', '未實現虧損前 5']",
      'const s = `狀態：目前有 ${a} 件待追蹤事件，另有 ${b} 件已結束。`',
      'const t = `本次匯出採用的估值資料中，${n} 檔持股皆無可用價格`',
      "const u = '以下 narrative 應聚焦可取得的市場資訊與待驗證前提，不應將本週解讀為持平。'",
    ].join('\n')
    expect(scanSource(source, 'fixture.js')).toEqual([])
  })

  it('repo 現在的四支週報匯出檔是乾淨的', () => {
    const root = path.resolve(__dirname, '../..')
    const result = runCheck(root)
    expect(result.violations).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('任一支檔案回植原句 → 紅，並指出檔名與行號', () => {
    const root = path.resolve(__dirname, '../..')
    const target = WEEKLY_EXPORT_FILES[1]
    const injected = runCheck(root, {
      read: (file) => {
        const text = readFileSync(path.join(root, file), 'utf8')
        return file === target ? `${text}\nexport const regressed = 'Top drags'\n` : text
      },
    })
    expect(injected.ok).toBe(false)
    expect(injected.violations).toHaveLength(1)
    expect(injected.violations[0]).toMatchObject({ file: target, id: 'ranking-losses' })
    expect(injected.violations[0].line).toBeGreaterThan(1)
  })
})
