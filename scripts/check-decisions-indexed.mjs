// @ts-check
/**
 * Decisions index guard (2026-06-25, rev 2; 2026-07-26 rev 3 — claude-md slim PR-B Codex F7/N3).
 *
 * docs/decisions/index.md + by-topic/*.md are the canonical map the three LLMs grep before
 * opening any new discussion. The index had drifted: 12 committed decisions (incl the design-
 * fidelity gate) were not referenced anywhere, so a read-only agent could miss a binding rule
 * or re-open a settled topic. This guard makes the map self-enforcing.
 *
 * A decision counts as indexed only when it has a PRIMARY entry, i.e. it is the subject of a
 * row, NOT merely mentioned as another row's "已被 X 取代 / 隸屬 X" successor link:
 *   - in a by-topic table, the file's link is in the Decision column (2nd cell), OR
 *   - in index.md it is the first link of a top-level must-read bullet.
 * (rev 1 used a bare `corpus.includes(basename)`, which Codex showed passes a decision that
 *  only appears as a supersede-target link with no row of its own — and substring-collides on
 *  2026-05-03-foo.md vs 2026-05-03-foobar.md. Both are fixed by matching the `](…/file)` link
 *  form in the Decision column.)
 *
 * rev 3: also validates the human-readable counts in index.md — the「合計 N 個 decision 檔」
 * grand total AND each topic row's 數量 cell vs the sub-index's actual primary rows. Orphan-only
 * checking let 69/75/76-vs-actual drift ship repeatedly while the gate stayed green.
 *
 * rev 4 (2026-08-23): supersession-marker parity. The map told the truth while the documents
 * lied. 2026-08-23 an agent grepped 2026-05-05-agent-bridge-dogfood-revival.md §S8, followed a
 * rule the SAME file's 2026-05-28 section had already overturned, and burned a work cycle
 * teaching the VM to run Codex — a capability the later section says it must not have. The
 * overturned section carried no marker, and nobody reads index.md when ripgrep lands them at
 * line 76. Parity is now enforced BOTH ways and by exact set equality:
 *   set(🜕/⚰️ in the file's primary index row marker cell) === set(🜕/⚰️ on `>` banner lines in the body)
 * Subset would let index=🜕 sit against body=⚰️ (three docs did exactly that: the banner claimed
 * the whole file was dead while the index correctly said only one section was).
 *
 * Marker direction is pinned by this gate, and the index legend states it: 🜕/⚰️ describe THIS
 * document's own liveness (part of it is dead / all of it is), never "this document supersedes
 * another one". Both readings were live in the corpus before rev 4, so a reader who did check
 * the index still could not tell whether the file in front of them was binding.
 *
 * Run: node scripts/check-decisions-indexed.mjs   (exit 0 = all consistent, 1 = drift)
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parsers as markdownParsers } from 'prettier/plugins/markdown'

const INDEX_FILES = new Set(['index.md'])
const decisionPattern = /^\d{4}-\d{2}-\d{2}-.+\.md$/
const CROSS_TOPIC_HEADER = '### 🔗 跨主題'

const readIfExists = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
const listDir = (dir) => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** Primary rows of a by-topic sub-index: table rows BEFORE the 跨主題 section whose
 *  Decision column (2nd cell) links a dated decision file. Header/divider rows have no link. */
export function countPrimaryRows(subIndexText) {
  const scope = subIndexText.split(CROSS_TOPIC_HEADER)[0]
  return scope.split('\n').filter((line) => primarySubjectOf(line) !== null).length
}

/**
 * 子索引一列的主角：Decision 欄（cell 2）**第一個** `](../<dated>.md)` 連結的檔名；不是這種列回 null。
 * 孤兒、重複、數量、作廢標記全部用這一個——#30 R8 Codex 反例：孤兒檢查原本認「格子裡任何一個連結」，
 * 重複與數量卻只認第一個，`<br>` 接的第二個連結就能替沒有自己那一列的檔掩護成「有主條目」。
 * 子索引在 `by-topic/` 裡，`./<dated>.md` 指到的是 `by-topic/<dated>.md`（壞連結），所以只認 `../`。
 * @param {string} line
 * @returns {string | null}
 */
export function primarySubjectOf(line) {
  if (!line.startsWith('|')) return null
  const subject = (line.split('|')[2] || '').match(/\]\(\.\.\/(\d{4}-\d{2}-\d{2}-[^)]+\.md)\)/)
  return subject ? subject[1] : null
}

/** decision 檔清單（index.md 以外、檔名有日期的 .md）。runCheck 與 fixCounts 讀同一份。 */
export const listDecisionFiles = (decisionsDir) =>
  listDir(decisionsDir).filter((f) => decisionPattern.test(f) && !INDEX_FILES.has(f))

