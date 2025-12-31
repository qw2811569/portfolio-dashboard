// @ts-check
// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  renderView1,
  renderDashboard,
  mergeDecisionRows,
} from '../../scripts/render-podcast-dashboard.mjs'

const DAY = '2026-06-01'
const DIMENSIONS = { value: 65, growth: 72, flow: 43, risk: 81 }
const baseRow = {
  code: '9001',
  name: '測試甲',
  label: '測試策略',
  status: 'Watch',
  signal_score: 37,
  action: '觀望',
  dimensions: DIMENSIONS,
  rationale: 'Watch — signal_score=37 not at upgrade threshold',
}

afterEach(() => {
  document.body.innerHTML = ''
})

function mountRows(rows) {
  document.body.innerHTML = renderView1({ day: DAY, health: { level: 'L0' }, decisionRows: rows })
}

function cardText(code, selector) {
  return document.querySelector(`#stock-${code} ${selector}`)?.textContent
}

describe('#1153 EX2: card rationale has an independent per-code oracle', () => {
  it('translates distinct reasons and preserves unknown/empty text without inventing PASS or action', () => {
    mountRows([
      baseRow,
      { ...baseRow, code: '9002', rationale: 'Radar — waiting for catalyst (signal_score=0)' },
      { ...baseRow, code: '9003', rationale: '主攻 + signal 74 + 2/3 triggers PASS' },
      { ...baseRow, code: '9004', rationale: '待查 <b>粗</b> & <i> "來源"' },
      { ...baseRow, code: '9005', rationale: '' },
    ])
    // Literal contract strings; do not call humanizeReason for expected.
    for (const [code, expected] of [
      ['9001', 'Watch:訊號 37 未達升級門檻 → 觀望'],
      ['9002', 'Radar:訊號 0、等催化事件 → 觀望'],
      ['9003', '主攻:訊號 74、2/3 觸發通過 → 加碼'],
      ['9004', '待查 <b>粗</b> & <i> "來源"'],
      ['9005', ''],
    ]) {
      expect(cardText(code, '.why'), `EX2 rationale ${code}`).toBe(expected)
    }
    expect(document.querySelector('#stock-9004 .why')?.children).toHaveLength(0)
  })
})

