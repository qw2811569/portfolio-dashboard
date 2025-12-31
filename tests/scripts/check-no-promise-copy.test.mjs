// @ts-check
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PROMISE_FAMILY,
  findRetired,
  scanSource,
  REGISTRIES,
} from '../../scripts/check-no-promise-copy.mjs'
const roots = []
afterEach(() =>
  roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true }))
)
function fixture(source) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-promise-'))
  roots.push(root)
  for (const file of [...REGISTRIES, 'src/pages/new-producer.jsx']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(
      path.join(root, file),
      file.endsWith('new-producer.jsx') ? source : 'export const neutral = "現有資料不足"'
    )
  }
  return root
}
describe('#1116 known-family producer guard', () => {
  it.each([
    '明天補',
    '稍後自動補正',
    '等資料補齊就會展開',
    '等資料回來再看',
    '預計今晚 19:00 陸續補齊',
    '上游資料下次會自動補上',
    '晚一點回來會比較完整',
    '目前沒有明顯虧損部位；先完成資料補齊再判斷。',
    '查看今日盤後事件驗證結果（系統會自動完成）',
    '系統將自動完成',
  ])('rejects shipped promise: %s', (text) => {
    expect(PROMISE_FAMILY.some((pattern) => pattern.test(text))).toBe(true)
  })
  it.each([
    '目前缺少成本，請在成交單欄位補齊成本資料',
    '請在成交單欄位補齊成本資料',
    '資料待補 2 檔',
    '目前正在讀取',
    '請重新登入後再試一次。',
    '部分資料狀態異常或更新失敗',
    '部分區塊可能沿用前一次成功的資料，請留意資料日期與狀態提示。',
    '可於 10:30 之後重新檢查',
  ])('accepts current state / action: %s', (text) => {
    expect(PROMISE_FAMILY.some((pattern) => pattern.test(text))).toBe(false)
  })
  it.each([
    `export const copy = '明天' + '補'`,
    'export const copy = `明天${"補"}`',
    `export const copy = ['明天', '補'].join('')`,
    `export const Copy = () => <div>明天補</div>`,
    'export const copy = `${flag ? "明天補" : "現有資料"}`',
  ])('scans new producer and reconstructed output: %s', (source) => {
    const result = scanSource(fixture(source))
    expect(result.issues).toEqual([])
    expect(result.values).toHaveLength(1)
    expect(result.values[0].file).toBe('src/pages/new-producer.jsx')
    expect(result.values[0].text).toContain('明天補')
  })
  it.each([
    '目前沒有明顯虧損部位；先完成資料補齊再判斷。',
    '查看今日盤後事件驗證結果（系統會自動完成）',
  ])('flags the hero promise in a new producer: %s', (text) => {
    const result = scanSource(fixture(`export const copy = ${JSON.stringify(text)}`))
    expect(result.issues).toEqual([])
    expect(result.values).toEqual([
      { file: 'src/pages/new-producer.jsx', line: 1, sink: 'copy', text },
    ])
  })
  it('allows the LOCK cost-input instruction in a producer', () => {
    const result = scanSource(fixture(`export const copy = '請在成交單欄位補齊成本資料'`))
    expect(result.issues).toEqual([])
    expect(result.values).toEqual([])
  })
  it('ignores comments, fails closed on syntax and on omitted registry', () => {
    const root = fixture(`// 明天補\nexport const neutral = '現有資料'`)
    expect(scanSource(root).values).toEqual([])
    fs.unlinkSync(path.join(root, REGISTRIES[1]))
    fs.writeFileSync(path.join(root, 'src/pages/broken.jsx'), 'export const =')
    const issues = scanSource(root).issues.join('\n')
    expect(issues).toContain('parse-error')
    expect(issues).toContain(`scan-coverage: missing ${REGISTRIES[1]}`)
  })
})

const RETIRED = JSON.parse(fs.readFileSync('config/no-promise-copy-retired.json', 'utf8'))
const EXCEPTIONS = JSON.parse(fs.readFileSync('config/no-promise-copy-exceptions.json', 'utf8'))
const LOCK_DIR = 'docs/design-handoff/2026-06-09設計交接檔/project/v2'
const lockRows = fs
  .readFileSync(`${LOCK_DIR}/DAILY-PAGE-DESIGN-LOCK.md`, 'utf8')
  .split('#### 10.4 ')[1]
  .split('#### 10.5 ')[0]
  .split('\n')
  .filter((line) => /^\| D\d{3}/.test(line))
  .flatMap((line) => {
    const cells = line.split('|').map((cell) => cell.trim())
    return cells[1].split('、').map((id) => ({ id, next: cells[4].replace(/\{[^}]+\}/g, '￼') }))
  })
