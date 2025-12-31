// @ts-check
//
// `KEEP_RELEASES` 決定 `vm-atomic-deploy.sh` 要 `rm -rf` 幾個 release，
// 而它在 2026-08-27 之前是零驗證的環境變數。實測（7 個既有 release + 1 個新部署）：
//
//     KEEP=5                     rc=0  剩 5 個  current OK   正常
//     KEEP=abc                   rc=1  剩 8 個  current OK   set -u 意外擋下
//     KEEP=0                     rc=0  剩 0 個  current 斷   ← 靜默全刪，還 exit 0
//     KEEP=-1                    rc=1  剩 0 個  current 斷
//     KEEP=10000000000000000000  rc=1  剩 0 個  current 斷   ← bash 算術溢位
//
// `0` 最危險：`count > 0` 成立、`remove_count = count`，連第 220 行剛剛才
// symlink 過去的那一個都刪掉。`current` 變成斷掉的 symlink、網站掛掉，
// 而 deploy 腳本回報 **成功**。
//
// 這條是從 #1040 的 `DISPATCH_MIN_FREE_MB` 溢位掃同 semantic class 掃到的
// （`git grep -nE '\(\(.*[<>]=?' -- '*.sh'`）：拿未驗證的 env 值直接進 `(( ))`。
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = join(process.cwd(), 'scripts/vm-atomic-deploy.sh')
const boxes = []

afterEach(() => {
  while (boxes.length) rmSync(boxes.pop(), { recursive: true, force: true })
})

/** 7 個既有 release + 一次新部署。回傳 exit code、剩餘 release 數、current 是否還活著。 */
const deploy = (keep) => {
  const box = mkdtempSync(join(tmpdir(), 'vm-atomic-keep-'))
  boxes.push(box)
  const src = join(box, 'src')
  const target = join(box, 'target')
  mkdirSync(src, { recursive: true })
  mkdirSync(join(target, 'releases'), { recursive: true })
  writeFileSync(join(src, 'index.html'), 'hi')
  for (let i = 1; i <= 7; i += 1) {
    mkdirSync(join(target, 'releases', `2026080100000${i}`, 'dist'), { recursive: true })
  }
  // spawnSync 而不是 execFileSync：成功時 execFileSync 回的是 stdout，
  // 但「保留 N 個、刪除 M 個」印在 stderr，兩邊都要拿得到才驗得了誤報側。
  const r = spawnSync('bash', [SCRIPT, src, target], {
    env: { ...process.env, KEEP_RELEASES: keep },
    encoding: 'utf8',
  })
  const status = r.status ?? 1
  const stderr = String(r.stderr ?? '')
  const releasesDir = join(target, 'releases')
  return {
    status,
    stderr,
    remaining: existsSync(releasesDir) ? readdirSync(releasesDir).length : 0,
    currentAlive: existsSync(join(target, 'current')),
  }
}

describe('vm-atomic-deploy · KEEP_RELEASES 決定刪幾個，必須先驗型別', () => {
  it.each([['abc'], ['0'], ['-1'], ['10000000000000000000'], ['5個'], ['0005']])(
    'KEEP_RELEASES=%s → 不部署也不刪（exit 64），既有 release 一個都不動',
    (keep) => {
      const r = deploy(keep)
      expect(r.status, `KEEP_RELEASES=${keep} 沒有被擋下`).toBe(64)
      expect(r.remaining, `KEEP_RELEASES=${keep} 刪掉了東西`).toBe(7)
      expect(r.stderr).toMatch(/不是 1-9999 的整數/u)
      // 擋下的理由要說出這個值控制的是 rm -rf
      expect(r.stderr).toMatch(/rm -rf/u)
    }
  )

  // 誤報側：合法值要真的照做，而且要說出它做了什麼
  it('KEEP_RELEASES=5 → 保留 5 個、刪 3 個，並把數字印進 stderr', () => {
    const r = deploy('5')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(5)
    expect(r.currentAlive).toBe(true)
    expect(r.stderr).toMatch(/保留 5 個 release，刪除 3 個/u)
  })

  // 最關鍵的一條：KEEP=1 時 remove_count=7，迴圈必須跳過剛 symlink 過去的那一個
  it('KEEP_RELEASES=1 → 剛部署的那一個絕對不能被刪，current 必須還活著', () => {
    const r = deploy('1')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(1)
    expect(r.currentAlive, 'current 被刪成斷掉的 symlink').toBe(true)
    expect(r.stderr).toMatch(/保留 1 個 release，刪除 7 個/u)
  })

  // 空字串不是「壞值」：`${KEEP_RELEASES:-5}` 把它當成沒設，走預設 5。
  // 寫成測試是因為它長得像壞值，下一個人可能會「順手」把它加進擋掉的清單。
  it('KEEP_RELEASES=（空字串）→ 走預設 5，不是被擋下', () => {
    const r = deploy('')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(5)
    expect(r.currentAlive).toBe(true)
  })

  it('KEEP_RELEASES=9999（上界內）→ 不刪，正常部署', () => {
    const r = deploy('9999')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(8)
    expect(r.currentAlive).toBe(true)
  })
})