// 兩個 section 的標題都要整行相同才算（#30 R18：前綴比對讓 `## 📂 主題子索引（新版）` 也被當成主表）。
// 長得像（同一個開頭）但不是全名的標題直接報錯：檢查器不看那一段，讀的人卻會照著它（見 renderedMainTableRows）
const MAIN_TABLE_HEADER = '## 📂 主題子索引'
const MUST_READ_HEADER = '## 🔴 開工前必讀（跨所有主題）'
/** 一級或二級（ATX）標題都會結束前一段（#30 R20：原本只在 `## ` 停，`# 新章節` 之後的表格、清單仍被算進主表／必讀段） */
const SECTION_BREAK_RE = /^#{1,2} /u
const SECTION_HEADINGS = [
  { exact: MAIN_TABLE_HEADER, lookalike: '## 📂 主題子索引' },
  { exact: MUST_READ_HEADER, lookalike: '## 🔴 開工前必讀' },
]
const TOTAL_CLAIM_RE = /\*\*合計 (\d+) 個 decision 檔\*\*/g
/** 舊格式的「（含 podcast N）」宣告，N 寫什麼都算（#30 R16：`N/A` 也是）；現在只用來報「還留著」（見 checkFindings） */
const PODCAST_CLAIM_RE = /（含\s*podcast/iu
const SUB_INDEX_ROW_RE = /\[`by-topic\/([a-z-]+\.md)`\]/

const DECISION_URL_RE = /^\.\.?\/\d{4}-\d{2}-\d{2}-[^/]+\.md$/u
const DECISION_LINK_IN_LINE_RE = /\]\((\.\.?\/\d{4}-\d{2}-\d{2}-[^)]+\.md)\)/gu
const TOTAL_CLAIM_TEXT_RE = /^合計 (\d+) 個 decision 檔$/u

/**
 * 檢查器逐行讀到的條目，正是下面各個掃描器（inIndexMap、countPrimaryRows、primarySubjects、parseMainTable、
 * claimsOf）用的判準：`- ` 開頭（trimStart 後）的行裡的 decision 連結、`|` 開頭的行用 `split('|')` 切出的每一格
 * 裡的 decision 連結、合計宣告、`## ` 開頭的行、第一次出現「🔗 跨主題」的那一行。
 * 每個條目是 `行號\t種類\t內容`，排序過。
 * @param {string} text
 * @returns {string[]}
 */
export function lineEntryView(text) {
  const items = []
  text.split('\n').forEach((line, i) => {
    const at = i + 1
    if (line.trimStart().startsWith('- ')) {
      for (const m of line.matchAll(DECISION_LINK_IN_LINE_RE)) items.push(`${at}\tlist\t${m[1]}`)
    } else if (line.startsWith('|')) {
      line.split('|').forEach((cell, c) => {
        if (c === 0) return
        for (const m of cell.matchAll(DECISION_LINK_IN_LINE_RE))
          items.push(`${at}\tcell\t${c - 1}\t${m[1]}`)
      })
    }
    for (const m of line.matchAll(TOTAL_CLAIM_RE)) items.push(`${at}\ttotal\t${m[1]}`)
    if (line.startsWith('## ')) items.push(`${at}\th2`)
    else if (line.startsWith('# ')) items.push(`${at}\th1`)
  })
  const cross = text.indexOf(CROSS_TOPIC_HEADER)
  if (cross !== -1) items.push(`${text.slice(0, cross).split('\n').length}\tcross`)
  return items.sort()
}

/** @param {any} node @returns {string} */
const plainText = (node) =>
  node.type === 'text' || node.type === 'inlineCode'
    ? node.value
    : (node.children ?? []).map(plainText).join('')

/**
 * 畫面上（Markdown 解析後）的同一組條目：清單項裡的連結、表格格子裡的連結、粗體的合計、
 * 二級標題、第一個「🔗 跨主題」三級標題。引用區塊裡的一律不算；code、HTML 裡的本來就不是連結或內文。
 * 解析器用 repo 已有的 prettier（`prettier/plugins/markdown`，就是平常排版這些檔的那一個），不另加相依。
 * @param {string} text
 * @returns {Promise<string[]>}
 */
export async function renderedEntryView(text) {
  const ast = await markdownParsers.markdown.parse(text, {})
  const items = []
  let crossSeen = false
  // 參考式連結 `[文字][id]` 的網址在 `[id]: 網址` 定義裡；找不到定義的照字面顯示、不是連結（例如 `[DEPRECATED]`）。
  // 比對用 parser 給的 `identifier`：它已經照 CommonMark 正規化（轉小寫、空白收成一個），跟 GitHub 一樣不分大小寫
  /** @type {Map<string, string>} */
  const definitions = new Map()
  /** @param {any} node */
  const collect = (node) => {
    if (node.type === 'definition') definitions.set(node.identifier, node.url)
    for (const child of node.children ?? []) collect(child)
  }
  collect(ast)
  /** @param {any} node @param {{list?: boolean, cell?: number}} ctx */
  const walk = (node, ctx) => {
    if (node.type === 'blockquote') return
    const at = node.position?.start.line
    if (node.type === 'heading' && node.depth === 2) items.push(`${at}\th2`)
    if (node.type === 'heading' && node.depth === 1) items.push(`${at}\th1`)
    if (
      node.type === 'heading' &&
      node.depth === 3 &&
      !crossSeen &&
      `### ${plainText(node)}`.startsWith(CROSS_TOPIC_HEADER)
    ) {
      crossSeen = true
      items.push(`${at}\tcross`)
    }
    const url =
      node.type === 'link'
        ? node.url
        : node.type === 'linkReference'
          ? definitions.get(node.identifier)
          : undefined
    if (url !== undefined && DECISION_URL_RE.test(url)) {
      if (ctx.cell !== undefined) items.push(`${at}\tcell\t${ctx.cell}\t${url}`)
      else if (ctx.list) items.push(`${at}\tlist\t${url}`)
    }
    // `<br>` 以外的 HTML：GitHub 可能顯示成連結（`<a href>`）、藏起內容、或整個吞掉未知標籤，檢查器都不解析
    if (node.type === 'html' && !/^<br\s*\/?>$/iu.test(node.value.trim())) items.push(`${at}\thtml`)
    if (node.type === 'strong') {
      const m = TOTAL_CLAIM_TEXT_RE.exec(plainText(node))
      if (m) items.push(`${at}\ttotal\t${m[1]}`)
    }
    const children = node.children ?? []
    if (node.type === 'tableRow') {
      children.forEach((cell, c) => walk(cell, { ...ctx, cell: c }))
      return
    }
    for (const child of children)
      walk(child, node.type === 'listItem' ? { ...ctx, list: true } : ctx)
  }
  walk(ast, {})
  return items.sort()
}

