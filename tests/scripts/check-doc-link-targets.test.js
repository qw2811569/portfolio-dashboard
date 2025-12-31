// @ts-check
import { describe, expect, it } from 'vitest'
import { collectViolations } from '../../scripts/check-doc-link-targets.mjs'

// 2026-08-25。這支 gate 的存在理由是一個具體實例：
// `docs/decisions/2026-08-09-biaotai-quadrant-share-ratio.md` 的 authority banner 指向
// `2026-08-14-biaotai-q2-new-entry-20pct.md`，那份躺在作者本機、從沒 commit。
// 作者端 existsSync 永遠 true，所以任何用檔案系統當 oracle 的檢查都會在唯一會出事的
// 環境上綠燈。下面第一條就是釘住這件事。

/** tracked 清單是手寫的，不從被測模組推導——否則 oracle 會跟著實作一起錯。 */
const TRACKED = [
  'CLAUDE.md',
  'docs/decisions/index.md',
  'docs/decisions/a.md',
  'docs/archive/old/history.md',
  'docs/img/shot.png',
  'src/lib/market.js',
]

const run = (files) =>
  collectViolations({
    trackedFiles: [...new Set([...TRACKED, ...Object.keys(files)])],
    readText: (f) => files[f] ?? '',
  })

describe('check-doc-link-targets', () => {
  it('oracle 是 git ls-files 而非檔案系統：本機有但沒 commit 一樣算死連結', () => {
    // readText 讀得到它（＝本機真的有這個檔），但它不在 tracked 清單裡
    const v = collectViolations({
      trackedFiles: TRACKED,
      readText: (f) =>
        f === 'docs/decisions/index.md'
          ? '見 [Q2 門檻](./2026-08-14-biaotai-q2-new-entry-20pct.md)'
          : '',
    })
    expect(v).toHaveLength(1)
    expect(v[0]).toMatchObject({
      file: 'docs/decisions/index.md',
      kind: 'UNTRACKED_TARGET',
      resolved: 'docs/decisions/2026-08-14-biaotai-q2-new-entry-20pct.md',
    })
  })

  it('指向 tracked 的檔案就放行，含 ../ 與 #anchor', () => {
    expect(
      run({
        'docs/decisions/index.md':
          '[a](./a.md) [c](../../CLAUDE.md#鐵律) [h](../archive/old/history.md)',
      })
    ).toEqual([])
  })

  it('回報的行號是連結所在那行', () => {
    const v = run({ 'docs/decisions/index.md': 'x\ny\n[gone](./nope.md)\n' })
    expect(v[0].line).toBe(3)
  })

  it('本機絕對路徑另外報一種：它在別人 clone 上是死的', () => {
    const v = run({ 'docs/decisions/index.md': '[spec](/Users/someone/repo/docs/specs/sa.md:272)' })
    expect(v.map((x) => x.kind)).toEqual(['ABSOLUTE_LOCAL_PATH'])
  })

  it('本機絕對路徑不會被重複計成兩種違規', () => {
    expect(run({ 'docs/decisions/index.md': '[s](/Users/x/y/z.md)' })).toHaveLength(1)
  })

  it('http / mailto / ~ 省略寫法不誤報（誤報會殺掉 gate）', () => {
    expect(
      run({
        'docs/decisions/index.md':
          '[u](https://example.com/x.md) [m](mailto:a@b.co) [t](~/.claude/memory/feedback_x.md)',
      })
    ).toEqual([])
  })

  it('非 .md target 不管：程式碼搬家是常態，audit 是歷史記錄不該被逼著改', () => {
    expect(
      run({
        'docs/decisions/index.md': '[code](../../src/pages/Gone.jsx#L9) [img](../img/gone.png)',
      })
    ).toEqual([])
  })

  it('docs/archive/ 不受管（有日期的歷史記錄，改掉等於竄改）', () => {
    expect(run({ 'docs/archive/old/history.md': '[dead](../../docs/status/gone.md)' })).toEqual([])
  })

  it('只掃 docs/ 與 CLAUDE.md，不掃程式碼裡的 markdown', () => {
    expect(run({ 'src/README.md': '[dead](./nope.md)' })).toEqual([])
    expect(run({ 'CLAUDE.md': '[dead](./docs/nope.md)' })).toHaveLength(1)
  })

  it('design-fidelity 宣告的 Authority LOCK 沒進版控就要擋（測試會照樣綠，所以測試本身不是 oracle）', () => {
    const src = [
      '/**',
      ' * Overview lock tests.',
      ' *',
      ' * Authority:',
      ' *   docs/design-handoff/x/OVERVIEW-PAGE-DESIGN-LOCK.md',
      ' */',
    ].join('\n')
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/overview.test.jsx'],
      readText: () => src,
    })
    expect(v).toEqual([
      expect.objectContaining({
        file: 'tests/design-fidelity/overview.test.jsx',
        kind: 'UNTRACKED_AUTHORITY',
        target: 'docs/design-handoff/x/OVERVIEW-PAGE-DESIGN-LOCK.md',
        line: 5,
      }),
    ])
  })

  // 🜕 這條原本斷言「沒宣告 Authority 的測試不強迫」——那是把破口寫成期望行為。
  // Round 2 複驗指出：刪掉整段 Authority header 就能靜默通過，而重寫測試檔時
  // 順手刪掉檔頭註解正是最容易發生的退化。現在改成強制宣告（例外走 AUTHORITY_EXEMPT）。
  it('Authority 指向 tracked LOCK 就放行；完全沒宣告則要擋', () => {
    const files = {
      'tests/design-fidelity/a.test.jsx': '/**\n * Authority:\n *   docs/decisions/a.md\n */',
    }
    expect(
      collectViolations({
        trackedFiles: [...TRACKED, ...Object.keys(files)],
        readText: (f) => files[f] ?? '',
      })
    ).toEqual([])

    const bare = { 'tests/design-fidelity/b.test.jsx': '// 沒有 Authority header' }
    expect(
      collectViolations({
        trackedFiles: [...TRACKED, ...Object.keys(bare)],
        readText: (f) => bare[f] ?? '',
      })
    ).toEqual([expect.objectContaining({ kind: 'MISSING_AUTHORITY' })])
  })

  it('repo 根絕對寫法 /docs/... 也解析得出來', () => {
    const v = run({
      'docs/decisions/index.md': '[a](/docs/decisions/a.md) [b](/docs/decisions/gone.md)',
    })
    expect(v.map((x) => x.resolved)).toEqual(['docs/decisions/gone.md'])
  })
})

