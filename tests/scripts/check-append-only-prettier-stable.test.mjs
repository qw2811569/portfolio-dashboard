import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import prettier from 'prettier'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DECLARING_POSITIVES,
  LEGAL_NEGATIVES,
  MISALIGNED_TABLE,
} from '../fixtures/append-only-legal-corpus.mjs'
import {
  findSelfDeclaration,
  listTrackedMarkdown,
  runCheck,
} from '../../scripts/check-append-only-prettier-stable.mjs'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 本 repo 目前放了宣告標記的檔案。改動這一串請連 .prettierignore 的 (A) 段一起改。 */
const MARKED_FILES = [
  '.tmp/vercel-full-decoupling/discussion.md',
  'docs/archive/2026-Q2/product-history/portfolio-dashboard-spec.md',
  'docs/audits/2026-04-25-r147-multi-llm-qa.md',
  'docs/coordination/2026-08-08-retro-91-files.md',
  'docs/coordination/research-placement-migration.md',
  'docs/decisions/crossexam/2026-07-28-mechanical-runner-rounds.md',
  'docs/research/dashboard-redesign/rounds/discussion.md',
]

const tmps = []
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop(), { recursive: true, force: true })
})

// 同一張表的 canonical 形式（prettier --write 的輸出）。
const ALIGNED_TABLE = [
  '| a   | bbbbbbbbbb |',
  '| --- | ---------- |',
  '| 1   | 2          |',
  '',
].join('\n')

function makeRepo({ files = {}, prettierignore = '' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'append-only-gate-'))
  tmps.push(root)
  writeFileSync(join(root, '.prettierrc'), '{}\n')
  writeFileSync(join(root, '.prettierignore'), prettierignore)
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  return { root, listFiles: () => Object.keys(files) }
}

const MARKED_DIRTY = `# 共享文件\n\n## Round 1\n\n${MISALIGNED_TABLE}\n<!-- append-only -->\n`

describe(`合法語料 · ${LEGAL_NEGATIVES.length} 條沒有替自己宣告的檔案：一條都不准開火`, () => {
  it.each(LEGAL_NEGATIVES)('%s → 不算宣告', async (_label, doc) => {
    expect(await findSelfDeclaration(doc)).toBeNull()
  })
})

describe(`宣告語料 · ${DECLARING_POSITIVES.length} 條真的放了標記：必須抓到，行號要對`, () => {
  it.each(DECLARING_POSITIVES)('%s → 抓到，行號 %i', async (_label, line, doc) => {
    expect((await findSelfDeclaration(doc))?.line).toBe(line)
  })

  it('回報的 quote 取自原文（未經剝離），可直接貼回檔案搜尋', async () => {
    expect(await findSelfDeclaration('# t\n\n<!--append-only-->\n')).toEqual({
      line: 3,
      quote: '<!--append-only-->',
    })
  })
})

describe('判準是字面比對：標記本身 load-bearing', () => {
  it('標記整行全等才算 —— 前後多一個字就不算', async () => {
    expect((await findSelfDeclaration('# t\n\n<!-- append-only -->\n'))?.line).toBe(3)
    expect(await findSelfDeclaration('# t\n\n<!-- append-only --> ←\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n見 <!-- append-only -->\n')).toBeNull()
  })

  it('表格儲存格裡的標記不算（AST 上是 html 節點，但那一行原文不是標記）', async () => {
    expect(await findSelfDeclaration('# t\n\n| a |\n| - |\n| <!-- append-only --> |\n')).toBeNull()
  })
})

