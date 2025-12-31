// runner hook 的行為 witness。
//
// 這兩支 hook 活在 VM 上、由 GitHub runner 執行，CI 本身**不會**跑到它們。
// 所以它們的正確性只能靠這裡驗——不驗的話，改壞了要等下一次真的洩漏才知道，
// 而下一次洩漏的成本已經量過：一顆核心、40 小時、沒有人會講。
//
// 兩支的 exit code 語意刻意相反，這也是最容易被後人「順手統一」而改壞的地方：
//   - job-completed：**永遠 exit 0**（清理失敗不該讓已跑完的 job 變紅）
//   - job-started：**有 marker 就 exit 1**（那是「回收失敗」唯一會被看見的出口）
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const REPO = process.cwd()
const COMPLETED = path.join(REPO, 'deploy/actions-runner/job-completed-cleanup.sh')
const GUARD = path.join(REPO, 'deploy/actions-runner/job-started-guard.sh')

const runSh = (script, env = {}) => {
  try {
    const stdout = execFileSync('bash', [script], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })
    return { code: 0, out: stdout }
  } catch (error) {
    return { code: error.status ?? -1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` }
  }
}

const withRunner = (fn) => {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-'))
  mkdirSync(path.join(root, '_work/repo'), { recursive: true })
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('job-started-guard —— 回收失敗時擋下一個 job', () => {
  it('沒有 marker 目錄 → 放行（環境不如預期不得擋人）', () => {
    withRunner((root) => {
      const r = runSh(GUARD, { RUNNER_WORKSPACE: path.join(root, '_work/repo') })
      expect(r.code, `無 marker 卻擋了：${r.out}`).toBe(0)
    })
  })

  it('marker 目錄存在但是空的 → 放行', () => {
    withRunner((root) => {
      mkdirSync(path.join(root, '_work/.leak-markers'), { recursive: true })
      const r = runSh(GUARD, { RUNNER_WORKSPACE: path.join(root, '_work/repo') })
      expect(r.code, `空目錄卻擋了：${r.out}`).toBe(0)
    })
  })

  it('有 marker → exit 1，且訊息要講得出怎麼解除', () => {
    withRunner((root) => {
      const dir = path.join(root, '_work/.leak-markers')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        path.join(dir, '30743201699.json'),
        `${JSON.stringify({ run_id: '30743201699', survivors: [{ pid: '2731521' }] })}\n`,
      )
      const r = runSh(GUARD, { RUNNER_WORKSPACE: path.join(root, '_work/repo') })

      expect(r.code, 'marker 存在卻放行了——那就等於沒有偵測').toBe(1)
      // 沒有解除步驟的話，下一個人會直接把 hook 拔掉，比不擋還糟
      expect(r.out).toContain('怎麼解除')
      expect(r.out).toContain('rm ')
      expect(r.out).toContain('2731521')
      // 要提醒別誤殺 production
      expect(r.out).toContain('/var/www/app/current')
    })
  })
})

describe('job-completed-cleanup —— 永遠不得讓已跑完的 job 變紅', () => {
  it('腳本結尾是 exit 0，且沒有其他非 0 出口', () => {
    const src = readFileSync(COMPLETED, 'utf8')
    // 這條刻意寫死。有人若把它改成「回收失敗就 exit 1」，兩件事會同時發生：
    //   1. 已經跑完的 job 被標紅，看起來像測試壞了，實際上是清理沒清乾淨
    //   2. leak marker + pre-job guard 那條路被架空
    expect(src.trimEnd().endsWith('exit 0')).toBe(true)
    const nonZeroExits = src.match(/^\s*exit\s+[1-9]/gm) ?? []
    expect(nonZeroExits, `出現非 0 exit：${nonZeroExits.join(', ')}`).toEqual([])
  })

  // ⚠️ 上面那條是 **source assertion**：它只讀檔案，看到結尾是 `exit 0` 就過。
  // 2026-09-03 那五次事故裡它一直是綠的，而現場每個 job 都被這支 hook 標成失敗——
  // 因為 runner 用 `bash --noprofile --norc -e -o pipefail` 叫它，`-e` 讓它在到達
  // 那個 `exit 0` **之前**就中止了。source 斷言證明不了 reachability（issue #1088）。
  //
  // 所以這裡真的用 runner 的那組 flag 跑一次，並讓其中一個 best-effort 步驟失敗，
  // 從外面看它的 exit code。
  // ⚠️ 上面那條是 **source assertion**：它只讀檔案，看到結尾是 `exit 0` 就過。
  // 2026-09-03 那六次事故裡它一直是綠的，而現場每個 job 都被這支 hook 標成失敗——
  // 因為 runner 用 `bash --noprofile --norc -e -o pipefail` 叫它，`-e` 讓它在到達
  // 那個 `exit 0` **之前**就中止了。source 斷言證明不了 reachability（issue #1088）。
  describe('runtime witness —— 用 runner 的 flag 真的跑一次', () => {
    // ⚠️ 第一版只 stub 了 `find`，結果**兩側都沒碰到它**（Codex R67 · C4 實測，
    // 我自己複驗：fixed 與 mutant 的 stub 命中數都是 0）：
    //   · fixed 版 exit 0，是因為 `set +e` 吞掉了「這台機器沒有 timeout」
    //   · mutant 版 exit 64，是因為先死在 BSD `df` 不吃 `--output=avail`
    // 兩邊都是**以錯誤理由**通過／失敗。所以現在把腳本會用到的外部指令全部 stub 掉，
    // 並且**斷言 sentinel 真的被寫過**——沒命中就代表這條測試什麼都沒測到。
    function makeStubDir({ findExit = 73 } = {}) {
      const dir = mkdtempSync(path.join(tmpdir(), 'hook-stub-'))
      const sentinel = path.join(dir, 'sentinel')
      // df：固定回一個遠高於 low-water 的值，避免走進低水位分支
      writeFileSync(path.join(dir, 'df'), '#!/bin/sh\necho "Avail"\necho "99G"\n')
      // timeout：把第一個參數（秒數）丟掉，直接執行後面的指令
      writeFileSync(path.join(dir, 'timeout'), '#!/bin/sh\nshift\nexec "$@"\n')
      // find：寫 sentinel、印可辨識的錯誤、以指定碼結束
      writeFileSync(
        path.join(dir, 'find'),
        `#!/bin/sh\necho ran >> "${sentinel}"\necho "find: stub failure" >&2\nexit ${findExit}\n`
      )
      for (const n of ['df', 'timeout', 'find']) chmodSync(path.join(dir, n), 0o755)
      return { dir, sentinel }
    }

    /** 用 runner 的那組 flag 跑指定的 hook 檔。 */
    function runHook(hookPath, stubDir) {
      const runnerRoot = mkdtempSync(path.join(tmpdir(), 'hook-runner-'))
      mkdirSync(path.join(runnerRoot, '_work', '_temp'), { recursive: true })
      const r = spawnSync(
        '/bin/bash',
        ['--noprofile', '--norc', '-e', '-o', 'pipefail', hookPath],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${stubDir}:${process.env.PATH ?? ''}`,
            RUNNER_ROOT: runnerRoot,
            GITHUB_WORKSPACE: '',
          },
        }
      )
      rmSync(runnerRoot, { recursive: true, force: true })
      return { ...r, out: `${r.stdout}${r.stderr}` }
    }

    const stubRan = (sentinel) => (existsSync(sentinel) ? readFileSync(sentinel, 'utf8').trim().split('\n').length : 0)

    it('best-effort 步驟失敗時仍然 exit 0，而且跑到最後一行', () => {
      const { dir, sentinel } = makeStubDir()
      try {
        const r = runHook(COMPLETED, dir)
        // ⚠️ 先斷言「要它失敗的那個指令真的跑了」。少了這一條，
        // 下面兩個斷言可能只是「它根本沒走到那一步」。
        expect(stubRan(sentinel), 'stub find 沒有被呼叫到 —— 這條測試什麼都沒測到').toBeGreaterThan(0)
        expect(r.out).toContain('find: stub failure')
        // 「跑到最後一行」比「exit 0」更強：exit 0 也可能是它根本沒往下走。
        expect(r.out).toContain('[job-completed-cleanup] done ·')
        expect(r.status).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it('清理失敗要留下可讀的一行，不能被 /dev/null 吞掉', () => {
      const { dir, sentinel } = makeStubDir()
      try {
        const r = runHook(COMPLETED, dir)
        expect(stubRan(sentinel)).toBeGreaterThan(0)
        expect(r.out).toContain('[job-completed-cleanup] sweep: ')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it('清理沒有正常結束時，不得宣稱 swept —— 要說出 rc', () => {
      const { dir, sentinel } = makeStubDir()
      try {
        const r = runHook(COMPLETED, dir)
        expect(stubRan(sentinel)).toBeGreaterThan(0)
        // ⚠️ 舊版無條件印 `swept /tmp`，連 silent timeout（rc=124）都會被報告成完成。
        // 那是把失敗說成事實。
        expect(r.out).not.toContain('swept /tmp (user-owned, >24h)')
        expect(r.out).toContain('sweep /tmp 沒有正常結束（rc=73）')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    // 校準：把 `set +e` 拿掉，同一個情境必須變紅——而且要**紅在同一個地方**。
    it('mutation tooth：拿掉 set +e 之後，同一個情境會 exit 非 0 且走不到最後一行', () => {
      const { dir, sentinel } = makeStubDir()
      const mutDir = mkdtempSync(path.join(tmpdir(), 'hook-mut-'))
      const mutated = path.join(mutDir, 'cleanup.sh')
      try {
        const src = readFileSync(COMPLETED, 'utf8')
        expect(src).toContain('\nset +e\n')
        writeFileSync(mutated, src.replace('\nset +e\n', '\n'))
        chmodSync(mutated, 0o755)
        const r = runHook(mutated, dir)
        // 同樣要先證明它走到了那個 failing 指令，否則「紅」可能紅在別的地方
        expect(stubRan(sentinel), 'mutant 沒有跑到 stub find —— 那它的紅跟 set +e 無關').toBeGreaterThan(0)
        expect(r.status).not.toBe(0)
        expect(r.out).not.toContain('[job-completed-cleanup] done ·')
      } finally {
        rmSync(dir, { recursive: true, force: true })
        rmSync(mutDir, { recursive: true, force: true })
      }
    })
  })

  it('有接上 reaper，且沒有用 pkill 之類的無差別殺法', () => {
    const src = readFileSync(COMPLETED, 'utf8')
    expect(src).toContain('runner-reap-leaked-processes.mjs')
    // 這台 VM 上有 production 的 PM2 行程（agent-bridge / jcv-api / jcv-deploy-webhook）
    // 與測試行程**同名**。無差別殺法會砍到 production。
    //
    // ⚠ 只看**非註解行**：腳本註解裡本來就寫著「禁止在這裡寫 pkill node」，
    // 拿整份原始碼做 not.toContain 會被自己的禁令文字打到。
    // （同一型的坑先前也踩過：ci.yml 註解裡的 `branches: [main]` 反面教材。）
    const effective = src
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n')
    for (const forbidden of ['pkill', 'killall', 'pgrep']) {
      expect(effective, `出現無差別殺法：${forbidden}`).not.toContain(forbidden)
    }
  })

  it('兩支都是可執行檔', () => {
    for (const f of [COMPLETED, GUARD]) {
      // hook 不可執行的話 runner 會靜默跳過——那是最糟的失敗模式：看起來裝了，實際沒跑
      expect((statSync(f).mode & 0o111) !== 0, `${path.basename(f)} 沒有執行權限`).toBe(true)
    }
  })
})

describe('job-started-guard —— 外層的 -e 不得讓它擋掉整個 job', () => {
  // ⚠️ 這支的契約 #2 是「自己絕不因為讀不到東西而紅（fail-safe on unknown）」，
  // 但它跟 completed hook 有同型的 inherited-`-e` 問題（Codex R67 · C3）：
  // runner 用 `bash -e -o pipefail` 叫它，而 `set -uo pipefail` 關不掉 e。
  // 差別在後果更嚴重——pre-job hook 非零會**擋掉整個 job**。
  const STARTED_HOOK = path.join(REPO, 'deploy/actions-runner/job-started-guard.sh')

  function makeGuardEnv() {
    const stub = mkdtempSync(path.join(tmpdir(), 'guard-stub-'))
    const sentinel = path.join(stub, 'sentinel')
    writeFileSync(
      path.join(stub, 'find'),
      `#!/bin/sh\necho ran >> "${sentinel}"\necho "find: boom" >&2\nexit 73\n`
    )
    chmodSync(path.join(stub, 'find'), 0o755)
    // ⚠️ marker 目錄要**真的解得出來**。第一次校準時 `RUNNER_WORKSPACE` 指到不存在的
    // 目錄，`[ -d ".../../.leak-markers" ]` 直接為假 → 兩側都在 find 之前就 exit 0，
    // 那條校準什麼都沒測到。
    const ws = mkdtempSync(path.join(tmpdir(), 'guard-ws-'))
    mkdirSync(path.join(ws, 'x'), { recursive: true })
    mkdirSync(path.join(ws, '.leak-markers'), { recursive: true })
    return { stub, sentinel, workspace: path.join(ws, 'x'), wsRoot: ws }
  }

  function runGuard(hookPath, env) {
    const r = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', hookPath], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${env.stub}:${process.env.PATH ?? ''}`, RUNNER_WORKSPACE: env.workspace },
    })
    return { ...r, out: `${r.stdout}${r.stderr}` }
  }

  it('marker 掃描失敗時放行（exit 0），不得擋掉 job', () => {
    const env = makeGuardEnv()
    try {
      const r = runGuard(STARTED_HOOK, env)
      expect(
        existsSync(env.sentinel) ? readFileSync(env.sentinel, 'utf8').trim().length : 0,
        'stub find 沒被呼叫到 —— 這條測試什麼都沒測到'
      ).toBeGreaterThan(0)
      expect(r.status).toBe(0)
    } finally {
      rmSync(env.stub, { recursive: true, force: true })
      rmSync(env.wsRoot, { recursive: true, force: true })
    }
  })

  it('mutation tooth：拿掉 set +e 之後，同一個情境會擋掉 job', () => {
    const env = makeGuardEnv()
    const mutDir = mkdtempSync(path.join(tmpdir(), 'guard-mut-'))
    const mutated = path.join(mutDir, 'guard.sh')
    try {
      const src = readFileSync(STARTED_HOOK, 'utf8')
      expect(src).toContain('\nset +e\n')
      writeFileSync(mutated, src.replace('\nset +e\n', '\n'))
      chmodSync(mutated, 0o755)
      const r = runGuard(mutated, env)
      expect(
        existsSync(env.sentinel) ? readFileSync(env.sentinel, 'utf8').trim().length : 0
      ).toBeGreaterThan(0)
      expect(r.status).not.toBe(0)
    } finally {
      rmSync(env.stub, { recursive: true, force: true })
      rmSync(env.wsRoot, { recursive: true, force: true })
      rmSync(mutDir, { recursive: true, force: true })
    }
  })
})

describe('兩支 hook 的 exit 語意刻意相反 —— 不要被「統一」掉', () => {
  it('completed 非阻塞、started 阻塞，這個不對稱要有註解解釋', () => {
    const completed = readFileSync(COMPLETED, 'utf8')
    const guard = readFileSync(GUARD, 'utf8')
    expect(completed).toMatch(/永遠\s*exit 0|仍然\*\*永遠\*\* exit 0/)
    expect(guard).toMatch(/刻意相反|fail-closed|阻塞/)
    // 交叉指認：兩邊都要提到對方，否則只讀一支的人會以為它寫錯了
    expect(completed).toContain('job-started-guard')
    expect(guard).toContain('job-completed')
  })
})
