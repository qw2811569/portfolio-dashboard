// @ts-check
/**
 * check:append-only-prettier-stable
 *
 * 不變式：**帶 append-only 標記的 tracked markdown，必須列進 `.prettierignore`。**
 *
 * 標記（宣告制，不是偵測制）：整行只有這個 HTML 註解，而且 markdown parser 把它解析成一個
 * **獨立的、單行的 HTML 節點**（不是 code block／inline code／raw-text HTML 區塊的內容）：
 *
 *     <!-- append-only -->
 *
 * ── 為什麼是標記，不是讀散文 ────────────────────────────────────────────
 * R14→R16 三輪都在猜「這份文件是不是自稱 append-only」：先看檔名、再看前言／標題位置、
 * 再加禁令詞與 inline-code 條件。三輪都被同一件事打穿：**談論 X 不等於是 X**。
 * 一份講規則的索引、一張欄名叫「是否 append-only」的表、一句「本檔已經不再是 append-only」，
 * 在散文層面跟真宣告長得一模一樣。R17 改成讀字面標記，方向對；`tests/fixtures/
 * append-only-legal-corpus.mjs` 的 68 條合法語料餵回 R16 判準誤報 **20 條**，餵給標記判準誤報 0。
 *
 * ── 為什麼「在不在 code 裡」交給 prettier 的 parser 判，不自己寫 regex ──
 * R17 用一條手寫 regex 剝 code fence：`/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[ \t]*$/gm`。
 * 它只認**剛好 3 個**分隔字元、而且收尾必須跟開頭**等長**。CommonMark §4.5 說的是：開頭 fence
 * 是**至少三個**連續的 `` ` `` 或 `~`，收尾必須同字元且**不短於**開頭，開頭與收尾都可縮排 0-3 空白，
 * 文件（或所在容器）結尾也會關閉未收尾的 fence。差距的後果不是理論的：第四輪複審拿 55 條合法語料
 * 餵 R17，**誤報 15 條**（這個數字是複審量的，那份語料我手上沒有；我自己造的 55 條 `Q*` 餵同一版
 * R17 誤報 **47 條**，指令見 Round 18 §D2）——4-backtick、5-backtick、4-tilde、3-tilde 開 5-tilde 收、3-backtick 開
 * 5-backtick 收、檔尾未收尾的 fence、`<details>` 內、有序清單縮排、YAML front matter 之後的 fence，
 * 加上 `<pre>` / `<pre><code>` 兩條 HTML block。而 4-backtick fence 的存在理由正好就是「示範怎麼寫
 * 3-backtick fence」，也就是**檔頭指定的安全寫法本身會被判成宣告**。
 *
 * 所以這一版不再自己 parse markdown：直接問 **gate 要防的那支 prettier**
 * （`prettier.__debug.parse(src, { parser: 'markdown' })`）要 AST，判準變成純結構問題：
 *
 *   宣告 = 一個 `html` 節點，它的**起始行**原文 trim 後全等 `MARKER_LINE`。
 *
 * 這樣寫的三個後果都是要的：
 *   - 頂層／清單／blockquote 裡的 fence 由 parser 認成 `code` 節點（幾個分隔字元、收尾多長、
 *     縮排幾格、有沒有收尾都不用我判），該行上沒有 `html` 節點 → 不開火。CommonMark 的 fence
 *     規則由 parser 執行，不由我重寫。（寫在沒有空行的 raw HTML 區塊裡的 fence 不是 `code` 節點，
 *     那一種靠下面第二點不開火。）
 *   - `<pre>` / `<pre><code>` / `<script>` / `<style>` / `<details>` 這些 raw HTML 區塊在 AST 裡是**一個
 *     多行 `html` 節點**，它的起始行是開場標籤而不是標記 → 沒有節點以標記那一行起始 → 不開火。
 *     （「起始行剛好是標記、節點卻是多行」不會發生，是從 CommonMark §4.6 type 2 的結束條件
 *     ——HTML 註解區塊在出現第一個 `-->` 的那一行結束——推得的；123 條語料沒有反例，但這是推論。）
 *   - inline code、indented code、front matter 都不是 `html` 節點 → 不開火。
 * 額外加的只有 §RAW_TEXT 一段：prettier 3.8.1 內建的 remark 比 CommonMark 0.30 舊，不把
 * `<textarea>` 當 raw-text 區塊，於是 `<textarea>` 裡用空行隔開的標記會被切成獨立 `html` 節點。
 * 那一段用 CommonMark §4.6 type 1 的**封閉集合** `pre|script|style|textarea` 補起來，而且只在
 * `html` 節點的行上掃、只在找得到對應收尾標籤時才抑制（找不到收尾就不抑制，避免吃掉真宣告）。
 *
 * ── 為什麼是「必須列進 .prettierignore」 ──────────────────────────────
 * `.husky/pre-commit` Step 4 跑 `npx lint-staged` → `prettier --write '*.md'`。R15 曾放行
 * 第二條手段「內容本來就 canonical 也算安全」，理由是「prettier --write 對既有內容是 no-op」。
 * 那句話是假的，反例可重跑（乾淨工作樹；下面這個 12 是 R16 量的，第三輪複審複驗過，我沒有重量）：
 *
 *   F=docs/audits/2026-04-25-r147-multi-llm-qa.md   # 當時 canonical、不在 ignore 內
 *   # 往 :17-28 別人寫的那張表插一列寬欄
 *   git add "$F" && npx lint-staged
 *   git diff --cached -- "$F" | grep -c '^-[^-]'    # 12 —— 整張表的表頭與既有列被重寫
 *
 * canonical 只保證「現在這一版不會被改」，不保證「別人 append 一輪時前面的段落不會被改」；
 * 而且 lint-staged 在 commit 生出來之前就把 staged md 變 canonical，所以那個條件在 commit／CI
 * 看到的樹上結構性為真——gate 只在 hook 自己會關掉的窗口裡紅。列進 `.prettierignore` 則是
 * prettier 根本不跑它，hook 前後都成立。R16 已經把 canonical 那條拿掉，本輪維持拿掉。
 *
 * ignore 比對走 `prettier.getFileInfo`（吃得下目錄項、glob、開頭斜線），不自己拿字串比路徑。
 *
 * ── 已知邊界 ──────────────────────────────────────────────────────────
 * 漏報（不是想要的行為，是這一版不假裝擋得住）。第 1、3、4、8、9、10、11 條在
 * `tests/scripts/check-append-only-prettier-stable.test.mjs` 有釘住現況的斷言（名稱帶「已知漏報，
 * 非期望行為」，改對了會變紅）；第 2、5、6、7 條是環境事實，單測釘不住，證據寫在各條裡：
 *   1. **只用散文宣告、沒放標記的檔案，gate 完全看不見**。這是宣告制的主要代價，而且是活的：
 *      `docs/podcast/tracking-universe.md:70` 的宣告是 section-scoped 的小節標題
 *      「## 已結算退出(append-only,不得刪除)」，本 gate 讀不到它。它靠手工列在 `.prettierignore`，
 *      gate 不替它守著（刪掉那一行不會紅）。反例：
 *        node --input-type=module -e "import{findSelfDeclaration}from'./scripts/check-append-only-prettier-stable.mjs';
 *        import{readFileSync}from'node:fs';console.log(await findSelfDeclaration(readFileSync('docs/podcast/tracking-universe.md','utf8')))"
 *        → null
 *   2. 沒有人知道 repo 裡「應該」有幾份 append-only 檔。R17 用
 *      `git ls-files -z '*.md' | xargs -0 grep -nE 'append[-– ]?only|只 ?append|append 自己'`
 *      掃出候選再逐份人工判讀，補了 7 份標記；這不是窮舉證明，之後新增的檔沒放標記就沒人提醒。
 *   3. 標記寫在 blockquote／list item 內（`> <!-- append-only -->`）不算——判準要求整行只有標記。
 *   4. 標記被 parser 判成 indented code block 時不算。**在檔案頂層**是縮排 4 空白／tab 以上；
 *      在 list item 裡是「相對於該 item 內容起點再縮 4 格」，所以頂層看到的 4 空白在 `- item` 底下
 *      只是普通段落、**會**開火。這一條的準確說法是「由 parser 決定」，不是固定 4 格。
 *   5. gate 讀工作樹 + `git ls-files`：檔案 `git add` 之前它看不見。
 *   6. gate 掛在 `verify:local:static` 與 CI，**不在 `.husky/pre-commit`**，所以擋不下 commit；紅的是 CI。
 *   7. 掃描集合 > 觸發集合：gate 掃 462 份 tracked md（`git ls-files '*.md'`），其中一批落在 CI
 *      `dashboard` paths filter 之外（`.archive/**`、`.github/**` 等）。精確份數取決於
 *      dorny/paths-filter 的 matcher 語意，沒有逐檔跑過，所以不寫數字。
 *   8. `docs/coordination/cross-session-hook-consensus.md` 結構上是多輪 append 文件、現在對它跑
 *      `prettier --write` 會改寫 31 行既有內容（R17 量的），但它從未自稱 append-only（`:484` 在正文
 *      講 JSONL 格式），也沒放標記，所以不在本 gate 的 class 內。
 *   9. **標記被包在多行 raw HTML 區塊裡不算**（本輪新增的漏報，R17 會開火）：
 *      `<div>\n<!-- append-only -->\n</div>`（中間沒有空行）在 AST 裡是一個三行的 `html` 節點，
 *      標記不是自己的節點 → 回 `null`。想宣告就讓標記單獨成行、前後留空行。
 *  10. **`<!--` 開頭的多行註解區塊裡的標記不算**：`<!--\n<!-- append-only -->\n-->` 整段是一個
 *      兩行的 `html` 節點（HTML 註解在第一個 `-->` 就結束），標記不是自己的節點 → 回 `null`。
 *  11. **未收尾的 `<pre>`／`<script>`／`<style>` 會把後面整段吞成一個多行 html 節點**
 *      （CommonMark §4.6 type 1：沒有收尾標籤就到檔尾），所以它後面的真宣告 gate 看不見。
 *      這是 parser 的行為，不是 §RAW_TEXT 那段做的——§RAW_TEXT 只在**配對到收尾標籤**時才抑制，
 *      配不到就不抑制。可觀察的差別：`<textarea>` 在 prettier 3.8.1 的 remark 裡不是 type 1，
 *      未收尾的 `<textarea>` 後面的宣告抓得到（測試釘著兩邊）。
 *
 * 誤報：**裸放**一行標記就是宣告，跟裸寫 `<!-- prettier-ignore -->` 會真的生效同一個性質。
 * 要引用／示範標記而不觸發，用下面任一種（每一種在 `tests/fixtures/append-only-legal-corpus.mjs`
 * 都有語料、在測試檔也有斷言）：三個以上任意長度的 code fence（語料涵蓋 3/4/5/6 個 backtick 與
 * 3/4/5/6 個 tilde，測試另外跑到 10 個；收尾可以更長、可以縮排 0-3、可以不收尾）、inline code
 * （`` ` `` 或 `` `` ``）、indented code block、`<pre>`／`<pre><code>`／`<script>`／`<style>`。
 * 沒列在這裡的形狀我沒有量過，別當成保證。
 *
 * 依賴：`prettier.__debug.parse` 是 prettier 的 internal API。拿不到它（升版移除／改名）時本 gate
 * 直接 throw，**不會**退回自己 parse——寧可整支紅掉，也不要靜默換回會誤報的判準。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import prettier from 'prettier'

/** 宣告標記。整行只能有它（前後空白不計），大小寫敏感。 */
export const MARKER_LINE = /^<!--[ \t]*append-only[ \t]*-->$/

