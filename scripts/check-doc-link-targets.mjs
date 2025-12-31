#!/usr/bin/env node
// @ts-check
//
// 索引文件不得指向「版控裡不存在」的另一份文件。
//
// ## 為什麼是版控而不是檔案系統
//
// 2026-08-25 抓到的實例：`docs/decisions/2026-08-09-biaotai-quadrant-share-ratio.md` 的
// ⭐ authority banner 說第二格門檻已被 `2026-08-14-biaotai-q2-new-entry-20pct.md` 取代，
// 而那份**從來沒進過版控**。它躺在作者本機，所以：
//
//   - 作者這邊 `existsSync` 是 true，永遠看不到問題；
//   - 任何 clone、CI、以及另一個 LLM 讀到的都是 dead link，
//     於是「Q2 新進要 > 20%」這條現行規則對他們等於不存在。
//
// 所以 oracle 是 `git ls-files`，不是 `existsSync`。用 existsSync 寫這支 gate
// 會在唯一會出事的環境（作者本機）永遠綠燈——那是 gate 量錯東西的典型。
//
// ## 只管 doc → doc
//
// 只檢查 target 以 `.md` 結尾的連結。指向 `src/**` 的連結不算：那些多半出現在有日期的
// audit 記錄裡，程式碼搬家是常態，把歷史記錄改掉反而是竄改。索引指錯另一份文件才是
// 「照它走會走到空地」的那個 class。
//
// 另外擋一種等價病：把 `/Users/...`、`C:\...` 這種**本機絕對路徑**寫進 tracked doc。
// 它在作者機器上能開，在別人機器上是死的，症狀與上面同一種。
//
// ## 第三種：測試檔的 `Authority:` 指標
//
// `tests/design-fidelity/*.test.jsx` 開頭的 `Authority:` 那行指定該頁的 DESIGN-LOCK。
// 那是 CLAUDE.md「改 UI 前先找 LOCK」的落點。同一天抓到的實例：
// `overview.test.jsx` 指向 `OVERVIEW-PAGE-DESIGN-LOCK.md`，同樣沒進版控。
// 它寫在註解裡，所以測試照樣綠——LOCK 對 clone 端等於不存在，fidelity gate 卻宣稱自己有 authority。
//
// ## `.md:216` 這種行號後綴
//
// 2026-08-25 Codex 複審抓到：**這支 gate 的第一版自己放行了 21 條它該擋的連結。**
// 同一支 PR 把 `/Users/.../sa.md:272` 這類本機絕對路徑改成相對路徑時保留了 `:272`，
// 而 Markdown 把 `:272` 當成檔名的一部分——`sa.md:272` 這個檔不存在。
// 第一版的 `LINK_RE` 在 `.md` 之後只認 `#` 或 `)`，所以對 `.md:NNN` 完全是盲的。
//
// 行號要留就放進 link text（`[sa.md:272](…/sa.md)`），不要留在路徑裡。
//
// ## Authority 整份消失也要擋
//
// Round 2 複驗指出：第一版只驗「有宣告的」，所以**把整段 Authority header 刪掉**就靜默通過。
// 那正是最容易發生的退化——重寫測試檔時順手刪掉檔頭註解。
// 現在 `tests/design-fidelity/*.test.jsx` 一律必須宣告 authority，
// 例外只有 `AUTHORITY_EXEMPT`（跨頁的 a11y/CSS 檢查沒有單一 per-page LOCK），且要寫理由。
//
// ## `Authority:` 的多個 dialect
//
// 同一輪複審指出第一版只認**第一個** `Authority:`，且只認那一種寫法。實際 repo 裡還有
// `Authoritative spec:`、一份檔案列**多個** authority、以及帶 `#anchor` 的寫法。
// 只驗第一個等於「宣稱驗過 authority」而其實只驗了一條。
//
// ## 三類 markdown 細節（2026-08-25 Round 3 補）
//
// **誤報**（比漏抓更嚴重，誤報會讓人關掉 gate）：
//   - fenced code block 內的 `[x](./gone.md)` 是**範例**，不是連結
//   - inline code `` `[x](./gone.md)` `` 同理
//   - `<!-- ... -->` 內的同樣不是
//
// **漏抓**：
//   - `a.md:12:3`（多段行號）、`A.MD:12`（大寫副檔名）
//   - reference link `[x]: ./gone.md`
//   - angle destination `[x](<./gone.md>)`
//
// Run: node scripts/check-doc-link-targets.mjs

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { posix } from 'node:path'
import MarkdownIt from 'markdown-it'