// ── 這一組是本輪的核心：R17 用手寫 regex 剝 fence，只認剛好 3 個分隔字元、收尾還要等長，
// 於是 CommonMark 合法的 ≥4 分隔符 fence 全部被判成宣告（第四輪複審 55 條語料誤報 15 條）。
// 現在邊界改由 prettier 自己的 markdown AST 決定，下面每一條都對應規格的一句話。
describe('code 邊界由 prettier 的 markdown AST 決定（CommonMark §4.5 / §4.6）', () => {
  const quote = (open, close) => `# t\n\n${open}\n<!-- append-only -->\n${close}\n\nend\n`

  it('§4.5 開頭 fence 是「至少三個」連續的 ` 或 ~，不是剛好三個', async () => {
    for (const n of [3, 4, 5, 6, 10]) {
      expect(await findSelfDeclaration(quote('`'.repeat(n), '`'.repeat(n)))).toBeNull()
      expect(await findSelfDeclaration(quote('~'.repeat(n), '~'.repeat(n)))).toBeNull()
    }
  })

  it('§4.5 收尾 fence 只要同字元且「不短於」開頭 —— 可以更長', async () => {
    expect(await findSelfDeclaration(quote('```', '`````'))).toBeNull()
    expect(await findSelfDeclaration(quote('```', '````'))).toBeNull()
    expect(await findSelfDeclaration(quote('````', '``````'))).toBeNull()
    expect(await findSelfDeclaration(quote('~~~', '~~~~~'))).toBeNull()
  })

  it('§4.5 開頭與收尾 fence 都可以縮排 0-3 空白', async () => {
    for (const pad of ['', ' ', '  ', '   ']) {
      const doc = `# t\n\n${pad}\`\`\`\`\n${pad}<!-- append-only -->\n${pad}\`\`\`\`\n\nend\n`
      expect(await findSelfDeclaration(doc)).toBeNull()
    }
    expect(await findSelfDeclaration(quote('````', '   ``````  '))).toBeNull()
  })

  it('§4.5 文件結尾會關閉未收尾的 fence', async () => {
    expect(await findSelfDeclaration('# t\n\n````\n<!-- append-only -->\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n~~~~\n<!-- append-only -->\n')).toBeNull()
  })

  it('§4.5 info string 在開頭 fence 那一行，不影響剝離', async () => {
    expect(await findSelfDeclaration(quote('````md title="x"', '````'))).toBeNull()
    expect(await findSelfDeclaration(quote('~~~~ `md`', '~~~~'))).toBeNull()
  })

  it('§4.5 4-backtick fence 內再包一層 3-backtick fence（4-backtick 的存在理由）', async () => {
    const doc = '# t\n\n````md\n```\n<!-- append-only -->\n```\n````\n\nend\n'
    expect(await findSelfDeclaration(doc)).toBeNull()
  })

  it('§4.6 raw-text HTML 區塊（pre / script / style / textarea）內的標記不算', async () => {
    expect(await findSelfDeclaration('# t\n\n<pre>\n<!-- append-only -->\n</pre>\n')).toBeNull()
    expect(
      await findSelfDeclaration('# t\n\n<pre><code>\n<!-- append-only -->\n</code></pre>\n')
    ).toBeNull()
    expect(
      await findSelfDeclaration('# t\n\n<pre class="x">\n<!-- append-only -->\n</pre>\n')
    ).toBeNull()
    expect(await findSelfDeclaration('# t\n\n<PRE>\n<!-- append-only -->\n</PRE>\n')).toBeNull()
    expect(
      await findSelfDeclaration('# t\n\n<script>\n<!-- append-only -->\n</script>\n')
    ).toBeNull()
    expect(await findSelfDeclaration('# t\n\n<style>\n<!-- append-only -->\n</style>\n')).toBeNull()
  })

  it('§4.6 raw-text 區塊即使被空行切成多個 html 節點也算 code', async () => {
    // prettier 3.8.1 內建的 remark 比 CommonMark 0.30 舊，<textarea> 會被空行切開；
    // 這一條就是 script 裡 §RAW_TEXT 那段補起來的缺口。<pre> 則本來就不被空行切。
    expect(
      await findSelfDeclaration('# t\n\n<textarea>\n\n<!-- append-only -->\n\n</textarea>\n')
    ).toBeNull()
    expect(await findSelfDeclaration('# t\n\n<pre>\n\n<!-- append-only -->\n\n</pre>\n')).toBeNull()
  })

  it('indented code block / inline code / YAML front matter 內的標記不算', async () => {
    expect(await findSelfDeclaration('# t\n\n    <!-- append-only -->\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n\t<!-- append-only -->\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n`<!-- append-only -->`\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n``<!-- append-only -->``\n')).toBeNull()
    expect(await findSelfDeclaration('---\n<!-- append-only -->\n---\n\n# t\n')).toBeNull()
  })

  // R17 的同一個 bug 還有漏報那一面：4-backtick 引用配不上，於是 `[\s\S]*?` 一路吞到檔尾那個
  // 真標記，回報的行號是「引用那一行」。這一條釘住行號必須落在真宣告上。
  it('引用在前、真宣告在後：行號要落在真宣告那一行，不是引用那一行', async () => {
    const doc = '# t\n\n````\n<!-- append-only -->\n````\n\n內文。\n\n<!-- append-only -->\n'
    expect(await findSelfDeclaration(doc)).toEqual({ line: 9, quote: '<!-- append-only -->' })
    const tilde = '# t\n\n~~~\n<!-- append-only -->\n~~~~~\n\n內文。\n\n<!-- append-only -->\n'
    expect((await findSelfDeclaration(tilde))?.line).toBe(9)
  })

  it('行號取自原文行號：fence 在前面時不位移', async () => {
    const doc = '# t\n\n````\na\nb\nc\n````\n\n<!-- append-only -->\n'
    expect((await findSelfDeclaration(doc))?.line).toBe(9)
    expect(doc.split('\n')[8]).toBe('<!-- append-only -->')
  })

  // out-of-band oracle：拿 gate 要防的那支 prettier 的 printer（不是 gate 走的 __debug.parse）
  // 把語料格式化一次，判準必須不變 —— prettier 認定是 code 的東西，gate 也認定是 code。
  it('prettier.format 過一次之後判準不變（引用還是引用）', async () => {
    for (const doc of [
      '# t\n\n````\n<!-- append-only -->\n````\n\nend\n',
      '# t\n\n~~~~\n<!-- append-only -->\n~~~~\n\nend\n',
      '# t\n\n<pre>\n<!-- append-only -->\n</pre>\n\nend\n',
    ]) {
      const formatted = await prettier.format(doc, { parser: 'markdown' })
      expect(await findSelfDeclaration(formatted)).toBeNull()
    }
    const declared = '# t\n\n內文。\n\n<!-- append-only -->\n'
    const formattedDeclared = await prettier.format(declared, { parser: 'markdown' })
    expect(await findSelfDeclaration(formattedDeclared)).not.toBeNull()
  })
})