/**
 * §RAW_TEXT — CommonMark §4.6 HTML block type 1 的**封閉集合**（規格列的就這四個）。
 * 這些標籤的內容是 raw text，裡面的東西不是 markdown。
 */
const RAW_TEXT_TAG = /<(\/?)(pre|script|style|textarea)(?=[\s/>]|$)/gi

/**
 * 拿 prettier 自己的 markdown AST。拿不到就 throw（fail closed，不退回手寫 parser）。
 * @param {string} text
 * @param {unknown} parse
 * @returns {Promise<any>}
 */
async function parseMarkdownAst(text, parse) {
  if (typeof parse !== 'function') {
    throw new Error(
      '[check:append-only-prettier-stable] 拿不到 prettier.__debug.parse —— ' +
        '本 gate 的 code/HTML 邊界完全依賴 prettier 的 markdown AST，不退回手寫 regex。'
    )
  }
  const result = await parse(text, { parser: 'markdown' })
  const ast = result && result.ast
  if (!ast || typeof ast !== 'object') {
    throw new Error('[check:append-only-prettier-stable] prettier.__debug.parse 沒有回傳 ast')
  }
  return ast
}

/**
 * 走訪 AST，收集所有 `html` 節點的 position。
 * @param {any} ast
 * @returns {{ start: number, end: number }[]}
 */