/** @param {string[]} a @param {string[]} b @returns {string[]} a 有、b 沒有的（多重集合） */
const multisetMinus = (a, b) => {
  const left = new Map()
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1)
  return a.filter((x) => {
    const n = left.get(x) ?? 0
    if (n > 0) left.set(x, n - 1)
    return n === 0
  })
}

/** @param {string} item */
const describeEntry = (item) => {
  const [line, kind, a, b] = item.split('\t')
  if (kind === 'list') return `第 ${line} 行：清單項裡的連結 ${a}`
  if (kind === 'cell') return `第 ${line} 行：表格第 ${Number(a) + 1} 欄裡的連結 ${b}`
  if (kind === 'total') return `第 ${line} 行：合計 ${a}`
  if (kind === 'h2') return `第 ${line} 行：二級標題`
  if (kind === 'h1') return `第 ${line} 行：一級標題`
  if (kind === 'html') return `第 ${line} 行：HTML（索引檔只收 <br>；其他用反引號包起來或改寫）`
  return `第 ${line} 行：「🔗 跨主題」標題`
}

/**
 * #30 R8：檢查器逐行讀到的條目和畫面上的不一樣，就有一行「檢查器算、畫面不算」或反過來——fenced 的假條目、
 * HTML 註解、行內 code、跳脫、圖片、`\|` 讓欄位錯位、被空行切出表格的列……孤兒、重複、數量都可能被藏住或灌水。
 * 不列舉哪些寫法危險（R4 自己寫的圍欄解析、R7 的歧義結構清單，兩個方向都錯過），直接比兩份；比對不上就是結構問題。
 * @param {string} text
 * @returns {Promise<string[]>} 對不上的條目（人看的句子）；空陣列＝一致
 */
export async function entryViewMismatches(text) {
  const byLine = lineEntryView(text)
  const rendered = await renderedEntryView(text)
  return [
    ...multisetMinus(byLine, rendered).map((x) => `只有檢查器看到——${describeEntry(x)}`),
    ...multisetMinus(rendered, byLine).map((x) => `只有畫面上有——${describeEntry(x)}`),
  ]
}

/**
 * GFM 表格的分隔列：每一格都是 `---`（可以帶 `:` 對齊），至少一個 `-`。`| | |` 這種空白格不是分隔列。
 * @param {string | undefined} line
 */
const isDelimiterRow = (line) =>
  line !== undefined &&
  line.startsWith('|') &&
  line
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .every((cell) => /^\s*:?-+:?\s*$/u.test(cell))

/**
 * 畫面上（Markdown 解析後）主表 section 裡的資料列：每個表格的第一列是表頭，其餘每一列的起始行號（1 起算）。
 * 用來跟 `parseMainTable` 逐行分出的資料列比（見 checkFindings）——#30 R16 H1：逐行判斷表頭的規則把一列資料
 * 當成表頭跳過，重複的主題列就沒進 exact-set。沒有開頭 `|` 的續行（GFM 照樣算一列）、少了分隔列的「表格」
 * （畫面上是一段文字）、表格中間的 `|---|`（畫面上是一列資料）也都是兩邊看法不同；不列舉，直接比。
 * 另外回傳主表 section 裡**不在頂層**的表格（清單、引用區塊裡）的起始行號：逐行那邊只認行首 `|`，兩邊一起看不到
 * 它們（#30 R18 共同盲點），所以單獨報——主表 section 只准頂層表格。
 * 也回傳畫面上「長得像主表／必讀段、但不是那一段」的二級標題行號：開頭一樣但不是全名，或是全名卻不在頂層
 * （引用區塊、清單裡）。用解析後的標題判斷，`##  📂 …`（多空白）、底線式標題也算——逐行比字串會漏掉這些。
 * @param {string} text index.md
 * 正式標題（主表、必讀段）在頂層出現不只一次也回報（`repeated`）：逐行那邊只認第一段，第二段讀的人看得到、檢查器不看。
 * @returns {Promise<{rows: number[], nestedTables: number[], lookalikes: number[], repeated: {heading: string, lines: number[]}[]}>}
 */