describe('拿不到 prettier 的 parser 就 fail closed', () => {
  it('沒有 parse 可用 → throw，不退回自己 parse markdown', async () => {
    await expect(
      findSelfDeclaration('# t\n\n<!-- append-only -->\n', { parse: null })
    ).rejects.toThrow(/拿不到 prettier.__debug.parse/)
  })

  it('parse 回傳沒有 ast → throw', async () => {
    await expect(
      findSelfDeclaration('# t\n', { parse: async () => ({ text: 'x' }) })
    ).rejects.toThrow(/沒有回傳 ast/)
  })
})

describe('已知漏報 · 釘住現況（不是想要的行為，是這一版不假裝擋得住的）', () => {
  // 改對了這幾條會讓這裡變紅 —— 那時請連 script 檔頭「已知邊界」與 Round 18 §C 一起更新。
  it('【已知漏報，非期望行為】只用散文宣告、沒放標記 → gate 完全看不見', async () => {
    const doc =
      '# 共享文件\n\n> **這是 append-only 共享文件。** 不要刪改別人的段落，在最後加自己那輪。\n\n## Round 1\n'
    expect(await findSelfDeclaration(doc)).toBeNull()
  })

  it('【已知漏報，非期望行為】標記寫在 blockquote／list item 內 → 不算', async () => {
    expect(await findSelfDeclaration('# t\n\n> <!-- append-only -->\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n- <!-- append-only -->\n')).toBeNull()
  })

  it('【已知漏報，非期望行為】標記被 parser 判成 indented code block → 不算；但那是 parser 說了算，不是固定 4 格', async () => {
    expect(await findSelfDeclaration('# t\n\n    <!-- append-only -->\n')).toBeNull()
    expect(await findSelfDeclaration('# t\n\n\t<!-- append-only -->\n')).toBeNull()
    // 同樣是 4 空白，在 list item 底下只是普通段落 —— 會開火。檔頭邊界第 4 條寫的就是這件事。
    expect((await findSelfDeclaration('# t\n\n- item\n\n    <!-- append-only -->\n'))?.line).toBe(5)
  })

  it('【已知漏報，非期望行為】多行 HTML 註解裡的 append-only → 不算（判準是整行全等）', async () => {
    expect(await findSelfDeclaration('# t\n\n<!--\nappend-only\n-->\n')).toBeNull()
  })

  it('【已知漏報，非期望行為】標記被沒有空行的 raw HTML 區塊包住 → 不算（整段是一個多行 html 節點）', async () => {
    expect(await findSelfDeclaration('# t\n\n<div>\n<!-- append-only -->\n</div>\n')).toBeNull()
    const details = '# t\n\n<details>\n<summary>s</summary>\n<!-- append-only -->\n</details>\n'
    expect(await findSelfDeclaration(details)).toBeNull()
    // 對照組：中間留空行，標記自成一個 html 節點 → 算宣告。
    const spaced = '# t\n\n<details>\n<summary>s</summary>\n\n<!-- append-only -->\n\n</details>\n'
    expect((await findSelfDeclaration(spaced))?.line).toBe(6)
  })

  it('【已知漏報，非期望行為】標記被多行 <!-- --> 註解包住 → 不算', async () => {
    expect(await findSelfDeclaration('# t\n\n<!--\n<!-- append-only -->\n-->\n')).toBeNull()
  })

  it('§RAW_TEXT 配不到收尾標籤就不抑制 —— 不能把後面的真宣告吃掉', async () => {
    // <textarea> 在 prettier 3.8.1 的 remark 裡不是 type 1 區塊，所以這一條走的是 §RAW_TEXT
    // 自己的判斷：開了沒收 → 不抑制。收了才抑制那一半由上面 §4.6 那條釘住。
    const doc = '# t\n\n<textarea>\n\n內文。\n\n<!-- append-only -->\n'
    expect((await findSelfDeclaration(doc))?.line).toBe(7)
  })

  it('【已知漏報，非期望行為】未收尾的 <pre> 被 parser 吞到檔尾，後面的真宣告看不見', async () => {
    // 這是 CommonMark §4.6 type 1 的規則（沒有收尾標籤就到檔尾），parser 做的，不是 §RAW_TEXT。
    expect(await findSelfDeclaration('# t\n\n<pre>\n\n內文。\n\n<!-- append-only -->\n')).toBeNull()
    // 對照組：<div> 不是 raw-text，遇到空行就結束 → 後面的宣告照樣抓得到。
    expect(
      (await findSelfDeclaration('# t\n\n<div>\n\n內文。\n\n<!-- append-only -->\n'))?.line
    ).toBe(7)
  })

  it('fence 內寫的 <pre> 不會抑制後面的真宣告（§RAW_TEXT 只掃 html 節點的行）', async () => {
    // 開場 <pre> 在 code fence 裡（code 節點，掃不到），收尾 </pre> 才是真的 html 節點。
    // 若改成掃全檔每一行，這兩個會配成一對、把中間第 7 行的真宣告吃掉。
    const doc = '# t\n\n```html\n<pre>\n```\n\n<!-- append-only -->\n\n</pre>\n'
    expect((await findSelfDeclaration(doc))?.line).toBe(7)
  })
})