// ── cleanup 模式：保留數走**位置參數**，繞過檔頭那條驗證 ──────────────────
//
// webhook 走的是這條：`vm-deploy-webhook.mjs:138` 的
// `Number(process.env.DEPLOY_KEEP_RELEASES || 5)` 經 `String()` 變成 $5。
// `Number('abc')` 是 NaN、`Number('1e19')` 是 10000000000000000000，
// 兩個都原封不動變成字串傳進來。
//
// 修正前實測（7 個 release，current+previous 受保護）：
//     $5=0     rc=0  剩 2 個   ← 靜默把 rollback 深度砍到只剩兩個，exit 0
//     $5=-1    rc=0  剩 2 個
//     $5=1e19  rc=0  剩 2 個   ← 算術溢位
//
// 這是我第一版修法自己漏掉的破口：檔頭的 `KEEP_RELEASES` 驗證管不到位置參數。
describe('vm-atomic-deploy cleanup · 保留數走位置參數也要驗', () => {
  // 這裡**刻意不 shim `realpath`**。
  //
  // 上一版有一支 shim，理由寫著「`cleanup_releases()` 用 `realpath -m`，
  // 那是 GNU 專屬旗標，macOS 會 illegal option，測試永遠到不了要測的那段」。
  // 那句話是對的，處理方式是錯的：我知道 production 在 macOS 上會壞，
  // 然後把它 shim 掉，讓測試看不見自己知道的 bug（2026-08-27 Codex R14 抓到）。
  //
  // production 現在用 `resolve_path_portable()`，所以測試直接跑真的環境。
  // 下面那條 `PATH` 只留系統目錄，不插任何 shim——真的回退成 GNU-only 旗標時，
  // 這一組會在 macOS 上紅。
  const cleanup = (keep) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-atomic-cleanup-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    mkdirSync(releases, { recursive: true })
    for (let i = 1; i <= 7; i += 1) {
      mkdirSync(join(releases, `2026080100000${i}`, 'dist'), { recursive: true })
    }
    const r = spawnSync(
      'bash',
      [
        SCRIPT,
        'cleanup',
        target,
        join(releases, '20260801000007'),
        join(releases, '20260801000006'),
        keep,
        '',
      ],
      { env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, encoding: 'utf8' }
    )
    return {
      status: r.status ?? 1,
      stderr: String(r.stderr ?? ''),
      remaining: existsSync(releases) ? readdirSync(releases).length : 0,
    }
  }

  it.each([['NaN'], ['0'], ['-1'], ['10000000000000000000'], ['5個']])(
    'cleanup 保留數=%s → return 64，7 個 release 一個都不動',
    (keep) => {
      const r = cleanup(keep)
      expect(r.status, `保留數=${keep} 沒有被擋下`).toBe(64)
      expect(r.remaining, `保留數=${keep} 刪掉了東西`).toBe(7)
      expect(r.stderr).toMatch(/cleanup 的保留數 .* 不是 1-9999 的整數/u)
      expect(r.stderr).toMatch(/DEPLOY_KEEP_RELEASES/u)
    }
  )

  it('cleanup 保留數=5 → 剩 5 個（合法值照做）', () => {
    const r = cleanup('5')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(5)
  })

  it('cleanup 保留數=9999 → 不刪（上界內的大值不是壞值）', () => {
    const r = cleanup('9999')
    expect(r.status).toBe(0)
    expect(r.remaining).toBe(7)
  })

  // 這一條是 `resolve_path_portable()` 的存在理由，也是它的 calibration。
  //
  // `current` 是 symlink。呼叫端傳進來的保護路徑可能是 symlink 本身，
  // 而 `find` 列出來的是真實目錄——**兩邊不解 symlink 就對不起來**，
  // 保護集等於空的，正在服務的 release 會被 rm -rf。那正是本檔開頭記的那次事故。
  //
  // **受保護的那個必須排在刪除順序的最前面**（這裡取名 `r0`）。
  // 第一版讓它排最後（`r4`），結果 4 個 release、keep=1、removable=3，
  // 迴圈刪滿三個就停，**根本沒走到保護判斷**——把 resolver 退化成原樣回傳
  // 仍然 18/18 全綠。以錯誤的理由通過比沒通過更糟。
  it('保護路徑是 symlink 時，它指向的 release 不能被刪', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-atomic-symlink-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    mkdirSync(releases, { recursive: true })
    for (const name of ['r0', 'r1', 'r2', 'r3'])
      mkdirSync(join(releases, name), { recursive: true })
    symlinkSync(join(releases, 'r0'), join(target, 'current'))

    const r = spawnSync('bash', [SCRIPT, 'cleanup', target, join(target, 'current'), '', '1', ''], {
      env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      encoding: 'utf8',
    })
    expect(r.status ?? 1, `cleanup 沒跑完：${r.stderr}`).toBe(0)
    const left = readdirSync(releases).sort()
    // r0 排在刪除順序第一個，所以迴圈一定會碰到它 —— 它還在，只可能是保護生效。
    expect(left, 'current 指向的 r0 被刪了——保護集沒解 symlink').toContain('r0')
    // 而且真的有刪東西：不然「r0 還在」也可能只是因為什麼都沒動。
    expect(left.length, '一個都沒刪，這條測到的不是保護').toBeLessThan(4)
  })
})