/**
 * 掃描範圍。2026-08-25 從「只有 `docs/` 與 `CLAUDE.md`」擴到下面這些——
 * 它們同樣是「照著走會走到空地」的索引，而且實測擴進來**死連結為 0**，
 * 純加保護、零清理成本。
 *
 * `docs/self-media/` 是 gitignore 的巢狀私人 repo，`git ls-files` 本來就看不到它，
 * 不必特別排除。
 */
const IN_SCOPE = (f) =>
  f.endsWith('.md') &&
  (f.startsWith('docs/') ||
    f === 'CLAUDE.md' ||
    f === 'AGENTS.md' ||
    f === 'README.md' ||
    f.startsWith('.github/') ||
    f.startsWith('.claude/skills/') ||
    f.startsWith('.agents/skills/'))

/** 僅 archive 不掃；其他歷史文件仍驗指標，過期引用須明示歷史狀態。 */
const EXCLUDED_PREFIXES = ['docs/archive/']

/**
 * **外部 repo 的宣告清單**——指進這些路徑的連結，本 repo 驗不到，也不該假裝驗得到。
 *
 * 2026-08-27：`IN_SCOPE` 擴到 `.claude/skills/` 之後，
 * `.claude/skills/podcast-episode/SKILL.md` 指向 `docs/self-media/` 的兩條連結被判成死連結。
 * 它們不是死的——`docs/self-media/` 是 gitignore 的巢狀**私人 repo**，
 * `git ls-files` 結構上就看不到它。那支 skill 自己也寫明「若 private repo
 * 或上述檔案不存在，明講缺 canonical 並停止」。
 *
 * 為什麼是 manifest 而不是「跳過 docs/self-media/」：
 * 每一筆要寫**為什麼驗不到**。加一筆進來是一次 code review，而不是
 * 「這個路徑別檢查」的一行豁免。沒宣告過的路徑照樣是死連結。
 */
/*
 * 2026-08-27 Codex R14：原本這裡是**前綴**清單（`docs/self-media/` 開頭一律放行），
 * 他的判詞是「這只是 prefix allowlist，理由從來沒被驗證」。實測他給的反例：
 *
 *     [x](../self-media/podcats/NO-SUCH.md)     ← podcast 打成 podcats
 *     → collectViolations 回 []
 *
 * 打錯字是**正常開發會發生的事**（第 1 類），不是刻意規避，所以這條必修。
 * 改成**逐條宣告目標**：外部 repo 裡的哪一個檔案被指到，就寫哪一個。
 * 打錯字的路徑不在清單裡 → 照樣是死連結。
 *
 * 誠實邊界：清單裡那兩條**仍然沒有被驗證**——那個 repo 在 gitignore 內，
 * 本 repo 結構上看不到它，作者端 existsSync 又永遠 true（那正是本 PR 在修的病）。
 * 這個改動縮小的是**打錯字的空間**，不是「我們現在驗得到了」。
 */
