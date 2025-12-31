// gitlink（mode 160000）gate 的雙側 witness ＋ 接線 witness。
//
// 為什麼兩側都要測（本 repo 記過的教訓：誤報跟漏報一樣會殺死 gate）：
//   - 只測「有 gitlink 會紅」→ 恆擋型假 gate 也會過（`exit 1` 寫死照樣綠）
//   - 只測「乾淨會綠」→ 拿掉偵測行也會過
// 特別是**未 track 的巢狀 repo 必須綠**：那正是今天 main 的形狀
// （`docs/self-media/` 是 jcv-self-media 的工作樹，untracked 且已 .gitignore）。
// 把它判成違規＝每個 PR 都紅＝gate 三天內被拔掉。
//
// 接線 witness 另外一組：scanner 本體正確不代表它會被跑到。
// 本 gate 有兩條接線，各守不同保證，缺一不可：
//   1. `verify:local:static` chain —— 守本機開發即時回饋，且被 sealed registry 盯著防靜默拔線
//   2. `ci.yml` 的 `verify-local` job 內**無條件** step —— 守全 repo PR 覆蓋
//      （`dashboard` filter 不是全 repo 覆蓋，chain-only 會漏掉非-dashboard 路徑的 gitlink）
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  REQUIRED_GATE_SCRIPT_DEFINITIONS,
  REQUIRED_STATIC_GATE_INVOCATIONS,
} from '../../scripts/check-fidelity-skips.mjs'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/check-no-gitlink-entries.mjs')

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

/** 建一個乾淨的暫存 repo，回傳路徑 */
const makeRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gitlink-gate-'))
  git(dir, 'init', '-q', '.')
  writeFileSync(path.join(dir, 'README.md'), '# t\n')
  git(dir, 'add', 'README.md')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

/** 在 repo 裡建一顆巢狀 git repo（不 stage） */
const makeNested = (dir, rel) => {
  const nested = path.join(dir, rel)
  mkdirSync(nested, { recursive: true })
  git(nested, 'init', '-q', '.')
  writeFileSync(path.join(nested, 'f.md'), 'x\n')
  git(nested, 'add', 'f.md')
  git(nested, 'commit', '-q', '-m', 'inner')
  return nested
}