function collectHtmlNodes(ast) {
  /** @type {{ start: number, end: number }[]} */
  const out = []
  /** @param {any} node */
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'html' && node.position) {
      out.push({ start: node.position.start.line, end: node.position.end.line })
    }
    if (Array.isArray(node.children)) node.children.forEach(walk)
  }
  walk(ast)
  return out.sort((a, b) => a.start - b.start)
}

/**
 * §RAW_TEXT — 在 `html` 節點覆蓋到的行上找 `<pre>…</pre>` 這類 raw-text 區塊，回傳被它們吃掉的行號。
 * 只掃 html 節點的行（fence 裡寫的 `<pre>` 是 `code` 節點，掃不到，所以不會吃掉後面的真宣告）；
 * 只有配對到收尾標籤才抑制（開了沒收 → 不抑制）。
 * @param {{ start: number, end: number }[]} htmlNodes
 * @param {string[]} rawLines
 * @returns {Set<number>}
 */
function rawTextLines(htmlNodes, rawLines) {
  /** @type {number[]} */
  const lines = []
  for (const node of htmlNodes) {
    for (let ln = node.start; ln <= node.end; ln += 1) lines.push(ln)
  }
  lines.sort((a, b) => a - b)

  /** @type {Set<number>} */
  const suppressed = new Set()
  /** @type {string | null} */
  let openTag = null
  let openLine = 0
  for (const ln of lines) {
    const text = rawLines[ln - 1]
    if (text === undefined) continue
    RAW_TEXT_TAG.lastIndex = 0
    let m
    while ((m = RAW_TEXT_TAG.exec(text)) !== null) {
      const closing = m[1] === '/'
      const tag = m[2].toLowerCase()
      if (openTag === null) {
        if (!closing) {
          openTag = tag
          openLine = ln
        }
      } else if (closing && tag === openTag) {
        for (let i = openLine; i <= ln; i += 1) suppressed.add(i)
        openTag = null
      }
    }
  }
  return suppressed
}