export async function renderedMainTableRows(text) {
  const ast = await markdownParsers.markdown.parse(text, {})
  /** @type {number[]} */
  const rows = []
  /** @type {number[]} */
  const nestedTables = []
  /** @type {number[]} */
  const lookalikes = []
  /** @param {any} node @param {boolean} topLevel */
  const findLookalikes = (node, topLevel) => {
    if (node.type === 'heading' && node.depth === 2) {
      const heading = `## ${plainText(node)}`
      if (
        SECTION_HEADINGS.some(
          ({ exact, lookalike }) =>
            heading.startsWith(lookalike) && (heading !== exact || !topLevel)
        )
      )
        lookalikes.push(node.position.start.line)
    }
    for (const child of node.children ?? []) findLookalikes(child, false)
  }
  for (const node of ast.children) findLookalikes(node, true)
  /** @param {any} node */
  const findTables = (node) => {
    if (node.type === 'table') nestedTables.push(node.position.start.line)
    for (const child of node.children ?? []) findTables(child)
  }
  /** 頂層正式標題各出現在哪幾行（只准一次） @type {Map<string, number[]>} */
  const canonical = new Map(SECTION_HEADINGS.map(({ exact }) => [exact, []]))
  let inMain = false
  for (const node of ast.children) {
    if (node.type === 'heading' && node.depth <= 2) {
      const heading = node.depth === 2 ? `## ${plainText(node)}` : ''
      canonical.get(heading)?.push(node.position.start.line)
      inMain = heading === MAIN_TABLE_HEADER
    } else if (inMain && node.type === 'table') {
      for (const row of node.children.slice(1)) rows.push(row.position.start.line)
    } else if (inMain) {
      findTables(node)
    }
  }
  const repeated = [...canonical]
    .filter(([, lines]) => lines.length > 1)
    .map(([heading, lines]) => ({ heading, lines }))
  return { rows, nestedTables, lookalikes, repeated }
}

/**
 * 主表（`## 📂 主題子索引` 到下一個一級或二級標題）的範圍與資料列（逐列分類），以及合計宣告的位置。
 * runCheck 與 fixCounts 讀同一份解析，兩邊的判準不會各寫各的（找不到主表 section 回 null）。
 * 逐行分出來的資料列必須跟畫面上的一樣（見 `renderedMainTableRows`），不一樣就是結構問題。
 * @param {string[]} indexLines
 */
export function parseMainTable(indexLines) {
  const sectionStart = indexLines.findIndex((l) => l.trimEnd() === MAIN_TABLE_HEADER)
  if (sectionStart === -1) return null
  let sectionEnd = indexLines.length
  for (let i = sectionStart + 1; i < indexLines.length; i++) {
    if (SECTION_BREAK_RE.test(indexLines[i])) {
      sectionEnd = i
      break
    }
  }
  const rows = []
  for (let lineIndex = sectionStart; lineIndex < sectionEnd; lineIndex++) {
    const row = indexLines[lineIndex]
    if (!row.startsWith('|')) continue
    // 表頭＝一段連續 `|` 行的第一行、而且下一行是分隔列（GFM 的定義），連同分隔列一起跳過；其餘每一行都是資料列。
    // 不看內容：#30 R16 H1，第一格寫「主題」的資料列原本被當成表頭跳過，重複的主題列就沒進 exact-set
    if (!indexLines[lineIndex - 1]?.startsWith('|') && isDelimiterRow(indexLines[lineIndex + 1])) {
      lineIndex += 1
      continue
    }
    const cells = row.split('|')
    const subCell = cells[2] || ''
    const sub = subCell.match(SUB_INDEX_ROW_RE)
    // 主表只收子索引列；直接連 decision 的列（舊的 Podcast 列）算無法辨識（#30 R14，見 checkFindings 的「含 podcast」）
    rows.push({
      lineIndex,
      row,
      kind: sub ? 'topic' : 'unknown',
      subFile: sub ? sub[1] : null,
      countCell: (cells[3] || '').trim(),
    })
  }
  /** @param {RegExp} re */
  const claimsOf = (re) =>
    indexLines.flatMap((l, line) => [...l.matchAll(re)].map((m) => ({ line, value: m[1] })))
  return {
    start: sectionStart,
    end: sectionEnd,
    rows,
    totalClaims: claimsOf(TOTAL_CLAIM_RE),
  }
}

/**
 * index.md 裡有 primary 的檔，只有一種來源：必讀段（`## 🔴 開工前必讀` 到下一個 `## `）每條**頂層** `- ` 項目的
 * **第一個** `](./<dated>.md)` 連結；同一條後面的「已被 X 取代」、巢狀項目都只是提及。
 * （主表直接連 decision 的舊 Podcast 列 #30 R14 拿掉了，見 checkFindings。）
 * 其他段落的清單、表格只是提及。#30 R10 C1／C2：原本全檔任何 `- ` 行、任何表格第二欄的任何連結都給 primary，
 * 「alpha — 已被 beta 取代」就讓沒有自己條目的 beta 算有索引。子索引那邊用的是 `primarySubjectOf`，同一個原則。
 * @param {string[]} indexLines
 * @returns {Set<string>}
 */
export function indexPrimarySubjects(indexLines) {
  const subjects = new Set()
  const start = indexLines.findIndex((l) => l.trimEnd() === MUST_READ_HEADER)
  if (start !== -1) {
    for (let i = start + 1; i < indexLines.length && !SECTION_BREAK_RE.test(indexLines[i]); i++) {
      if (!indexLines[i].startsWith('- ')) continue
      const first = indexLines[i].match(/\]\(\.\/(\d{4}-\d{2}-\d{2}-[^)]+\.md)\)/)
      if (first) subjects.add(first[1])
    }
  }
  return subjects
}