const inventory = new Map()
let inventoryFile = null
for (const line of fs
  .readFileSync(`${LOCK_DIR}/DAILY-PAGE-NO-PROMISE-INVENTORY.md`, 'utf8')
  .split('\n')) {
  inventoryFile = line.match(/^### `(.+?)`/)?.[1] ?? inventoryFile
  const row = line.match(/^(D\d{3}) \| \d+(?:-\d+)? \| .+? \| (.+?) \| (.+?) \| (.*)$/)
  if (row) inventory.set(row[1], { file: inventoryFile, mark: row[2], to: row[3], text: row[4] })
}
const listedFiles = [
  ...new Set([...RETIRED.entries, ...RETIRED.extraFiles].map((entry) => entry.file)),
]
const keptValues = RETIRED.entries.flatMap((entry) =>
  (entry.kept ?? []).map((item) => ({ file: item.file, line: 1, sink: 'copy', text: entry.text }))
)
const collapse = (text) => text.replace(/\s+/gu, ' ').trim()
const current = scanSource(process.cwd())
// 10.4 的新句在程式裡不是單一字面值的列：值在別處、三支合併、或只剩變數。
const NEXT_OVERRIDES = {
  D367: ['src/lib/dailyRitualCopy.js', '僅預覽'],
  D534: null,
  D640: ['src/lib/dailyConfirmationStatus.js', '📈 收盤快版 · 資料確認尚未完成'],
  D641: ['src/lib/dailyConfirmationStatus.js', '確認狀態不明'],
}
// 三列併成一個回傳值：不再看排程日。
const MERGED_ROWS = new Set(['D805', 'D806', 'D807'])
function nextTarget(id) {
  if (NEXT_OVERRIDES[id] !== undefined) return NEXT_OVERRIDES[id]
  return [inventory.get(id).file, lockRows.find((row) => row.id === id).next]
}
// 還原舊句時要換掉的現行程式；沒列的由 10.4 新句在原檔裡的字面值找到。
const RESTORE_OVERRIDES = {
  D367: ["teaser-foot' }, TEASER_PREVIEW_LABEL", "teaser-foot' }, '明早 AI 將展開'"],
  D534: ["      '本期沒有 AI 拆解'", '      `${record.thesis} 持續驗證`'],
  D640: ["'📈 收盤快版 · 資料確認尚未完成'", JSON.stringify(inventory.get('D640').text)],
  D641: ["'確認狀態不明'", JSON.stringify(inventory.get('D641').text)],
}
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function restoreOld(id, source) {
  const old = inventory.get(id).text
  const template = `\`${old.replaceAll('${…}', '${value}')}\``
  const override = RESTORE_OVERRIDES[id]
  if (override) return source.replace(override[0], () => override[1])
  const body = lockRows
    .find((row) => row.id === id)
    .next.split('￼')
    .map(escapeRegex)
    .join('\\$\\{[^`]*?\\}')
  const literal = new RegExp(`(['"\`])${body}\\1`, 'g')
  // 全部換：註解裡也可能引同一句。
  const restored = source.replace(literal, () => template)
  if (restored !== source) return restored
  return source.replace(new RegExp(`>\\s*${body}\\s*<`), () => `>${old}<`)
}
describe('DAILY LOCK 10.4 retired sentences', () => {
  it('lists every changed row of the LOCK table with the inventory text', () => {
    expect(RETIRED.entries.map((entry) => entry.id).sort()).toEqual(
      lockRows.map((row) => row.id).sort()
    )
    expect(lockRows).toHaveLength(152)
    for (const entry of RETIRED.entries) {
      const row = inventory.get(entry.id)
      const text = row.text.replaceAll('${…}', '￼')
      expect(row.to).toBe('改')
      expect(entry).toMatchObject({ file: row.file, mark: row.mark, text })
      expect(Boolean(entry.exact)).toBe(row.mark !== '承諾')
      expect(Boolean(entry.own)).toBe(
        row.mark === '承諾' && (text.includes('￼') || text.length < 10)
      )
    }
  })
  it('passes the current source', () => {
    expect(findRetired(current, RETIRED)).toEqual([])
  })
  // 同檔共用一句的列要計次：少一處或多一處都紅。
  it.each(lockRows)('$id prints the LOCK sentence verbatim, once per row', ({ id }) => {
    const target = nextTarget(id)
    if (!target) return
    const key = target.join('\n')
    const rows = lockRows.filter((row) => nextTarget(row.id)?.join('\n') === key).length
    const found = current.texts.filter(
      (value) => value.file === target[0] && collapse(value.text) === target[1]
    )
    expect(found).toHaveLength(MERGED_ROWS.has(id) ? 1 : rows)
  })
  // 真原始碼換回舊句、走 scanSource，不是拿清單比清單。
  it.each(RETIRED.entries)('turns red when $id is restored in the real source', ({ id, file }) => {
    const source = fs.readFileSync(file, 'utf8')
    const restored = restoreOld(id, source)
    expect(restored).not.toBe(source)
    const root = fixture('export const neutral = "現有資料不足"')
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), restored)
    const texts = [
      ...current.texts.filter((value) => value.file !== file),
      ...scanSource(root).texts.filter((value) => value.file === file),
    ]
    const issues = findRetired({ files: listedFiles, texts }, RETIRED)
    expect(issues.some((issue) => issue.startsWith(`retired ${id}: ${file}`))).toBe(true)
  })
  it('refuses a promise wrapped in a longer value or moved to another listed file', () => {
    const promise = RETIRED.entries.find((entry) => entry.id === 'D161')
    for (const text of [`提醒：\n   ${promise.text}！`, promise.text]) {
      const issues = findRetired(
        {
          files: listedFiles,
          texts: [
            ...keptValues,
            { file: 'src/components/reports/DailyHero.jsx', line: 9, sink: 'copy', text },
          ],
        },
        RETIRED
      )
      expect(issues).toHaveLength(1)
      expect(issues[0]).toContain('DailyHero.jsx:9')
    }
  })
  it('refuses a retired sentence as a value of the stored-copy map', () => {
    for (const text of ['個股判定待補', '等明早', RETIRED.entries[0].text]) {
      const issues = findRetired(
        {
          files: listedFiles,
          texts: [
            ...keptValues,
            { file: 'src/lib/dailyStoredCopy.js', line: 9, sink: 'copy', text },
          ],
        },
        RETIRED
      )
      expect(issues.join('\n')).toContain('dailyStoredCopy.js')
    }
    const doubled = keptValues.filter((value) => value.file === 'src/lib/dailyStoredCopy.js')
    expect(doubled).toHaveLength(5)
    expect(
      findRetired({ files: listedFiles, texts: [...keptValues, doubled[0]] }, RETIRED)
    ).toHaveLength(1)
  })
  it('leaves other files and neutral or short shared wording alone', () => {
    const texts = [
      ...keptValues,
      ...[
        ['src/lib/newsPanelHelpers.js', '等明早 08:30。'],
        ['src/components/reports/DailyPartialState.jsx', '今天值得花 8 分鐘'],
        ['src/lib/appMessages.js', '下一批 ￼ 檔'],
        ['src/lib/accuracyGateUi.js', '明早 08:30'],
        ['src/hooks/useDatasetStatus.js', '等待更新'],
      ].map(([file, text]) => ({ file, line: 1, sink: 'copy', text })),
    ]
    expect(findRetired({ files: listedFiles, texts }, RETIRED)).toEqual([])
  })
  it('fails closed on a missing file, a stale kept count and a malformed entry', () => {
    expect(
      findRetired({ files: listedFiles.slice(1), texts: keptValues }, RETIRED).join('\n')
    ).toContain(`retired-coverage: missing ${listedFiles[0]}`)
    expect(findRetired({ files: listedFiles, texts: [] }, RETIRED)).toHaveLength(keptValues.length)
    const bad = { ...RETIRED, entries: [...RETIRED.entries, RETIRED.entries[0]] }
    expect(findRetired({ files: listedFiles, texts: keptValues }, bad)).toContain(
      `invalid retired entry: ${RETIRED.entries[0].id}`
    )
    expect(() => findRetired({ files: [], texts: [] }, { version: 1, entries: [] })).toThrow()
  })
  it('keeps no exception on a daily page file except the input schema', () => {
    expect(EXCEPTIONS.exceptions.filter((entry) => listedFiles.includes(entry.file))).toEqual([
      expect.objectContaining({ file: 'src/lib/accuracyGateUi.js', kind: 'input-schema' }),
    ])
  })
})