/**
 * 找「這個檔自己放的 append-only 標記」。判準見檔頭：獨立單行 `html` 節點 + 該行原文全等標記。
 * @param {string} text
 * @param {{ parse?: unknown }} [opts] 注入 parser（測試用；預設就是 prettier 自己那支）
 * @returns {Promise<{ line: number, quote: string } | null>}
 */
export async function findSelfDeclaration(text, opts = {}) {
  const parse = 'parse' in opts ? opts.parse : prettier.__debug?.parse
  const ast = await parseMarkdownAst(text, parse)
  const rawLines = text.split('\n')
  const htmlNodes = collectHtmlNodes(ast)
  const suppressed = rawTextLines(htmlNodes, rawLines)

  for (const node of htmlNodes) {
    if (suppressed.has(node.start)) continue // §RAW_TEXT
    // 只看節點的**起始行**。多行 raw HTML 區塊（<pre>／<div>／<details>／多行 <!-- -->）的起始行
    // 是開場標籤或 <!--，不是標記，所以標記在它們裡面時不會有任何節點以標記那一行起始。
    const raw = rawLines[node.start - 1]
    if (raw === undefined) continue
    const trimmed = raw.trim()
    if (MARKER_LINE.test(trimmed)) return { line: node.start, quote: trimmed }
  }
  return null
}

/** 預設檔案清單：版控內的 markdown。-z 才吃得下含非 ASCII / 空白的路徑。 */
export function listTrackedMarkdown(root) {
  return execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
}

/**
 * @param {{ root: string, listFiles?: (root: string) => string[] }} opts
 */
export async function runCheck({ root, listFiles = listTrackedMarkdown }) {
  const files = listFiles(root)
  const ignorePath = path.join(root, '.prettierignore')
  const declared = []
  const violations = []

  for (const rel of files) {
    const abs = path.join(root, rel)
    let src
    try {
      src = readFileSync(abs, 'utf8')
    } catch {
      continue // ls-files 列到但工作樹沒有（如 sparse checkout）——不是本 gate 的事
    }
    const decl = await findSelfDeclaration(src)
    if (!decl) continue

    const info = await prettier.getFileInfo(abs, { ignorePath })
    const ignored = info.ignored === true
    declared.push({ file: rel, line: decl.line, ignored })
    if (!ignored) violations.push({ file: rel, line: decl.line, quote: decl.quote })
  }

  return { ok: violations.length === 0, declared, violations }
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-append-only-prettier-stable.mjs')
if (isMain) {
  const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
  const result = await runCheck({ root: repoRoot })
  if (!result.ok) {
    const lines = result.violations.map((v) => `  ${v.file}:${v.line}`)
    console.error(
      `[check:append-only-prettier-stable] ${result.violations.length} 份帶 append-only 標記的檔案不在 .prettierignore 內：\n` +
        `${lines.join('\n')}\n\n` +
        'pre-commit 的 lint-staged 會 prettier --write 它們；下一個人 append 一輪、表格欄寬重算，\n' +
        '那張表既有的列會一起被改寫（2026-08-28 實測：一次 commit 重排 8 張表、51 條刪除行）。\n' +
        '修法：把路徑（或它的目錄）加進 .prettierignore；不是 append-only 檔就把標記那一行拿掉。\n' +
        '只是要示範標記長什麼樣：包進 code fence（三個以上、幾個 backtick 都行）、inline code、\n' +
        '縮排 code block 或 <pre>；prettier 把這幾種都當 code／raw HTML，gate 不會當成宣告。'
    )
    process.exit(1)
  }
  console.log(
    `[check:append-only-prettier-stable] OK — ${result.declared.length} 份帶 append-only 標記的 markdown 全部在 .prettierignore 內。` +
      '（宣告制：沒放標記的檔案本 gate 一律看不見，已知邊界見本檔檔頭。）'
  )
}