const EXTERNAL_TARGETS = Object.freeze({
  'docs/self-media/.claude/skills/podcast-episode/SKILL.md':
    'private self-media repo 的 podcast skill canonical。消費端（本 repo 的 ' +
    '.claude/skills/podcast-episode/SKILL.md）自己要求「檔案不存在就明講缺 canonical 並停止」。',
  'docs/self-media/podcast/INDEX.md':
    'private self-media repo 的 podcast 文件入口，同上 fail-closed 契約。',
  'docs/self-media/.claude/skills/decision-calibration/SKILL.md':
    'private self-media 的決策校準 canonical；兩份 decision-calibration skill adapter 引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/editorial-method.md':
    'private self-media 的編輯方法；AGENTS.md 指定內容規則在該 repo 維護，本 repo 的 index 看不到。',
  'docs/self-media/INDEX.md':
    'private self-media 的根入口；research-placement-migration 的歷史稽核引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/ep38/rundown.md':
    'private self-media 的 EP38 rundown；三層規則精簡 decision 的歷史引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/handoff-gate.md':
    'private self-media 的交接 gate；三層規則精簡 decision 引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/LOOP-PROMPT.md':
    'private self-media 的製作 loop prompt；production-gate-hardening decision 引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/EPISODE-PLAYBOOK.md':
    'private self-media 的節目 playbook；mechanical-runner 與 rolling-checkpoint decisions 引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/cowork-workflow.md':
    'private self-media 的 Cowork workflow；Notion joint-maintenance decision 引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/ep45/tracking-checkpoint-review-2026-08-12.md':
    'private self-media 的 EP45 checkpoint review；tracking-universe 歷史引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/ep35/scorecard-guc-chain-replacement-decision-2026-07-07.md':
    'private self-media 的 EP35 GUC chain replacement scorecard；tracking-universe 歷史引用，本 repo 的 index 看不到。',
  'docs/self-media/podcast/short-video-tagging.md':
    'private self-media 的短影音標記契約；Notion runbook 引用，本 repo 的 index 看不到。',
})

/** 這個解析後的路徑是不是一筆**具名宣告**的外部目標。前綴不算。 */
const inDeclaredExternalRepo = (resolved) =>
  Object.prototype.hasOwnProperty.call(EXTERNAL_TARGETS, resolved)

/** 有限的樣板語法；只作用於路徑，不拿 anchor 當成放行理由。 */
/** @type {ReadonlyArray<readonly [string, RegExp]>} */
const CODE_PATH_TEMPLATE_RULES = Object.freeze([
  ['wildcard', /[*?]/u],
  ['angle-placeholder', /<[^<>]+>/u],
  ['brace-placeholder', /\{[^{}]+\}/u],
  ['year-placeholder', /(?<![A-Za-z0-9])YYYY(?![A-Za-z0-9])/u],
  ['month-day-placeholder', /(?<![A-Za-z0-9])MM-DD(?![A-Za-z0-9])/u],
  ['xx-placeholder', /(?<![A-Za-z0-9])XX(?![A-Za-z0-9])/u],
  ['ellipsis', /…|\.\.\./u],
])

// code span 的 :行號 是閱讀提示，不是 Markdown link destination 的一部分。
const CODE_DOC_PATH_RE =
  /^((?:docs\/|\.\.?\/)[^\s`#]+?\.md)(?::\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)?(?:#[^\s`]*)?$/iu

/**
 * code span 由 markdown-it（CommonMark preset）解析，不手寫配對（Codex #1121 R1–R11：手寫掃描器在
 * 跨段落、CRLF、清單、引用、HTML／autolink、comment 等邊界各被打穿一次）。連結檢查的遮罩不用它，
 * 見 maskNonLinkRegions（與 main 逐字相同）。HTML block、fenced／indented code 裡本來就沒有 code span。
 * 行號：code span 所在 inline 的區塊起始行，加上它在該 inline 原文裡前面的換行數（指向 opening 那一行）。
 */
const commonmark = new MarkdownIt('commonmark')
// 行號要從 markdown-it **建立 code span 的那一刻**記起點，不能事後回頭搜字串——前面若有 HTML、註解、
// 另一個跨行 span 含同樣的文字，搜尋會停在錯的地方（Codex #1121 R13：6 條行號指錯）。
// 包住 inline 的 `backticks` 規則，在它產生 code_inline 時把當時的 state.pos 記進 token.meta。
{
  const rule = commonmark.inline.ruler.__rules__.find((r) => r.name === 'backticks')
  if (!rule) throw new Error('markdown-it 沒有 backticks inline 規則——版本不相容，code span 行號無法定位')
  const backticks = rule.fn
  commonmark.inline.ruler.at('backticks', (state, silent) => {
    const start = state.pos
    const before = state.tokens.length
    const ok = backticks(state, silent)
    if (ok && !silent) {
      for (let k = before; k < state.tokens.length; k++) {
        if (state.tokens[k].type === 'code_inline') state.tokens[k].meta = { srcStart: start }
      }
    }
    return ok
  })
}