// 2026-08-25 · Codex 對抗式複審。第一版這支 gate **自己放行了同一支 PR 造出的 21 條 dead link**，
// 而且只驗第一個 Authority。兩個洞逐條釘住。
describe('Codex 複審找到的繞過', () => {
  it('`.md:216` 行號後綴 —— Markdown 把它當檔名的一部分，路徑不存在', () => {
    const v = run({ 'docs/decisions/index.md': '[sa.md](./a.md:272)' })
    expect(v).toEqual([
      expect.objectContaining({ kind: 'LINE_SUFFIX_IN_PATH', target: './a.md:272' }),
    ])
  })

  it('行號後綴即使 base 檔存在也要擋（a.md 在 tracked 裡）', () => {
    expect(run({ 'docs/decisions/index.md': '[x](./a.md:1)' })).toHaveLength(1)
  })

  it('行號放進 link text 就放行 —— 這是建議的寫法', () => {
    expect(run({ 'docs/decisions/index.md': '[a.md:272](./a.md)' })).toEqual([])
  })

  it('#anchor 仍然不受影響（回歸保護）', () => {
    expect(run({ 'docs/decisions/index.md': '[a](./a.md#x)' })).toEqual([])
  })

  it('Authority block 裡的**每一個**都要驗，不是只驗第一個', () => {
    const src = [
      '/**',
      ' * Authority:',
      ' *   docs/decisions/a.md',
      ' *   .tmp/gone/canonical.jsx',
      ' */',
    ].join('\n')
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/x.test.jsx'],
      readText: () => src,
    })
    expect(v).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_AUTHORITY', target: '.tmp/gone/canonical.jsx' }),
    ])
  })

  it('`Authoritative spec:` 是同一件事的另一種寫法', () => {
    const src = '/**\n * Authoritative spec:\n *   .tmp/gone/spec.md\n */'
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/y.test.jsx'],
      readText: () => src,
    })
    expect(v).toHaveLength(1)
  })

  it('authority 帶 #anchor 或 :行號時比對檔案本身', () => {
    const src = '/**\n * Authority:\n *   docs/decisions/a.md:12\n */'
    expect(
      collectViolations({
        trackedFiles: [...TRACKED, 'tests/design-fidelity/z.test.jsx'],
        readText: () => src,
      })
    ).toEqual([])
  })
})

// 2026-08-25 Round 2：第一版只驗「有宣告的」，所以把整段 Authority header 刪掉就靜默通過。
// 那正是最容易發生的退化——重寫測試檔時順手刪掉檔頭註解。
describe('Round 2：Authority 整份消失與 same-line dialect', () => {
  it('fidelity 測試沒有任何 Authority 宣告 → 擋', () => {
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/x.test.jsx'],
      readText: () => '// 什麼都沒宣告\nimport { it } from "vitest"\n',
    })
    expect(v).toEqual([expect.objectContaining({ kind: 'MISSING_AUTHORITY' })])
  })

  it('AUTHORITY_EXEMPT 裡的跨頁檢查放行（誤報會殺 gate）', () => {
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/a11y-css.test.jsx'],
      readText: () => '// 跨頁 a11y 檢查，沒有單一 LOCK\n',
    })
    expect(v).toEqual([])
  })

  it('same-line 寫法 `Authority: path` 也要驗', () => {
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/y.test.jsx'],
      readText: () => '/**\n * Authority: .tmp/gone/spec.md\n */\n',
    })
    expect(v).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_AUTHORITY', target: '.tmp/gone/spec.md' }),
    ])
  })

  it('same-line 指向 tracked 檔就放行', () => {
    const v = collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/z.test.jsx'],
      readText: () => '/**\n * Authority: docs/decisions/a.md\n */\n',
    })
    expect(v).toEqual([])
  })
})

