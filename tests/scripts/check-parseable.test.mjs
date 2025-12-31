// Gate：所有進版控的 Node 模組（.mjs / .cjs）、.js 與 .py 必須 parse 得過。
//
// 為什麼需要這道 gate（2026-07-30 實證）：
// 團 2 PR D 的 docs/archive/.../pipeline/tiandi_bands.mjs:2 寫成
//   import { a, b } from (process.env.X ?? './fallback.mjs')
// ESM 的 static import 來源只能是**字串字面值**，運算式是 SyntaxError。
// 那支檔案從進 repo 到被 review 抓到之前，整支 parse 不了、一次都沒跑過。
//
// 為什麼沒被擋下：`lint` 是 `eslint src/ api/`，而全 repo 268 支 .mjs/.cjs 裡
// 只有 1 支落在那兩個目錄下。其餘 267 支（scripts/ 佔大宗、docs/ 次之）
// 沒有任何一道檢查會讀它們的語法——20 支 check-*.mjs 全是語意檢查，
// 全都預設「檔案至少 parse 得過」。
//
// fixture 為什麼在 tmpdir 生成而不是進版控：
// 壞 fixture 若進版控，會被 gate 自己掃到而恆紅，於是得開排除清單——
// 而排除清單就是繞過 gate 的現成後門。生成式 fixture 沒有這個問題。

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  CLASSIC_SCRIPT_MANIFEST,
  findUnparseable,
  findUnparseableClassicScripts,
  findUnparseablePython,
} from '../../scripts/check-parseable.mjs'

/** @type {string} */
let dir

// 事故現場的原文形狀，不是另外編的等價寫法。
const BROKEN_ESM = `import { classifyValuationMetric } from (process.env.X ?? '../lib/engine.mjs')\n`

const VALID_ESM = `import { readFileSync } from 'node:fs'\nexport const read = (f) => readFileSync(f, 'utf8')\n`
const VALID_CJS = `const fs = require('node:fs')\nmodule.exports = { fs }\n`
// ESM-only 語法要能過，證明 .mjs 不是被當 CJS 檢查（那樣 top-level await 會誤報）
const VALID_TLA = `const mod = await import('node:fs')\nexport default mod\n`

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'parse-gate-'))
  writeFileSync(path.join(dir, 'broken.mjs'), BROKEN_ESM)
  writeFileSync(path.join(dir, 'valid.mjs'), VALID_ESM)
  writeFileSync(path.join(dir, 'valid.cjs'), VALID_CJS)
  writeFileSync(path.join(dir, 'tla.mjs'), VALID_TLA)
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('check-parseable', () => {
  it('抓得到 static import 來源寫成運算式（PR D 的真實事故形狀）', async () => {
    const failures = await findUnparseable([path.join(dir, 'broken.mjs')])

    expect(
      failures.map((f) => path.basename(f.file)),
      '這正是 2026-07-30 混進 PR D 的那行；gate 抓不到它就沒有存在意義',
    ).toEqual(['broken.mjs'])
    // 斷言訊息內容而不只是「有回東西」——沒有訊息的話開發者拿到 gate 紅燈也不知道要修哪
    expect(failures[0].message).toMatch(/SyntaxError/)
  })

  it('反向：合法檔案不得被誤報（含 .cjs 與 top-level await）', async () => {
    // 少了這條，上面那條可以靠「恆報錯」通過——那是另一種假綠。
    // top-level await 特別要驗：若實作把 .mjs 當 CJS 解，這支會被誤判成語法錯，
    // gate 就會在合法 code 上叫狼，然後被關掉。
    const failures = await findUnparseable([
      path.join(dir, 'valid.mjs'),
      path.join(dir, 'valid.cjs'),
      path.join(dir, 'tla.mjs'),
    ])

    expect(failures, `合法檔被誤報：${JSON.stringify(failures)}`).toEqual([])
  })

  it('壞檔混在好檔中間時，只回報壞的那個', async () => {
    // 實際使用情境是一次掃 268 個檔，不是一次一個。
    const failures = await findUnparseable([
      path.join(dir, 'valid.mjs'),
      path.join(dir, 'broken.mjs'),
      path.join(dir, 'valid.cjs'),
    ])

    expect(failures.map((f) => path.basename(f.file))).toEqual(['broken.mjs'])
  })

  it('讀不到的檔案要回報而不是靜默跳過', async () => {
    // 靜默跳過＝掃 0 個檔也會綠＝vacuous pass。
    const failures = await findUnparseable([path.join(dir, 'does-not-exist.mjs')])

    expect(failures).toHaveLength(1)
    expect(failures[0].message).toMatch(/ENOENT|Cannot find|no such file/i)
  })
})