/** 🜕/⚰️ 標記。⚰️ 有無 VS16 兩種寫法，用不含 variation selector 的 regex 比對。 */
const SUPERSESSION_MARKS = [
  { key: '🜕', re: /\u{1F715}/u, meaning: '部分取代（本檔有段落已死）' },
  { key: '⚰️', re: /\u{26B0}/u, meaning: '整份考古（本檔全部已死）' },
]

/** Marker keys carried by `>` banner lines anywhere in a decision body. */
export function bodyBannerMarks(text) {
  const found = new Set()
  for (const line of text.split('\n')) {
    if (!line.startsWith('>')) continue
    for (const m of SUPERSESSION_MARKS) if (m.re.test(line)) found.add(m.key)
  }
  return found
}

/** Marker keys in a by-topic primary row's marker cell (cell 1). */
export function markerCellMarks(row) {
  const cell = row.split('|')[1] || ''
  const found = new Set()
  for (const m of SUPERSESSION_MARKS) if (m.re.test(cell)) found.add(m.key)
  return found
}

const marksLabel = (set) => (set.size ? [...set].join('') : '（無）')

/**
 * 全部檢查；另外回傳其中哪幾條是「數字不對」（合計、各 topic 數量）——其餘都是結構問題。
 * runCheck 只對外給 ok／errors／count／topics；fixCounts 用 countErrors 判斷「結構是否乾淨」。
 * @param {string} repoRoot
 */