// 2026-08-25 Round 3 的 markdown 細節。誤報那三條比漏抓更要緊——誤報會讓人關掉 gate。
describe('markdown 細節（Round 3）', () => {
  const F = 'docs/decisions/index.md'
  // TRACKED 已含 F，不要再 append——否則同一份檔被掃兩遍、違規數會加倍。
  const scan = (txt) =>
    collectViolations({ trackedFiles: TRACKED, readText: (f) => (f === F ? txt : '') })

  it('fenced code block 內的是範例，不是連結', () => {
    expect(scan('```\n[x](./gone.md)\n```\n')).toEqual([])
    expect(scan('~~~\n[x](./gone.md)\n~~~\n')).toEqual([])
    expect(scan('````\n```\n[x](./gone.md)\n```\n````\n')).toEqual([])
  })

  it('inline code 與 HTML comment 內的也不是', () => {
    expect(scan('`[x](./gone.md)`')).toEqual([])
    expect(scan('<!-- [x](./gone.md) -->')).toEqual([])
  })

  it('遮蔽不能把 fence 外的真死連結一起吃掉', () => {
    const v = scan('```\n[x](./example.md)\n```\n\n[a](./gone.md)')
    expect(v).toHaveLength(1)
    expect(v[0].target).toBe('./gone.md')
  })

  it('遮蔽用等長空白，行號不位移', () => {
    const v = scan('```\n[x](./ex.md)\n```\n\n[a](./gone.md)')
    expect(v[0].line).toBe(5)
  })

  it('多段行號 a.md:12:3 與大寫副檔名 .MD:12 都要抓', () => {
    expect(scan('[x](./a.md:12:3)')[0].kind).toBe('LINE_SUFFIX_IN_PATH')
    expect(scan('[x](./A.MD:12)')[0].kind).toBe('LINE_SUFFIX_IN_PATH')
  })

  it('reference-style link 定義也要驗', () => {
    expect(scan('[x]: ./gone.md')[0].kind).toBe('UNTRACKED_TARGET')
    expect(scan('[a]: ./a.md')).toEqual([])
    expect(scan('[x]: ./a.md:9')[0].kind).toBe('LINE_SUFFIX_IN_PATH')
  })

  it('angle destination `[x](<path>)` 也要認', () => {
    expect(scan('[x](<./gone.md>)')[0].kind).toBe('UNTRACKED_TARGET')
    expect(scan('[a](<./a.md>)')).toEqual([])
  })
})

// 2026-08-25 Round 3 的 A5-A7：掃描範圍與 authority 語意。
describe('掃描範圍與 authority 語意（Round 3）', () => {
  it('A5 · 範圍含 AGENTS.md / README.md / .github / skills（實測擴進來死連結為 0）', () => {
    for (const f of [
      'AGENTS.md',
      'README.md',
      '.github/README-workflows.md',
      '.claude/skills/x/SKILL.md',
    ]) {
      const v = collectViolations({
        trackedFiles: [...TRACKED, f],
        readText: (x) => (x === f ? '[a](./gone.md)' : ''),
      })
      expect(v.length, f).toBeGreaterThan(0)
    }
  })

  it('A5b · 範圍外的檔仍不掃（src/ 底下的 md 不是索引）', () => {
    const f = 'src/docs/notes.md'
    expect(
      collectViolations({
        trackedFiles: [...TRACKED, f],
        readText: (x) => (x === f ? '[a](./gone.md)' : ''),
      })
    ).toEqual([])
  })

  it('A6 · authority 指到別份 tracked 文件也要擋（存在 ≠ 是這一頁的契約）', () => {
    const f = 'tests/design-fidelity/chips.test.jsx'
    // 這條規則只在版控裡真的有那份 LOCK 時才成立，所以 fixture 要放進去
    const lock = 'docs/x/CHIPS-PAGE-DESIGN-LOCK.md'
    const src = '/**\n * Authority:\n *   docs/decisions/a.md\n */'
    const v = collectViolations({
      trackedFiles: [...TRACKED, f, lock],
      readText: (x) => (x === f ? src : ''),
    })
    expect(v.map((x) => x.kind)).toContain('AUTHORITY_NOT_THIS_PAGE')
    expect(v.find((x) => x.kind === 'AUTHORITY_NOT_THIS_PAGE').target).toBe(
      'CHIPS-PAGE-DESIGN-LOCK.md'
    )
  })

  it('A6b · 指到自己那一頁的 LOCK 就放行', () => {
    const f = 'tests/design-fidelity/chips.test.jsx'
    const lock = 'docs/x/CHIPS-PAGE-DESIGN-LOCK.md'
    const src = `/**\n * Authority:\n *   ${lock}\n */`
    const v = collectViolations({
      trackedFiles: [...TRACKED, f, lock],
      readText: (x) => (x === f ? src : ''),
    })
    expect(v).toEqual([])
  })

  it('A7 · .mjs 寫的 fidelity test 同樣受管（原本只認 .jsx）', () => {
    const f = 'tests/design-fidelity/x.test.mjs'
    const v = collectViolations({
      trackedFiles: [...TRACKED, f],
      readText: () => '// 沒宣告 authority',
    })
    expect(v.map((x) => x.kind)).toContain('MISSING_AUTHORITY')
  })

  // ── 2026-08-25 · Codex R4 P1-5：fence 配對錯位會讓連結靜默消失 ──────────
  // 舊的 mask 是 `/^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1[ \t]*$/gm`。`\1` 要求
  // close fence 跟 open **完全相同**，CommonMark 只要求「同字元、長度 >=」。
  // 於是合法的長 close fence 不被認得，lazy match 一路吃到下一個同長度 fence，
  // 把中間的真連結整段抹掉——**gate 掃不到就不會報，永遠是綠的**。
  // 只有 docs/t.md 回 body——`readText: () => body` 會讓每個 tracked 檔都拿到同一份，
  // 於是同一個連結被算好幾次，斷言看起來過了其實在測別的檔案。
  const docWith = (body) =>
    collectViolations({
      trackedFiles: [...TRACKED, 'docs/t.md'],
      readText: (f) => (f === 'docs/t.md' ? body : ''),
    })
      .filter((x) => x.file === 'docs/t.md')
      .map((x) => x.target)

  it('P1-5 · 長 close fence（CommonMark 合法）之後的死連結仍抓得到', () => {
    const body = ['```js', 'x', '````', '', '看 [規格](./nope.md)。', '', '```sh', 'y', '```'].join(
      '\n'
    )
    expect(docWith(body)).toContain('./nope.md')
  })

  it('P1-5b · fence 內的死連結仍然不算違規（沒有換成誤報）', () => {
    const body = ['```md', '看 [規格](./nope.md)。', '```'].join('\n')
    expect(docWith(body)).toEqual([])
  })

  it('P1-5c · tilde fence 包 backtick fence 不會提早關閉', () => {
    const body = ['~~~', '```', '[規格](./nope.md)', '~~~', '', '[真的](./gone.md)'].join('\n')
    const t = docWith(body)
    expect(t).toContain('./gone.md')
    expect(t).not.toContain('./nope.md')
  })

  // ── 2026-08-25 · Codex R4 P2「bare-path 實例」──────────────────────────
  // `Authority: FOO-DESIGN-LOCK.md`（沒有 `/`）原本直接 `continue`——**完全不驗**。
  // repo 現有 0 個真實例（量過），所以這是 latent；但「不含斜線就跳過」是
  // 一條寫死的免檢通道，寫法一換就穿過去。
  const authorityDoc = (body, extraTracked = []) =>
    collectViolations({
      trackedFiles: [...TRACKED, 'tests/design-fidelity/x.test.jsx', ...extraTracked],
      readText: (f) => (f === 'tests/design-fidelity/x.test.jsx' ? body : ''),
    }).filter((x) => x.file === 'tests/design-fidelity/x.test.jsx')

  it('P2 · 裸檔名指到版控裡沒有的檔案 → UNTRACKED_AUTHORITY（原本靜默通過）', () => {
    const v = authorityDoc('/**\n * Authority: NOWHERE-PAGE-DESIGN-LOCK.md\n */')
    expect(v.map((x) => x.kind)).toContain('UNTRACKED_AUTHORITY')
  })

  it('P2b · 裸檔名唯一命中 tracked → 放行', () => {
    const lock = 'docs/x/ONLY-PAGE-DESIGN-LOCK.md'
    const v = authorityDoc('/**\n * Authority: ONLY-PAGE-DESIGN-LOCK.md\n */', [lock])
    expect(v).toEqual([])
  })

  it('P2c · 裸檔名命中多份同名 → AMBIGUOUS_AUTHORITY', () => {
    const v = authorityDoc('/**\n * Authority: DUP-PAGE-DESIGN-LOCK.md\n */', [
      'docs/a/DUP-PAGE-DESIGN-LOCK.md',
      'docs/b/DUP-PAGE-DESIGN-LOCK.md',
    ])
    expect(v.map((x) => x.kind)).toContain('AMBIGUOUS_AUTHORITY')
  })

  it('P2d · 非檔名的 Authority 宣告不受管（沒有副檔名就不是路徑）', () => {
    const v = authorityDoc('/**\n * Authority: 鐵律 6\n */')
    expect(v.map((x) => x.kind)).not.toContain('UNTRACKED_AUTHORITY')
  })

  it('P1-5d · info string 含 backtick 的不是 fence，是 inline code', () => {
    const body = ['一行 ```code``` 文字', '', '[規格](./nope.md)'].join('\n')
    expect(docWith(body)).toContain('./nope.md')
  })
})