describe('斷言：帶標記就必須列進 .prettierignore', () => {
  it('帶標記、不在 .prettierignore → 紅，且指名該檔與標記行', async () => {
    const { root, listFiles } = makeRepo({ files: { 'docs/shared.md': MARKED_DIRTY } })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(false)
    expect(r.violations).toHaveLength(1)
    expect(r.violations[0].file).toBe('docs/shared.md')
    expect(r.violations[0].line).toBe(9)
  })

  it('列進 .prettierignore → 綠', async () => {
    const { root, listFiles } = makeRepo({
      files: { 'docs/shared.md': MARKED_DIRTY },
      prettierignore: 'docs/shared.md\n',
    })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(true)
    expect(r.declared).toHaveLength(1)
    expect(r.declared[0].ignored).toBe(true)
  })

  // R15 把「內容已 canonical」也當成合法手段，於是紅燈條件被 pre-commit 的 lint-staged 走掉
  // （它在 commit 存在之前就把 staged md 變 canonical）。R16 拿掉，本輪維持拿掉。
  it('內容已 canonical 但不在 .prettierignore → 仍然紅（canonical 不是保護）', async () => {
    const clean = MARKED_DIRTY.replace(MISALIGNED_TABLE, ALIGNED_TABLE)
    const { root, listFiles } = makeRepo({ files: { 'docs/shared.md': clean } })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(false)
    expect(r.violations.map((v) => v.file)).toEqual(['docs/shared.md'])
  })

  it('.prettierignore 寫成目錄項 → 底下的檔案算 ignored', async () => {
    const { root, listFiles } = makeRepo({
      files: { 'docs/coordination/shared.md': MARKED_DIRTY },
      prettierignore: 'docs/coordination/\n',
    })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(true)
    expect(r.declared[0].ignored).toBe(true)
  })

  // git mv 之後 .prettierignore 的字面路徑不再命中 → 這一條就是「改名讓保護脫鉤」。
  it('.prettierignore 的路徑指不到該檔（打錯／檔案已改名）→ 紅', async () => {
    const { root, listFiles } = makeRepo({
      files: { 'docs/archive/shared.md': MARKED_DIRTY },
      prettierignore: 'docs/coordination/shared.md\n',
    })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(false)
    expect(r.violations.map((v) => v.file)).toEqual(['docs/archive/shared.md'])
  })

  it('沒有標記的髒檔 → 不歸本 gate 管', async () => {
    const { root, listFiles } = makeRepo({
      files: { 'docs/plain.md': `# 一般文件\n\n${MISALIGNED_TABLE}` },
    })
    const r = await runCheck({ root, listFiles })
    expect(r.ok).toBe(true)
    expect(r.declared).toHaveLength(0)
  })

  it('合法語料整批放進同一個 repo（.prettierignore 全空）→ 零 finding', async () => {
    const files = Object.fromEntries(
      LEGAL_NEGATIVES.map(([label, doc], i) => [`docs/${i}-${label.split(' ')[0]}.md`, doc])
    )
    const { root, listFiles } = makeRepo({ files })
    const r = await runCheck({ root, listFiles })
    expect(r.declared).toEqual([])
    expect(r.ok).toBe(true)
  })
})