async function checkFindings(repoRoot) {
  const decisionsDir = path.join(repoRoot, 'docs', 'decisions')
  const byTopicDir = path.join(decisionsDir, 'by-topic')
  const errors = []
  const countErrors = []
  /** @param {string} message */
  const countError = (message) => {
    errors.push(message)
    countErrors.push(message)
  }

  const indexMd = readIfExists(path.join(decisionsDir, 'index.md'))
  const byTopicNames = listDir(byTopicDir).filter((f) => f.endsWith('.md'))
  const byTopicTexts = new Map(byTopicNames.map((f) => [f, readIfExists(path.join(byTopicDir, f))]))
  // primary 語意單一套（rev3.1·Codex N4）：orphan 檢查與 countPrimaryRows 用同一 scope —
  // 跨主題段的 cross-ref 列不算 primary，否則 cross-only link 讓 orphan 檢查 fail-open。
  const primaryLines = [...byTopicTexts.values()].flatMap((t) =>
    t.split(CROSS_TOPIC_HEADER)[0].split('\n')
  )

  // index.md 的 primary 見 indexPrimarySubjects；umbrella-authority 欄（cell 4）、其他段落的連結都不算——
  // 否則刪掉子索引主列後，那些提及仍能掩護 orphan
  const indexLines = indexMd.split('\n')
  const indexPrimary = indexPrimarySubjects(indexLines)
  const inIndexMap = (file) => indexPrimary.has(file)
  const inByTopicRow = (file) => primaryLines.some((line) => primarySubjectOf(line) === file)

  const decisionFiles = listDecisionFiles(decisionsDir)

  // 檢查器逐行讀到的條目要跟畫面上的一致（見 entryViewMismatches）；不一致時孤兒／重複／數量都可能被藏住
  for (const [file, text] of [
    ['index.md', indexMd],
    ...[...byTopicTexts].map(([f, t]) => [`by-topic/${f}`, t]),
  ]) {
    const mismatches = await entryViewMismatches(text)
    if (mismatches.length > 0) {
      errors.push(
        `docs/decisions/${file} 的條目，檢查器逐行讀到的跟畫面上（Markdown 解析後）的不一樣——` +
          `孤兒、重複、數量的檢查都不可信，先把這幾行改成畫面上看得到的一般表格列／清單項：\n` +
          mismatches.map((m) => `  - ${m}`).join('\n')
      )
    }
  }

  // 同一份 decision 在 by-topic 只能有一條主條目（Decision 欄第一個連結＝這一列的主角）；也與別的主題相關要寫在
  // 「🔗 跨主題」段。重複的主條目會讓數量多算——#30 R4：複製一列 primary，`--fix` 把數量往上修就全綠
  const primarySubjects = new Map()
  for (const line of primaryLines) {
    const subject = primarySubjectOf(line)
    if (subject) primarySubjects.set(subject, (primarySubjects.get(subject) ?? 0) + 1)
  }
  const duplicated = [...primarySubjects].filter(([, n]) => n > 1)
  if (duplicated.length > 0) {
    errors.push(
      `${duplicated.length} 份 decision 在 by-topic 子索引有重複的 primary 列（主條目只能一條；也與別的主題相關請寫在「🔗 跨主題」段）：\n` +
        duplicated.map(([f, n]) => `  - ${f}（${n} 條）`).join('\n')
    )
  }

  // 主條目要連到存在的 decision：連到不存在的檔，子索引數量照樣把那一列算進去、`--fix` 也照算，地圖上則是死連結
  // （#30 R14 G1）。必讀段的主條目同一條規則
  const ghosts = [
    ...[...byTopicTexts].flatMap(([f, t]) =>
      t
        .split(CROSS_TOPIC_HEADER)[0]
        .split('\n')
        .map((line) => primarySubjectOf(line))
        .filter((subject) => subject !== null && !decisionFiles.includes(subject))
        .map((subject) => `by-topic/${f}：${subject}`)
    ),
    ...[...indexPrimary]
      .filter((subject) => !decisionFiles.includes(subject))
      .map((subject) => `index.md 必讀段：${subject}`),
  ]
  if (ghosts.length > 0) {
    errors.push(
      `${ghosts.length} 條主條目連到不存在的 decision（數量會把它算進去、地圖上是死連結）：\n` +
        ghosts.map((g) => `  - ${g}`).join('\n')
    )
  }

  const orphans = decisionFiles.filter((f) => !inIndexMap(f) && !inByTopicRow(f))
  if (orphans.length > 0) {
    errors.push(
      `${orphans.length} decision file(s) have no PRIMARY entry in ` +
        `docs/decisions/index.md or any docs/decisions/by-topic/*.md:\n` +
        orphans.map((f) => `  - docs/decisions/${f}`).join('\n') +
        `\n\nAdd each as its own row in the right by-topic sub-index (Decision column), or a ` +
        `must-read bullet in index.md. Being mentioned only as another decision's ` +
        `"已被 X 取代" successor link does NOT count — the map must let an LLM find it directly.`
    )
  }

  // rev4：作廢標記雙向 exact parity。索引標了本文沒 banner → grep 進來的人看不到警告；
  // 本文有 banner 索引沒標 → 主地圖說謊。兩側都是真事故，兩側都要 witness。
  const markerDrift = []
  for (const file of decisionFiles) {
    const row = primaryLines.find((line) => primarySubjectOf(line) === file)
    if (!row) continue // orphan 檢查已經報過，不重複噪音
    const fromIndex = markerCellMarks(row)
    const fromBody = bodyBannerMarks(readIfExists(path.join(decisionsDir, file)))
    const same = fromIndex.size === fromBody.size && [...fromIndex].every((m) => fromBody.has(m))
    if (!same) markerDrift.push({ file, fromIndex, fromBody })
  }
  if (markerDrift.length > 0) {
    errors.push(
      `${markerDrift.length} 份 decision 的作廢標記兩邊對不上（索引 marker cell vs 本文 \`>\` banner）：\n` +
        markerDrift
          .map(
            (d) =>
              `  索引=${marksLabel(d.fromIndex).padEnd(4)} 本文=${marksLabel(d.fromBody).padEnd(4)}  docs/decisions/${d.file}`
          )
          .join('\n') +
        `\n\n🜕/⚰️ 描述的是「這份檔自己還活不活」——🜕=有段落已死、⚰️=整份已死。` +
        `**不是**「這份檔取代了別人」（那個方向不用標，去標被取代的那一份）。\n` +
        `修法二選一：\n` +
        `  (a) 這份檔真的有段落過期 → 在**被推翻的那一段正上方**補一行\n` +
        `      \`> 🜕 **本節已被推翻，勿引用。** 見 [YYYY-MM-DD-取代它的 decision](./YYYY-MM-DD-x.md)\`\n` +
        `      整份過期就把 banner 放檔頭、改用 ⚰️；並讓索引 marker cell 標同一個符號。\n` +
        `  (b) 這份檔其實還活著 → 把索引 marker cell 的標記拿掉。\n` +
        `為什麼兩邊都要：2026-08-23 有 agent ripgrep 落在 ` +
        `2026-05-05-agent-bridge-dogfood-revival.md §S8，照著一條同檔後段早已推翻的規則做了一整輪白工。` +
        `落在第 76 行的人不會回頭看 index.md。`
    )
  }

  // rev3.3（對決輪 T1/T2）：主題子索引主表用結構化解析，不用全檔 regex。
  // 全檔 regex 的兩類 fail-open：(a) malformed row（count=N/A）不被 regex 匹配 → 靜默跳過
  // exact-set；(b) 合法 row 移到主表區域外仍被計入。鎖定 section、逐 row 分類、
  // 非法即報錯 — parser 不得靜默跳過任何 row。
  const rendered = await renderedMainTableRows(indexMd)
  const { lookalikes, repeated } = rendered
  for (const { heading, lines } of repeated) {
    errors.push(
      `index.md「${heading}」出現 ${lines.length} 次（第 ${lines.join('、')} 行）——只能有一段；檢查器只讀第一段，其他段讀的人看得到、卻沒人檢查`
    )
  }
  if (lookalikes.length > 0) {
    errors.push(
      `index.md 第 ${lookalikes.join('、')} 行的標題長得像主表／必讀段，但不是全名（${MAIN_TABLE_HEADER}、${MUST_READ_HEADER}）——檢查器不會把它當成那一段，改成全名或換個標題`
    )
  }
  const main = parseMainTable(indexLines)
  if (main !== null) {
    const parsed = main.rows.map((r) => r.lineIndex + 1)
    const { rows: renderedRows, nestedTables } = rendered
    if (nestedTables.length > 0) {
      errors.push(
        `index.md 主表 section 第 ${nestedTables.join('、')} 行有不在頂層的表格（在清單或引用區塊裡）——畫面上看得到，數量與「每個子索引恰好一列」卻不會算它；主表只收頂層表格`
      )
    }
    const onlyParsed = parsed.filter((line) => !renderedRows.includes(line))
    const onlyRendered = renderedRows.filter((line) => !parsed.includes(line))
    if (onlyParsed.length + onlyRendered.length > 0) {
      errors.push(
        `index.md 主表的資料列，檢查器逐行分出來的跟畫面上（Markdown 解析後）的不一樣——數量與「每個子索引恰好一列」都不可信：` +
          [
            ...onlyParsed.map((line) => `第 ${line} 行只有檢查器當成資料列`),
            ...onlyRendered.map((line) => `第 ${line} 行只有畫面上是資料列`),
          ].join('；')
      )
    }
  }

  // 合計 N 宣告要對得上實際檔數（69/75/76 vs actual 都發生過，orphan-only gate 全綠放行）。
  // 全檔恰好一條、而且在主表 section 內（#30 R2：重複或表外的合計，舊寫法只看第一條，第二條錯值留著照樣綠）
  const totalClaims = main
    ? main.totalClaims
    : indexLines.flatMap((l, line) =>
        [...l.matchAll(TOTAL_CLAIM_RE)].map((m) => ({ line, value: m[1] }))
      )
  if (totalClaims.length === 0) {
    errors.push('index.md 找不到「合計 N 個 decision 檔」宣告行')
  } else if (totalClaims.length > 1) {
    errors.push(`index.md 有 ${totalClaims.length} 條「合計 N 個 decision 檔」宣告（只能一條）`)
  } else {
    const [claim] = totalClaims
    if (main && (claim.line < main.start || claim.line >= main.end)) {
      errors.push(
        `index.md 的「合計 N 個 decision 檔」宣告不在「${MAIN_TABLE_HEADER}」主表 section 內`
      )
    }
    if (Number(claim.value) !== decisionFiles.length) {
      countError(
        `index.md 宣告合計 ${claim.value} 檔，實際 ${decisionFiles.length} 檔 — 更新 index.md 的合計行（數字可跑 npm run fix:decisions-index 照實重算）`
      )
    }
  }

  if (main === null) {
    errors.push(`index.md 找不到「${MAIN_TABLE_HEADER}」主表 section`)
  } else {
    const seenTopicRows = []

    for (const { row, kind, subFile, countCell } of main.rows) {
      if (kind === 'topic') {
        seenTopicRows.push(subFile)
        if (!/^\d+$/.test(countCell)) {
          errors.push(
            `index.md 主表 by-topic/${subFile} 的數量 cell「${countCell}」不是純數字 — parser 不得靜默跳過 malformed row`
          )
          continue
        }
        const text = byTopicTexts.get(subFile)
        if (text === undefined) {
          errors.push(`index.md topic row 指向不存在的子索引 by-topic/${subFile}`)
          continue
        }
        const actual = countPrimaryRows(text)
        if (Number(countCell) !== actual) {
          countError(
            `index.md 的 by-topic/${subFile} 數量宣告 ${countCell}，實際 primary 列 ${actual} — 更新該 row 的數量 cell（數字可跑 npm run fix:decisions-index 照實重算）`
          )
        }
      } else {
        errors.push(
          `index.md 主表出現無法辨識的 row（不是 by-topic 子索引列；主表不收直接連 decision 的列，Podcast 在 by-topic/podcast.md）：${row.slice(0, 60)}`
        )
      }
    }

    // exact-set：每個 by-topic 檔恰好一條主表 row
    for (const f of byTopicNames) {
      const n = seenTopicRows.filter((x) => x === f).length
      if (n === 0) errors.push(`index.md 主表缺 by-topic/${f} 的 topic row`)
      if (n > 1) errors.push(`index.md 主表 by-topic/${f} 有 ${n} 條重複 row`)
    }
  }

  // 「（含 podcast N）」是舊格式：主表曾有一列直接連 Podcast 的 decision，2026-07-27 起 Podcast 改成子索引
  // （by-topic/podcast.md），真的索引已經沒有那一列，這個數字沒有東西可以核對。那一列自帶一套規則，
  // #30 R12 F1／F2、R14 G2 三個漏網都出在它，所以整個拿掉（鐵律 16：同一類漏網兩次就換模型，不再補窄 gate）
  const podcastClaimLines = indexLines.flatMap((l, i) => (PODCAST_CLAIM_RE.test(l) ? [i + 1] : []))
  if (podcastClaimLines.length > 0) {
    errors.push(
      `index.md 第 ${podcastClaimLines.join('、')} 行有「（含 podcast N）」：主表已經沒有直接連 decision 的 Podcast 列（Podcast 在 by-topic/podcast.md），這個數字沒有東西可以核對——刪掉`
    )
  }

  return { errors, countErrors, count: decisionFiles.length, topics: byTopicNames.length }
}