// ── #935：擴到 tracked .js 與 .py ───────────────────────────────────────────
//
// 「gate 會不會擋」是動態 claim（鐵律 16）：下面的 CLI 案例都在一個臨時 git repo 裡
// 從程序外跑 `node scripts/check-parseable.mjs`，看 exit code 與 stderr，
// 不斷言 source 字串。壞檔用 `git add -N` 進 ls-files（跟真實 PR 一樣是 tracked 但未 commit）。

const SCRIPT = path.resolve('scripts/check-parseable.mjs')

// .js 事故形狀：與 .mjs 那條同一行，只是副檔名換成 .js（type=module 下是 ESM goal）。
const BROKEN_JS = `import x from (process.env.A ?? 'b')\n`
const BROKEN_PY = `def f(:\n    pass\n`
// top-level await 只有 ESM goal 收；.js 若被當 CJS 檢查會誤報。
const VALID_TLA_JS = `const fs = await import('node:fs')\nexport default fs\n`
// classic script 才合法的語法：`with` 與舊式八進位在 strict／module goal 是 SyntaxError。
// 若 classic script 被拿 ESM goal 檢查，這支會誤紅。
const VALID_CLASSIC = `var o = { a: 1 }\nwith (o) { a = 010 }\nwindow.X = o\n`
// classic script 裡寫 import 是 SyntaxError；ESM goal 會誤放行。
const BROKEN_CLASSIC = `import { a } from './a.js'\nwindow.A = a\n`
// 3.12 語法（PEP 695）。語法以跑 gate 的 python3 為準，所以斷言跟著版本走。
const PY312 = `type Point = tuple[float, float]\n\ndef first[T](xs: list[T]) -> T:\n    return xs[0]\n`
const VALID_PY = `import openpyxl  # 不 import，所以裝不起也不影響\n\nprint('ok')\n`

function pythonVersion() {
  return execFileSync(
    'python3',
    ['-c', 'import sys; print(sys.version_info[0], sys.version_info[1])'],
    {
      encoding: 'utf8',
    }
  )
    .trim()
    .split(' ')
    .map(Number)
}

/**
 * 臨時 git repo：package.json type=module、classic 宣告清單，以及每類至少一支合法檔。
 * @param {{ omit?: Array<'node' | 'js' | 'py'>, classic?: string[] }} [options]
 */
function makeRepo({ omit = [], classic = ['web/classic.js'] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'parse-gate-repo-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const write = (rel, body) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    writeFileSync(path.join(dir, rel), body)
  }
  write('package.json', '{ "type": "module" }\n')
  write(
    CLASSIC_SCRIPT_MANIFEST,
    JSON.stringify({
      classicScripts: classic.map((p) => ({ path: p, loadedBy: 'web/index.html <script src>' })),
    })
  )
  if (!omit.includes('node')) {
    write('lib/ok.mjs', VALID_ESM)
    write('lib/ok.cjs', VALID_CJS)
  }
  if (!omit.includes('js')) {
    write('lib/tla.js', VALID_TLA_JS)
    write('web/classic.js', VALID_CLASSIC)
  }
  if (!omit.includes('py')) {
    write('tools/ok.py', VALID_PY)
    write('tools/py312.py', PY312)
  }
  execFileSync('git', ['add', '-A'], { cwd: dir })
  return { dir, write }
}

/** 從程序外跑 CLI。 */
function runCli(cwd, env = process.env) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd,
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      code: error.status,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    }
  }
}