/** 也供盤點收據使用；樣板仍回傳具名 rule，不靜默丟失分類證據。 */
export function extractCodeSpanPaths(text) {
  const out = []
  for (const block of commonmark.parse(text, {})) {
    if (block.type !== 'inline' || !block.children || !block.map) continue
    for (const child of block.children) {
      if (child.type !== 'code_inline') continue
      const m = CODE_DOC_PATH_RE.exec(child.content)
      if (!m) continue
      const start = child.meta?.srcStart
      if (typeof start !== 'number') {
        throw new Error('code span 沒有記到起點位置——行號無法定位')
      }
      const templateRule = CODE_PATH_TEMPLATE_RULES.find(([, rule]) => rule.test(m[1]))?.[0]
      const line = block.map[0] + 1 + (block.content.slice(0, start).match(/\n/gu)?.length ?? 0)
      out.push({ line, target: child.content, path: m[1], templateRule })
    }
  }
  return out
}

/**
 * CommonMark 的 optional title：`[x](./a.md "說明")`。三種 delimiter（`"…"` / `'…'` /
 * `(…)`）裡面都可以有反斜線跳脫。
 *
 * 2026-08-27 Codex R14 補進 title，但寫成 `"[^"]*"`——**只認沒有跳脫字元的 title**。
 * R15 的反例：
 *
 *     [x](./NO-SUCH.md "title \"quoted\"")   → 匹配不到，整條連結隱形
 *     [x](./NO-SUCH.md (title \) paren))      → 同上
 *
 * `"[^"]*"` 在 `\"` 的那個 `"` 就收尾，後面接的不是 `)`，於是整個 LINK_RE 失配。
 * 死連結被跳脫字元藏起來——跟 R14 那條同一個 class，只是往內縮一層。
 *
 * 每一種 delimiter 都給兩個 alternative：**跳脫感知版在前，舊的寬鬆版在後**。
 * 留著舊版是為了「只增不減」——舊 regex 認得的任何寫法，新的一定也認得，
 * 不會有「修了跳脫、卻弄丟原本抓得到的某種畸形寫法」的暗處退化。
 */
const TITLE_SRC =
  String.raw`(?:\s+(?:` +
  String.raw`"(?:[^"\\]|\\[\s\S])*"|"[^"]*"` +
  '|' +
  String.raw`'(?:[^'\\]|\\[\s\S])*'|'[^']*'` +
  '|' +
  String.raw`\((?:[^)\\]|\\[\s\S])*\)|\([^)]*\)` +
  String.raw`))?`

/** markdown inline link，target 以 .md 結尾（可帶 #anchor）。 */
// `.md` 大小寫不敏感；行號後綴可以是 `:12` 也可以是 `:12:3`；
// destination 可被 `<>` 包住（CommonMark 的 angle destination）；尾端接 optional title。
const LINK_RE = new RegExp(
  String.raw`\]\(<?([^)\s<>]+?\.md)((?::\d+)+)?(?:#[^)\s>]*)?>?` + TITLE_SRC + String.raw`\)`,
  'giu'
)