/** @param {string} repoRoot */
export async function runCheck(repoRoot) {
  const { errors, count, topics } = await checkFindings(repoRoot)
  return { ok: errors.length === 0, errors, count, topics }
}

/**
 * `--fix`：只改數字——各 by-topic row 的數量、合計。值都從實際檔案算（countPrimaryRows／listDecisionFiles），
 * 解析與 runCheck 同一份。
 * **結構有任何問題就什麼都不改**（checkFindings 的錯誤裡只要有一條不是「數字不對」）：孤兒、malformed、
 * 缺列／重複列、重複的 primary 列、主條目連到不存在的檔、作廢標記、合計不是恰好一條或不在主表內、舊的（含 podcast N）。
 * 逐一列舉「哪些結構問題會被數字漂白」列不完（#30 R2、R4 連兩輪各找到新的），所以改成結構全乾淨才動。
 * **只往上修**：數字要變小時不改、列進 refused——decision 檔和它的索引列一起不見時，往下修會讓檢查全綠
 * （#30 R2 Codex 反例）；真的刪了 decision，要人工改索引。所以跑完 --fix 仍可能紅。
 * 為什麼要有：rebase 時兩邊各自把同一格從 35 改成 36，git 會自動合併成 36（實際 37）；合計行則衝突。
 * W1（#1229）與 model-handoff S2a 各撞一次（followups #30）。衝突時取任一邊，再跑這支。
 * @param {string} repoRoot
 * @returns {Promise<{changes: string[], refused: string[]}>}
 */
