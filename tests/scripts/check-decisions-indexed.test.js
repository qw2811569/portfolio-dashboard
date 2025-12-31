import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  bodyBannerMarks,
  countPrimaryRows,
  fixCounts,
  markerCellMarks,
  runCheck,
} from '../../scripts/check-decisions-indexed.mjs'

const SCRIPT = join(process.cwd(), 'scripts', 'check-decisions-indexed.mjs')

const tmps = []
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop(), { recursive: true, force: true })
})

// 最小可通過的 repo fixture：2 個 decision 檔、1 個 topic 子索引、結構化主表、宣告全一致。
function makeRepo({
  total = '2',
  topicCount = '2',
  indexTopicRow = true,
  claimLine = true,
  orphan = false,
  podcastSuffix = '',
  extraMainRows = [],
  rowsOutsideMain = [],
  alphaMark = '',
  alphaBody = '# alpha\n',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'decisions-gate-'))
  tmps.push(root)
  const dDir = join(root, 'docs', 'decisions')
  const tDir = join(dDir, 'by-topic')
  mkdirSync(tDir, { recursive: true })

  writeFileSync(join(dDir, '2026-01-01-alpha.md'), alphaBody)
  writeFileSync(join(dDir, '2026-01-02-beta.md'), '# beta\n')
  if (orphan) writeFileSync(join(dDir, '2026-01-03-orphan.md'), '# orphan\n')

  writeFileSync(
    join(tDir, 'governance.md'),
    [
      '# gov',
      '| | Decision | 日期 | 摘要 |',
      '|---|---|---|---|',
      `| ${alphaMark} | [2026-01-01-alpha](../2026-01-01-alpha.md) | 2026-01-01 | a |`,
      '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |',
      '### 🔗 跨主題（也與本主題相關，主條目在他處）',
      '',
      '| | Decision | 日期 | 摘要 |',
      '|---|---|---|---|',
      '| | [2026-01-01-alpha](../2026-01-01-alpha.md) | 2026-01-01 | cross-ref 不算 primary |',
      '',
    ].join('\n')
  )

  const lines = ['# index', '', '## 📂 主題子索引', '']
  lines.push('| 主題 | 子索引 | 數量 | ⭐ |')
  lines.push('|---|---|---|---|')
  if (indexTopicRow) {
    lines.push(
      `| 🧭 Gov | [\`by-topic/governance.md\`](./by-topic/governance.md) | ${topicCount} | — |`
    )
  }
  for (const r of extraMainRows) lines.push(r)
  lines.push('')
  if (claimLine) lines.push(`**合計 ${total} 個 decision 檔**${podcastSuffix}。`)
  lines.push('')
  lines.push('## 其他 section')
  for (const r of rowsOutsideMain) lines.push(r)
  writeFileSync(join(dDir, 'index.md'), lines.join('\n'))
  return root
}

describe('countPrimaryRows — 跨主題列不算 primary', () => {
  it('只數跨主題 header 前、Decision cell 有 dated link 的列', async () => {
    const text = [
      '| | Decision | 日期 |',
      '|---|---|---|',
      '| | [2026-01-01-a](../2026-01-01-a.md) | d |',
      '### 🔗 跨主題',
      '| | [2026-01-02-b](../2026-01-02-b.md) | d |',
    ].join('\n')
    expect(countPrimaryRows(text)).toBe(1)
  })
})