/** 跑 gate，回 { code, stdout, stderr } —— 不 throw，因為紅燈是預期結果之一 */
const runGate = (cwd, ...extra) => {
  try {
    const stdout = execFileSync('node', [SCRIPT, '--cwd', cwd, ...extra], { encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : -1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    }
  }
}

describe('check-no-gitlink-entries — 偵測側', () => {
  it('staged gitlink 必紅，並列出路徑', () => {
    const dir = makeRepo()
    try {
      makeNested(dir, 'docs/self-media')
      git(dir, 'add', 'docs/self-media')

      const result = runGate(dir)

      // mutation tooth：拿掉 scanner 裡的 `startsWith('160000 ')` 判斷，這條必紅。
      expect(result.code, `staged gitlink 沒被擋。stdout=${result.stdout}`).toBe(1)
      expect(result.stderr).toContain('docs/self-media')
      expect(result.stderr).toContain('160000')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('已 commit 的 gitlink，用 --ref 驗 tree 也必紅', () => {
    const dir = makeRepo()
    try {
      makeNested(dir, 'vendor/thing')
      git(dir, 'add', 'vendor/thing')
      git(dir, 'commit', '-q', '-m', 'add gitlink')

      const result = runGate(dir, '--ref', 'HEAD')

      expect(result.code, 'tree 模式沒擋住已 commit 的 gitlink').toBe(1)
      expect(result.stderr).toContain('vendor/thing')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('`git add -f` 穿得過 .gitignore，但穿不過這支 gate', () => {
    // 這是本 gate 存在的理由：.gitignore 只防誤 stage，不是邊界。
    const dir = makeRepo()
    try {
      writeFileSync(path.join(dir, '.gitignore'), '/docs/self-media/\n')
      git(dir, 'add', '.gitignore')
      git(dir, 'commit', '-q', '-m', 'ignore')
      makeNested(dir, 'docs/self-media')

      git(dir, 'add', '-f', 'docs/self-media')

      const result = runGate(dir)
      expect(result.code, '-f 繞過了 gate').toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('check-no-gitlink-entries — 防誤報側（恆擋型假 gate 會在這裡紅）', () => {
  it('乾淨 repo 必綠', () => {
    const dir = makeRepo()
    try {
      const result = runGate(dir)
      expect(result.code, `乾淨 repo 被判違規：${result.stderr}`).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('巢狀 repo 存在但**未 track** 必綠 —— 這是今天 main 的形狀', () => {
    // docs/self-media/ 就是這個狀態。走檔案系統的實作會在這裡誤報。
    const dir = makeRepo()
    try {
      makeNested(dir, 'docs/self-media')
      const result = runGate(dir)
      expect(result.code, `未 track 的巢狀 repo 被誤判成違規：${result.stderr}`).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('一般檔案內容含 "160000" 不得誤判', () => {
    const dir = makeRepo()
    try {
      writeFileSync(path.join(dir, 'note.md'), '成交量 160000 股\n')
      git(dir, 'add', 'note.md')
      const result = runGate(dir)
      expect(result.code, '把檔案內容當成 mode 判了').toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('check-no-gitlink-entries — 接線 witness', () => {
  it('收進 sealed registry 兩張表', () => {
    // 只收一張表的話，把另一處拔掉仍會全綠——本 repo 已因此漏過 check:research-reviews。
    expect(REQUIRED_GATE_SCRIPT_DEFINITIONS['check:no-gitlink-entries']).toBe(
      'node scripts/check-no-gitlink-entries.mjs',
    )
    expect(REQUIRED_STATIC_GATE_INVOCATIONS).toContain('npm run check:no-gitlink-entries')
  })

  it('接在 verify:local:static chain 上恰一次', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))
    const chain = String(pkg.scripts['verify:local:static'])
    const hits = chain.split('&&').filter((c) => c.trim() === 'npm run check:no-gitlink-entries')
    expect(hits.length, 'chain 上不是恰好一次').toBe(1)
  })

  it('CI 有一個**無條件**的 step 跑同一支 gate', () => {
    // 為什麼不能只靠 chain：`dashboard` filter 不是全 repo 覆蓋，
    // 非-dashboard 路徑的 PR 不會跑 static chain，gitlink 就溜過去。
    // 為什麼必須呼叫同一個 npm script 而不是 inline shell：兩處邏輯會漂。
    const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8')
    const lines = ci.split('\n')
    const idx = lines.findIndex((l) => l.includes('npm run check:no-gitlink-entries'))
    expect(idx, 'ci.yml 找不到 check:no-gitlink-entries').toBeGreaterThan(-1)

    // 往回找到這個 step 的起點，確認沒有 if / continue-on-error
    let start = idx
    while (start > 0 && !/^\s*- name:/.test(lines[start])) start -= 1
    const block = lines.slice(start, idx + 1).join('\n')
    expect(block, 'CI step 帶了 if:，權威性又依賴 path filter 了').not.toMatch(/^\s*if:/m)
    expect(block, 'CI step 帶了 continue-on-error').not.toMatch(/continue-on-error/)

    const occurrences = lines.filter((l) => l.includes('npm run check:no-gitlink-entries')).length
    expect(occurrences, 'ci.yml 裡不是恰好一次').toBe(1)

    // 位置 witness：必須在 Checkout 與 Setup Node.js 之後，否則 runner 上沒有 repo／沒有 node。
    const checkoutIdx = lines.findIndex((l) => /^\s*- name: Checkout\s*$/.test(l))
    const setupNodeIdx = lines.findIndex((l) => /^\s*- name: Setup Node\.js\s*$/.test(l))
    expect(checkoutIdx, 'ci.yml 找不到 Checkout step').toBeGreaterThan(-1)
    expect(setupNodeIdx, 'ci.yml 找不到 Setup Node.js step').toBeGreaterThan(-1)
    expect(idx, 'gate step 排在 Checkout 之前，runner 上還沒有 repo').toBeGreaterThan(checkoutIdx)
    expect(idx, 'gate step 排在 Setup Node.js 之前，runner 上還沒有 node').toBeGreaterThan(setupNodeIdx)
  })

  it('CI step 的 run 字串與 chain 入口逐字相同 —— 鎖死雙掛同源', () => {
    // 兩處若各寫各的（例如一邊 npm script、一邊 inline shell），邏輯會漂：
    // 改了一處以為兩處都改了，另一處靜默沿用舊行為。
    const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8')
    const runLine = ci
      .split('\n')
      .find((l) => l.includes('npm run check:no-gitlink-entries'))
    expect(runLine).toBeDefined()
    expect(runLine.trim(), 'CI step 不是直接呼叫同一個 npm script').toBe(
      'run: npm run check:no-gitlink-entries',
    )

    const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))
    const chainEntry = String(pkg.scripts['verify:local:static'])
      .split('&&')
      .map((c) => c.trim())
      .find((c) => c.includes('check:no-gitlink-entries'))
    expect(chainEntry, 'chain 入口與 CI run 字串不同源').toBe('npm run check:no-gitlink-entries')
  })

  it('gate 讀 Git index，不是 walk filesystem', () => {
    // walk filesystem 的實作會把「未 track 的巢狀 repo」判成違規＝恆擋型假 gate。
    // 上面的負 fixture 已經會抓到行為層；這條鎖實作層，讓意圖留在版控裡。
    const src = readFileSync(path.join(REPO, 'scripts/check-no-gitlink-entries.mjs'), 'utf8')
    expect(src, '沒有讀 git index／tree').toMatch(/ls-files|ls-tree/)
    expect(src, '疑似改成 walk filesystem（readdir）').not.toMatch(/readdirSync|opendirSync/)
  })
})
