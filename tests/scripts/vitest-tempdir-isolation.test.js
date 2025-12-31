// Gate：測試跑完不得在系統 tmp 留下東西。
//
// 2026-07-31 事故：jcv-dev runner 的 `/tmp` 累積到 135,469 個 entry、12G，
// 磁碟 100% 滿 → runner offline → main 的 job 在 `Install dependencies`
// 中途被砍、三支 PR 排隊到跑不動。
//
// ## 為什麼是 subprocess 行為驗收，不是一堆 source 斷言
//
// 這支的第一版有六條窄斷言（regex 驗接線、直接呼叫 exported cleanup、
// 驗 default 參數…）。Codex review 用一發 mutation 打穿全部六條：
//
//   if (process.env.CI !== 'true') {
//     _tempDirAfterAll(() => { removeFileTempRoot() })
//   }
//
// source regex 看到一模一樣的字樣、手動測試自己呼叫 cleanup、
// default binding 測試也自己呼叫——**而 runtime 根本沒註冊 hook**，6/6 全綠。
// 把 root 改建到 `process.cwd()` 也 6/6 綠，因為那條 location 斷言
// 從被測值反推 expected（`path.dirname(os.tmpdir())`）——tautological。
//
// source assertion 證明不了 reachability。所以改成：**spawn 一個 child
// vitest，跑完之後從外面看它的 root 還在不在**。一條就同時驗到
// hook 有註冊且 firing、無參數 cleanup 接到正確的 live root、
// 有內容的巢狀 tree 真的被遞迴刪掉。

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path, { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO = process.cwd()

/** child vitest 用的拋棄式工作區（config + fixture + 回報檔） */
let sandbox
/** 覆寫前的真系統 tmp——不能用本檔的 `os.tmpdir()`，那已經被 setup 換掉了 */
let systemTmp

function readSystemTmp() {
  // setup 覆寫 TMPDIR 之前把原值放進這個 env。不能改問 child process——
  // macOS 的 `/var/folders/...` 是 launchd 設在 TMPDIR 裡的，
  // 覆寫之後任何人都問不回來（會拿到 `/tmp`）。
  const value = process.env.VITEST_SYSTEM_TMPDIR
  if (!value) {
    throw new Error('tests/setup.js 沒有設 VITEST_SYSTEM_TMPDIR —— 私有 tmpdir 的接線壞了')
  }
  return value
}

/**
 * 跑一個 child vitest，回傳 fixture 回報的私有 root 路徑。
 *
 * fixture 只做兩件事：把 `os.tmpdir()`（＝setup 覆寫後的私有 root）寫到
 * 回報檔、在裡面放一棵有內容的巢狀目錄。child 結束後由呼叫端判斷 root 死活。
 */
function runChildVitest(label, tmpRoot = systemTmp, fault = null) {
  const reportPath = join(sandbox, `report-${label}.txt`)
  const fixturePath = join(sandbox, `${label}.test.mjs`)
  writeFileSync(
    fixturePath,
    [
      "import { mkdirSync, writeFileSync } from 'node:fs'",
      "import os from 'node:os'",
      "import path from 'node:path'",
      "import { expect, it } from 'vitest'",
      "import { readFileSync } from 'node:fs'",
      "it('回報私有 root 並在裡面留東西', () => {",
      '  const root = os.tmpdir()',
      `  writeFileSync(${JSON.stringify(reportPath)}, root)`,
      // marker 由 production 的 setup 寫出來，測試不自己組——自己組就變成
      // 「我猜它長這樣」而不是「它真的長這樣」（Codex review R3 第 3 條）。
      `  writeFileSync(${JSON.stringify(reportPath + '.marker')}, readFileSync(path.join(root, '.owner.json'), 'utf8'))`,
      // child 自己的 pid 也回報出來。沒有它，「marker 記的是 child 的 pid」
      // 這條斷言只能查「是整數而且不等於 gate 的 pid」——Qwen 把 marker 改成
      // `pid: 999999` 之後 12/12 全綠，名稱承諾的東西結構上驗不到（F4）。
      `  writeFileSync(${JSON.stringify(reportPath + '.pid')}, String(process.pid))`,
      "  const nested = path.join(root, 'a', 'b')",
      '  mkdirSync(nested, { recursive: true })',
      "  writeFileSync(path.join(nested, 'leaf.txt'), 'x')",
      '  expect(root).toBeTruthy()',
      '})',
    ].join('\n')
  )

  const configPath = join(sandbox, `vitest.${label}.config.mjs`)
  // 純物件 config，不 `import { defineConfig } from 'vitest/config'`——
  // config 檔在系統 tmp 底下，那裡沒有 node_modules，解析不到 vitest。
  writeFileSync(
    configPath,
    [
      'export default {',
      '  test: {',
      `    root: ${JSON.stringify(sandbox)},`,
      `    include: [${JSON.stringify(fixturePath)}],`,
      // fault preload 要排在 `tests/setup.js` **前面**：它得先把 fs／platform
      // 換掉，setup 才會走到被注入的那條路。
      //
      // 不用 `NODE_OPTIONS=--require`：那個時機太早，`process.platform` 一被改成
      // linux，vitest 自己的 rolldown 就去找 `@rolldown/binding-linux-arm64-gnu`
      // 而整個起不來（實測 Startup Error）。setupFiles 剛好在 vitest 起完之後。
      `    setupFiles: ${JSON.stringify([
        ...(fault ? [join(REPO, 'tests/fixtures/tempdir-fault-injection.cjs')] : []),
        join(REPO, 'tests/setup.js'),
      ])},`,
      "    environment: 'node',",
      '    globals: true,',
      '  },',
      '}',
    ].join('\n')
  )

  // child 的 env 要把 TMPDIR 還原成**真系統 tmp**。本 process 的 TMPDIR
  // 已經被自己的 setup 換成私有 root，直接繼承的話 child 會在那裡面
  // 建根、也只掃那裡——就不是「一次全新的 run」了。
  execFileSync('npx', ['vitest', 'run', '--config', configPath], {
    cwd: REPO,
    encoding: 'utf8',
    stdio: 'pipe',
    env: {
      ...process.env,
      TMPDIR: tmpRoot,
      TMP: tmpRoot,
      TEMP: tmpRoot,
      ...(fault ? { TEMPDIR_FAULT: fault } : {}),
    },
  })

  return readFileSync(reportPath, 'utf8').trim()
}

/**
 * 跟 `runChildVitest` 同一條路，但**預期它失敗**，回傳 exit code 與輸出。
 *
 * fault injection 用：namespace 掃不動、已驗明是自己的 root 刪不掉，
 * 這兩種都必須讓 run 非零退出而不是靜默變綠（Codex review R3 第 2 條）。
 */
function runChildVitestExpectingFailure(label, tmpRoot = systemTmp, fault = null) {
  try {
    runChildVitest(label, tmpRoot, fault)
  } catch (error) {
    return {
      status: error.status ?? 1,
      output: `${String(error.stdout ?? '')}\n${String(error.stderr ?? '')}`,
    }
  }
  return { status: 0, output: '' }
}

/** production 的 setup 實際寫出來的 marker（跑一次 child 拿回來） */
function productionMarker(label, tmpRoot = systemTmp) {
  const reportPath = join(sandbox, `report-${label}.txt`)
  const root = runChildVitest(label, tmpRoot)
  return {
    marker: JSON.parse(readFileSync(`${reportPath}.marker`, 'utf8')),
    childPid: Number(readFileSync(`${reportPath}.pid`, 'utf8').trim()),
    root,
    // child 已經結束，所以「它的私有 root 還在不在」就是清理有沒有生效。
    // 這件事跟拿 marker 是同一次 run，不必為它再開一次 vitest。
    rootStillThere: existsSync(root),
  }
}

describe('vitest tmpdir 隔離', () => {
  /** production 的 setup 實際寫出來的 marker 形狀（`beforeAll` 跑一次 child 取回） */
  let liveMarker
  /** beforeAll 那一次 child run 的結果（marker 來源 + lifecycle witness） */
  let firstRun

  beforeAll(() => {
    systemTmp = readSystemTmp()
    // sandbox 建在**系統** tmp 底下而不是本檔的私有 root：child 的 setup 會
    // 掃系統 tmp 回收孤兒，也會需要讀得到 config／fixture。
    sandbox = mkdtempSync(path.join(systemTmp, 'tempdir-gate-'))
    // 連取 marker 都用私有 root：共用 namespace 是別的測試檔正在用的東西。
    firstRun = withPrivateSystemTmp((tmpRoot) => productionMarker('marker', tmpRoot))
    liveMarker = firstRun.marker
  })

  afterAll(() => {
    rmSync(sandbox, { recursive: true, force: true })
  })

  it('child vitest 跑完之後，它的私有 root 不存在', () => {
    // 這一條取代原本的六條窄斷言。它會紅的情形包含：
    // hook 沒註冊（含被 `if (process.env.CI !== 'true')` 之類包住）、
    // 註冊了但沒接到 live root、接到了但沒遞迴刪。
    //
    // 用的是 `beforeAll` 那一次 child run——不另外開一次。每開一次都是一次
    // 完整 vitest 開機，CI 上平行跑時會把 CPU 吃光，讓有時間敏感斷言的
    // 檔案（`tests/agent-bridge/auth-tiers.test.mjs`）timeout（2026-08-01 實測）。
    expect(firstRun.root, 'child 沒有回報 root').toBeTruthy()
    expect(firstRun.rootStillThere, `child 結束後 ${firstRun.root} 還在——清理沒有生效`).toBe(false)
  })

  it('本檔自己的 os.tmpdir() 是私有的，且落在系統 tmp 底下', () => {
    const tmp = os.tmpdir()

    expect(
      path.basename(tmp),
      `os.tmpdir() 是 ${tmp} —— 沒有拿到私有 tmpdir，殘留會直接堆進系統 /tmp`
    ).toMatch(/^vitest-\d+-/)
    expect(process.env.TMPDIR).toBe(tmp)
    expect(process.env.TMP).toBe(tmp)
    expect(process.env.TEMP).toBe(tmp)

    // containment 的基準是**另一個 process 問到的**系統 tmp，不從被測值反推
    // ——原本寫 `path.dirname(os.tmpdir())`，那是拿被測值算 expected，
    // 於是把 root 建到 `process.cwd()` 也會通過（Codex review）。
    // 用 `path.relative` 而不是 `startsWith`：後者會讓 `/tmpfoo` 通過 `/tmp` 的檢查。
    const relative = path.relative(path.resolve(systemTmp), path.resolve(tmp))
    expect(
      Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative),
      `私有 root ${tmp} 不在系統 tmp ${systemTmp} 底下`
    ).toBe(true)

    // 上面那條的兩側**同源**：`systemTmp` 讀的是 `VITEST_SYSTEM_TMPDIR`，
    // 而那個 env 正是 `tests/setup.js` 自己從 `_systemTempRoot` 設出來的。
    // 把 `_systemTempRoot` 換成 `process.cwd()`，env 也跟著變，於是私有 root
    // 建在 git 工作樹裡而這條照樣綠（窮舉 sweep）。
    //
    // 所以另外釘一條**跟 setup.js 無關**的不變式：私有 root 絕對不能在 repo 裡。
    // 基準是 `process.cwd()`，這支測試自己就知道，不必問被測的那一方。
    const insideRepo = path.relative(path.resolve(REPO), path.resolve(tmp))
    expect(
      Boolean(insideRepo) && !insideRepo.startsWith('..') && !path.isAbsolute(insideRepo),
      `私有 root ${tmp} 建在 repo（${REPO}）裡面 —— 殘留會直接髒工作樹`
    ).toBe(false)
  })

  /**
   * 給這個測試一個**私有的 system tmp**，跑完清掉。
   *
   * 2026-08-01 CI 教訓：這幾條測試會把 `<systemTmp>/portfolio-vitest` 換成檔案、
   * 換成 symlink、chmod 掉——而 CI 上 vitest 是**多個測試檔平行跑**的，
   * 大家共用同一個 namespace。結果 `tests/agent-bridge/auth-tiers.test.mjs`
   * 撞 `ENOTDIR: not a directory, mkdir '/tmp/portfolio-vitest/vitest-…'`，
   * 一路炸到 server failed to start。本機單跑這一支看不到，因為沒有別人在跑。
   *
   * child 的 namespace 位置完全由它的 `TMPDIR` 決定（`_systemTempRoot = os.tmpdir()`），
   * 所以給它一個私有的 root 就徹底隔離，production code 不用開任何測試後門。
   *
   * @template T
   * @param {(tmpRoot: string) => T} fn
   * @returns {T}
   */
  function withPrivateSystemTmp(fn) {
    const tmpRoot = mkdtempSync(join(systemTmp, 'private-sys-tmp-'))
    try {
      return fn(tmpRoot)
    } finally {
      // 測試可能把權限改壞了，先修回來再刪，否則清不掉又留一坨。
      try {
        chmodSync(join(tmpRoot, 'portfolio-vitest'), 0o700)
      } catch {
        // 不存在或已經是檔案／symlink 都不影響下面的 force 刪除
      }
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  /** 一個確定已經不存在的 pid：跑一個 node 拿它的 pid，它結束後那個 pid 就不在了 */
  function deadPid() {
    return execFileSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
      encoding: 'utf8',
    }).trim()
  }

  /**
   * 種一個 root 進 namespace。
   *
   * marker 的形狀**取自 production 真的寫出來的那一份**（只換 pid），
   * 不是測試自己組。自己組的話，production 加了新欄位（例如 namespace
   * identity）而回收條件跟著變嚴時，這裡會繼續種舊形狀，測試就在測一個
   * 已經不存在的世界。
   *
   * @param {number|string} pid
   * @param {string} label
   * @param {object|null} [markerOverride] 傳 `null` 代表**完全不寫 marker**
   */
  function plantRoot(pid, label, markerOverride, tmpRoot = systemTmp) {
    const namespace = join(tmpRoot, 'portfolio-vitest')
    const root = join(namespace, `vitest-${pid}-${label}`)
    mkdirSync(join(root, 'nested'), { recursive: true })
    writeFileSync(join(root, 'nested', 'leaf.txt'), 'x')
    if (markerOverride !== null) {
      const marker = { ...liveMarker, pid: Number(pid), ...(markerOverride ?? {}) }
      writeFileSync(join(root, '.owner.json'), JSON.stringify(marker))
    }
    return root
  }

  /**
   * 一次 child run 把所有「該活／該死」的 root 一起判掉。
   *
   * 原本一條測試一次 `runChildVitest`，六條就是六次完整 vitest 開機。
   * CI 上這會把 CPU 吃光，讓平行跑的 `tests/agent-bridge/auth-tiers.test.mjs`
   * 這種有時間敏感斷言的檔案 timeout（2026-08-01 實測）。
   * sweep 本來就是「掃過整個 namespace 一次」，本來就該一次判完。
   */
  let sweepOutcome

  function runSweepOnce() {
    if (sweepOutcome) return sweepOutcome
    sweepOutcome = withPrivateSystemTmp((tmpRoot) => {
      const namespace = join(tmpRoot, 'portfolio-vitest')
      mkdirSync(namespace, { recursive: true })

      const planted = {
        // 該被回收的：owner 已經不存在
        orphan: plantRoot(deadPid(), 'orphanprobe', undefined, tmpRoot),
        // 該活下來的
        live: plantRoot(process.pid, 'liveprobe', undefined, tmpRoot),
        wrongTag: plantRoot(deadPid(), 'wrongtag', { tag: 'someone-else/setup.js' }, tmpRoot),
        legacyNoNs: plantRoot(deadPid(), 'legacy', { ns: undefined }, tmpRoot),
        noMarker: plantRoot(deadPid(), 'nomarker', null, tmpRoot),
        // probe 拿到非 ESRCH 錯誤的兩種：pid 1 → EPERM（CI 以 root 跑則無錯誤，
        // 兩種情形結論都是「活著」）；pid 2**31 → ERR_INVALID_ARG_TYPE（未知錯誤）
        eperm: plantRoot('1', 'eperm', undefined, tmpRoot),
        unknownErr: plantRoot(String(2 ** 31), 'unknownerr', undefined, tmpRoot),
      }
      const brokenMarker = join(namespace, `vitest-${deadPid()}-broken`)
      mkdirSync(brokenMarker, { recursive: true })
      writeFileSync(join(brokenMarker, '.owner.json'), '{ 這不是 JSON')
      planted.brokenMarker = brokenMarker

      runChildVitest('sweep', tmpRoot)

      return {
        survivors: Object.fromEntries(
          Object.entries(planted).map(([key, root]) => [key, existsSync(root)])
        ),
      }
    })
    return sweepOutcome
  }

  it('production 寫出來的 marker 就是那個形狀：exact tag + child 自己的 pid', () => {
    // 回收條件全靠這份 marker。如果 production 寫的跟回收端讀的對不上，
    // 要嘛全都不回收（洩漏），要嘛回收條件形同虛設——兩種都看不出來，
    // 因為沒有任何測試讀過 production 真的寫出去的內容（Codex review R3）。
    expect(liveMarker.tag).toBe('portfolio-dashboard/tests/setup.js')
    // child **回報的**自己的 pid，不是「整數而且不等於我的 pid」——後者是
    // Qwen 打穿的那條：把 marker 寫成 `pid: 999999` 也照樣綠（F4）。
    expect(liveMarker.pid, `marker 記的 pid 不是 child 的 ${firstRun.childPid}`).toBe(
      firstRun.childPid
    )
    expect(liveMarker.pid, 'child 的 pid 不該等於 gate 自己的').not.toBe(process.pid)
    expect(
      Object.prototype.hasOwnProperty.call(liveMarker, 'ns'),
      'marker 沒有 namespace identity —— 跨 PID namespace 共用 tmp 時會誤刪活的 root'
    ).toBe(true)
    expect(liveMarker.ns, 'ns 不該是 unknown —— 這台機器讀得到自己的 namespace').not.toBe('unknown')
  })

  it('上一輪被砍留下的孤兒，下一輪開跑時會被回收', () => {
    // 這條對到事故本身：`afterAll` 只在正常收尾時跑，CI cancel／worker OOM
    // 都留整棵（Codex 實測一次 cancellation 留下 58,654 entries／401MB）。
    expect(runSweepOnce().survivors.orphan, '孤兒沒有被下一輪回收').toBe(false)
  })

  it('不該碰的 root 一個都不能少：活的 owner、錯 tag、缺 ns、沒 marker、壞 marker、非 ESRCH', () => {
    // Codex review R2：reaper 的刪除授權要 fail-safe。他把 `_isProcessAlive`
    // 改成「成功 probe 也回 false」之後，當時的 gate 仍 3/3 綠——
    // **「live owner 不可侵犯」這條 invariant 根本沒被鎖住**。
    //
    // 第一版光憑 `vitest-<pid>-*` 這個**任何人都能造的名字**就取得 recursive
    // delete 權；marker 才是授權依據，而 marker 要驗 tag、要驗 namespace identity。
    const { survivors } = runSweepOnce()
    const shouldSurvive = ['live', 'wrongTag', 'noMarker', 'brokenMarker', 'eperm', 'unknownErr']
    const deleted = shouldSurvive.filter((key) => !survivors[key])

    expect(deleted, `這些不該被刪的 root 被刪了：${deleted.join(', ')}`).toEqual([])
  })

  it('缺 ns 的舊格式 root：這個平台沒有 namespace 概念就回收，有就不碰', () => {
    // 第一版一律不回收，理由寫成「刻意取捨」。Qwen 反駁得對（F5）：在
    // `'none'` 平台上（非 Linux）那些 root **可以證明**是安全的——整台機器
    // 只有一個 PID 空間——卻永久留著，那是把已知洩漏包裝成設計決定。
    // 而 2026-07-31 的事故就是 135,469 個殘留 entry 塞爆磁碟。
    const { survivors } = runSweepOnce()
    const platformHasNamespaces = process.platform === 'linux'

    expect(
      survivors.legacyNoNs,
      platformHasNamespaces
        ? 'Linux 上舊格式 root 可能來自別的 namespace，不該回收'
        : '這個平台只有一個 PID 空間，舊格式 root 可證明安全，應該回收'
    ).toBe(platformHasNamespaces)
  })

  it('自己讀不到 namespace 時，什麼都不回收', () => {
    // F1：第一版把「macOS，確定沒有隔離」跟「Linux container，`/proc` 讀不到」
    // 都存成 `null`，於是兩個讀不到的 container 會 `null === null` 通過回收條件，
    // 而跨 namespace 的 `kill(pid, 0)` 又回 ESRCH ——**互刪對方還活著的 root**。
    //
    // 用 preload 注入故障（裝成 linux + 讓 readlink 失敗）才到得了 unknown 那一格；
    // production code 不開任何測試後門。
    const outcome = withPrivateSystemTmp((tmpRoot) => {
      const orphan = plantRoot(deadPid(), 'nsunknown-orphan', undefined, tmpRoot)
      const alsoUnknown = plantRoot(deadPid(), 'nsunknown-peer', { ns: 'unknown' }, tmpRoot)
      runChildVitest('nsunknown', tmpRoot, 'ns-unknown')
      return { orphan: existsSync(orphan), peer: existsSync(alsoUnknown) }
    })

    expect(outcome.orphan, '自己都不知道在哪個 namespace，卻把別人的 root 刪了').toBe(true)
    expect(outcome.peer, '對方標明 unknown，仍然被刪了').toBe(true)
  })

  it('marker 寫不出去時，那個沒有 marker 的 root 不會被留下', () => {
    // F2：留著它就是留一個**誰也不敢回收**的目錄——沒有 marker 的 root 依設計
    // 一律不碰，於是它永遠不會消失。這正是這支 PR 要修的洩漏形狀，卻由
    // 修法自己製造。Qwen 的 mutation（拿掉那個 `rmSync`）當時 12/12 全綠。
    const outcome = withPrivateSystemTmp((tmpRoot) => {
      const result = runChildVitestExpectingFailure('markerfail', tmpRoot, 'marker-write-fails')
      const namespace = join(tmpRoot, 'portfolio-vitest')
      const leftovers = existsSync(namespace)
        ? readdirSync(namespace).filter((entry) => entry.startsWith('vitest-'))
        : []
      return { status: result.status, leftovers }
    })

    expect(outcome.status, 'marker 寫失敗卻回 0 —— 錯誤被吞掉了').not.toBe(0)
    expect(
      outcome.leftovers,
      `留下了沒有 marker 的 root：${outcome.leftovers.join(', ')} —— 它們永遠不會被回收`
    ).toEqual([])
  })

  it('收尾刪不掉私有 root 時整個 run 失敗，不是靜默留下', () => {
    // `removeFileTempRoot()` 的 catch 改回 swallow 之後，gate 全綠、run exit 0、
    // root 靜默留下（窮舉 sweep）——「清理失敗必須炸」那半根本沒有 witness，
    // 而那正是 2026-07-31 事故的形狀：清不掉又沒人知道，累積到磁碟滿。
    const outcome = withPrivateSystemTmp((tmpRoot) => {
      const result = runChildVitestExpectingFailure('cleanupfail', tmpRoot, 'cleanup-fails')
      const namespace = join(tmpRoot, 'portfolio-vitest')
      const leftovers = existsSync(namespace)
        ? readdirSync(namespace).filter((entry) => entry.startsWith('vitest-'))
        : []
      return { status: result.status, output: result.output, leftovers }
    })

    expect(outcome.status, `清理失敗卻回 0：\n${outcome.output.slice(0, 600)}`).not.toBe(0)
    expect(
      outcome.leftovers.length,
      '殘留是預期的（就是刪不掉才紅）；重點是 run 有沒有講出來'
    ).toBeGreaterThan(0)
  })

  it('既有的 namespace 就算是 0755 也會被收緊到 0700', () => {
    // 原本 sweep 在 namespace 建立之前跑，所以既有目錄永遠不會被
    // `mkdirSync(..., { mode })` 收緊——預建成 0755 就一直是 0755，
    // 而把 mode 從 0700 改成 0755 的 mutation 六條 gate 全綠（Codex review R3）。
    const permissions = withPrivateSystemTmp((tmpRoot) => {
      const namespace = join(tmpRoot, 'portfolio-vitest')
      mkdirSync(namespace, { recursive: true })
      chmodSync(namespace, 0o755)

      runChildVitest('tighten', tmpRoot)

      return statSync(namespace).mode & 0o777
    })

    expect(permissions, 'namespace 沒有被收緊到 0700').toBe(0o700)
  })

  it('chmod 靜默失效時整個 run 失敗 —— re-stat 那半有牙', () => {
    // `_ensureOwnedNamespace()` 在 chmod 之後再 lstat 一次，對不上就 throw。
    // 那段一直沒有 witness：我當時寫「本 repo 的 CI 上沒有 chmod 會靜默失效的
    // 檔案系統可以測」而降級成 best-effort defense。Codex 最終簽字指出那個理由
    // 不成立——不需要找一個 FAT 磁碟，注入讓 chmod no-op 就夠了。
    //
    // 預建一個 0755 的 namespace，再讓 chmod 假裝成功卻什麼都不做。
    // production 應該在 re-stat 時發現權限還是 0755 而拒絕往下走。
    const result = withPrivateSystemTmp((tmpRoot) => {
      const namespace = join(tmpRoot, 'portfolio-vitest')
      mkdirSync(namespace, { recursive: true })
      chmodSync(namespace, 0o755)
      return runChildVitestExpectingFailure('chmodnoop', tmpRoot, 'chmod-silently-noop')
    })

    expect(result.status, `chmod 靜默失效卻回 0：\n${result.output.slice(0, 600)}`).not.toBe(0)
    expect(result.output, '訊息沒講出是收不到 0700').toMatch(/收不到 0700/)
  })

  it('namespace 是 symlink 或不是目錄時，整個 run 失敗而不是照樣掃', () => {
    // sweep 前的 fail-closed。這兩種形狀下「namespace 底下的東西」根本不是
    // 我們以為的那些東西——symlink 會把 recursive delete 導到別人家去。
    //
    // 註：`readdirSync` 那條非 ENOENT rethrow 現在幾乎打不到了，因為
    // `_ensureOwnedNamespace` 會先把權限修回 0700（把 namespace chmod 成
    // 000 再跑，run 是綠的，因為它先被修好了）。真正「掃不安全」的條件
    // 已經前移到這裡，所以 witness 也放這裡。
    const asFile = withPrivateSystemTmp((tmpRoot) => {
      writeFileSync(join(tmpRoot, 'portfolio-vitest'), 'not a directory\n')
      return runChildVitestExpectingFailure('nsfile', tmpRoot)
    })

    const asSymlink = withPrivateSystemTmp((tmpRoot) => {
      const elsewhere = mkdtempSync(join(tmpRoot, 'ns-target-'))
      symlinkSync(elsewhere, join(tmpRoot, 'portfolio-vitest'))
      return runChildVitestExpectingFailure('nssymlink', tmpRoot)
    })

    expect(asFile.status, 'namespace 是普通檔案卻回 0').not.toBe(0)
    expect(asFile.output).toMatch(/不是目錄/)
    expect(asSymlink.status, 'namespace 是 symlink 卻回 0').not.toBe(0)
    expect(
      asSymlink.output,
      // 不能只比 /symlink/：child 的 config 檔名就叫 vitest.nssymlink.config.mjs，
      // 那個字串一定在輸出裡，比了等於沒比（拿掉 symlink 判斷後仍全綠實測過）。
      'symlink 被當成「不是目錄」擋下來 —— 訊息對讀的人是錯的方向'
    ).toMatch(/是 symlink/)
  })

  it('已驗明是自己的 root 刪不掉時整個 run 失敗', () => {
    // 授權判斷通過、`rmSync` 卻失敗的那一半。孤兒裡放一個 0500 的子目錄，
    // 遞迴刪除要 unlink 裡面的檔案就需要那個子目錄的寫權限 → EACCES。
    // namespace 本身的權限動不了這件事（`_ensureOwnedNamespace` 會把它修回 0700）。
    const result = withPrivateSystemTmp((tmpRoot) => {
      const orphan = plantRoot(deadPid(), 'undeletable', undefined, tmpRoot)
      const locked = join(orphan, 'locked')
      mkdirSync(locked, { recursive: true })
      writeFileSync(join(locked, 'pinned.txt'), 'x')
      chmodSync(locked, 0o500)
      try {
        return runChildVitestExpectingFailure('deletefail', tmpRoot)
      } finally {
        chmodSync(locked, 0o700)
      }
    })

    expect(result.status, '刪不掉卻回 0 —— 刪除失敗被吞掉了').not.toBe(0)
    expect(result.output, '錯誤訊息沒點名是哪個 root').toMatch(/undeletable/)
  })
})