// ── 外部 repo 的宣告清單 ──────────────────────────────────────────────────
//
// 2026-08-27：`IN_SCOPE` 擴到 `.claude/skills/` 之後，
// `.claude/skills/podcast-episode/SKILL.md` 指向 `docs/self-media/` 的兩條連結
// 被判成死連結。它們不是死的——那是 gitignore 的巢狀私人 repo，
// `git ls-files` 結構上看不到它。
//
// 修法是 manifest 而不是「跳過這個前綴」：每一筆要寫**為什麼驗不到**，
// 而沒宣告過的路徑照樣是死連結。下面兩條就是在釘住這個分界。
describe('check-doc-link-targets · 外部 repo 宣告', () => {
  it('指進已宣告的外部 repo → 不算死連結', () => {
    const v = run({
      '.claude/skills/podcast-episode/SKILL.md':
        'canonical 在 [private skill](../../../docs/self-media/.claude/skills/podcast-episode/SKILL.md)',
    })
    expect(v, `不該報違規，但報了：${JSON.stringify(v)}`).toHaveLength(0)
  })

  it('指進**沒**宣告過的外部路徑 → 仍然是死連結（宣告不是萬用豁免）', () => {
    const v = run({
      '.claude/skills/podcast-episode/SKILL.md':
        '見 [別人的 repo](../../../docs/not-declared-repo/ghost.md)',
    })
    expect(v).toHaveLength(1)
    expect(v[0]).toMatchObject({
      kind: 'UNTRACKED_TARGET',
      resolved: 'docs/not-declared-repo/ghost.md',
    })
  })

  it('同一份文件裡，本 repo 內真的死掉的連結仍然抓得到', () => {
    const v = run({
      '.claude/skills/podcast-episode/SKILL.md':
        '[外部](../../../docs/self-media/podcast/INDEX.md) 與 [內部死連結](../../../docs/decisions/no-such-file.md)',
    })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/no-such-file.md')
  })

  it('前綴比對不是子字串比對：docs/self-media-fake/ 不受宣告保護', () => {
    const v = run({
      'docs/decisions/index.md': '見 [假的](../self-media-fake/x.md)',
    })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/self-media-fake/x.md')
  })

  // 2026-08-27 Codex R14：宣告原本是**前綴**（`docs/self-media/` 開頭一律放行），
  // 他的判詞是「這只是 prefix allowlist，理由從來沒被驗證」。實測反例：
  //     [x](../self-media/podcats/NO-SUCH.md)   ← podcast 打成 podcats → 回 []
  // 打錯字是正常開發會發生的事（第 1 類），所以改成逐條宣告目標。
  it('外部 repo 內打錯字的路徑 → 仍然是死連結（宣告是逐條，不是整個前綴）', () => {
    const v = run({
      'docs/decisions/index.md': '見 [打錯字](../self-media/podcats/NO-SUCH.md)',
    })
    expect(v, 'podcats 這種 typo 被前綴放行了').toHaveLength(1)
    expect(v[0].resolved).toBe('docs/self-media/podcats/NO-SUCH.md')
  })

  it('外部 repo 內沒宣告過的檔案 → 仍然是死連結', () => {
    const v = run({
      'docs/decisions/index.md': '見 [沒宣告](../self-media/podcast/GHOST.md)',
    })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/self-media/podcast/GHOST.md')
  })
})