describe('check-parseable CLI：.js 與 .py', () => {
  it('(a) 壞掉的 tracked .js 與 .py（git add -N）→ 非零離開並逐檔點名', () => {
    const { dir, write } = makeRepo()
    try {
      write('lib/broken.js', BROKEN_JS)
      write('tools/broken.py', BROKEN_PY)
      execFileSync('git', ['add', '-N', 'lib/broken.js', 'tools/broken.py'], { cwd: dir })

      const { code, stderr } = runCli(dir)

      expect(code, stderr).not.toBe(0)
      expect(stderr).toMatch(/✗ lib\/broken\.js[\s\S]*SyntaxError/)
      expect(stderr).toMatch(/✗ tools\/broken\.py[\s\S]*SyntaxError/)
      // 合法檔不得被連坐點名
      expect(stderr).not.toMatch(/✗ (lib\/tla\.js|web\/classic\.js|tools\/ok\.py)/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('(b) 合法檔不得誤報：TLA 的 ESM .js、宣告為 classic script 的 .js、新語法 .py', () => {
    const { dir } = makeRepo()
    try {
      const { code, stdout, stderr } = runCli(dir)
      const [major, minor] = pythonVersion()

      if (major > 3 || (major === 3 && minor >= 12)) {
        expect(code, stderr).toBe(0)
        expect(stdout).toMatch(
          /2 個 \.mjs\/\.cjs、2 個 \.js（其中 1 個 classic script）、2 個 \.py（Python 3\.\d+/
        )
      } else {
        // 舊 python 上 PEP 695 本來就不合法：gate 必須照跑它的那版判，且只點名那一支。
        expect(code).not.toBe(0)
        expect(stderr).toMatch(/✗ tools\/py312\.py/)
        expect(stderr).not.toMatch(/✗ (lib\/tla\.js|web\/classic\.js|tools\/ok\.py)/)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('(b′) classic script 裡寫 import 要擋（ESM goal 會誤放行）', () => {
    const { dir, write } = makeRepo()
    try {
      write('web/classic.js', BROKEN_CLASSIC)
      const { code, stderr } = runCli(dir)
      expect(code).not.toBe(0)
      expect(stderr).toMatch(/✗ web\/classic\.js[\s\S]*SyntaxError/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it.each([
    ['node', /找不到任何 \.mjs\/\.cjs/],
    ['js', /找不到任何 \.js /],
    ['py', /找不到任何 \.py /],
  ])(
    '(c) %s 類探索到 0 檔 → 拒絕給綠（不被其他類的檔數蓋過）',
    (kind, pattern) => {
      const { dir } = makeRepo({ omit: [kind], classic: kind === 'js' ? [] : undefined })
      try {
        const { code, stdout, stderr } = runCli(dir)
        expect(code, stdout).not.toBe(0)
        expect(stderr).toMatch(pattern)
        expect(stdout).not.toMatch(/全部 parse OK/)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000
  )

  it('(d) 跑完 git status --porcelain --ignored 前後一致（沒有 __pycache__）', () => {
    const { dir } = makeRepo()
    try {
      const status = () =>
        execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' })
      const before = status()
      runCli(dir)
      expect(status()).toBe(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('python3 不存在 → fail closed，訊息講清楚', () => {
    const { dir } = makeRepo()
    // PATH 只放 git：python3 找不到，git ls-files 照常跑。
    const bin = mkdtempSync(path.join(tmpdir(), 'parse-gate-bin-'))
    try {
      const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
      symlinkSync(git, path.join(bin, 'git'))
      const { code, stdout, stderr } = runCli(dir, { ...process.env, PATH: bin })
      expect(code, stdout).not.toBe(0)
      expect(stderr).toMatch(/找不到 python3，無法驗 2 個 \.py/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(bin, { recursive: true, force: true })
    }
  }, 60_000)

  it.each([
    ['清單不見', null],
    ['列了卻不是 tracked .js', ['web/classic.js', 'web/gone.js']],
  ])(
    'classic 宣告清單壞掉（%s）→ 拒絕給綠',
    (_name, classic) => {
      const { dir } = makeRepo({ classic: classic ?? undefined })
      try {
        if (classic === null) rmSync(path.join(dir, CLASSIC_SCRIPT_MANIFEST))
        const { code, stderr } = runCli(dir)
        expect(code).not.toBe(0)
        expect(stderr).toMatch(
          classic === null ? /讀不到或不是合法 JSON/ : /web\/gone\.js 不是 tracked \.js/
        )
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    60_000
  )
})

describe('scanner 單元：classic 與 python', () => {
  it('classic script goal：sloppy 語法過、import 擋', () => {
    const d = mkdtempSync(path.join(tmpdir(), 'parse-gate-classic-'))
    try {
      writeFileSync(path.join(d, 'ok.js'), VALID_CLASSIC)
      writeFileSync(path.join(d, 'bad.js'), BROKEN_CLASSIC)
      const failures = findUnparseableClassicScripts(['ok.js', 'bad.js', 'gone.js'], { cwd: d })
      expect(failures.map((f) => f.file)).toEqual(['bad.js', 'gone.js'])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('python：子程序回報的檔數對不上 → fatal（不是綠）', async () => {
    // `true` 什麼都不印就 exit 0；若只看 exit code 會是假綠。
    const result = await findUnparseablePython(['a.py'], { python: 'true' })
    expect(result.fatal).toMatch(/沒有正常回報/)
  })

  it('.js 照 package.json type 判 goal：type=module 收 TLA', async () => {
    const d = mkdtempSync(path.join(tmpdir(), 'parse-gate-type-'))
    try {
      writeFileSync(path.join(d, 'package.json'), '{ "type": "module" }\n')
      writeFileSync(path.join(d, 'tla.js'), VALID_TLA_JS)
      expect(await findUnparseable([path.join(d, 'tla.js')])).toEqual([])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})