/** reference-style link 定義：`[label]: ./path.md`。 */
const REF_LINK_RE = /^\s{0,3}\[[^\]]+\]:\s*<?([^\s<>]+?\.md)((?::\d+)+)?(?:#\S*)?>?/gimu
/**
 * `tests/design-fidelity/*.test.jsx` 檔頭的 authority 指標。
 * 認兩種 dialect（`Authority:` / `Authoritative spec:`），且**每一個**都要驗，不是只驗第一個。
 * 後面允許連續多行 `*   path`。
 */
const AUTHORITY_BLOCK_RE = /(?:Authority|Authoritative spec):\s*((?:\n\s*\*\s+\S+)+)/gu

/** same-line 寫法：`* Authority: docs/x.md`（沒有換行成 bullet 清單）。 */
const AUTHORITY_INLINE_RE = /(?:Authority|Authoritative spec):[ \t]+(\S+)/gu

/**
 * 不必宣告 authority 的 fidelity 測試。
 * 只有「不對應單一 per-page DESIGN-LOCK」的跨頁檢查才可入列，且必須寫理由。
 */
/**
 * `tests/design-fidelity/<page>.test.jsx` 的 authority 必須包含 `<PAGE>-PAGE-DESIGN-LOCK.md`。
 *
 * Round 3：原本只驗「指到的檔在不在版控」，所以把 Authority 改成任何一份 tracked 文件
 * （例如 `docs/NOW.md`）都能過——gate 宣稱在守 per-page 契約，實際只在確認檔案存在。
 *
 * 七支測試的檔名與 LOCK 名一一對應（chips → CHIPS-PAGE-DESIGN-LOCK.md），所以這件事
 * 機械驗得了。`AUTHORITY_EXEMPT` 內的跨頁檢查不受此限。
 */
function expectedLockFor(file) {
  const m = /^tests\/design-fidelity\/([\w-]+)\.test\.(?:m?jsx?|cjs)$/u.exec(file)
  if (!m) return null
  return `${m[1].toUpperCase()}-PAGE-DESIGN-LOCK.md`
}

const AUTHORITY_EXEMPT = new Map([
  ['tests/design-fidelity/a11y-css.test.jsx', '跨頁的 a11y/CSS 契約，涵蓋多個 component，沒有單一 per-page LOCK'],
])

/**
 * 本機絕對路徑同樣要吃 optional title。原本結尾是硬碰硬的 `[^)\s]+\)`，
 * 所以 `[x](/Users/me/a.md "說明")` **完全隱形**：ABS_LOCAL_RE 因為空白而失配，
 * 而 LINK_RE 雖然匹配得到、卻因為「上面已報」把絕對路徑 `continue` 掉——
 * 兩邊都不報，這是比 R15 原始反例更寬的破口（連跳脫字元都不需要）。
 */
const ABS_LOCAL_RE = new RegExp(
  String.raw`\]\(((?:/(?:Users|home|private|var|tmp)/|[A-Za-z]:\\)[^)\s]+)` + TITLE_SRC + String.raw`\)`,
  'gu'
)

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

export function collectViolations({ trackedFiles, readText }) {
  const tracked = new Set(trackedFiles)
  const targets = trackedFiles.filter(
    (f) => IN_SCOPE(f) && !EXCLUDED_PREFIXES.some((p) => f.startsWith(p))
  )

  const out = []

  for (const file of trackedFiles) {
    // 認任何測試副檔名。原本只認 `.jsx`，一支用 `.mjs` 寫的 fidelity test
    // 就完全不受 authority 規則管——目前那個目錄剛好全是 .jsx，但那是巧合不是保證。
    if (!file.startsWith('tests/design-fidelity/') || !/\.(?:m?jsx?|cjs)$/u.test(file)) continue
    const rawText = readText(file)
    // code fence / inline code / HTML comment 內的不是連結，先遮掉再掃
    const text = maskNonLinkRegions(rawText)

    // 整份消失也要擋——不然「刪掉檔頭註解」就是最省事的繞過。
    if (!/(?:Authority|Authoritative spec):/u.test(text) && !AUTHORITY_EXEMPT.has(file)) {
      out.push({ file, line: 1, target: '(沒有宣告任何 Authority)', kind: 'MISSING_AUTHORITY' })
    }

    // same-line 寫法
    AUTHORITY_INLINE_RE.lastIndex = 0
    for (const m of text.matchAll(AUTHORITY_INLINE_RE)) {
      const target = m[1].replace(/[#:].*$/u, '')
      if (tracked.has(target)) continue
      // 裸檔名（沒有 `/`）原本直接 `continue`——`Authority: FOO-DESIGN-LOCK.md`
      // 這種寫法**完全不驗**。改成用 basename 在版控裡找：找不到就是死的，
      // 找到多個是歧義（讀者無從得知指哪一份）。
      // 非檔名的宣告（`Authority: 鐵律 6`）不受管：判準是有沒有副檔名。
      if (!target.includes('/')) {
        if (!/\.[a-z0-9]{1,6}$/iu.test(target)) continue
        const hits = [...tracked].filter((t) => t.endsWith(`/${target}`) || t === target)
        if (hits.length === 1) continue
        out.push({
          file,
          line: text.slice(0, m.index ?? 0).split('\n').length,
          target,
          kind: hits.length === 0 ? 'UNTRACKED_AUTHORITY' : 'AMBIGUOUS_AUTHORITY',
        })
        continue
      }
      out.push({
        file,
        line: text.slice(0, m.index ?? 0).split('\n').length,
        target,
        kind: 'UNTRACKED_AUTHORITY',
      })
    }

    // 宣告的 authority 必須包含這一頁自己的 LOCK，不是隨便一份 tracked 文件。
    //
    // **只在版控裡真的存在那份 LOCK 時才要求**——否則任何檔名都會被推導出一個
    // 不存在的 `<NAME>-PAGE-DESIGN-LOCK.md`，把測試 fixture 與未來新增的
    // 非 per-page 檢查全部誤判。（第一版就是這樣，五條既有測試當場變紅。）
    const wantLock = expectedLockFor(file)
    const lockExists =
      wantLock && [...tracked].some((t) => t.endsWith(`/${wantLock}`) || t === wantLock)
    if (lockExists && !AUTHORITY_EXEMPT.has(file) && /(?:Authority|Authoritative spec):/u.test(text)) {
      if (!text.includes(wantLock)) {
        out.push({ file, line: 1, target: wantLock, kind: 'AUTHORITY_NOT_THIS_PAGE' })
      }
    }

    AUTHORITY_BLOCK_RE.lastIndex = 0
    for (const m of text.matchAll(AUTHORITY_BLOCK_RE)) {
      // block 內可能列多個 authority，逐個驗
      for (const line of m[1].split('\n')) {
        const t = /^\s*\*\s+(\S+)/u.exec(line)
        if (!t) continue
        const target = t[1].replace(/[#:].*$/u, '') // 去掉 #anchor 與 :行號
        if (!target.includes('/') || tracked.has(target)) continue
        // line 的絕對位置 = block 起點 + 它在 block 內的 offset；+1 跳過前導換行
        const at = (m.index ?? 0) + m[0].indexOf(line) + 1
        out.push({
          file,
          line: text.slice(0, at).split('\n').length,
          target,
          kind: 'UNTRACKED_AUTHORITY',
        })
      }
    }
  }

  for (const file of targets) {
    // code fence / inline code / HTML comment 內的不是連結，先遮掉再掃
    const rawText = readText(file)
    const text = maskNonLinkRegions(rawText)
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
    const lineOf = (idx) => text.slice(0, idx).split('\n').length

    for (const span of extractCodeSpanPaths(rawText)) {
      const resolved = span.path.startsWith('docs/')
        ? posix.normalize(span.path)
        : posix.normalize(posix.join(dir, span.path))
      if (tracked.has(resolved) || inDeclaredExternalRepo(resolved)) continue
      if (span.templateRule) continue
      out.push({
        file,
        line: span.line,
        target: span.target,
        resolved,
        kind: 'UNTRACKED_CODE_PATH',
      })
    }

    for (const m of text.matchAll(ABS_LOCAL_RE)) {
      out.push({ file, line: lineOf(m.index ?? 0), target: m[1], kind: 'ABSOLUTE_LOCAL_PATH' })
    }

    // reference-style link 定義：`[label]: ./path.md`
    REF_LINK_RE.lastIndex = 0
    for (const m of text.matchAll(REF_LINK_RE)) {
      const raw = m[1]
      if (/^[a-z][a-z0-9+.-]*:/iu.test(raw) || raw.startsWith('~')) continue
      const resolved = raw.startsWith('/') ? raw.slice(1) : normalize(`${dir}/${raw}`)
      if (m[2]) {
        out.push({
          file,
          line: lineOf(m.index ?? 0),
          target: `${raw}${m[2]}`,
          resolved: `${resolved}${m[2]}`,
          kind: 'LINE_SUFFIX_IN_PATH',
        })
        continue
      }
      if (tracked.has(resolved)) continue
      if (inDeclaredExternalRepo(resolved)) continue
      out.push({ file, line: lineOf(m.index ?? 0), target: raw, resolved, kind: 'UNTRACKED_TARGET' })
    }

    for (const m of text.matchAll(LINK_RE)) {
      const raw = m[1]
      const lineSuffix = m[2]
      if (/^[a-z][a-z0-9+.-]*:/iu.test(raw)) continue // http:, mailto:, …
      if (raw.startsWith('~') || raw.startsWith('<')) continue // 省略寫法／佔位
      if (/^(?:\/(?:Users|home|private|var|tmp)\/|[A-Za-z]:\\)/u.test(raw)) continue // 上面已報

      const resolved = raw.startsWith('/') ? raw.slice(1) : normalize(`${dir}/${raw}`)
      if (lineSuffix) {
        // `sa.md:272` —— Markdown 把 `:272` 當檔名的一部分，這個檔不存在
        out.push({
          file,
          line: lineOf(m.index ?? 0),
          target: `${raw}${lineSuffix}`,
          resolved: `${resolved}${lineSuffix}`,
          kind: 'LINE_SUFFIX_IN_PATH',
        })
        continue
      }
      if (tracked.has(resolved)) continue
      if (inDeclaredExternalRepo(resolved)) continue
      out.push({ file, line: lineOf(m.index ?? 0), target: raw, resolved, kind: 'UNTRACKED_TARGET' })
    }
  }
  return out
}

/**
 * 把「不是真連結」的區段換成等長空白：fenced code block、inline code、HTML comment。
 * 換成等長空白而不是刪掉，行號與 offset 才不會位移。
 */
function maskNonLinkRegions(text) {
  // 跟 main 逐字相同（#1121 刻意不改）：連結檢查的遮罩範圍不能因為加了 code span 路徑檢查而變。
  // Codex #1121 R1–R5 試過共用新的等長配對，跨段落、CRLF、清單、引用、HTML／autolink 裡的反引號
  // 都各自造出「main 抓得到、新版漏掉」的真連結；遮罩不動才是不比 main 少查的構造保證。
  const blank = (m) => m.replace(/[^\n]/gu, ' ')
  return maskFences(text)
    .replace(/<!--[\s\S]*?-->/gu, blank)
    .replace(/(`+)(?:[^`\n]|(?!\1)`)*\1/gu, blank)
}

/**
 * 逐行追蹤 fenced code block，**不是**單一 regex。
 *
 * 2026-08-25 Codex R4：原本是
 * `/^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1[ \t]*$/gm`。`\1` 要求 close fence
 * 跟 open **完全相同**，但 CommonMark 只要求「同字元、長度 >=」。所以
 *
 *     ```js
 *     x
 *     ````        ← 合法的 close，但 \1 不認
 *
 *     看 [規格](docs/gone.md)。   ← 被 lazy match 連同下一個 ``` 一起吃掉
 *
 * 這個連結會**靜默消失**——gate 掃不到就不會報，看起來永遠是綠的。
 * 實測反例確認過（見 tests；全 repo 現有語料上兩種寫法結果相同，
 * 所以這是補未來的洞，不是改現況）。
 */
function maskFences(text) {
  const blank = (line) => line.replace(/[^\n]/gu, ' ')
  const out = []
  /** @type {{char: string, len: number}|null} */
  let open = null
  for (const line of text.split('\n')) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/u)
    if (!open) {
      // backtick fence 的 info string 不得含 backtick（CommonMark），否則那是 inline code
      if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
        open = { char: m[1][0], len: m[1].length }
        out.push(blank(line))
        continue
      }
      out.push(line)
      continue
    }
    // close：同字元、長度 >=、後面只能是空白
    if (m && m[1][0] === open.char && m[1].length >= open.len && m[2].trim() === '') {
      open = null
      out.push(blank(line))
      continue
    }
    out.push(blank(line))
  }
  return out.join('\n')
}

/** POSIX 風格的 `.`/`..` 摺疊。不碰檔案系統——tracked 清單是純字串比對。 */
function normalize(p) {
  const parts = []
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

const isMain = process.argv[1] && process.argv[1].endsWith('check-doc-link-targets.mjs')
if (isMain) {
  const trackedFiles = git(['ls-files', '-z']).split('\0').filter(Boolean)
  const violations = collectViolations({
    trackedFiles,
    readText: (f) => readFileSync(f, 'utf8'),
  })

  if (violations.length === 0) {
    const scanned = trackedFiles.filter(IN_SCOPE).length
    console.log(
      `[check-doc-link-targets] OK — 掃描 ${scanned} 份文件，未發現未追蹤的 doc→doc 連結或具體 code span 路徑（樣板略過；外部目標僅查具名宣告）。`
    )
    process.exit(0)
  }

  console.error('[check-doc-link-targets] FAIL — 索引指向版控裡不存在的文件：\n')
  for (const v of violations) {
    if (v.kind === 'AUTHORITY_NOT_THIS_PAGE') {
      console.error(`  ${v.file}:${v.line}  Authority 沒有指向 ${v.target}`)
      console.error('      per-page fidelity 測試的 authority 必須是自己那一頁的 DESIGN-LOCK，')
      console.error('      指到別份 tracked 文件雖然「存在」，但守的不是這一頁的契約。')
    } else if (v.kind === 'MISSING_AUTHORITY') {
      console.error(`  ${v.file}:${v.line}  ${v.target}`)
      console.error('      fidelity 測試必須在檔頭宣告 `Authority:` 指向對應的 *-DESIGN-LOCK.md。')
      console.error('      真的沒有單一 LOCK（跨頁檢查）就加進 AUTHORITY_EXEMPT 並寫理由。')
    } else if (v.kind === 'LINE_SUFFIX_IN_PATH') {
      console.error(`  ${v.file}:${v.line}  ${v.target}`)
      console.error('      Markdown 把 `:行號` 當成檔名的一部分，這個路徑不存在。')
      console.error('      行號要留就放進 link text：`[sa.md:272](…/sa.md)`。')
    } else if (v.kind === 'UNTRACKED_AUTHORITY') {
      console.error(`  ${v.file}:${v.line}  Authority: ${v.target}`)
      console.error('      這份 LOCK 沒進版控。測試照樣綠，但 clone 端讀不到它宣稱的契約——')
      console.error('      要嘛 git add 那份 LOCK，要嘛把 Authority 指到真的存在的那份。')
    } else if (v.kind === 'AMBIGUOUS_AUTHORITY') {
      console.error(`  ${v.file}:${v.line}  Authority: ${v.target}`)
      console.error('      這個裸檔名在版控裡有多份同名檔案，讀者無從得知指的是哪一份。')
      console.error('      寫成含目錄的路徑。')
    } else if (v.kind === 'ABSOLUTE_LOCAL_PATH') {
      console.error(`  ${v.file}:${v.line}  本機絕對路徑 ${v.target}`)
      console.error('      別人 clone 之後這個連結是死的。改成相對路徑。')
    } else {
      console.error(`  ${v.file}:${v.line}  ${v.target}`)
      console.error(`      解析成 ${v.resolved}，不在 git ls-files 裡。`)
      console.error('      檔案在你本機但沒 commit → git add 它；真的不存在 → 拿掉指標或改指真的那份。')
    }
  }
  console.error(`\n共 ${violations.length} 條。`)
  process.exit(1)
}