describe('#1153 EX3: missing health row preserves Markdown evidence', () => {
  it('keeps zero, nonzero and unknown scores/actions when only a different code has health', () => {
    const markdownRows = [
      { code: '9001', signal_score: 0, action: '維持', rationale: '零分待查' },
      { code: '9002', signal_score: 37, action: '觀望', rationale: '等待催化' },
      { code: '9003', signal_score: null, action: '退出', rationale: '分數缺值' },
    ]
    const merged = mergeDecisionRows(markdownRows, [{ ...baseRow, code: '9000' }])
    expect(merged.slice(0, 3), 'EX3 unmatched Markdown branch').toEqual([
      {
        code: '9001',
        signal_score: 0,
        action: '維持',
        rationale: '零分待查',
        dimension_source: 'markdown',
      },
      {
        code: '9002',
        signal_score: 37,
        action: '觀望',
        rationale: '等待催化',
        dimension_source: 'markdown',
      },
      {
        code: '9003',
        signal_score: null,
        action: '退出',
        rationale: '分數缺值',
        dimension_source: 'markdown',
      },
    ])
  })

  it('reaches Markdown fallback through real file inputs and displays honest card and copy-pack values', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'podcast-renderer-oracle-'))
    try {
      const podcastDir = path.join(root, 'podcast')
      const dayDir = path.join(podcastDir, DAY)
      const healthPath = path.join(root, 'health.json')
      const outputPath = path.join(root, 'index.html')
      await mkdir(dayDir, { recursive: true })
      await writeFile(
        path.join(dayDir, 'trade-decision.md'),
        [
          '| 代碼 | 名稱 | label | status | signal | 動作 | 理由 |',
          '|---|---|---|---|---|---|---|',
          '| 9001 | 測試甲 | 測試策略 | Watch | 0 | **維持** | 零分待查 |',
          '| 9002 | 測試乙 | 測試策略 | Watch | 37 | **觀望** | 等待催化 |',
          '| 9003 | 測試丙 | 測試策略 | Watch | | **退出** | 分數缺值 |',
        ].join('\n')
      )
      await writeFile(
        healthPath,
        JSON.stringify({
          level: 'L0',
          decision_rows: [
            {
              ...baseRow,
              code: '9000',
              name: '健康列',
              trigger_lines: { hold: '續抱:健康列自訂', exit: '出場:健康列自訂' },
              triggers_matched: [
                { condition: '估值:health raw 對照', status: 'PASS' },
                { condition: '風險:health raw 對照', status: 'FAIL' },
              ],
            },
          ],
        })
      )
      await renderDashboard({ podcastDir, healthPath, outputPath, day: DAY })
      document.body.innerHTML = await readFile(outputPath, 'utf8')
      // An unrelated complete health row renders normally; the three missing
      // rows retain their distinct Markdown scores and report missing dimensions.
      expect(cardText('9000', '.score .v'), 'EX3 health positive control').toBe('37')
      expect(cardText('9000', '.hold'), 'EX4 health file explicit hold').toBe('續抱:健康列自訂')
      expect(cardText('9000', '.exit'), 'EX4 health file explicit exit').toBe('出場:健康列自訂')
      for (const [code, score, reason] of [
        ['9001', '0', '零分待查'],
        ['9002', '37', '等待催化'],
        ['9003', '--', '分數缺值'],
      ]) {
        expect(cardText(code, '.score .v'), `EX3 Markdown score ${code}`).toBe(score)
        expect(cardText(code, '.why'), `EX3 Markdown rationale ${code}`).toBe(reason)
        expect(cardText(code, '.action'), `EX3 missing dimensions ${code}`).toBe('觀望')
        expect(cardText(code, '.hold'), `EX3 fallback reached ${code}`).toBe(
          '暫觀望:health artifact 未提供四維分數'
        )
      }
      const material = document.querySelector('#material-md')?.textContent
      for (const line of ['| 9001 | 測試甲 | 0 | 觀望 |', '| 9002 | 測試乙 | 37 | 觀望 |'])
        expect(material, 'EX3 copy-pack').toContain(line)
      // Both Top 3 lists rank the three scored inputs before the unknown
      // fourth row. Its '--' card above is the missing-score witness.
      expect(material, 'EX3 unknown score is outside Top 3').not.toContain('| 9003 |')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('#1153 EX4: explicit trigger lines retain their own text', () => {
  it('uses explicit hold, watch fallback, and default hold independently of the exit', () => {
    mountRows([
      { ...baseRow, trigger_lines: { hold: '續抱:守 <98> & 量縮', exit: '出場:跌破 98' } },
      {
        ...baseRow,
        code: '9002',
        trigger_lines: { watch: '觀望:等待營收', exit: '出場:法人轉賣' },
      },
      { ...baseRow, code: '9003', trigger_lines: { exit: '出場:風險升高' } },
      { ...baseRow, code: '9004', trigger_lines: { hold: '續抱:資料確認' } },
    ])
    for (const [code, hold, exit] of [
      ['9001', '續抱:守 <98> & 量縮', '出場:跌破 98'],
      ['9002', '觀望:等待營收', '出場:法人轉賣'],
      ['9003', '續抱:觸發條件維持', '出場:風險升高'],
      ['9004', '續抱:資料確認', '出場:退出訊號觸發'],
    ]) {
      expect(cardText(code, '.hold'), `EX4 hold ${code}`).toBe(hold)
      expect(cardText(code, '.exit'), `EX4 exit ${code}`).toBe(exit)
    }
  })
})

describe('#1153 EX5: raw trigger fallback is reachable and has literal oracles', () => {
  it('shows the first two PASS/FAIL labels, ignores UNKNOWN, and does not invent a pass count', () => {
    mountRows([
      {
        ...baseRow,
        triggers_matched: [
          { condition: '估值:低於同業', status: 'PASS' },
          { condition: '不明:待補', status: 'UNKNOWN' },
          { condition: '成長:營收增加', status: 'PASS' },
          { condition: '籌碼:外資賣', status: 'FAIL' },
          { condition: '第三通過:不應顯示', status: 'PASS' },
          { condition: '風險:波動', status: 'FAIL' },
          { condition: '第三失敗:不應顯示', status: 'FAIL' },
        ],
      },
      {
        ...baseRow,
        code: '9002',
        trigger_lines: {},
        triggers_matched: [
          { condition: '未知:待補', status: 'UNKNOWN' },
          { condition: '籌碼:外資賣', status: 'FAIL' },
        ],
      },
      { ...baseRow, code: '9003', trigger_lines: null, triggers_matched: [] },
      { ...baseRow, code: '9004', triggers_matched: null },
    ])
    // These labels can only appear via the raw-trigger branch: no trigger_lines
    // supplies them, and all four dimensions are complete.
    for (const [code, hold, exit] of [
      ['9001', '續抱:估值 + 成長 維持 PASS', '出場:籌碼 / 風險 持續 FAIL'],
      ['9002', '續抱:訊號條件維持', '出場:籌碼 持續 FAIL'],
      ['9003', '續抱:訊號條件維持', '出場:退出訊號觸發'],
      ['9004', '續抱:訊號條件維持', '出場:退出訊號觸發'],
    ]) {
      expect(cardText(code, '.hold'), `EX5 raw hold ${code}`).toBe(hold)
      expect(cardText(code, '.exit'), `EX5 raw exit ${code}`).toBe(exit)
    }
  })

  it('incomplete dimensions take precedence over either misleading trigger source', () => {
    mountRows([
      {
        ...baseRow,
        dimensions: { ...DIMENSIONS, risk: null },
        trigger_lines: { hold: '續抱:全部通過', exit: '出場:自訂' },
      },
      {
        ...baseRow,
        code: '9002',
        dimensions: null,
        triggers_matched: [{ condition: '估值:通過', status: 'PASS' }],
      },
    ])
    for (const code of ['9001', '9002']) {
      expect(cardText(code, '.hold'), `dimension guard ${code}`).toBe(
        '暫觀望:health artifact 未提供四維分數'
      )
      expect(cardText(code, '.exit'), `dimension guard ${code}`).toBe(
        '等待下一次 cron 寫入四維後再判斷'
      )
    }
  })
})