// Every test in here scans the WHOLE repo (`runCheck({ root: REPO_ROOT })`
// walks every tracked markdown file). The 15s default timed this block out on
// 2026-08-30 (#1051); 30s was then borrowed from the sibling whole-repo suite
// (`tests/scripts/backlog-tracker.test.mjs`), and on 2026-09-28 (#1143) the
// same test crossed 30s too.
//
// Observed, not root-caused: on that runner the CLI version of one scan takes
// 7.7-8.8s in the static step, where nothing else runs, while this test took
// 10-26s inside the parallel vitest run. (The runner takes one job at a time,
// so a queue of other PRs is not what runs beside it.) So `verify:local:tests`
// excludes this file from the parallel run and runs it on its own right after
// (sealed in scripts/check-fidelity-skips.mjs).
const REPO_SCAN_TIMEOUT_MS = 30000

describe('本 repo 現況（回歸釘樁）', () => {
  it('git ls-files 真的列得到 tracked markdown', () => {
    const files = listTrackedMarkdown(REPO_ROOT)
    expect(files.length).toBeGreaterThan(100)
    expect(files).toContain('docs/coordination/research-placement-migration.md')
  }, REPO_SCAN_TIMEOUT_MS)

  it('全 repo 零 finding，且帶標記的就是這 7 份', async () => {
    const r = await runCheck({ root: REPO_ROOT })
    expect(r.violations).toEqual([])
    expect(r.declared.map((d) => d.file).sort()).toEqual(MARKED_FILES)
    expect(r.declared.every((d) => d.ignored)).toBe(true)
  }, REPO_SCAN_TIMEOUT_MS)

  // research-placement-migration.md 內有多行「看起來是標記」的行：§A 的 3-backtick fence 示範、
  // Round 18 §D 的 4-backtick fence 示範，檔尾那一行才是真宣告。回報行號必須落在最後那一行。
  // 動態算，不寫死行號 —— 這個檔是 append-only，之後每 append 一輪行號都會漂。
  it('本 repo 真實檔案的行號落在檔尾真宣告，不是前面的 fence 示範', async () => {
    const rel = 'docs/coordination/research-placement-migration.md'
    const src = readFileSync(join(REPO_ROOT, rel), 'utf8')
    const markerLines = src
      .split('\n')
      .map((line, i) => (/^<!--[ \t]*append-only[ \t]*-->$/.test(line.trim()) ? i + 1 : 0))
      .filter(Boolean)
    // 至少要有「兩個 fence 示範 + 一個真宣告」，否則這條測試量不到東西。
    expect(markerLines.length).toBeGreaterThanOrEqual(3)
    const r = await runCheck({ root: REPO_ROOT })
    const hit = r.declared.find((d) => d.file === rel)
    expect(hit?.line).toBe(markerLines[markerLines.length - 1])
  }, REPO_SCAN_TIMEOUT_MS)

  it('【已知漏報，非期望行為】tracking-universe.md 是 section-scoped 散文宣告，gate 看不見；它靠 .prettierignore 的 (B) 段手工列', async () => {
    const r = await runCheck({ root: REPO_ROOT })
    expect(r.declared.map((d) => d.file)).not.toContain('docs/podcast/tracking-universe.md')
  }, REPO_SCAN_TIMEOUT_MS)

  it('前幾輪在本 repo 的偵測誤報不會回來：這兩份合法檔從未自稱 append-only', async () => {
    const r = await runCheck({ root: REPO_ROOT })
    const files = r.declared.map((d) => d.file)
    expect(files).not.toContain(
      'docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md'
    )
    expect(files).not.toContain('docs/coordination/cross-session-hook-consensus.md')
    expect(files).not.toContain('CLAUDE.md')
  }, REPO_SCAN_TIMEOUT_MS)
})
