// @ts-check
//
// **決議文件的表格必須真的是表格。**
//
// 2026-08-28 Codex R15：我在 #1034 改的
// `docs/decisions/2026-04-24-runtime-status-file-policy.md` 有一列被 markdown
// parser 拆成五格（表頭四格），因為儲存格裡寫了 `crontab -l | grep …` 而那個
// 管線符號沒跳脫。渲染出來欄位會錯位，讀者看到的內容跟作者寫的不是同一件事。
//
// 為什麼是 `docs/decisions/**` 而不是全 repo：這一層是**權威層**（CLAUDE.md 的
// 三層 authority 中間那層），表格拆壞會直接誤導後續決策。全 repo 掃出來還有
// 50 條壞列（`docs/portfolio-spec-report/todo.md` 佔一半以上），那是既有債，
// 不在本 PR scope 內。要看完整清單：把下面的 `ROOT` 改成 `.` 再跑一次。
//
// **這不是 security boundary**，只是排版正確性（決議
// `docs/decisions/2026-08-27-detection-gate-threat-model.md` 的 D3 要求寫明）。
import * as prettier from 'prettier'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const ROOT = 'docs/decisions'

/**
 * 已知就壞掉的列，**每一筆都是待修的債，不是豁免**。
 * 修好一筆就從這裡刪掉一筆；只能變少不能變多。
 */
const KNOWN_BROKEN = Object.freeze({
  'docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md': 1,
  'docs/decisions/by-topic/podcast.md': 2,
  'docs/decisions/by-topic/ui-fidelity.md': 1,
})

const trackedDecisionDocs = () =>
  execSync(`git ls-files -z -- ${ROOT}`, { maxBuffer: 1 << 28 })
    .toString()
    .split('\0')
    .filter((f) => f.endsWith('.md'))
    .sort()

/** @returns {Promise<Record<string, number>>} 每份文件壞掉的列數 */
const brokenRowsByFile = async () => {
  /** @type {Record<string, number>} */
  const out = {}
  for (const file of trackedDecisionDocs()) {
    let ast
    try {
      ;({ ast } = await prettier.__debug.parse(readFileSync(file, 'utf8'), { parser: 'markdown' }))
    } catch {
      continue
    }
    let bad = 0
    /** @param {any} node */
    const walk = (node) => {
      if (node?.type === 'table') {
        const width = node.children[0]?.children.length
        for (const row of node.children) if (row.children.length !== width) bad += 1
      }
      for (const child of node?.children ?? []) walk(child)
    }
    walk(ast)
    if (bad > 0) out[file] = bad
  }
  return out
}

describe('docs/decisions 的表格', () => {
  it('偵測器抓得到已知壞掉的那幾份（抓不到 = 下面那條在測空氣）', async () => {
    const broken = await brokenRowsByFile()
    for (const known of Object.keys(KNOWN_BROKEN)) {
      expect(broken, `${known} 沒被偵測到——parser 掃描壞了`).toHaveProperty(known)
    }
  })

  it('沒有新增的壞表格，而且已知的那幾份沒有變更壞', async () => {
    const broken = await brokenRowsByFile()
    const surprises = Object.entries(broken).filter(
      ([f, n]) => !(f in KNOWN_BROKEN) || n > KNOWN_BROKEN[f]
    )
    expect(
      surprises.map(([f, n]) => `${f}（${n} 列，baseline ${KNOWN_BROKEN[f] ?? 0}）`),
      '表格被拆壞了：儲存格裡的 `|` 要寫成 `\\|`，否則 parser 會把它當欄位分隔'
    ).toEqual([])
  })

  it('baseline 裡的每一筆都還真的壞著（修好了就要把它刪掉）', async () => {
    const broken = await brokenRowsByFile()
    for (const [file, n] of Object.entries(KNOWN_BROKEN)) {
      expect(broken[file] ?? 0, `${file} 已經沒有 ${n} 列壞的了，baseline 該更新`).toBe(n)
    }
  })

  it('本 PR 改到的兩份文件是乾淨的', async () => {
    const broken = await brokenRowsByFile()
    for (const f of [
      'docs/decisions/2026-04-24-runtime-status-file-policy.md',
      'docs/decisions/2026-06-03-daily-surface-selector.md',
    ]) {
      expect(broken[f] ?? 0, `${f} 有 ${broken[f]} 列被 parser 拆壞`).toBe(0)
    }
  })
})
