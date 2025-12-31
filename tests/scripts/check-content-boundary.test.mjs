// 內容回流 gate 的雙側 witness ＋ 接線 witness。
//
// 為什麼兩側都要測：本 repo 已記過教訓——誤報跟漏報一樣會殺死 gate。
// 一個對現況直接噴上百條的 gate，三天內會被拔掉；一個永遠不紅的 gate，
// 跟沒有 gate 是同一件事，只多一個讓人安心的綠勾。
//
// 這支 gate 特別容易誤報：`docs/research/**`、`docs/archive/**`、`docs/podcast/**`
// 底下有大量**合法的產品文件**（設計調研、決議史、cron plan）。所以防誤報那組
// 比偵測那組還重要。
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  REQUIRED_GATE_SCRIPT_DEFINITIONS,
  REQUIRED_STATIC_GATE_INVOCATIONS,
} from '../../scripts/check-fidelity-skips.mjs'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/check-content-boundary.mjs')
const POLICY = path.join(REPO, 'docs/content-boundary-policy.json')

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const write = (dir, rel, body = 'x\n') => {
  const p = path.join(dir, rel)
  mkdirSync(path.dirname(p), { recursive: true })
  writeFileSync(p, body)
  return p
}

/** 建一個帶 policy 的暫存 repo。legacy 用真實 blob OID 綁定。 */
const makeRepo = (policyOverrides = {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'content-boundary-'))
  git(dir, 'init', '-q', '.')

  // 先放一份 legacy 內容並 commit，才拿得到它的 blob OID
  write(dir, 'docs/research/legacy-9999/company-deep-dive.md', 'legacy\n')
  write(dir, 'docs/research/dashboard-redesign/INDEX.md', 'product\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'seed')

  const oid = git(dir, 'rev-parse', 'HEAD:docs/research/legacy-9999/company-deep-dive.md').trim()

  const policy = {
    forbidden_trees: ['docs/self-media/'],
    protected_roots: ['docs/research/', 'docs/archive/', 'docs/podcast/'],
    product_allowlist: ['docs/research/*.md', 'docs/research/dashboard-redesign/**'],
    corpus_markers: ['company-deep-dive.md', 'sector-overview.md', 'pipeline/data-lock.json', 'dcf/'],
    legacy_content: [{ path: 'docs/research/legacy-9999/company-deep-dive.md', oid }],
    ...policyOverrides,
  }
  write(dir, 'policy.json', `${JSON.stringify(policy, null, 2)}\n`)
  return dir
}

/** 跑 gate。紅燈是預期結果之一，所以不 throw。 */
const runGate = (dir, ...extra) => {
  try {
    const stdout = execFileSync(
      'node',
      [SCRIPT, '--cwd', dir, '--policy', path.join(dir, 'policy.json'), ...extra],
      { encoding: 'utf8' },
    )
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : -1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    }
  }
}