// 2026-08-27 Codex R15：上一輪的 `resolve_path_portable()` 有一條純字串 fallback，
// 註解寫「走到這裡代表連父目錄都不在磁碟上，沒有 symlink 可解」。**那句是假的，
// 而且直接造成誤刪**——路徑的**前綴**還是可以是 symlink。他的重現：
//
//     alias -> real-target
//     guard = $box/alias/missing/../releases/r0
//     → r0 被 rm -rf，之後才印 PROTECTED PATH DISAPPEARED 並 exit 70
//
// 在刪完之後才響的 witness 不叫 fail-closed。而且他把 fallback 第一行改成
// `printf '/BROKEN\n'; return` 之後，18/18 仍然全綠 —— 那條分支完全沒進 witness。
//
// 這一組直接對 `resolve_path_portable()` 做行為測試（把函式從 production 檔切出來
// source 進來，不另抄一份），每一條都能單獨判生死。
describe('vm-atomic-deploy · resolve_path_portable 的邊界', () => {
  const fnSource = () => {
    const src = readFileSync(SCRIPT, 'utf8')
    // resolver 依賴 physical_dir_lossless，兩支一起抽（它們在檔案裡相鄰、helper 在前）
    const start = src.indexOf('physical_dir_lossless() {')
    const fnStart = src.indexOf('resolve_path_portable() {')
    expect(start, '找不到 physical_dir_lossless —— 這一組在測空氣').toBeGreaterThan(-1)
    expect(fnStart, '找不到 resolve_path_portable —— 這一組在測空氣').toBeGreaterThan(start)
    const end = src.indexOf('\n}\n', fnStart)
    return src.slice(start, end + 3)
  }

  /** @returns {{ rc: number, out: string }} */
  const resolve = (p) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-resolve-'))
    boxes.push(box)
    const fn = join(box, 'fn.sh')
    writeFileSync(fn, fnSource())
    const r = spawnSync('bash', ['-c', `. "${fn}"; resolve_path_portable "$1"`, '_', p], {
      env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      encoding: 'utf8',
    })
    return { rc: r.status ?? 1, out: String(r.stdout ?? '').trim() }
  }

  /** 造一個 fixture：real/ 底下有 releases/r0，alias 是指向 real 的 symlink。 */
  const fixture = () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-fx-'))
    boxes.push(box)
    mkdirSync(join(box, 'real', 'releases', 'r0'), { recursive: true })
    symlinkSync(join(box, 'real'), join(box, 'alias'))
    return box
  }

  it('symlink 前綴會被解開（存在的路徑）', () => {
    const box = fixture()
    const r = resolve(join(box, 'alias', 'releases', 'r0'))
    expect(r.rc).toBe(0)
    expect(r.out, 'alias 沒被解開').toBe(realpathSync(join(box, 'real', 'releases', 'r0')))
  })

  it('symlink 前綴 + 不存在的中段 + `..` → 拒絕解析（不是猜一個字串出來）', () => {
    const box = fixture()
    // **不能用 `path.join`**：它會先把 `..` 正規化掉，測試就送不出這條路徑了
    // （第一版就是這樣，rc=0 全綠）。要的是原樣的字串。
    const r = resolve(`${box}/alias/missing/../releases/r0`)
    expect(r.rc, '這正是 R15 誤刪的那條路徑，必須拒絕').not.toBe(0)
  })

  it('symlink loop → 拒絕解析', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-loop-'))
    boxes.push(box)
    symlinkSync(join(box, 'loopA'), join(box, 'loopB'))
    symlinkSync(join(box, 'loopB'), join(box, 'loopA'))
    expect(resolve(join(box, 'loopA', 'x')).rc, '走不通的 symlink 被當成不存在').not.toBe(0)
  })

  it('斷掉的 symlink → 拒絕解析', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-broken-'))
    boxes.push(box)
    symlinkSync(join(box, 'nowhere'), join(box, 'broken'))
    expect(resolve(join(box, 'broken', 'x')).rc).not.toBe(0)
  })

  it('空字串 → 拒絕解析', () => {
    expect(resolve('').rc).not.toBe(0)
  })

  // 誤報側：這幾條必須照常解得出來，否則正常 cleanup 會被自己的守衛擋死。
  it('不存在的 leaf（父目錄存在）→ 解得出來', () => {
    const box = fixture()
    const r = resolve(join(box, 'real', 'releases', 'gone'))
    expect(r.rc).toBe(0)
    expect(r.out).toBe(`${realpathSync(join(box, 'real', 'releases'))}/gone`)
  })

  it('`..` 落在存在的區段 → 正常收斂', () => {
    const box = fixture()
    const r = resolve(join(box, 'real', '..', 'real', 'releases', 'r0'))
    expect(r.rc).toBe(0)
    expect(r.out).toBe(realpathSync(join(box, 'real', 'releases', 'r0')))
  })

  it('路徑含 `*` 不做 glob 展開（set -f）', () => {
    const box = fixture()
    const r = resolve(`${box}/*/releases/r0`)
    expect(r.rc).toBe(0)
    expect(r.out, 'glob 被展開了').toContain('*')
  })
})