describe('runCheck — orphan / 合計 / topic count', () => {
  it('一致的樹 → ok', async () => {
    const r = await runCheck(makeRepo())
    expect(r.errors).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.count).toBe(2)
  })

  it('orphan decision（沒有 primary entry）→ fail', async () => {
    const r = await runCheck(makeRepo({ orphan: true, total: '3' }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('2026-01-03-orphan.md')
  })

  it('合計宣告錯 → fail（69/75/76 vs actual 的歷史 drift 不准再綠）', async () => {
    const r = await runCheck(makeRepo({ total: '99' }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('宣告合計 99')
  })

  it('缺「合計 N」宣告行 → fail', async () => {
    const r = await runCheck(makeRepo({ claimLine: false }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('找不到')
  })

  it('topic row 數量宣告錯 → fail（7 vs 8 / 15 vs 16 / 12 vs 13 的歷史 drift 不准再綠）', async () => {
    const r = await runCheck(makeRepo({ topicCount: '999' }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('數量宣告 999')
    expect(r.errors.join('\n')).toContain('實際 primary 列 2')
  })
})

describe('runCheck — rev3.1 primary 語意單一套', () => {
  it('只出現在跨主題段的 decision → 仍是 orphan（cross-only link 不算 primary）', async () => {
    const root = makeRepo({ total: '3' })
    const dDir = join(root, 'docs', 'decisions')
    writeFileSync(join(dDir, '2026-01-04-crossonly.md'), '# c\n')
    const gov = join(dDir, 'by-topic', 'governance.md')
    writeFileSync(
      gov,
      readFileSync(gov, 'utf8') +
        '| | [2026-01-04-crossonly](../2026-01-04-crossonly.md) | 2026-01-04 | 跨主題列 |\n'
    )
    const r = await runCheck(root)
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('2026-01-04-crossonly.md')
  })

  it('只被 index.md umbrella 欄（cell 4）引用的 decision → 仍是 orphan', async () => {
    const root = makeRepo({ total: '3' })
    const dDir = join(root, 'docs', 'decisions')
    writeFileSync(join(dDir, '2026-01-05-umbonly.md'), '# u\n')
    const idx = join(dDir, 'index.md')
    const lines = readFileSync(idx, 'utf8').split('\n')
    const i = lines.findIndex((l) => l.includes('by-topic/governance.md'))
    lines[i] = lines[i].replace('| — |', '| [2026-01-05-umbonly](./2026-01-05-umbonly.md) |')
    writeFileSync(idx, lines.join('\n'))
    const r = await runCheck(root)
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('2026-01-05-umbonly.md')
  })
})

describe('runCheck — rev3.3 結構化主表（對決輪 T1）', () => {
  it('刪掉整條 topic row → fail（exact-set：regex-iteration false-green 不准再綠）', async () => {
    const r = await runCheck(makeRepo({ indexTopicRow: false }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('主表缺 by-topic/governance.md')
  })

  it('malformed duplicate（count=N/A）→ fail（parser 不得靜默跳過）', async () => {
    const r = await runCheck(
      makeRepo({
        extraMainRows: [
          '| 🧭 Gov2 | [`by-topic/governance.md`](./by-topic/governance.md) | N/A | — |',
        ],
      })
    )
    expect(r.ok).toBe(false)
    const msg = r.errors.join('\n')
    expect(msg).toContain('不是純數字')
    expect(msg).toContain('重複 row')
  })

  it('合法 topic row 移到主表區域外 → fail（缺主表 row）', async () => {
    const r = await runCheck(
      makeRepo({
        indexTopicRow: false,
        rowsOutsideMain: [
          '| 🧭 Gov | [`by-topic/governance.md`](./by-topic/governance.md) | 2 | — |',
        ],
      })
    )
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('主表缺 by-topic/governance.md')
  })

  it('不存在 topic 的 malformed extra row → fail（unknown + 非數字都報）', async () => {
    const r = await runCheck(
      makeRepo({
        extraMainRows: ['| 🧭 Ghost | [`by-topic/ghost.md`](./by-topic/ghost.md) | N/A | — |'],
      })
    )
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('ghost.md')
  })

  it('主表出現無法辨識的 row → fail', async () => {
    const r = await runCheck(makeRepo({ extraMainRows: ['| 神秘 row | 沒有 link | 3 | — |'] }))
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('無法辨識的 row')
  })
})

// #30 R14：主表只收子索引列。直接連 decision 的列（舊的 Podcast 列）自帶一套規則，R12 F1／F2、R14 G2 三個漏網
// 都出在它；Podcast 2026-07-27 起改成子索引（by-topic/podcast.md），真的索引早就沒有那一列，所以整個拿掉。
// 主條目（子索引主列、必讀段）連到不存在的檔一律是結構問題（R14 G1）。
describe('runCheck — 主表只收子索引列；主條目要連到存在的 decision（#30 R14）', () => {
  const indexBytes = (root) => readFileSync(join(root, 'docs', 'decisions', 'index.md'), 'utf8')
  const govPath = (root) => join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
  const BETA_ROW = '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n'
  const addMustRead = (root, bullet) => {
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(
      idx,
      readFileSync(idx, 'utf8').replace(
        '## 📂 主題子索引',
        `## 🔴 開工前必讀（跨所有主題）\n\n${bullet}\n\n## 📂 主題子索引`
      )
    )
    return root
  }
  /** beta 從子索引拿掉（那一列換成 replacement）、改放必讀段 */
  const betaOnlyInMustRead = (root, replacement) => {
    const gov = readFileSync(govPath(root), 'utf8')
    if (!gov.includes(BETA_ROW)) throw new Error('fixture 漂了：子索引裡找不到 beta 那一列')
    writeFileSync(govPath(root), gov.replace(BETA_ROW, replacement))
    return addMustRead(root, '- [beta](./2026-01-02-beta.md) — 必讀')
  }

  it.each([
    ['🎙️ Podcast（舊格式）', '🎙️ Podcast'],
    ['successor（R12 F1）', 'successor'],
    ['not Podcast（R14 G2）', 'not Podcast'],
  ])(
    '直連 decision 的主表列：%s → 無法辨識的 row、那份不算有主條目、--fix 不動',
    async (_label, topic) => {
      // 合計行照舊格式寫「含 podcast 1」：R14 G2 的原始重現，舊版檢查器在這裡整個放行
      const root = makeRepo({
        total: '3',
        podcastSuffix: '（含 podcast 1）',
        extraMainRows: [`| ${topic} | [2026-02-01-pod](./2026-02-01-pod.md) | 1 | — |`],
      })
      writeFileSync(join(root, 'docs', 'decisions', '2026-02-01-pod.md'), '# p\n')
      const before = indexBytes(root)
      const { ok, errors } = await runCheck(root)
      expect(ok).toBe(false)
      expect(errors.join('\n')).toContain('主表出現無法辨識的 row')
      expect(errors.join('\n')).toContain('  - docs/decisions/2026-02-01-pod.md')
      expect((await fixCounts(root)).changes).toEqual([])
      expect(indexBytes(root)).toBe(before)
    }
  )

  it('合計行還留著「（含 podcast N）」→ 結構問題、--fix 不動', async () => {
    const root = makeRepo({ podcastSuffix: '（含 podcast 0）' })
    const before = indexBytes(root)
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('index.md 第 9 行有「（含 podcast N）」')
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexBytes(root)).toBe(before)
  })

  it('正例：beta 只在必讀段、子索引只剩 alpha 一條主列 → 綠', async () => {
    const root = betaOnlyInMustRead(makeRepo({ topicCount: '1' }), '')
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  it('子索引主列連到不存在的 decision（R14 G1：數量、合計都「對得上」）→ 結構問題、--fix 不動', async () => {
    const root = betaOnlyInMustRead(
      makeRepo({ topicCount: '2' }),
      '| | [ghost](../2026-01-03-ghost.md) | 2026-01-03 | g |\n'
    )
    const before = indexBytes(root)
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('1 條主條目連到不存在的 decision')
    expect(errors.join('\n')).toContain('  - by-topic/governance.md：2026-01-03-ghost.md')
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexBytes(root)).toBe(before)
  })

  it('必讀段的主條目連到不存在的 decision → 結構問題', async () => {
    const root = addMustRead(makeRepo(), '- [ghost](./2026-01-03-ghost.md) — 必讀')
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('  - index.md 必讀段：2026-01-03-ghost.md')
  })
})

// #30 R16 H1：主表表頭原本看內容（`| 主題 |`），第一格寫「主題」的資料列被當表頭跳過、重複的主題列就沒進 exact-set。
// 改成看結構（表格第一列、下一行是分隔列），而且逐行分出的資料列要跟畫面上（Markdown 解析後）的一樣
describe('runCheck — 主表的資料列：表頭看結構、逐行與畫面一致（#30 R16）', () => {
  const indexPath = (root) => join(root, 'docs', 'decisions', 'index.md')
  const GOV_ROW = '| 🧭 Gov | [`by-topic/governance.md`](./by-topic/governance.md) | 2 | — |\n'
  const editIndex = (root, edit) => {
    const text = readFileSync(indexPath(root), 'utf8')
    const next = edit(text)
    if (next === text) throw new Error('fixture 漂了：index.md 沒有被改到')
    writeFileSync(indexPath(root), next)
    return root
  }
  const afterGovRow = (root, extra) => editIndex(root, (t) => t.replace(GOV_ROW, GOV_ROW + extra))

  it('第一格寫「主題」的重複資料列（R16 H1 原樣）→ 重複 row、--fix 不動、CLI exit 1', async () => {
    const root = makeRepo({
      extraMainRows: ['| 主題 | [`by-topic/governance.md`](./by-topic/governance.md) | 2 | — |'],
    })
    const before = readFileSync(indexPath(root), 'utf8')
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('index.md 主表 by-topic/governance.md 有 2 條重複 row')
    expect((await fixCounts(root)).changes).toEqual([])
    mkdirSync(join(root, 'scripts'))
    const copy = join(root, 'scripts', 'check-decisions-indexed.mjs')
    writeFileSync(copy, readFileSync(SCRIPT, 'utf8'))
    symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
    expect(spawnSync(process.execPath, [copy, '--fix'], { encoding: 'utf8' }).status).toBe(1)
    expect(readFileSync(indexPath(root), 'utf8')).toBe(before)
  })

  it('沒有開頭 `|` 的續行（畫面上照樣是一列）→ 兩邊對不上', async () => {
    const root = afterGovRow(
      makeRepo(),
      'Gov2 | [`by-topic/governance.md`](./by-topic/governance.md) | 2 | — |\n'
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('第 8 行只有畫面上是資料列')
  })

  it('少了分隔列（畫面上是一段文字，不是表格）→ 兩邊對不上', async () => {
    const root = editIndex(makeRepo(), (t) => t.replace('|---|---|---|---|\n', ''))
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('第 5 行只有檢查器當成資料列')
  })

  it.each([
    ['表格中間的分隔列（畫面上是一列 ---）', '|---|---|---|---|\n'],
    ['全空白的一列（不是分隔列）', '| | | | |\n'],
  ])('%s → 是資料列、無法辨識', async (_label, extra) => {
    const { ok, errors } = await runCheck(afterGovRow(makeRepo(), extra))
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('主表出現無法辨識的 row')
    expect(errors.join('\n')).not.toContain('檢查器逐行分出來的跟畫面上')
  })

  // #30 R18：逐行那邊只認行首 `|`，清單、引用區塊裡的表格兩邊一起看不到——主表 section 只准頂層表格
  const NESTED_TABLE = [
    '| 主題 | 子索引 | 數量 | ⭐ |',
    '|---|---|---|---|',
    '| 🧭 Gov | [`by-topic/governance.md`](./by-topic/governance.md) | 2 | — |',
  ]
  it.each([
    ['清單項裡', `\n- extra\n\n${NESTED_TABLE.map((l) => `  ${l}`).join('\n')}\n`, 11],
    ['引用區塊裡', `\n${NESTED_TABLE.map((l) => `> ${l}`).join('\n')}\n`, 9],
  ])('主表 section %s的表格（畫面看得到、數量不算）→ 結構問題', async (_label, extra, line) => {
    const { ok, errors } = await runCheck(afterGovRow(makeRepo(), extra))
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain(`index.md 主表 section 第 ${line} 行有不在頂層的表格`)
  })

  it('分隔列有空格子的兩行假表（R18：放寬分隔列就會被當成表頭吞掉）→ 兩邊對不上', async () => {
    const root = afterGovRow(makeRepo(), '\n| fake | cols | 2 | — |\n|---| |---|---|\n')
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('第 9 行只有檢查器當成資料列；第 10 行只有檢查器當成資料列')
  })

  it('主表標題多了字（`## 📂 主題子索引（新版）`）→ 不算主表', async () => {
    const root = editIndex(makeRepo(), (t) =>
      t.replace('## 📂 主題子索引\n', '## 📂 主題子索引（新版）\n')
    )
    const { errors } = await runCheck(root)
    expect(errors.join('\n')).toContain('找不到「## 📂 主題子索引」主表 section')
    expect(errors.join('\n')).toContain('index.md 第 3 行的標題長得像主表／必讀段，但不是全名')
  })

  it('必讀段標題多了字（`## 🔴 開工前必讀（已作廢）`）→ 裡面的項目不給主條目', async () => {
    const root = makeRepo({ topicCount: '1' })
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    const betaRow = '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n'
    const text = readFileSync(gov, 'utf8')
    if (!text.includes(betaRow)) throw new Error('fixture 漂了：子索引裡找不到 beta 那一列')
    writeFileSync(gov, text.replace(betaRow, ''))
    editIndex(root, (t) =>
      t.replace(
        '## 📂 主題子索引',
        '## 🔴 開工前必讀（已作廢）\n\n- [beta](./2026-01-02-beta.md) — 必讀\n\n## 📂 主題子索引'
      )
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('  - docs/decisions/2026-01-02-beta.md')
    expect(errors.join('\n')).toContain('index.md 第 3 行的標題長得像主表／必讀段，但不是全名')
  })

  it('正式主表之外再放一段 `## 📂 主題子索引（舊）` 的表格 → 標題長得像，報錯', async () => {
    const root = editIndex(makeRepo(), (t) =>
      t.replace(
        '## 其他 section',
        '## 📂 主題子索引（舊）\n\n| 主題 | 子索引 | 數量 | ⭐ |\n|---|---|---|---|\n| 🧭 Gov | [`by-topic/governance.md`](./by-topic/governance.md) | 9 | — |\n\n## 其他 section'
      )
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('index.md 第 11 行的標題長得像主表／必讀段，但不是全名')
  })

  it.each([
    ['多一個空白', '##  📂 主題子索引（舊）', 11],
    ['底線式標題', '📂 主題子索引（舊）\n---', 11],
    ['引用區塊裡的全名', '> ## 📂 主題子索引', 11],
  ])('畫面上長得像主表的標題（%s）→ 報錯', async (_label, heading, line) => {
    const root = editIndex(makeRepo(), (t) =>
      t.replace('## 其他 section', `${heading}\n\n## 其他 section`)
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain(
      `index.md 第 ${line} 行的標題長得像主表／必讀段，但不是全名`
    )
  })

  // #30 R20：Markdown 遇到一級標題就結束前一段；原本兩邊都只在 `## ` 停，一起把下一章的表格、清單算進來
  it('主表標題與表格之間夾一個一級標題（R20 fixture 1）→ 表格不在主表、--fix 不動', async () => {
    const root = editIndex(makeRepo(), (t) =>
      t.replace('## 📂 主題子索引\n\n', '## 📂 主題子索引\n\n# 新的一級章節\n\n')
    )
    const before = readFileSync(indexPath(root), 'utf8')
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('index.md 主表缺 by-topic/governance.md 的 topic row')
    expect(errors.join('\n')).toContain('不在「## 📂 主題子索引」主表 section 內')
    // 兩邊都在一級標題結束主表，所以資料列對得上（只有一邊停，就會多一條「逐行跟畫面不一樣」）
    expect(errors.join('\n')).not.toContain('檢查器逐行分出來的跟畫面上')
    expect((await fixCounts(root)).changes).toEqual([])
    expect(readFileSync(indexPath(root), 'utf8')).toBe(before)
  })

  it('必讀段標題與項目之間夾一個一級標題（R20 fixture 2）→ 那一項不給主條目', async () => {
    const root = makeRepo({ topicCount: '1' })
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    const betaRow = '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n'
    const text = readFileSync(gov, 'utf8')
    if (!text.includes(betaRow)) throw new Error('fixture 漂了：子索引裡找不到 beta 那一列')
    writeFileSync(gov, text.replace(betaRow, ''))
    editIndex(root, (t) =>
      t.replace(
        '## 📂 主題子索引',
        '## 🔴 開工前必讀（跨所有主題）\n\n# 新的一級章節\n\n- [beta](./2026-01-02-beta.md) — 必讀\n\n## 📂 主題子索引'
      )
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('  - docs/decisions/2026-01-02-beta.md')
  })

  it.each([
    // 基礎 fixture 已有主表、沒有必讀段：主表再插一段、必讀段插兩段，都變成 2 次
    ['主表', '## 📂 主題子索引', 1],
    ['必讀段', '## 🔴 開工前必讀（跨所有主題）', 2],
  ])('%s的正式標題出現兩次（R20：第二段沒人檢查）→ 報錯', async (_label, heading, inserts) => {
    const extra = Array.from({ length: inserts }, () => `${heading}\n\n說明文字\n\n`).join('')
    const root = editIndex(makeRepo(), (t) =>
      t.replace('## 其他 section', `${extra}## 其他 section`)
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain(`index.md「${heading}」出現 2 次`)
  })

  it('（含 podcast N/A）這種非數字寫法 → 一樣報', async () => {
    const root = makeRepo({ podcastSuffix: '（含 podcast N/A）' })
    expect((await runCheck(root)).errors.join('\n')).toContain(
      'index.md 第 9 行有「（含 podcast N）」'
    )
  })
})

// followups #30：rebase 時兩邊各自把同一格從 35 改成 36，git 自動合併成 36（實際 37）；合計行則衝突。
// --fix 只改數字、值從實際檔案算，結構問題留給 runCheck
describe('fixCounts（--fix）：只改數字，值從實際檔案算', () => {
  const indexText = (root) => readFileSync(join(root, 'docs', 'decisions', 'index.md'), 'utf8')

  it('rebase 合錯的 topic 數量與合計 → 照實改寫，之後 runCheck 綠', async () => {
    const root = makeRepo({ total: '1', topicCount: '1' })
    expect((await runCheck(root)).ok).toBe(false)
    expect((await fixCounts(root)).changes).toEqual([
      'by-topic/governance.md 數量 1 → 2',
      '合計 1 → 2',
    ])
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  it('一致的樹 → 不改、檔案 bytes 不變', async () => {
    const root = makeRepo()
    const before = indexText(root)
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexText(root)).toBe(before)
  })

  it('malformed 的數量 cell（N/A）不碰——--fix 不掩蓋結構問題', async () => {
    const root = makeRepo({ topicCount: 'N/A' })
    expect((await fixCounts(root)).changes).toEqual([])
    expect((await runCheck(root)).errors.join('\n')).toContain('不是純數字')
  })

  it('孤兒 decision（結構問題）→ --fix 什麼都不改、bytes 不變、runCheck 仍報孤兒', async () => {
    const root = makeRepo({ orphan: true })
    const before = indexText(root)
    const { changes, refused } = await fixCounts(root)
    expect(changes).toEqual([])
    expect(refused.join('\n')).toContain('結構有問題')
    expect(indexText(root)).toBe(before)
    const r = await runCheck(root)
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('2026-01-03-orphan.md')
  })

  // #30 R4（Codex）：複製一列 primary，數量往上修就全綠——重複的 primary 列是結構問題
  it('同一份 decision 在子索引有兩條 primary 列 → runCheck 報錯、--fix 不改', async () => {
    const root = makeRepo()
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    const dup = '| | [2026-01-01-alpha](../2026-01-01-alpha.md) | 2026-01-01 | 重複 |'
    writeFileSync(gov, readFileSync(gov, 'utf8').replace('### 🔗 跨主題', `${dup}\n### 🔗 跨主題`))
    expect((await runCheck(root)).errors.join('\n')).toContain('重複的 primary 列')
    const before = indexText(root)
    const { changes, refused } = await fixCounts(root)
    expect(changes).toEqual([])
    expect(refused.join('\n')).toContain('結構有問題')
    expect(indexText(root)).toBe(before)
    expect((await runCheck(root)).ok).toBe(false)
  })

  it('同一份 decision 在兩個子索引都是 primary → runCheck 報重複', async () => {
    const root = makeRepo()
    writeFileSync(
      join(root, 'docs', 'decisions', 'by-topic', 'product.md'),
      [
        '# product',
        '| | Decision | 日期 | 摘要 |',
        '|---|---|---|---|',
        '| | [2026-01-01-alpha](../2026-01-01-alpha.md) | 2026-01-01 | 又一條 |',
        '',
      ].join('\n')
    )
    expect((await runCheck(root)).errors.join('\n')).toContain('2026-01-01-alpha.md（2 條）')
  })

  // #30 R8：檢查器逐行讀到的條目要跟畫面上（Markdown 解析後）的一致；對不上就是結構問題，runCheck 紅、--fix 不動。
  // 取代 R4 的圍欄解析與 R7 的歧義結構清單——兩者都被找到漏洞（清單項裡的圍欄、HTML 註解、行內 code……）
  const appendTo = (root, rel, text) => {
    const file = join(root, 'docs', 'decisions', rel)
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('## 其他 section', `## 其他 section\n\n${text}\n`)
    )
  }
  const editGov = (root, edit) => {
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    writeFileSync(gov, edit(readFileSync(gov, 'utf8')))
  }
  const mismatchError = async (root, rel = 'index.md') =>
    (await runCheck(root)).errors.find((e) =>
      e.startsWith(`docs/decisions/${rel} 的條目，檢查器逐行讀到的跟畫面上`)
    )
  const expectFixUntouched = async (root) => {
    const before = indexText(root)
    const { changes, refused } = await fixCounts(root)
    expect(changes).toEqual([])
    expect(refused.join('\n')).toContain('結構有問題')
    expect(indexText(root)).toBe(before)
  }
  const BETA_MUST_READ = '[beta](./2026-01-02-beta.md)'

  it.each([
    ['fenced code 裡的合計', '```md\n**合計 999 個 decision 檔**\n```', '合計 999'],
    ['四個反引號圍欄裡夾三個反引號', '````md\n```\n**合計 999 個 decision 檔**\n````', '合計 999'],
    ['波浪號圍欄裡的合計', '~~~\n**合計 999 個 decision 檔**\n~~~', '合計 999'],
    ['四格縮排（程式碼）的合計', '    **合計 999 個 decision 檔**', '合計 999'],
    ['tab 縮排（程式碼）的合計', '\t**合計 999 個 decision 檔**', '合計 999'],
    ['引用裡的合計', '> 例如 **合計 999 個 decision 檔**', '合計 999'],
    ['HTML 註解裡的合計', '<!-- **合計 999 個 decision 檔** -->', '合計 999'],
    [
      '清單項裡開圍欄的假 must-read',
      `- \`\`\`\n  - ${BETA_MUST_READ}\n  \`\`\``,
      '2026-01-02-beta',
    ],
    ['清單項裡 HTML 註解包住的連結', `- 說明 <!-- ${BETA_MUST_READ} -->`, '2026-01-02-beta'],
    ['行內 code 包住的連結', `- \`${BETA_MUST_READ}\``, '2026-01-02-beta'],
    ['跳脫的方括號', '- \\[beta\\](./2026-01-02-beta.md)', '2026-01-02-beta'],
    ['圖片語法', `- !${BETA_MUST_READ}`, '2026-01-02-beta'],
    ['圍欄裡的假二級標題', '```\n## 假標題\n```', '二級標題'],
    ['圍欄裡的假一級標題（#30 R20：一級標題也會結束一段）', '```\n# 假標題\n```', '一級標題'],
    // 同一行同一個連結兩次、其中一次在行內 code 裡：只比集合會漏掉（R12 F2 的重複直連就是這樣被灌大）
    [
      '同一行同一個連結兩次、一次在行內 code 裡',
      `- ${BETA_MUST_READ} \`${BETA_MUST_READ}\``,
      '2026-01-02-beta',
    ],
  ])('index.md 有%s → 只有檢查器看到、--fix 不動', async (_, text, fragment) => {
    const root = makeRepo()
    appendTo(root, 'index.md', text)
    const err = await mismatchError(root)
    expect(err).toContain('只有檢查器看到——第')
    expect(err).toContain(fragment)
    expect((await runCheck(root)).ok).toBe(false)
    await expectFixUntouched(root)
  })

  it.each([
    [
      '被空行切出表格的列（10/1 真檔 governance.md 就是這樣，畫面上是一段文字）',
      (t) => t.replace('| | [2026-01-02-beta]', '\n| | [2026-01-02-beta]'),
      '表格第 2 欄裡的連結 ../2026-01-02-beta.md',
    ],
    [
      '`\\|` 讓 Decision 欄錯位',
      (t) =>
        t.replace(
          '| | [2026-01-02-beta](../2026-01-02-beta.md)',
          '| x \\| [2026-01-02-beta](../2026-01-02-beta.md)'
        ),
      '表格第 2 欄裡的連結 ../2026-01-02-beta.md',
    ],
    [
      '圍欄裡的假「🔗 跨主題」標題',
      (t) => t.replace('| | Decision |', '```\n### 🔗 跨主題（範例）\n```\n\n| | Decision |'),
      '「🔗 跨主題」標題',
    ],
    [
      '引用的延續行寫成表格列',
      (t) =>
        t.replace(
          '\n### 🔗',
          '\n> 說明\n| | [2026-01-02-beta](../2026-01-02-beta.md) | x | y |\n\n### 🔗'
        ),
      '表格第 2 欄裡的連結 ../2026-01-02-beta.md',
    ],
  ])('子索引有%s → 只有檢查器看到、--fix 不動', async (_, edit, fragment) => {
    const root = makeRepo()
    editGov(root, edit)
    const err = await mismatchError(root, 'by-topic/governance.md')
    expect(err).toContain('只有檢查器看到——第')
    expect(err).toContain(fragment)
    await expectFixUntouched(root)
  })

  // #30 R8 Codex 反例 A：孤兒檢查原本認 Decision 欄裡任何一個連結，重複與數量只認第一個。
  // 現在四處都用 primarySubjectOf（第一個 `../` 連結）
  it('Decision 欄用 <br> 接的第二個連結不算主條目 → 沒有自己那一列的檔是孤兒、--fix 不動', async () => {
    const root = makeRepo({ topicCount: '1' })
    editGov(root, (t) =>
      t
        .replace('| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n', '')
        .replace(
          '[2026-01-01-alpha](../2026-01-01-alpha.md) | 2026-01-01 | a |',
          '[2026-01-01-alpha](../2026-01-01-alpha.md)<br>[2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-01 | a |'
        )
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('docs/decisions/2026-01-02-beta.md')
    await expectFixUntouched(root)
  })

  it('子索引的 Decision 欄寫 `./` 連結（從 by-topic 看是壞連結）不算主條目 → 孤兒', async () => {
    const root = makeRepo()
    editGov(root, (t) =>
      t.replace(
        '| | [2026-01-02-beta](../2026-01-02-beta.md)',
        '| | [2026-01-02-beta](./2026-01-02-beta.md)'
      )
    )
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('docs/decisions/2026-01-02-beta.md')
  })

  // #30 R8 Codex 反例 B：參考式連結在畫面上是連結，原本兩份視圖一起漏看；現在畫面那份照定義解析
  it('參考式連結多出一列 beta → 只有畫面上有、--fix 不動', async () => {
    const root = makeRepo()
    editGov(
      root,
      (t) =>
        t.replace(
          '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |',
          '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n| | [beta][bref] | 2026-01-02 | duplicate |'
        ) + '\n[bref]: ../2026-01-02-beta.md\n'
    )
    const err = await mismatchError(root, 'by-topic/governance.md')
    expect(err).toContain('只有畫面上有——第')
    expect(err).toContain('表格第 2 欄裡的連結 ../2026-01-02-beta.md')
    await expectFixUntouched(root)
  })

  it('參考式連結的 id 大小寫不同也是同一個定義（GitHub 不分大小寫）→ 只有畫面上有', async () => {
    const root = makeRepo()
    editGov(
      root,
      (t) =>
        t.replace(
          '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |',
          '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n| | [beta][BRef] | 2026-01-02 | duplicate |'
        ) + '\n[bref]: ../2026-01-02-beta.md\n'
    )
    expect(await mismatchError(root, 'by-topic/governance.md')).toContain('只有畫面上有——第')
  })

  it('帶 title 的連結：畫面上是連結、檢查器不認 → 只有畫面上有', async () => {
    const root = makeRepo()
    editGov(root, (t) =>
      t.replace(
        '(../2026-01-02-beta.md) | 2026-01-02 | b |',
        '(../2026-01-02-beta.md "beta") | 2026-01-02 | b |'
      )
    )
    expect(await mismatchError(root, 'by-topic/governance.md')).toContain('只有畫面上有——第')
  })

  it.each([
    ['<a href> 連結', '<a href="../2026-01-02-beta.md">beta</a>'],
    ['未知標籤（GitHub 會吞掉）', '<AsOfLabel>'],
    ['行內 HTML 註解', '<!-- 備註 -->'],
  ])('子索引摘要欄有 %s → HTML 也算對不上', async (_, html) => {
    const root = makeRepo()
    editGov(root, (t) => t.replace('| 2026-01-02 | b |', `| 2026-01-02 | b ${html} |`))
    expect(await mismatchError(root, 'by-topic/governance.md')).toContain('HTML（索引檔只收 <br>')
  })

  it('對照組：沒有定義的方括號文字（`[DEPRECATED]`，真檔 ops.md 的寫法）不是連結 → 對得上', async () => {
    const root = makeRepo()
    editGov(root, (t) =>
      t.replace('| 2026-01-02 | b |', '| 2026-01-02 | b，印 [DEPRECATED] 到 stderr |')
    )
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  // #30 R10 C1／C2：index.md 只有「必讀段每條頂層項目的第一個連結」給 primary（主表 Podcast 列 R14 拿掉了）
  const withoutBetaRow = (root) =>
    editGov(root, (t) =>
      t.replace('| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n', '')
    )
  const addMustRead = (root, bullets) => {
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(
      idx,
      readFileSync(idx, 'utf8').replace(
        '## 📂 主題子索引',
        `## 🔴 開工前必讀（跨所有主題）\n\n${bullets}\n\n## 📂 主題子索引`
      )
    )
  }

  it('必讀段一條項目的第一個連結 → 那份算有主條目（正例）', async () => {
    const root = makeRepo({ topicCount: '1' })
    withoutBetaRow(root)
    addMustRead(root, '- [beta](./2026-01-02-beta.md) — 跨主題必讀')
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  it.each([
    [
      '必讀項目裡的第二個連結（「alpha — 已被 beta 取代」，R10 C1）',
      (root) =>
        addMustRead(
          root,
          '- [alpha](./2026-01-01-alpha.md) — 已被 [beta](./2026-01-02-beta.md) 取代'
        ),
    ],
    ['必讀段的巢狀項目', (root) => addMustRead(root, '- 相關\n  - [beta](./2026-01-02-beta.md)')],
    ['必讀段以外的清單項', (root) => appendTo(root, 'index.md', '- [beta](./2026-01-02-beta.md)')],
    [
      '其他段落表格的第二欄（R10 C2）',
      (root) =>
        appendTo(
          root,
          'index.md',
          '| 說明 | 連結 |\n|---|---|\n| successor | [beta](./2026-01-02-beta.md) |'
        ),
    ],
  ])('%s 只是提及 → 沒有自己條目的 beta 是孤兒、--fix 不動', async (_, mention) => {
    const root = makeRepo({ topicCount: '1' })
    withoutBetaRow(root)
    mention(root)
    const { ok, errors } = await runCheck(root)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain('docs/decisions/2026-01-02-beta.md')
    await expectFixUntouched(root)
  })

  it('R6 反例：index.md 的 fenced 假 must-read 掩護孤兒 → 對不上，--fix 不動', async () => {
    const root = makeRepo({ total: '1', topicCount: '1' })
    editGov(root, (t) =>
      t
        .split('\n')
        .filter((l) => !l.includes('2026-01-02-beta'))
        .join('\n')
    )
    appendTo(root, 'index.md', `\`\`\`\n- ${BETA_MUST_READ}\n\`\`\``)
    expect(await mismatchError(root)).toContain('2026-01-02-beta')
    expect((await runCheck(root)).ok).toBe(false)
    await expectFixUntouched(root)
  })

  it('R6 反例：子索引的 fenced 假 primary 列 → 對不上，--fix 不動', async () => {
    const root = makeRepo({ total: '1', topicCount: '1' })
    editGov(root, (t) =>
      t.replace(
        '| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |',
        '```\n| | [2026-01-02-beta](../2026-01-02-beta.md) | 2026-01-02 | b |\n```'
      )
    )
    expect(await mismatchError(root, 'by-topic/governance.md')).toContain('2026-01-02-beta')
    await expectFixUntouched(root)
  })

  it.each([
    [
      '像真檔那樣的引用說明（沒有連結、表格列、合計）',
      'index.md',
      '> 規則：開新討論前先搜這裡。\n> 標記：⭐ authority',
    ],
    [
      '四格縮排的巢狀清單裡的 decision 連結（畫面上也是清單項）',
      'index.md',
      `- 相關\n    - ${BETA_MUST_READ}`,
    ],
    // 圍欄裡不放 `# `／`## ` 開頭的行：逐行掃描會在那裡切段（#30 R20），見上面「圍欄裡的假一級／二級標題」
    ['沒有連結也沒有合計的 fenced 範例', 'index.md', '```md\n- 一般文字\n```'],
  ])('對照組：%s → 對得上、runCheck 綠', async (_, rel, text) => {
    const root = makeRepo()
    appendTo(root, rel, text)
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  it('對照組：Decision 格子裡用 <br> 接第二個連結（真檔寫法）→ 對得上、runCheck 綠', async () => {
    const root = makeRepo()
    editGov(root, (t) =>
      t.replace(
        '| 2026-01-02 | b |',
        '| 2026-01-02 | b<br>見 [2026-01-01-alpha](../2026-01-01-alpha.md) |'
      )
    )
    expect(await runCheck(root)).toMatchObject({ ok: true, errors: [] })
  })

  it('主表外同格式的 row 不改', async () => {
    const outside = '| 🧭 Gov | [`by-topic/governance.md`](./by-topic/governance.md) | 99 | — |'
    const root = makeRepo({ rowsOutsideMain: [outside] })
    await fixCounts(root)
    expect(indexText(root)).toContain(outside)
  })

  // #30 R2（Codex）：decision 檔和它的索引列一起不見，往下修會讓檢查全綠——只往上修
  it('decision 檔和索引列一起不見 → 不往下修、檔案 bytes 不變、runCheck 仍紅', async () => {
    const root = makeRepo()
    rmSync(join(root, 'docs', 'decisions', '2026-01-02-beta.md'))
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    writeFileSync(
      gov,
      readFileSync(gov, 'utf8')
        .split('\n')
        .filter((l) => !l.includes('2026-01-02-beta'))
        .join('\n')
    )
    expect((await runCheck(root)).ok).toBe(false)
    const before = indexText(root)
    const { changes, refused } = await fixCounts(root)
    expect(changes).toEqual([])
    expect(refused).toHaveLength(2)
    expect(refused.join('\n')).toContain('不自動往下修')
    expect(indexText(root)).toBe(before)
    expect((await runCheck(root)).ok).toBe(false)
  })

  it('合計宣告有兩條 → runCheck 報錯、--fix 不改合計', async () => {
    const root = makeRepo({ total: '1', extraMainRows: [], rowsOutsideMain: [] })
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(
      idx,
      readFileSync(idx, 'utf8').replace(
        '## 其他 section',
        '**合計 99 個 decision 檔**\n\n## 其他 section'
      )
    )
    expect((await runCheck(root)).errors.join('\n')).toContain('只能一條')
    const before = indexText(root)
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexText(root)).toBe(before)
  })

  it('合計宣告在主表 section 外 → runCheck 報錯、--fix 不改', async () => {
    const root = makeRepo({ claimLine: false })
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(
      idx,
      readFileSync(idx, 'utf8').replace(
        '## 📂 主題子索引',
        '**合計 1 個 decision 檔**。\n\n## 📂 主題子索引'
      )
    )
    expect((await runCheck(root)).errors.join('\n')).toContain(
      '不在「## 📂 主題子索引」主表 section 內'
    )
    const before = indexText(root)
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexText(root)).toBe(before)
  })

  it('（含 podcast N）寫在合計以外的地方 → 一樣報、--fix 不改', async () => {
    const root = makeRepo()
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(
      idx,
      readFileSync(idx, 'utf8').replace(
        '## 其他 section',
        '另見（含 podcast 0）\n\n## 其他 section'
      )
    )
    expect((await runCheck(root)).errors.join('\n')).toContain(
      'index.md 第 11 行有「（含 podcast N）」'
    )
    const before = indexText(root)
    expect((await fixCounts(root)).changes).toEqual([])
    expect(indexText(root)).toBe(before)
  })

  it('數字從 9 變 10：兩側仍各留一個空格', async () => {
    const root = makeRepo({ total: '9', topicCount: '9' })
    const gov = join(root, 'docs', 'decisions', 'by-topic', 'governance.md')
    const extra = []
    for (let i = 3; i <= 10; i++) {
      const name = `2026-01-${String(i).padStart(2, '0')}-x${i}`
      writeFileSync(join(root, 'docs', 'decisions', `${name}.md`), `# ${name}\n`)
      extra.push(`| | [${name}](../${name}.md) | 2026-01-01 | x |`)
    }
    writeFileSync(
      gov,
      readFileSync(gov, 'utf8').replace('### 🔗 跨主題', `${extra.join('\n')}\n### 🔗 跨主題`)
    )
    expect((await fixCounts(root)).changes).toEqual([
      'by-topic/governance.md 數量 9 → 10',
      '合計 9 → 10',
    ])
    expect(indexText(root)).toContain('| 10 |')
    expect((await runCheck(root)).ok).toBe(true)
  })

  it('CRLF 的 index.md：改完仍是 CRLF、runCheck 綠', async () => {
    const root = makeRepo({ total: '1', topicCount: '1' })
    const idx = join(root, 'docs', 'decisions', 'index.md')
    writeFileSync(idx, readFileSync(idx, 'utf8').replace(/\n/g, '\r\n'))
    expect((await fixCounts(root)).changes).toEqual([
      'by-topic/governance.md 數量 1 → 2',
      '合計 1 → 2',
    ])
    expect(indexText(root)).not.toMatch(/[^\r]\n/)
    expect((await runCheck(root)).ok).toBe(true)
  })

  it('數字不符的錯誤訊息指出修法指令', async () => {
    expect((await runCheck(makeRepo({ total: '99' }))).errors.join('\n')).toContain(
      'npm run fix:decisions-index'
    )
  })

  it('CLI：--fix 印出改了什麼、之後照 runCheck 結果決定 exit code（腳本複製成實體檔，不用 symlink）', async () => {
    const root = makeRepo({ total: '1', topicCount: '1' })
    mkdirSync(join(root, 'scripts'))
    const copy = join(root, 'scripts', 'check-decisions-indexed.mjs')
    writeFileSync(copy, readFileSync(SCRIPT, 'utf8'))
    // 腳本本身是實體檔（見標題）；node_modules 用 symlink 讓它找得到 prettier 的 markdown parser（#30 R8）
    symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'))
    const before = spawnSync(process.execPath, [copy], { encoding: 'utf8' })
    expect(before.status).toBe(1)
    const fixed = spawnSync(process.execPath, [copy, '--fix'], { encoding: 'utf8' })
    expect(fixed.status).toBe(0)
    expect(fixed.stdout).toContain('--fix：by-topic/governance.md 數量 1 → 2；合計 1 → 2')
    expect(fixed.stdout).toContain('要在審查時確認')
    expect(fixed.stdout).toContain('OK')
    expect(spawnSync(process.execPath, [copy], { encoding: 'utf8' }).status).toBe(0)
  })
})

describe('runCheck 回傳形狀', () => {
  it('欄位穩定（consumer 依賴 ok/errors/count/topics）', async () => {
    const r = await runCheck(makeRepo())
    expect(Object.keys(r).sort()).toEqual(['count', 'errors', 'ok', 'topics'])
  })
})

// rev4 — 作廢標記雙向 parity。事故：2026-08-23 agent ripgrep 落在
// 2026-05-05-agent-bridge-dogfood-revival.md §S8（第 76 行），照著一條同檔後段
// 早已推翻的規則做了一整輪白工；那一段當時沒有任何標記，而落在第 76 行的人
// 不會回頭看 index.md。
const drift = (errors) => errors.find((e) => e.includes('作廢標記兩邊對不上'))

describe('bodyBannerMarks — 只認 `>` blockquote 上的標記', () => {
  it('抓 blockquote 上的 🜕 / ⚰️', async () => {
    expect([...bodyBannerMarks('# t\n> 🜕 這節死了\n')]).toEqual(['🜕'])
    expect([...bodyBannerMarks('# t\n> ⚰️ 整份考古\n')]).toEqual(['⚰️'])
  })

  it('不含 variation selector 的 ⚰ 也算（同一個符號兩種寫法）', async () => {
    expect([...bodyBannerMarks('# t\n> ⚰ 整份考古\n')]).toEqual(['⚰️'])
  })

  it('表格 cell / 內文裡的符號不算 banner — banner 要是獨立警語行', async () => {
    expect(bodyBannerMarks('| x | ⚰️ 已過 |\n說明裡提到 🜕 這個符號\n').size).toBe(0)
  })

  it('同一份可以同時帶兩種標記', async () => {
    expect([...bodyBannerMarks('> 🜕 a\n\n> ⚰️ b\n')].sort()).toEqual(['⚰️', '🜕'])
  })
})

describe('markerCellMarks — 只讀 by-topic row 的 marker cell（cell 1）', () => {
  it('讀 cell 1，不被 Decision cell / 摘要 cell 的符號污染', async () => {
    expect([...markerCellMarks('| 🜕 | [a](../2026-01-01-a.md) | d | m |')]).toEqual(['🜕'])
    expect(markerCellMarks('| ⭐ | [a](../2026-01-01-a.md) | d | 已被 ⚰️ 取代 |').size).toBe(0)
  })
})

describe('作廢標記雙向 parity', () => {
  it('索引標 🜕、本文也有 🜕 banner → 過', async () => {
    const errors = (
      await runCheck(makeRepo({ alphaMark: '🜕', alphaBody: '# alpha\n\n> 🜕 §2 已被推翻。\n' }))
    ).errors
    expect(drift(errors)).toBeUndefined()
  })

  it('索引標了、本文沒 banner → 紅（grep 進本文的人看不到警告）', async () => {
    const errors = (await runCheck(makeRepo({ alphaMark: '🜕' }))).errors
    expect(drift(errors)).toContain('2026-01-01-alpha.md')
    expect(drift(errors)).toContain('索引=🜕')
  })

  it('本文有 banner、索引沒標 → 也紅（主地圖說謊）', async () => {
    const errors = (await runCheck(makeRepo({ alphaBody: '# alpha\n\n> 🜕 §2 已被推翻。\n' })))
      .errors
    expect(drift(errors)).toContain('2026-01-01-alpha.md')
    expect(drift(errors)).toContain('本文=🜕')
  })

  it('exact set 不是 subset：索引 🜕 vs 本文 ⚰️ 要紅', async () => {
    const errors = (
      await runCheck(makeRepo({ alphaMark: '🜕', alphaBody: '# alpha\n\n> ⚰️ 整份考古。\n' }))
    ).errors
    expect(drift(errors)).toContain('2026-01-01-alpha.md')
  })

  it('本文符號在表格 cell 不算 banner → 索引標了仍要紅', async () => {
    const errors = (
      await runCheck(makeRepo({ alphaMark: '⚰️', alphaBody: '# alpha\n\n| 現況 | ⚰️ 已過 |\n' }))
    ).errors
    expect(drift(errors)).toContain('2026-01-01-alpha.md')
  })

  it('兩邊都沒標記 → 過（絕大多數檔就是這樣，不能整片噴紅）', async () => {
    expect(drift((await runCheck(makeRepo())).errors)).toBeUndefined()
  })

  it('orphan 檔不重複噴 marker drift（orphan 檢查已經報過）', async () => {
    const errors = (await runCheck(makeRepo({ orphan: true, total: '3' }))).errors
    expect(errors.some((e) => e.includes('no PRIMARY entry'))).toBe(true)
    expect(drift(errors)).toBeUndefined()
  })
})