describe('check-content-boundary — 偵測側', () => {
  it('新的個股 corpus 塞進 docs/research/ 必紅', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/research/tsmc-2330/company-deep-dive.md')
      write(dir, 'docs/research/tsmc-2330/sector-overview.md')
      write(dir, 'docs/research/tsmc-2330/pipeline/data-lock.json', '{}\n')
      git(dir, 'add', 'docs/research/tsmc-2330')

      const r = runGate(dir, '--cached')
      expect(r.code, `沒擋住新 corpus。stdout=${r.stdout}`).toBe(1)
      expect(r.stderr).toContain('tsmc-2330')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('corpus 改塞到 docs/archive/ 也要紅 —— 換目錄不能繞過', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/archive/2026-Q3/umc-2303/company-deep-dive.md')
      write(dir, 'docs/archive/2026-Q3/umc-2303/sector-overview.md')
      git(dir, 'add', 'docs/archive')

      const r = runGate(dir, '--cached')
      expect(r.code, '換到 archive 就繞過了').toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // ⚠ 下面兩條是**隔離** witness。
  // 上面那兩條（新 corpus／改塞 archive）同時觸發 allowlist 與 corpus 兩條規則，
  // 於是任一條被拿掉，另一條仍會接住 → 測試照樣全綠 → mutation 無牙。
  // 實測過：拿掉 protected-root 判斷、或把 corpus 門檻改成永不觸發，15 條全過。
  // 所以每條規則各需要一個「只有它抓得到」的案例。

  it('只有 allowlist 規則抓得到：受保護目錄下的單一非 corpus 檔', () => {
    const dir = makeRepo()
    try {
      // 0 個 corpus marker → corpus 規則不會觸發，只剩 allowlist 這條
      write(dir, 'docs/research/tsmc-2330/notes.md', '# 筆記\n')
      git(dir, 'add', 'docs/research/tsmc-2330')

      const r = runGate(dir, '--cached')
      expect(r.code, 'protected-root/allowlist 這條規則沒有牙').toBe(1)
      expect(r.stderr).toContain('product_allowlist')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('只有 corpus 規則抓得到：把整包 corpus 塞進**已 allowlist** 的目錄', () => {
    const dir = makeRepo()
    try {
      // dashboard-redesign 在 allowlist 內，所以第一條規則會放行；
      // 若 corpus 規則被 allowlist 豁免，這包就長驅直入。
      write(dir, 'docs/research/dashboard-redesign/company-deep-dive.md')
      write(dir, 'docs/research/dashboard-redesign/sector-overview.md')
      write(dir, 'docs/research/dashboard-redesign/pipeline/data-lock.json', '{}\n')
      git(dir, 'add', 'docs/research')

      const r = runGate(dir, '--cached')
      expect(r.code, 'corpus 規則沒有牙——allowlist 目錄變成內容後門').toBe(1)
      expect(r.stderr).toContain('corpus 形狀')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('修改已凍結的 legacy 內容必紅', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/research/legacy-9999/company-deep-dive.md', 'legacy\n偷改\n')
      git(dir, 'add', 'docs/research/legacy-9999/company-deep-dive.md')

      const r = runGate(dir, '--cached')
      expect(r.code, 'legacy 被改動卻沒紅').toBe(1)
      expect(r.stderr).toContain('凍結')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('巢狀 repo 以 gitlink 進版控必紅 —— `git add -f` 繞得過 .gitignore，繞不過這裡', () => {
    const dir = makeRepo()
    try {
      const nested = path.join(dir, 'docs/self-media')
      mkdirSync(nested, { recursive: true })
      git(nested, 'init', '-q', '.')
      writeFileSync(path.join(nested, 'f.md'), 'y\n')
      git(nested, 'add', 'f.md')
      git(nested, 'commit', '-q', '-m', 'inner')
      git(dir, 'add', '-f', 'docs/self-media')

      const r = runGate(dir, '--cached')
      expect(r.code, 'gitlink 沒被擋').toBe(1)
      expect(r.stderr).toContain('160000')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('check-content-boundary — 防誤報側（恆擋型假 gate 會在這裡紅）', () => {
  it('刪除 legacy 內容必綠 —— 那正是遷移要做的事', () => {
    const dir = makeRepo()
    try {
      git(dir, 'rm', '-rq', 'docs/research/legacy-9999')
      const r = runGate(dir, '--cached')
      expect(r.code, `遷移動作被擋住了：${r.stderr}`).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allowlist 內的產品文件必綠', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/research/new-product-note.md', '# 產品調研\n')
      write(dir, 'docs/research/dashboard-redesign/pattern.md', '# 設計\n')
      git(dir, 'add', 'docs/research')

      const r = runGate(dir, '--cached')
      expect(r.code, `合法產品文件被誤判：${r.stderr}`).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('產品文件提到個股或 DCF 不得誤判 —— 只有結構才算證據', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/research/valuation-approach.md', '本文討論 2330 的 DCF 與族群估值方法。\n')
      git(dir, 'add', 'docs/research')

      const r = runGate(dir, '--cached')
      expect(r.code, '把文字關鍵字當成 hard fail 的證據了').toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('單一 corpus marker 不得 hard fail —— 產品文件可能剛好同名', () => {
    const dir = makeRepo()
    try {
      write(dir, 'docs/research/dashboard-redesign/company-deep-dive.md', '# 競品深入\n')
      // 只有 1 種 marker，門檻是 2，所以不得 fail
      git(dir, 'add', 'docs/research')

      const r = runGate(dir, '--cached')
      expect(r.code, '單一 marker 就 fail，誤報率會高到 gate 被拔掉').toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('全樹模式對乾淨現況必綠 —— 它只驗 forbidden 與 legacy 漂移', () => {
    const dir = makeRepo()
    try {
      const r = runGate(dir)
      expect(r.code, `全樹模式對現況噴違規＝恆擋型假 gate：${r.stderr}`).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('check-content-boundary — policy 自身完整性', () => {
  it('policy 是合法 JSON 且必要欄位都在', () => {
    const policy = JSON.parse(readFileSync(POLICY, 'utf8'))
    for (const key of ['forbidden_trees', 'protected_roots', 'product_allowlist', 'corpus_markers', 'legacy_content']) {
      expect(Array.isArray(policy[key]), `${key} 不是陣列`).toBe(true)
    }
    expect(policy.protected_roots.length, 'protected_roots 空的話 gate 會 vacuous pass').toBeGreaterThan(0)
  })

  it('legacy_content 的每一筆都仍存在於 HEAD 且 OID 對得上', () => {
    // OID 對不上代表有人改了凍結內容卻沒被 diff gate 抓到（例如直接 push 到 main）。
    const policy = JSON.parse(readFileSync(POLICY, 'utf8'))
    const tree = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    })
    const oidByPath = new Map()
    for (const entry of tree.split('\0')) {
      if (!entry) continue
      const [meta, p] = entry.split('\t')
      const [, , oid] = meta.split(/\s+/)
      oidByPath.set(p, oid)
    }
    const drifted = policy.legacy_content.filter((e) => oidByPath.get(e.path) !== e.oid)
    // 遷移過程中這些檔會被刪掉；已刪除的不算漂移，只有「還在但內容變了」才算。
    const changedButPresent = drifted.filter((e) => oidByPath.has(e.path))
    expect(changedButPresent.map((e) => e.path), 'legacy 內容漂移了').toEqual([])
  })

  it('allowlist 不得整個放行受保護 root', () => {
    // `docs/archive/**` 這種寫法會讓任何人新開子樹丟內容都自動合法＝gate 形同虛設。
    const policy = JSON.parse(readFileSync(POLICY, 'utf8'))
    for (const root of policy.protected_roots) {
      const blanket = policy.product_allowlist.filter((g) => g === `${root}**` || g === `${root}*`)
      expect(blanket, `${root} 被整個放行了`).toEqual([])
    }
  })
})

describe('check-content-boundary — 接線 witness', () => {
  it('收進 sealed registry 兩張表', () => {
    expect(REQUIRED_GATE_SCRIPT_DEFINITIONS['check:content-boundary']).toBe(
      'node scripts/check-content-boundary.mjs',
    )
    expect(REQUIRED_STATIC_GATE_INVOCATIONS).toContain('npm run check:content-boundary')
  })

  it('接在 verify:local:static chain 上恰一次', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'))
    const chain = String(pkg.scripts['verify:local:static'])
    const hits = chain.split('&&').filter((c) => c.trim() === 'npm run check:content-boundary')
    expect(hits.length, 'chain 上不是恰好一次').toBe(1)
  })

  it('policy 檔在 tests-changed filter 裡 —— 否則改 policy 的 PR 會跳過本檔測試', () => {
    // 2026-08-05 實測 #949（docs-only）：verify:local:static 有跑，但 vitest 被
    // `app-changed || tests-changed` 擋掉。於是一支「只放寬 policy」的 PR，
    // 會完全跳過上面那組 policy-integrity 測試——gate 的設定可以被安靜地改鬆。
    // 這是 #947 修掉的 .gitignore 缺口的同型：gate 自己的輸入不在 filter 裡。
    const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8')
    // ⚠ `tests-changed:` 在 ci.yml 出現兩次：一次是 job outputs 的宣告
    // （`tests-changed: ${{ steps.filter.outputs... }}`），一次才是 `filters: |`
    //  裡的路徑定義。抓錯那個會讓這條斷言永遠紅。認「下一行是路徑」的那一個。
    const lines = ci.split('\n')
    const start = lines.findIndex(
      (l, i) => /^\s*tests-changed:\s*$/.test(l) && /^\s*(#|- ')/.test(lines[i + 1] ?? ''),
    )
    expect(start, 'ci.yml 找不到 tests-changed 的 filter 定義').toBeGreaterThan(-1)
    let stop = start + 1
    while (stop < lines.length && !/^\s{12}[a-z-]+:\s*$/.test(lines[stop])) stop += 1
    const testsChanged = lines.slice(start, stop).join('\n')
    expect(testsChanged, 'policy 檔不在 tests-changed filter 裡').toContain(
      'docs/content-boundary-policy.json',
    )
  })

  it('CI 有一個無條件的 step，且用 PR base 跑 diff 模式', () => {
    // 只跑全樹模式等於只驗 forbidden＋legacy，allowlist 與 corpus 兩條完全不會執行。
    const ci = readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8')
    const lines = ci.split('\n')
    const idx = lines.findIndex((l) => l.includes('check:content-boundary'))
    expect(idx, 'ci.yml 找不到 check:content-boundary').toBeGreaterThan(-1)

    // idx 命中的可能是 `- name:` 那行本身（它也含關鍵字），所以要往後掃到**下一個 step**
    // 為止，否則像 `run: |` 這種多行 block 會被切掉，斷言就變成在看半個 step。
    let start = idx
    while (start > 0 && !/^\s*- name:/.test(lines[start])) start -= 1
    let end = start + 1
    while (end < lines.length && !/^\s*- name:/.test(lines[end])) end += 1
    const block = lines.slice(start, end).join('\n')
    expect(block, 'CI step 帶了 if:，權威性又依賴 path filter 了').not.toMatch(/^\s*if:/m)
    expect(block, 'CI step 帶了 continue-on-error').not.toMatch(/continue-on-error/)
    expect(block, 'CI 沒有把 PR base 傳進去，會退化成全樹模式').toMatch(/--base/)
  })
})