// 誤刪的端到端 witness：受保護路徑解不出來時，**一個 release 都不能少**。
describe('vm-atomic-deploy · 受保護路徑解不出來就不清理', () => {
  it('symlink 前綴 + 不存在中段 + `..` → rc≠0，四個 release 全在', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-guard-'))
    boxes.push(box)
    const real = join(box, 'real-target')
    for (const n of ['r0', 'r1', 'r2', 'r3']) {
      mkdirSync(join(real, 'releases', n), { recursive: true })
    }
    symlinkSync(real, join(box, 'alias'))

    // 同上：`path.join` 會吃掉 `..`，必須原樣串接。
    const guard = `${box}/alias/missing/../releases/r0`
    const r = spawnSync('bash', [SCRIPT, 'cleanup', real, guard, '', '1', ''], {
      env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      encoding: 'utf8',
    })

    expect(r.status, '解不出保護路徑卻照樣跑完了').not.toBe(0)
    expect(String(r.stderr), '沒說清楚為什麼不清理').toMatch(/解析不出受保護路徑/u)
    expect(readdirSync(join(real, 'releases')).sort(), '刪了東西——這正是 R15 的誤刪').toEqual([
      'r0',
      'r1',
      'r2',
      'r3',
    ])
  })
})

// Codex #1042 R1：F1 根目錄空成功、F2 extra pin 被 glob、F3 列舉失敗當零個、F4 沒傳 current 就不保護、
// F5 解不出來的候選默默跳過、F6 舊註解說「到不了」的守衛其實到得了
describe('vm-atomic-deploy · Codex #1042 R1 的反例', () => {
  const SYS_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
  const fnSource = () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const start = src.indexOf('physical_dir_lossless() {')
    return src.slice(start, src.indexOf('\n}\n', src.indexOf('resolve_path_portable() {')) + 3)
  }
  const resolve = (/** @type {string} */ p) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-resolve-r2-'))
    boxes.push(box)
    writeFileSync(join(box, 'fn.sh'), fnSource())
    const r = spawnSync(
      'bash',
      ['-c', `. "${join(box, 'fn.sh')}"; resolve_path_portable "$1"`, '_', p],
      {
        env: { ...process.env, PATH: SYS_PATH },
        encoding: 'utf8',
      }
    )
    return { rc: r.status ?? 1, out: String(r.stdout ?? '') }
  }
  /** releases 底下建指定名字的目錄；可選 current symlink；跑 cleanup */
  const run = (
    /** @type {string[]} */ names,
    /** @type {{ current?: string, previous?: string, keep?: string, extra?: string[], liveCurrent?: string | null, before?: (releases: string, target: string) => void, path?: string, bashEnv?: string }} */ o
  ) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-r2-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    mkdirSync(releases, { recursive: true })
    for (const n of names) mkdirSync(join(releases, n, 'dist'), { recursive: true })
    if (o.liveCurrent !== undefined && o.liveCurrent !== null)
      symlinkSync(
        o.liveCurrent.startsWith('/') ? o.liveCurrent : join(releases, o.liveCurrent),
        join(target, 'current')
      )
    o.before?.(releases, target)
    const r = spawnSync(
      'bash',
      [
        SCRIPT,
        'cleanup',
        target,
        o.current ? join(releases, o.current) : '',
        o.previous ? join(releases, o.previous) : '',
        o.keep ?? '3',
        (o.extra ?? []).map((n) => join(releases, n)).join(':'),
      ],
      {
        env: {
          ...process.env,
          PATH: o.path ?? SYS_PATH,
          ...(o.bashEnv ? { BASH_ENV: o.bashEnv } : {}),
        },
        encoding: 'utf8',
      }
    )
    let left = /** @type {string[]} */ ([])
    try {
      left = readdirSync(releases).sort()
    } catch {
      left = []
    }
    return { status: r.status ?? 1, stderr: String(r.stderr ?? ''), left, releases, target }
  }

  it('F1：`/` 解析成 `/`，不是成功回空字串', () => {
    expect(resolve('/')).toEqual({ rc: 0, out: '/\n' })
  })
  it('F1：指向根目錄的 symlink、往上攀到根 → `/`', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-root-'))
    boxes.push(box)
    symlinkSync('/', join(box, 'rootalias'))
    expect(resolve(join(box, 'rootalias'))).toEqual({ rc: 0, out: '/\n' })
    expect(resolve(`${realpathSync(box)}/${'../'.repeat(40)}`)).toEqual({ rc: 0, out: '/\n' })
  })

  it('F2：literal 名字 `*` 的 release 當 extra pin → 只保護它自己，其他照刪', () => {
    const r = run(['*', 'r0', 'r1', 'r2', 'r3'], {
      current: 'r3',
      previous: 'r2',
      keep: '3',
      extra: ['*'],
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['*', 'r2', 'r3'])
  })
  it('F2：`[r]0` 與 `r0` 並存、extra pin 是 `[r]0` → 保住的是 `[r]0`，不是被 glob 換成 `r0`', () => {
    const r = run(['[r]0', 'r0', 'r1', 'r2', 'r3'], {
      current: 'r3',
      previous: 'r2',
      keep: '3',
      extra: ['[r]0'],
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['[r]0', 'r2', 'r3'])
  })
  it('F2 對照：extra pin 含空白 → 照樣是一個路徑', () => {
    const r = run(['a b', 'r0', 'r1', 'r2', 'r3'], {
      current: 'r3',
      previous: 'r2',
      keep: '3',
      extra: ['a b'],
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['a b', 'r2', 'r3'])
  })

  it('F3：releases/ 不在 → 不清理、rc 66（不是當成零個回成功）', () => {
    const r = run(['r0'], {
      keep: '1',
      before: (releases) => rmSync(releases, { recursive: true }),
    })
    expect(r.status).toBe(66)
    expect(r.stderr).toContain('不清理')
  })
  it('F3（R3）：sort 失敗 → 不清理、rc 66、一個都沒刪（不是當成零個或少幾個 release 繼續）', () => {
    const stub = mkdtempSync(join(tmpdir(), 'vm-cleanup-sort-'))
    boxes.push(stub)
    writeFileSync(join(stub, 'sort'), '#!/bin/sh\ncat > /dev/null\nexit 2\n', { mode: 0o755 })
    const r = run(['r0', 'r1', 'r2'], { keep: '1', path: `${stub}:${SYS_PATH}` })
    expect(r.status).toBe(66)
    expect(r.stderr).toContain('排序')
    expect(readdirSync(r.releases).sort()).toEqual(['r0', 'r1', 'r2'])
  })
  it('F3：releases/ 列舉失敗 → 不清理、rc 66、一個都沒刪', () => {
    const stub = mkdtempSync(join(tmpdir(), 'vm-cleanup-find-'))
    boxes.push(stub)
    // chmod 000 擋不住 root／CAP_DAC_OVERRIDE；注入部分列舉後失敗，與執行者權限無關。
    // 不寫 stderr，避免「有錯誤輸出」的另一條 guard 掩蓋 find exit status 分支失守。
    writeFileSync(
      join(stub, 'find'),
      `#!/bin/sh\nprintf '%s\\0' "$@" >> "${stub}/find-args"\nprintf '%s\\0' "$1/r0" "$1/r1"\nexit 9\n`,
      { mode: 0o755 }
    )
    const names = ['r0', 'r1', 'r2']
    const r = run(names, {
      keep: '1',
      path: `${stub}:${SYS_PATH}`,
      before: (releases) => {
        for (const name of names) writeFileSync(join(releases, name, 'dist', 'sentinel'), name)
      },
    })
    // NUL 保留 argv 邊界；append 記錄也讓重複呼叫無法通過。
    expect(readFileSync(join(stub, 'find-args'), 'utf8').split('\0')).toEqual([
      r.releases,
      '-mindepth',
      '1',
      '-maxdepth',
      '1',
      '-type',
      'd',
      '!',
      '-name',
      '.*.partial',
      '-print0',
      '',
    ])
    expect(r.status, r.stderr).toBe(66)
    expect(r.stderr).toContain('列不出')
    expect(readdirSync(r.releases).sort()).toEqual(names)
    for (const name of names)
      expect(readFileSync(join(r.releases, name, 'dist', 'sentinel'), 'utf8')).toBe(name)
  })

  it('F4：沒傳 current／previous，但 target/current → r0 → r0 一定留著', () => {
    const r = run(['r0', 'r1', 'r2'], { keep: '1', liveCurrent: 'r0' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toContain('r0')
    expect(existsSync(join(r.target, 'current', 'dist'))).toBe(true)
  })
  it('F4：target/current 斷掉 → 解不出來就不清理（rc 65、全留）', () => {
    const r = run(['r0', 'r1', 'r2'], { keep: '1', liveCurrent: '/nonexistent/release' })
    expect(r.status).toBe(65)
    expect(r.left).toEqual(['r0', 'r1', 'r2'])
  })
  // Codex #1257 重建輪 R1-F1：`$(… pwd -P)` 會剝掉目錄名結尾的換行。target 本身沒有換行，但它是
  // symlink、指向名字結尾帶換行的實體目錄；舊的有損 resolver 把 current 解成截短路徑，保護對不上，
  // keep=1 時刪掉 current 指的 r0 而且 rc 0。修後：路徑含換行不支援 → rc 65、一個都不刪。
  it('R1-F1：target 指向名字結尾帶換行的實體目錄 → rc 65、三個 release 全在、current 活著', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-lf-'))
    boxes.push(box)
    const physical = join(box, 'physical\n')
    const releases = join(physical, 'releases')
    for (const n of ['r0', 'r1', 'r2']) mkdirSync(join(releases, n, 'dist'), { recursive: true })
    symlinkSync(join(releases, 'r0'), join(physical, 'current'))
    const target = join(box, 'target')
    symlinkSync(physical, target)
    const r = spawnSync('bash', [SCRIPT, 'cleanup', target, '', '', '1', ''], {
      env: { ...process.env, PATH: SYS_PATH },
      encoding: 'utf8',
    })
    expect(r.status, String(r.stderr)).toBe(65)
    expect(readdirSync(releases).sort()).toEqual(['r0', 'r1', 'r2'])
    expect(existsSync(join(physical, 'current', 'dist'))).toBe(true)
  })
  it('R1-F1：resolver 遇到換行一律拒絕——輸入含換行、或 symlink 指向名字結尾帶換行的目錄', () => {
    expect(resolve('/tmp/a\nb').rc).toBe(65)
    const box = mkdtempSync(join(tmpdir(), 'vm-resolve-lf-'))
    boxes.push(box)
    mkdirSync(join(box, 'physical\n', 'releases', 'r0'), { recursive: true })
    symlinkSync(join(box, 'physical\n'), join(box, 'alias'))
    expect(resolve(join(box, 'alias', 'releases', 'r0'))).toEqual({ rc: 65, out: '' })
  })

  // Codex #1257 R3-F1：沒有 current／pin 的首次部署分支，target 本身帶換行時 find 的輸出被逐行切斷，
  // 切出來的 `box/physical` 解析得出來就被 rm -rf——刪到 releases 外面，rc 0。修後 target 先驗、rc 65、零刪除。
  it('R3-F1：沒有 current、target 本身帶換行 → rc 65、releases 全在、releases 外的 decoy 還在', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-direct-lf-'))
    boxes.push(box)
    const target = join(box, 'physical\n')
    for (const n of ['r0', 'r1', 'r2']) mkdirSync(join(target, 'releases', n), { recursive: true })
    mkdirSync(join(box, 'physical'))
    writeFileSync(join(box, 'physical', 'must-survive.txt'), 'decoy\n')
    const r = spawnSync('bash', [SCRIPT, 'cleanup', target, '', '', '1', ''], {
      env: { ...process.env, PATH: SYS_PATH },
      encoding: 'utf8',
    })
    expect(r.status, String(r.stderr)).toBe(65)
    expect(readdirSync(join(target, 'releases')).sort()).toEqual(['r0', 'r1', 'r2'])
    expect(readFileSync(join(box, 'physical', 'must-survive.txt'), 'utf8')).toBe('decoy\n')
  })
  it.each(['1', '5'])(
    'R3-F1：沒有 current、target 是指向名字帶換行目錄的 alias（keep=%s）→ rc 65、全留',
    (keep) => {
      const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-alias-lf-'))
      boxes.push(box)
      const physical = join(box, 'physical\n')
      for (const n of ['r0', 'r1', 'r2'])
        mkdirSync(join(physical, 'releases', n), { recursive: true })
      const target = join(box, 'target')
      symlinkSync(physical, target)
      const r = spawnSync('bash', [SCRIPT, 'cleanup', target, '', '', keep, ''], {
        env: { ...process.env, PATH: SYS_PATH },
        encoding: 'utf8',
      })
      expect(r.status, String(r.stderr)).toBe(65)
      expect(readdirSync(join(physical, 'releases')).sort()).toEqual(['r0', 'r1', 'r2'])
    }
  )

  // Codex #1257 R5-F1：換行第三次從新入口穿過（列舉與 extra pin 清單），改成身分模型——NUL 邊界列舉、
  // 任何一項含換行或任何參數含換行就整個不清理。外部 oracle：保護的 release、releases 外的資產都要還在。
  const lfCleanup = (
    /** @type {string[]} */ names,
    /** @type {{ keep: string, previous?: string, extraRaw?: (releases: string) => string }} */ o
  ) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-r5-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    for (const n of names) mkdirSync(join(releases, n), { recursive: true })
    symlinkSync(join(releases, 'r0'), join(target, 'current'))
    // releases 外、跑 cleanup 的 cwd 底下的資產（production 的 cleanup cwd 是 sourceRepoDir）
    mkdirSync(join(box, 'victim'))
    writeFileSync(join(box, 'victim', 'must-survive.txt'), 'outside\n')
    const r = spawnSync(
      'bash',
      [
        SCRIPT,
        'cleanup',
        target,
        '',
        o.previous ? join(releases, o.previous) : '',
        o.keep,
        o.extraRaw ? o.extraRaw(releases) : '',
      ],
      { cwd: box, env: { ...process.env, PATH: SYS_PATH }, encoding: 'utf8' }
    )
    return {
      status: r.status ?? 1,
      stderr: String(r.stderr ?? ''),
      left: readdirSync(releases).sort(),
      outsideAlive: existsSync(join(box, 'victim', 'must-survive.txt')),
      currentAlive: existsSync(join(target, 'current')),
    }
  }
  it.each(['1', '9999'])(
    'R5-F1：release 名中間有換行（zz\\nvictim）、keep=%s → rc 65、三個 release 全在、cwd 下的 victim 還在',
    (keep) => {
      const r = lfCleanup(['r0', 'r1', 'zz\nvictim'], { keep, previous: 'r1' })
      expect(r.status, r.stderr).toBe(65)
      expect(r.left).toEqual(['r0', 'r1', 'zz\nvictim'])
      expect(r.outsideAlive).toBe(true)
      expect(r.currentAlive).toBe(true)
    }
  )
  it('R5-F1：release 名結尾換行（victim\\n）與同名 plain victim 並存 → rc 65、全留', () => {
    const r = lfCleanup(['r0', 'victim\n', 'victim'], { keep: '1' })
    expect(r.status, r.stderr).toBe(65)
    expect(r.left).toEqual(['r0', 'victim', 'victim\n'])
    expect(r.currentAlive).toBe(true)
  })
  it('R5-F1：extra pin 清單含換行（r1\\n:r2）→ 拆之前就拒絕，rc 65、三個全在（第二個 pin 不會被吃掉）', () => {
    const r = lfCleanup(['r0', 'r1', 'r2'], {
      keep: '1',
      extraRaw: (releases) => `${join(releases, 'r1')}\n:${join(releases, 'r2')}`,
    })
    expect(r.status, r.stderr).toBe(65)
    expect(r.left).toEqual(['r0', 'r1', 'r2'])
  })
  // Codex #1257 R7-F2：第二個暫存檔建不出來時要走明確錯誤路徑，而且只清本次自己建的那一個
  it('R7-F2：第二次 mktemp 失敗 → rc 66、release 全在、第一個暫存檔不留下', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-mktemp-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    for (const n of ['r0', 'r1', 'r2']) mkdirSync(join(releases, n), { recursive: true })
    symlinkSync(join(releases, 'r0'), join(target, 'current'))
    const bin = join(box, 'bin')
    const tmp = join(box, 'tmp')
    mkdirSync(bin)
    mkdirSync(tmp)
    // 第一次呼叫交給真的 mktemp，第二次失敗
    writeFileSync(
      join(bin, 'mktemp'),
      `#!/bin/bash\nc="${box}/mktemp-count"\nn=$(cat "$c" 2>/dev/null || echo 0)\necho $((n + 1)) > "$c"\nif [ "$n" -ge 1 ]; then exit 1; fi\nexec /usr/bin/mktemp "$@"\n`,
      { mode: 0o755 }
    )
    const r = spawnSync('bash', [SCRIPT, 'cleanup', target, '', '', '1', ''], {
      env: { ...process.env, PATH: `${bin}:${SYS_PATH}`, TMPDIR: tmp },
      encoding: 'utf8',
    })
    expect(r.status, String(r.stderr)).toBe(66)
    expect(readdirSync(releases).sort()).toEqual(['r0', 'r1', 'r2'])
    expect(readdirSync(tmp)).toEqual([])
    // 真的走到第二次（Codex R9：假 mktemp 第一次就壞時上面三條也會成立）
    expect(readFileSync(join(box, 'mktemp-count'), 'utf8').trim()).toBe('2')
    expect(String(r.stderr)).toContain('建不出列舉錯誤用的暫存檔')
  })
  it('R5-F1 對照：正常名字、正常 pin 清單 → 照常清（模型沒有把合法情況一起擋掉）', () => {
    const r = lfCleanup(['r0', 'r1', 'r2', 'r3'], {
      keep: '2',
      extraRaw: (releases) => join(releases, 'r1'),
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['r0', 'r1'])
    expect(r.outsideAlive).toBe(true)
  })

  // Codex #1257 R3 §3：原始保護路徑存在、解出來的卻不存在 → 保護身分不可信，rc 65。新 head 的 resolver
  // 已沒有已知的自然失真，所以這裡用替身 resolver 注入「解出不存在路徑」的故障，三個保護入口各驗一次。
  const cleanupSource = () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const start = src.indexOf('physical_dir_lossless() {')
    const fn = src.indexOf('cleanup_releases() {')
    expect(start, '找不到 physical_dir_lossless').toBeGreaterThan(-1)
    expect(fn, '找不到 cleanup_releases').toBeGreaterThan(start)
    return src.slice(start, src.indexOf('\n}\n', fn) + 3)
  }
  const runWithGhostResolver = (
    /** @type {string} */ ghostSuffix,
    /** @type {string[]} */ args
  ) => {
    const box = mkdtempSync(join(tmpdir(), 'vm-cleanup-ghost-'))
    boxes.push(box)
    const target = join(box, 'target')
    const releases = join(target, 'releases')
    for (const n of ['r0', 'r1', 'r2']) mkdirSync(join(releases, n), { recursive: true })
    symlinkSync(join(releases, 'r0'), join(target, 'current'))
    const fnFile = join(box, 'fn.sh')
    writeFileSync(fnFile, cleanupSource())
    // 原 resolver 改名留著；替身只對結尾是 ghostSuffix 的路徑回一個不存在的路徑
    const harness = [
      'set -euo pipefail',
      `. "${fnFile}"`,
      'eval "orig_$(declare -f resolve_path_portable)"',
      'resolve_path_portable() { if [[ "$1" == *"$GHOST" ]]; then printf "%s\\n" "$1.ghost"; else orig_resolve_path_portable "$1"; fi; }',
      'cleanup_releases cleanup "$@"',
    ].join('\n')
    const resolved = args.map((a) => a.replace('{target}', target).replace('{releases}', releases))
    const r = spawnSync('bash', ['-c', harness, '_', target, ...resolved], {
      env: { ...process.env, PATH: SYS_PATH, GHOST: ghostSuffix },
      encoding: 'utf8',
    })
    return {
      status: r.status ?? 1,
      stderr: String(r.stderr ?? ''),
      left: readdirSync(releases).sort(),
    }
  }
  it.each([
    ['傳入的 current（$3）', '/releases/r0', ['{releases}/r0', '', '1', '']],
    ['extra pin（$6）', '/releases/r1', ['', '', '1', '{releases}/r1']],
    ['target/current（隱含保護）', '/target/current', ['', '', '1', '']],
  ])('R3 guard：%s 存在、解析結果卻不存在 → rc 65、全留', (_name, ghost, args) => {
    const r = runWithGhostResolver(ghost, args)
    expect(r.status, r.stderr).toBe(65)
    expect(r.left).toEqual(['r0', 'r1', 'r2'])
  })
  it('R3 guard 對照：extra pin 指向已經輪替掉、本來就不存在的 release → 照常清、current 活著', () => {
    const r = run(['r0', 'r1', 'r2'], {
      keep: '1',
      liveCurrent: 'r0',
      before: (releases) => {
        rmSync(join(releases, 'r1'), { recursive: true, force: true })
        mkdirSync(join(releases, 'r3'))
      },
      extra: ['r1'],
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toContain('r0')
    expect(existsSync(join(r.target, 'current'))).toBe(true)
  })

  it('F4 對照：首次部署還沒有 current → 照常清', () => {
    const r = run(['r0', 'r1', 'r2'], { current: 'r2', keep: '1', liveCurrent: null })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['r2'])
  })

  it('F5：候選解不出來（cd 注入失敗）→ 留著、rc 75（清理不完整，不是成功）', () => {
    const stub = mkdtempSync(join(tmpdir(), 'vm-cleanup-cd-'))
    boxes.push(stub)
    const bashEnv = join(stub, 'bash-env.sh')
    const r = run(['r0', 'r1', 'r2'], {
      current: 'r2',
      keep: '1',
      liveCurrent: 'r2',
      bashEnv,
      before: (releases) => {
        // cd 是 Bash builtin，PATH stub 攔不到；只注入候選 r0 的失敗，其餘照常解析。
        // 用實體路徑比對，兼容 TMPDIR 前綴本身是 symlink 的環境。
        writeFileSync(
          bashEnv,
          `cd() {
  if [[ "$#" -eq 3 && "$1" == -P && "$2" == -- && "$3" == "${realpathSync(releases)}/r0" ]]; then
    printf '%s\\0' "$@" >> "${stub}/cd-args"
    return 9
  fi
  builtin cd "$@"
}\n`
        )
        for (const name of ['r0', 'r1', 'r2'])
          writeFileSync(join(releases, name, 'dist', 'sentinel'), name)
      },
    })
    // 驗精確 argv 與單次呼叫；若 production 繞過注入，不能靜默變成另一種測試。
    expect(readFileSync(join(stub, 'cd-args'), 'utf8').split('\0')).toEqual([
      '-P',
      '--',
      join(realpathSync(r.releases), 'r0'),
      '',
    ])
    expect(r.status, r.stderr).toBe(75)
    expect(r.stderr).toContain(`解析不出 release 路徑 '${join(r.releases, 'r0')}'`)
    expect(r.stderr).toContain('cleanup 不完整')
    expect(readdirSync(r.releases).sort()).toEqual(['r0', 'r2'])
    for (const name of ['r0', 'r2'])
      expect(readFileSync(join(r.releases, name, 'dist', 'sentinel'), 'utf8')).toBe(name)
    expect(readFileSync(join(r.target, 'current', 'dist', 'sentinel'), 'utf8')).toBe('r2')
  })
  it('F5 對照：受保護的比保留數多 → 合法、rc 0', () => {
    const r = run(['r0', 'r1', 'r2'], { current: 'r2', previous: 'r1', keep: '1', extra: ['r0'] })
    expect(r.status, r.stderr).toBe(0)
    expect(r.left).toEqual(['r0', 'r1', 'r2'])
  })

  it('F6：舊版 prune——既有 release 名字排在新 timestamp 之後（zz-future）、KEEP=1 → 先看 current 還活著', () => {
    const box = mkdtempSync(join(tmpdir(), 'vm-legacy-order-'))
    boxes.push(box)
    const src = join(box, 'src')
    const target = join(box, 'target')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'index.html'), 'hi')
    for (const n of ['20260801000001', 'zz-future'])
      mkdirSync(join(target, 'releases', n, 'dist'), { recursive: true })
    const r = spawnSync('bash', [SCRIPT, src, target], {
      env: { ...process.env, KEEP_RELEASES: '1' },
      encoding: 'utf8',
    })
    expect(existsSync(join(target, 'current', 'dist', 'index.html'))).toBe(true)
    expect(r.status, String(r.stderr)).toBe(0)
    expect(String(r.stderr)).toContain('prune 想刪掉剛部署的 release')
  })
})