// CommonMark 的 optional title：`[x](./a.md "說明")`。
// 2026-08-27 Codex R14：LINK_RE 少了它，帶 title 的連結整條匹配不到——
// 標準 Markdown 語法卻對這支 gate 完全隱形（第 1 類：正常寫法）。
describe('check-doc-link-targets · 連結帶 title', () => {
  it('帶雙引號 title 的死連結 → 抓得到', () => {
    const v = run({ 'docs/decisions/index.md': '[x](./NO-SUCH.md "說明")' })
    expect(v, '帶 title 的死連結整條隱形了').toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/NO-SUCH.md')
  })

  it('帶單引號 title 的死連結 → 抓得到', () => {
    const v = run({ 'docs/decisions/index.md': "[x](./NO-SUCH.md 'note')" })
    expect(v).toHaveLength(1)
  })

  it('帶括號 title 的死連結 → 抓得到', () => {
    const v = run({ 'docs/decisions/index.md': '[x](./NO-SUCH.md (note))' })
    expect(v).toHaveLength(1)
  })

  // 誤報側：帶 title 的**活**連結不能被誤殺。
  it('帶 title 的活連結 → 不報', () => {
    const v = run({ 'docs/decisions/index.md': '[x](./index.md "主索引")' })
    expect(v, `活連結被誤殺：${JSON.stringify(v)}`).toHaveLength(0)
  })
})

// 2026-08-27 Codex R15：R14 補進 optional title，但只認**沒有跳脫字元**的 title。
// `"[^"]*"` 在 `\"` 的那個 `"` 就收尾，後面接的不是 `)`，整條 LINK_RE 失配 —— 死連結
// 被跳脫字元藏起來。三種 delimiter（`"…"` / `'…'` / `(…)`）裡面都可能有反斜線跳脫。
//
// 這些 fixture 一律用 String.raw：反斜線要真的進到被測字串裡，寫成一般字串的話
// `\"` 在 JS 那層就被吃掉，測到的是「沒有跳脫的 title」——測試會綠，但沒測到東西。
describe('check-doc-link-targets · title 裡的跳脫字元', () => {
  it('雙引號 title 內含跳脫雙引號的死連結 → 抓得到', () => {
    const body = String.raw`[x](./NO-SUCH.md "title \"quoted\"")`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v, `title 裡的跳脫把整條連結藏起來了：${JSON.stringify(v)}`).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/NO-SUCH.md')
    expect(v[0].kind).toBe('UNTRACKED_TARGET')
  })

  it('單引號 title 內含跳脫單引號的死連結 → 抓得到', () => {
    const body = String.raw`[x](./NO-SUCH.md 'it\'s a note')`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/NO-SUCH.md')
  })

  it('括號 title 內含跳脫右括號的死連結 → 抓得到', () => {
    const body = String.raw`[x](./NO-SUCH.md (title \) paren))`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/NO-SUCH.md')
  })

  // 誤報側：帶跳脫 title 的**活**連結不能被誤殺。
  it('帶跳脫 title 的活連結 → 不報', () => {
    const body =
      String.raw`[a](./a.md "說 \"引號\" 明") ` +
      String.raw`[b](./a.md 'it\'s fine') ` +
      String.raw`[c](./a.md (備 \) 註))`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v, `活連結被誤殺：${JSON.stringify(v)}`).toHaveLength(0)
  })

  // 同一行兩條連結：title 的 regex 不可以貪心跨過第一個 `)` 把兩條吃成一條，
  // 那會讓後面那條死連結消失。
  it('同一行「活連結 + 死連結」都帶 title → 只報死的那條', () => {
    const body = String.raw`[a](./a.md "一") 與 [b](./NO-SUCH.md "二 \"引\"")`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v).toHaveLength(1)
    expect(v[0].resolved).toBe('docs/decisions/NO-SUCH.md')
  })
})

// 同一個 class 更寬的一側：本機絕對路徑 + title。
// ABS_LOCAL_RE 原本結尾是 `[^)\s]+\)`，遇到 title 前面那個空白就失配；
// 而 LINK_RE 雖然匹配得到，卻因為「絕對路徑上面已報」把它 continue 掉 ——
// 兩邊都不報，連跳脫字元都不需要就整條隱形。
describe('check-doc-link-targets · 本機絕對路徑帶 title', () => {
  it('絕對路徑 + 一般 title → 仍報 ABSOLUTE_LOCAL_PATH', () => {
    const v = run({
      'docs/decisions/index.md': '[spec](/Users/someone/repo/docs/specs/sa.md "SA")',
    })
    expect(v, `絕對路徑被 title 藏起來了：${JSON.stringify(v)}`).toHaveLength(1)
    expect(v[0].kind).toBe('ABSOLUTE_LOCAL_PATH')
    expect(v[0].target).toBe('/Users/someone/repo/docs/specs/sa.md')
  })

  it('絕對路徑 + 帶跳脫的 title → 仍報 ABSOLUTE_LOCAL_PATH', () => {
    const body = String.raw`[spec](/Users/someone/repo/docs/specs/sa.md "SA \"v2\"")`
    const v = run({ 'docs/decisions/index.md': body })
    expect(v).toHaveLength(1)
    expect(v[0].kind).toBe('ABSOLUTE_LOCAL_PATH')
    expect(v[0].target).toBe('/Users/someone/repo/docs/specs/sa.md')
  })

  it('沒有 title 的絕對路徑仍然只報一次，不因新 regex 而重複', () => {
    const v = run({ 'docs/decisions/index.md': '[spec](/Users/someone/repo/docs/specs/sa.md)' })
    expect(v).toHaveLength(1)
    expect(v[0].kind).toBe('ABSOLUTE_LOCAL_PATH')
  })
})