export async function fixCounts(repoRoot) {
  const decisionsDir = path.join(repoRoot, 'docs', 'decisions')
  const byTopicDir = path.join(decisionsDir, 'by-topic')
  const indexPath = path.join(decisionsDir, 'index.md')
  const original = readIfExists(indexPath)
  if (!original) return { changes: [], refused: [] }
  const { errors, countErrors } = await checkFindings(repoRoot)
  const structural = errors.filter((e) => !countErrors.includes(e))
  if (structural.length > 0) {
    return {
      changes: [],
      refused: [
        `結構有問題，--fix 不改任何數字（先人工修好再跑）：${structural.map((e) => e.split('\n')[0]).join('；')}`,
      ],
    }
  }
  const lines = original.split('\n')
  const changes = []
  const refused = []
  /** 數字只往上修；往下修列進 refused、不改 @param {string} before @param {number} value @param {string} label */
  const allowed = (before, value, label) => {
    if (value >= Number(before)) return true
    refused.push(
      `${label} ${before} → ${value}：--fix 不自動往下修（可能是 decision 檔和索引列一起不見），請人工確認`
    )
    return false
  }
  /** 只改純數字的 cell；不是純數字（malformed）不碰，runCheck 會報。數字兩側各留一個空格，變長時欄位跟著變寬 */
  const setCount = (lineIndex, value, label) => {
    const cells = lines[lineIndex].split('|')
    const before = (cells[3] || '').trim()
    if (!/^\d+$/.test(before) || before === String(value)) return
    if (!allowed(before, value, `${label} 數量`)) return
    const content = ` ${value} `
    cells[3] = content.length >= cells[3].length ? content : content.padEnd(cells[3].length)
    lines[lineIndex] = cells.join('|')
    changes.push(`${label} 數量 ${before} → ${value}`)
  }
  const main = parseMainTable(lines)
  const mainRows = main ? main.rows : []
  const byTopicNames = new Set(listDir(byTopicDir).filter((f) => f.endsWith('.md')))
  for (const r of mainRows) {
    if (r.kind === 'topic' && byTopicNames.has(r.subFile)) {
      const actual = countPrimaryRows(readIfExists(path.join(byTopicDir, r.subFile)))
      setCount(r.lineIndex, actual, `by-topic/${r.subFile}`)
    }
  }
  // 合計：全檔恰好一條、在主表 section 內才改；其他是結構問題（runCheck 會報）
  const totalClaims = main ? main.totalClaims : []
  const total = listDecisionFiles(decisionsDir).length
  const [claim] = totalClaims
  const totalPlaced =
    totalClaims.length === 1 && main && claim.line >= main.start && claim.line < main.end
  if (totalPlaced && claim.value !== String(total) && allowed(claim.value, total, '合計')) {
    lines[claim.line] = lines[claim.line].replace(
      /\*\*合計 \d+ 個 decision 檔\*\*/,
      `**合計 ${total} 個 decision 檔**`
    )
    changes.push(`合計 ${claim.value} → ${total}`)
  }
  if (changes.length) writeFileSync(indexPath, lines.join('\n'))
  return { changes, refused }
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-decisions-indexed.mjs')
if (isMain) {
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  if (process.argv.includes('--fix')) {
    const { changes, refused } = await fixCounts(repoRoot)
    console.log(
      changes.length
        ? `[check-decisions-indexed] --fix：${changes.join('；')}`
        : '[check-decisions-indexed] --fix：沒有改任何數字'
    )
    for (const line of refused) console.log(`[check-decisions-indexed] --fix 不改：${line}`)
    if (changes.length) {
      console.log(
        '[check-decisions-indexed] --fix 只對得上數字：新增的 decision 是否重複、合併是否正確，要在審查時確認'
      )
    }
  }
  const result = await runCheck(repoRoot)
  if (!result.ok) {
    console.error(`[check-decisions-indexed] ${result.errors.join('\n\n')}`)
    process.exit(1)
  }
  console.log(
    `[check-decisions-indexed] OK — all ${result.count} decision files have a primary ` +
      `index entry (${result.topics} by-topic sub-indexes); 合計與各 topic 數量宣告一致.`
  )
}