// #1121：整個 inline code span 是文件指標時，clone 端也必須讀得到。
describe('check-doc-link-targets · code span 文件路徑', () => {
  const F = 'docs/decisions/index.md'
  const scan = (body) => run({ [F]: body })

  it.each([
    [
      'docs/decisions/2026-08-21-mdd-cash-flow-honesty.md',
      'docs/decisions/2026-08-21-mdd-cash-flow-honesty.md',
    ],
    ['docs/gone.md:12', 'docs/gone.md'],
    ['docs/gone.md:12-18#section', 'docs/gone.md'],
    ['docs/gone.md#section', 'docs/gone.md'],
    ['docs/gone.md:20-25,37-47,101-108', 'docs/gone.md'],
    ['./gone.md', 'docs/decisions/gone.md'],
    ['../gone.md:3', 'docs/gone.md'],
  ])('不存在的 %s 必紅，後綴不當作檔名', (target, resolved) => {
    expect(scan(`x\n\`${target}\``)).toEqual([
      { file: F, line: 2, target, resolved, kind: 'UNTRACKED_CODE_PATH' },
    ])
  })

  it.each([
    'docs/decisions/a.md',
    'docs/decisions/a.md:12',
    'docs/decisions/a.md:12-18#section',
    'docs/decisions/a.md:20-25,37-47,101-108',
    './a.md#section',
    '../decisions/a.md:3',
    '../../CLAUDE.md',
  ])('tracked %s 放行（不宣稱驗過行號或 anchor）', (target) => {
    expect(scan(`\`${target}\``)).toEqual([])
  })

  it.each([
    'docs/*.md',
    'docs/a?.md',
    'docs/<topic>.md',
    'docs/{topic}.md',
    'docs/YYYY-MM-DD-note.md',
    'docs/2026-MM-DD-note.md',
    'docs/2026-05-XX-note.md',
    'docs/…/note.md',
    'docs/.../note.md',
  ])('明列樣板 %s 不紅', (target) => {
    expect(scan(`\`${target}\``)).toEqual([])
  })

  it.each([
    'docs/XXE.md',
    'docs/myYYYYnote.md',
    'docs/myMM-DDnote.md',
    'docs/<>.md',
    'docs/{}.md',
    'docs/gone.md#YYYY-XX-*',
  ])('真路徑／anchor 不能因樣板子字串放寬：%s', (target) => {
    expect(scan(`\`${target}\``)).toHaveLength(1)
  })

  it.each(['.tmp/gone.md', 'src/gone.md', 'gone.md', 'docs/gone.js'])(
    '%s 不屬文件指標 grammar',
    (target) => {
      expect(scan(`\`${target}\``)).toEqual([])
      expect(scan(`\`${target}\` 與 \`docs/gone.md\``)).toHaveLength(1)
    }
  )

  it.each(['見 docs/gone.md', 'cat docs/gone.md', 'docs/gone.md 是舊檔', 'docs/a.md docs/b.md'])(
    '句子 %s 不當成指標',
    (content) => {
      expect(scan(`\`${content}\``)).toEqual([])
      expect(scan(`\`${content}\` \`docs/gone.md\``)).toHaveLength(1)
    }
  )

  it.each(['```md\n`docs/example.md`\n````', '~~~\n`docs/example.md`\n~~~'])(
    'fenced code 是範例：%s',
    (fence) => {
      expect(scan(fence)).toEqual([])
      expect(scan(`${fence}\n\n\`docs/gone.md\``)[0]).toMatchObject({
        target: 'docs/gone.md',
        line: 5,
      })
    }
  )

  it('HTML comment 不檢查，後面的真指標仍紅', () => {
    expect(scan('<!-- `docs/example.md` -->')).toEqual([])
    expect(scan('<!-- `docs/example.md` -->\n`docs/gone.md`')[0].line).toBe(2)
  })

  it('具名 self-media 外部目標放行，typo／未宣告／相似前綴仍紅', () => {
    for (const path of [
      'docs/self-media/podcast/INDEX.md',
      'docs/self-media/podcast/editorial-method.md',
      'docs/self-media/podcast/ep35/scorecard-guc-chain-replacement-decision-2026-07-07.md',
    ]) {
      expect(scan(`\`${path}:22-24#section\``)).toEqual([])
    }
    for (const path of [
      'docs/self-media/podcats/INDEX.md',
      'docs/self-media/podcast/GHOST.md',
      'docs/self-media-fake/podcast/INDEX.md',
    ]) {
      expect(scan(`\`${path}\``)[0]).toMatchObject({ kind: 'UNTRACKED_CODE_PATH', resolved: path })
    }
  })

  it('docs/archive/ 作為來源不檢查，作為目標仍驗 tracked', () => {
    expect(run({ 'docs/archive/old/history.md': '`docs/gone.md`' })).toEqual([])
    expect(scan('`docs/archive/old/history.md`')).toEqual([])
    expect(scan('`docs/archive/gone.md`')).toHaveLength(1)
  })

  it('repo root 與來源目錄的解析不同，越出 repo 不能折回假裝存在', () => {
    expect(scan('`docs/decisions/a.md` `./a.md`')).toEqual([])
    expect(scan('`../../../docs/decisions/a.md`')[0].resolved).toBe('../docs/decisions/a.md')
  })

  it('多 backtick 要等長配對，內層文字不是獨立 span', () => {
    expect(scan('``docs/gone.md``')[0].target).toBe('docs/gone.md')
    expect(scan('``範例 `docs/gone.md` ``')).toEqual([])
    expect(scan('```docs/gone.md``')).toEqual([])
    expect(scan('``docs/gone.md``\n`docs/other.md`').map((v) => v.target)).toEqual([
      'docs/gone.md',
      'docs/other.md',
    ])
  })

  it('CommonMark 兩端空白正規化；同一段落內的跨行 span 照規格認，行號是 opening 那一行', () => {
    expect(scan('` docs/decisions/a.md `')).toEqual([])
    expect(scan('x\n` docs/gone.md `')[0]).toMatchObject({ line: 2, target: 'docs/gone.md' })
    expect(scan('x\n`\ndocs/gone.md\n`')[0]).toMatchObject({ line: 2, target: 'docs/gone.md' })
  })

  it('escaped opening backtick 不是 span，span 內 backslash 不逃逸 closing delimiter', () => {
    expect(scan('\\`docs/gone.md`')).toEqual([])
    expect(scan('`example\\`\n`docs/gone.md`')[0].target).toBe('docs/gone.md')
  })

  it('同一行的多 backtick code 裡的 Markdown link 不當成真連結；跨行的照 main 當真連結檢查', () => {
    expect(scan('``[x](./gone.md)``')).toEqual([])
    // 跨行不配對：裡面的連結照樣被檢查（main 本來就這樣；寧可多查不要整片遮掉）
    expect(scan('`\n[x](./gone.md)\n`')).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_TARGET', target: './gone.md', line: 2 }),
    ])
    expect(scan('``[x](./example.md)``\n[x](./gone.md)')[0]).toMatchObject({
      line: 2,
      kind: 'UNTRACKED_TARGET',
    })
  })

  // Claude 複審：兩個落單的反引號分在不同段落時不能配成一對，否則中間的死連結會被整片遮掉
  // （main 的單行遮罩抓得到這條；跨行配對若不設段落邊界就漏掉）
  it('code span 不跨段落：兩段各一個落單反引號，中間段落的死連結照樣紅', () => {
    const doc =
      'Use the ` key to toggle.\n\nSee [gone](./gone.md) for details.\n\nAnother stray ` here.\n'
    expect(scan(doc)).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_TARGET', target: './gone.md', line: 3 }),
    ])
  })

  // Codex #1121 R3：只補空行擋不住這三種——CRLF 空行、相鄰清單項、引用裡的空 `>` 行。
  // 改成只在同一行配對後，三種都跟 main 一樣抓得到中間的死連結。
  it.each([
    [
      'CRLF 空行',
      'Use the ` key to toggle.\r\n\r\nSee [gone](./gone.md) for details.\r\n\r\nAnother stray ` here.\r\n',
      3,
    ],
    ['相鄰清單項', '- Use the ` key.\n- See [gone](./gone.md).\n- Another stray ` here.\n', 2],
    [
      '引用裡的空 > 行',
      '> Use the ` key.\n>\n> See [gone](./gone.md).\n>\n> Another stray ` here.\n',
      3,
    ],
  ])('落單反引號不跨 block 配對：%s', (_name, doc, line) => {
    expect(scan(doc)).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_TARGET', target: './gone.md', line }),
    ])
  })

  // Codex #1121 R7：先開始的 HTML tag／autolink 吃掉裡面的反引號（CommonMark §6.1），不能拿來當 code
  // span 的 opener；否則會把後面真正 span 的 opener 當 closing 吃掉，真正的路徑漏檢。
  it.each([
    ['HTML 屬性裡一個反引號', '<span title="`"> `docs/NO-SUCH.md`'],
    ['autolink 裡一個反引號', '<https://example.com/`> `docs/NO-SUCH.md`'],
    ['HTML 屬性裡兩個反引號＋雙反引號 span', '<span title="``"> ``docs/NO-SUCH.md``'],
  ])('code span 路徑：%s 之後的真正 span 照樣檢查', (_name, doc) => {
    expect(scan(doc)).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_CODE_PATH', target: 'docs/NO-SUCH.md', line: 1 }),
    ])
  })
  it.each([
    ['code 先開始、裡面像 HTML', '`` <span title="`"> `` `docs/NO-SUCH.md`'],
    ['code 先開始、裡面像 autolink', '`` <https://x.example/`> `` `docs/NO-SUCH.md`'],
  ])('code span 先開始時裡面的 < 是字面：%s，後面的路徑照樣檢查', (_name, doc) => {
    expect(scan(doc)).toEqual([
      expect.objectContaining({ kind: 'UNTRACKED_CODE_PATH', target: 'docs/NO-SUCH.md', line: 1 }),
    ])
  })

  // Codex #1121 R13：行號要指向真正的 code span，不能被前面 HTML／註解／跨行非路徑 span 裡的同一段文字騙走
  it.each([
    ['HTML 屬性裡有同樣文字', 'prefix <span title="`docs/NO-SUCH.md`">\nthen `docs/NO-SUCH.md`', 2],
    ['HTML 註解裡有同樣文字', 'prefix <!-- `docs/NO-SUCH.md` -->\nthen `docs/NO-SUCH.md`', 2],
    [
      'processing instruction 裡有同樣文字',
      'prefix <?php `docs/NO-SUCH.md` ?>\nthen `docs/NO-SUCH.md`',
      2,
    ],
    ['CDATA 裡有同樣文字', 'prefix <![CDATA[`docs/NO-SUCH.md`]]>\nthen `docs/NO-SUCH.md`', 2],
    ['declaration 裡有同樣文字', 'prefix <!DOCTYPE `docs/NO-SUCH.md`>\nthen `docs/NO-SUCH.md`', 2],
    [
      '前面有跨行的非路徑 span 含同樣文字',
      'prefix ``alpha\n`docs/NO-SUCH.md`\nbeta``\nthen `docs/NO-SUCH.md`',
      4,
    ],
  ])('code span 路徑的行號：%s', (_name, doc, line) => {
    expect(scan(doc).filter((v) => v.kind === 'UNTRACKED_CODE_PATH')).toEqual([
      expect.objectContaining({ target: 'docs/NO-SUCH.md', line }),
    ])
  })

  // Codex #1121 R11：HTML 註解的邊界（短註解 `<!-->`、`<!--->`、被跳脫的 `\<`、先開始的 code 裡的 `<!--`）
  // 曾被前置遮罩整段抹掉；改用 markdown-it 解析後照規格判斷。
  it.each([
    ['短註解 <!-->', 'prefix <!--> `docs/NO-SUCH.md` -->', 1],
    ['短註解 <!--->', 'prefix <!---> `docs/NO-SUCH.md` -->', 1],
    ['被跳脫的 \\<!--', 'prefix \\<!-- `docs/NO-SUCH.md` -->', 1],
    ['先開始的 code 裡的 <!--', 'prefix ``<!--`` then `docs/NO-SUCH.md` -->', 1],
    ['短註解＋雙反引號', 'prefix <!--> ``docs/NO-SUCH.md`` -->', 1],
    ['短註解後換行', 'prefix <!-->\n`docs/NO-SUCH.md`\n-->', 2],
  ])('HTML 註解邊界照規格：%s', (_name, doc, line) => {
    expect(scan(doc).filter((v) => v.kind === 'UNTRACKED_CODE_PATH')).toEqual([
      expect.objectContaining({ target: 'docs/NO-SUCH.md', line }),
    ])
  })
  it('完整的 HTML 註解裡不是 code span', () => {
    expect(
      scan('prefix <!-- `docs/NO-SUCH.md` -->').filter((v) => v.kind === 'UNTRACKED_CODE_PATH')
    ).toEqual([])
  })

  // Codex #1121 R9：只有**完整**符合 CommonMark §6.5／§6.6 的 construct 才能吃掉裡面的反引號；
  // 辨識不成功的 `<` 不消費任何東西（例：closing tag 不能帶屬性，Example 624）。
  it.each([
    [
      '帶屬性的 closing tag 不是 HTML',
      'prefix </span title="`docs/NO-SUCH.md`">',
      ['docs/NO-SUCH.md'],
    ],
    [
      '帶屬性的 closing tag＋雙反引號',
      "prefix </span title='``docs/NO-SUCH.md``'>",
      ['docs/NO-SUCH.md'],
    ],
    [
      '帶屬性的 closing tag 之後還有一個',
      'prefix </span title="`docs/NO-SUCH.md`"> then `docs/ALSO-MISSING.md`',
      ['docs/NO-SUCH.md', 'docs/ALSO-MISSING.md'],
    ],
    ['tag name 不能以數字開頭', 'prefix <33 `docs/NO-SUCH.md`>', ['docs/NO-SUCH.md']],
    ['屬性名不合法', 'prefix <a h*#ref="`docs/NO-SUCH.md`">', ['docs/NO-SUCH.md']],
    ['合法 closing tag 之後', 'prefix </span> `docs/NO-SUCH.md`', ['docs/NO-SUCH.md']],
    ['合法 open tag 屬性裡的反引號不是 code', 'prefix <span title="`docs/NO-SUCH.md`">', []],
    ['processing instruction 裡', 'prefix <?php `docs/NO-SUCH.md` ?>', []],
    ['declaration 裡', 'prefix <!DOCTYPE `docs/NO-SUCH.md`>', []],
    ['CDATA 裡', 'prefix <![CDATA[ `docs/NO-SUCH.md` ]]>', []],
    [
      'email autolink 吃掉裡面的反引號',
      'prefix <a`b@example.com> `docs/NO-SUCH.md`',
      ['docs/NO-SUCH.md'],
    ],
  ])('只有完整辨識的 construct 才能消費：%s', (_name, doc, expected) => {
    expect(
      scan(doc)
        .filter((v) => v.kind === 'UNTRACKED_CODE_PATH')
        .map((v) => v.target)
    ).toEqual(expected)
  })

  // Codex #1121 R5：HTML 屬性或 autolink 裡的反引號——新的等長配對曾把後面的真連結遮掉（main 抓得到）。
  // 連結遮罩改回與 main 逐字相同後，兩條都照 main 報出來。
  it.each([
    ['HTML 屬性裡的反引號', 'prefix <span title="`"> a ``` [gone](./gone.md) ` suffix'],
    ['autolink 裡的反引號', '<https://example.com/`> a ``` [gone](./gone.md) ` suffix'],
  ])('連結遮罩與 main 同範圍：%s 後面的真連結照樣檢查', (_name, doc) => {
    expect(scan(doc)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'UNTRACKED_TARGET', target: './gone.md', line: 1 }),
      ])
    )
  })
})
