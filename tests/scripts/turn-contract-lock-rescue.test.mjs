// @ts-check
//
// **上一輪的修法自己造出來的洞**：鎖會永久卡死，而且沒有救援路徑。
//
// 2026-08-28 複審（PR #1035 head `c241caa4`）實測：
//
//   node -e "setTimeout(()=>{},60000)" &        # 一個活著的、無關的 process
//   printf $! > $R/s.json.lock                  # pid 重用之後的鎖就長這樣
//   touch -t 202001010000 $R/s.json.lock        # 放了很久很久
//   → add / terminal / clear / init --goal x --force  全部 rc=2
//
// 修法前**根本沒有鎖**，所以這個卡死不是原本就在的，是我加鎖時造的：
//   - `reapStaleLock` 的判準是「持有者還活著嗎」，pid 被重用就永遠是「活著」，
//     `staleMs` 那條時間分支在 production 走不到（等於死參數）；
//   - `clear` 與 `init --force` 也都在鎖後面，CLI 沒有任何救援指令；
//   - 唯一的出路是人工 `rm` 一個沒有寫進任何文件的路徑。
//
// 這一組釘的是**修好之後的行為**：鎖在**一般情況**下會過期、有逃生口、
// hook 路徑不會安靜地多等 3 秒，而互斥本身沒有被放寬。
//
// **「一般情況」這四個字是必要的**（2026-08-28 複審 F1）：過期判定用的是鎖檔的
// mtime，mtime 在未來就永遠不算過期；而且「回收」只在有下一個 writer 來搶時才發生。
// 所以真正保證解得開的是 `unlock` 那條逃生口，不是壽命上限。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { HOOK_LOCK_TIMEOUT_MS, withContractLock } from '../../scripts/lib/turn-contract-store.mjs'

const CLI = join(process.cwd(), 'scripts/turn-contract.mjs')
const AUTOSTART = join(process.cwd(), 'scripts/turn-contract-autostart.mjs')
const GUARD = join(process.cwd(), 'scripts/claude-stop-guard.mjs')
const HOLDER = join(process.cwd(), 'tests/fixtures/contract-lock-holder.mjs')

/** @type {string[]} */
const boxes = []
/** @type {import('node:child_process').ChildProcess[]} */
const strays = []

afterAll(() => {
  for (const p of strays) {
    try {
      p.kill('SIGKILL')
    } catch {
      /* 已經結束了 */
    }
  }
  for (const b of boxes) rmSync(b, { recursive: true, force: true })
})

const session = (id) => {
  const root = mkdtempSync(join(tmpdir(), 'tc-rescue-'))
  boxes.push(root)
  const run = (args, env = {}) =>
    spawnSync('node', [CLI, ...args], {
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, CLAUDE_CODE_SESSION_ID: id, ...env },
      encoding: 'utf8',
    })
  const file = join(root, `${id}.json`)
  return { root, run, file, lock: `${file}.lock`, read: () => JSON.parse(readFileSync(file, 'utf8')) }
}

/** 一個活著、但跟這把鎖毫無關係的 process —— 也就是「pid 被重用」的樣子。 */
const liveStranger = () => {
  const p = spawn('node', ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  strays.push(p)
  return p.pid
}

const ageLock = (lock, ms) => {
  const when = new Date(Date.now() - ms)
  utimesSync(lock, when, when)
}

describe('鎖在一般情況下會過期：pid 重用不再永久卡死（複審 BLOCKER 1）', () => {
  it('活著的無關 pid + 鎖比 staleMs 舊 → 搶得到，CLI 自己好起來', () => {
    const s = session('expired')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(liveStranger()))
    ageLock(s.lock, 60_000) // 遠超過預設 30s

    const r = s.run(['add', 'W1', 'x'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '500' })
    expect(r.status, `過期的鎖仍然把 CLI 卡死：${r.stdout}${r.stderr}`).toBe(0)
    expect(s.read().items.map((i) => i.id)).toEqual(['W1'])
  })

  it('同一把鎖**還沒過期**時仍然擋得住（互斥沒有被放寬）', () => {
    const s = session('fresh')
    s.run(['init', '--goal', 'g'])
    const before = readFileSync(s.file, 'utf8')
    writeFileSync(s.lock, String(liveStranger())) // mtime = 現在

    const r = s.run(['add', 'W1', 'x'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })
    expect(r.status, '新鮮的鎖被搶走了 —— 互斥破了').not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toMatch(/CONTRACT_LOCK_TIMEOUT/u)
    expect(readFileSync(s.file, 'utf8'), 'contract 被動到了').toBe(before)
  })

  it('`staleMs` 是活的參數：調大就不准搶（用 opts 注入，不是環境變數）', () => {
    // R16 這條是用 `CLAUDE_TURN_CONTRACT_LOCK_STALE_MS` 兩個方向各跑一次 CLI。
    // R17 把那個環境變數刪了（見下一條），所以「參數是活的」改用 opts 注入驗——
    // 短壽命那一側由上面那條（預設 30s + 60 秒舊的鎖）負責，兩側仍然都有 witness。
    const s = session('stale-opts')
    const file = join(s.root, 'opts.json')
    writeFileSync(`${file}.lock`, String(liveStranger()))
    ageLock(`${file}.lock`, 60_000)

    expect(
      () => withContractLock(file, () => 'never', { lockStaleMs: 365 * 24 * 3600 * 1000, lockTimeoutMs: 200 }),
      'staleMs 注入成一年，60 秒的鎖卻被判過期'
    ).toThrow(/CONTRACT_LOCK_TIMEOUT/u)
    expect(withContractLock(file, () => 'got', { lockStaleMs: 1000, lockTimeoutMs: 200 })).toBe('got')
  })

  it('`CLAUDE_TURN_CONTRACT_LOCK_STALE_MS` **不再有效** —— 會靜默掉資料的旋鈕不給人調', () => {
    // ⚠️ 這條釘的是一個**刻意的移除**，不是行為需求。R16 把 staleMs 接上環境變數
    // 並在 CLI 檔頭 / HOOKS-INSTALL / decision 三處寫成「使用者可調」。實測八個
    // 並行 `add`，只改這一個值：staleMs=0 → 落地 4/8、5/8 而子行程 rc **全部 0**；
    // 預設 30000 → 8/8。把「讓並行寫入互相蓋掉」的開關交給正在慌張的人是反的。
    // 有人把 env 讀取加回去，這條會紅——請先讀 store 的 `LOCK_STALE_MS` 註解。
    const s = session('stale-env-dead')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(liveStranger())) // 新鮮的鎖：預設 30s 之內不得被搶

    const r = s.run(['add', 'W1', 'x'], {
      CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300',
      CLAUDE_TURN_CONTRACT_LOCK_STALE_MS: '0', // 若這個變數還活著，鎖會立刻被判過期
    })
    expect(r.status, 'STALE_MS 環境變數又被接回去了 —— 它會讓並行寫入靜默互蓋').not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toMatch(/CONTRACT_LOCK_TIMEOUT/u)
  })

  it('鎖過期被搶走之後，原持有者收工不得刪掉**別人的**鎖', () => {
    // 這是「時間到就能搶」帶來的新風險，也是修法可能自己造出來的下一個洞：
    // 舊持有者的 finally 若無條件 rm，就會把接手者的鎖刪掉。
    const s = session('token')
    const lock = join(s.root, 'x.json.lock')
    let observed = ''
    withContractLock(join(s.root, 'x.json'), () => {
      // 模擬「我的鎖過期被別人搶走」：鎖檔已經是別人的了
      writeFileSync(lock, '999999 someone-else')
      observed = readFileSync(lock, 'utf8')
    })
    expect(observed, '前置條件沒成立').toBe('999999 someone-else')
    expect(existsSync(lock), '收工時把接手者的鎖刪掉了').toBe(true)
    expect(readFileSync(lock, 'utf8')).toBe('999999 someone-else')
    rmSync(lock)
  })
})

describe('逃生口：卡住的鎖有指令救得回來（複審 BLOCKER 1）', () => {
  it('`unlock` 打得掉活著的持有者留下的鎖，並印出原持有者', () => {
    const s = session('unlock')
    s.run(['init', '--goal', 'g'])
    const pid = String(liveStranger())
    writeFileSync(s.lock, pid)

    const r = s.run(['unlock'])
    expect(r.status, `unlock 失敗：${r.stdout}${r.stderr}`).toBe(0)
    expect(r.stdout, 'unlock 沒說原本是誰持有').toContain(pid)
    expect(existsSync(s.lock), 'unlock 之後鎖還在').toBe(false)
    expect(s.run(['add', 'W1', 'x']).status, 'unlock 之後仍然寫不進去').toBe(0)
  })

  it('`unlock` 自己不上鎖 —— 逃生口不能在它要逃的那個鎖後面', () => {
    const s = session('unlock-nolock')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(liveStranger()))
    // 超短 timeout：`unlock` 如果自己要先拿鎖，這裡一定失敗
    const r = s.run(['unlock'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '1' })
    expect(r.status, 'unlock 自己也去搶鎖了').toBe(0)
    expect(existsSync(s.lock)).toBe(false)
  })

  it('沒有鎖時 `unlock` 不是錯誤（誤報側：救援指令不該嚇人）', () => {
    const s = session('unlock-none')
    s.run(['init', '--goal', 'g'])
    const r = s.run(['unlock'])
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/沒有鎖/u)
  })

  // 2026-08-28 R17：R16 的 `--break-lock`（掛在每一個寫入指令上）**刪掉了**，
  // 逃生口只剩 `unlock` + 重跑。理由見下面那條 known-gap 測試：`parseArgs` 的
  // 布林旗標語意會把 `--break-lock` 後面的 positional 吃掉，而那是使用者慌張時
  // 會打的那一行。兩步驟比一步驟麻煩，但它不會靜默寫錯東西。
  it.each([
    ['clear', ['clear']],
    ['init --force', ['init', '--goal', 'new', '--force']],
  ])('卡住的鎖：`unlock` 之後 `%s` 就跑得動（兩步驟的逃生口）', (_why, args) => {
    const s = session(`rescue-${args[0]}`)
    s.run(['init', '--goal', 'old'])
    s.run(['add', 'W1', 'x'])
    writeFileSync(s.lock, String(liveStranger()))

    const blocked = s.run(args, { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })
    expect(blocked.status, '沒有先 unlock 就自己把別人的鎖打掉了（逃生口不得變成預設）').not.toBe(0)

    expect(s.run(['unlock']).status).toBe(0)
    const r = s.run(args, { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })
    expect(r.status, `unlock 之後仍然被擋：${r.stdout}${r.stderr}`).toBe(0)
    expect(existsSync(s.lock), '收工後鎖檔還在').toBe(false)
  })

  // ── 2026-08-28 R17：已知缺口，**釘住現況** ──────────────────────────
  //
  // R16 在三個地方寫「任何鎖最遲 staleMs 之後**一定**可以搶」「所以**不會永久
  // 卡死**」。那是無條件寫法，而年齡是 `Date.now() - mtime`：mtime 在未來就永遠
  // 不算過期（時鐘往回調 / NFS skew 都到得了）。這一輪把那三句話改小，並用這條
  // 測試釘住現況——**這不是想要的行為**，是「目前只有 unlock 救得回來」。
  // 有人真的讓它自癒，這條會紅，他會被迫先來讀這一段。
  it('已知缺口：鎖檔 mtime 在未來 → 等多久都搶不到（只有 `unlock` 救得回來）', () => {
    const s = session('future-mtime')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(liveStranger()))
    ageLock(s.lock, -600_000) // mtime = 現在 + 600s

    const stuck = s.run(['add', 'W1', 'x'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })
    expect(stuck.status, '未來 mtime 的鎖被回收了 —— 這個缺口關掉了，改成正向斷言').not.toBe(0)
    expect(`${stuck.stdout}${stuck.stderr}`).toMatch(/CONTRACT_LOCK_TIMEOUT/u)

    // 救援路徑確實存在（跟第一輪「完全沒有救援」不同，所以這是缺口不是 blocker）
    expect(s.run(['unlock']).status, 'unlock 也救不回來 —— 那就真的是永久卡死了').toBe(0)
    expect(s.run(['add', 'W1', 'x']).status).toBe(0)
  })

  it('鎖 timeout 的訊息要告訴使用者怎麼自救（不然「只能人工 rm」沒人知道）', () => {
    const s = session('hint')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(liveStranger()))
    const r = s.run(['add', 'W1', 'x'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '200' })
    const msg = `${r.stdout}${r.stderr}`
    expect(msg, '沒說鎖會自動過期').toMatch(/過期/u)
    expect(msg, '沒告訴使用者 unlock 這條路').toMatch(/unlock/u)
  })
})

describe('鎖檔內容是產品寫的（複審：mutant N3 兩側都綠）', () => {
  it('真的持有者寫進鎖檔的第一個欄位是它自己的 pid', () => {
    const s = session('content')
    const file = join(s.root, 'held.json')
    const child = spawn('node', [HOLDER, file, '2500'], { stdio: 'ignore' })
    strays.push(child)

    // 輪詢鎖檔：pipe 上的 stdout 是非同步的，不能拿它當「已經拿到鎖」的訊號
    const lock = `${file}.lock`
    let raw = ''
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      try {
        raw = readFileSync(lock, 'utf8')
        if (raw.trim()) break
      } catch {
        /* 還沒建出來 */
      }
      spawnSync('node', ['-e', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)'])
    }
    expect(raw.trim(), '鎖檔一直沒有內容 —— 持有者沒把自己寫進去，別人就判不出它死了沒').not.toBe('')
    expect(Number(raw.trim().split(/\s+/u)[0]), '鎖檔裡的 pid 不是真正的持有者').toBe(child.pid)
    child.kill('SIGKILL')
  }, 15000)
})

describe('臨界區裡 process.exit 之後鎖要被收掉（複審：mutant M5 / M6 兩側都綠）', () => {
  it('`add` 撞到重複 id（鎖內 process.exit(2)）之後不留鎖檔', () => {
    const s = session('exit-hook')
    s.run(['init', '--goal', 'g'])
    expect(s.run(['add', 'W1', '第一筆']).status).toBe(0)

    const dup = s.run(['add', 'W1', '又一次'])
    expect(dup.status, '重複 id 竟然成功了 —— 前置條件沒成立').not.toBe(0)
    expect(
      existsSync(s.lock),
      '鎖洩漏了：`fail()` 走 process.exit()，會跳過 finally，只有 exit hook 收得到',
    ).toBe(false)

    // 誤報側：下一個指令必須照常做得完
    expect(s.run(['add', 'W2', 'x']).status).toBe(0)
  })
})

describe('鎖的其他保證（複審：這幾條的 mutant 兩側都綠）', () => {
  it('不可重入：自己等自己會立刻炸，不會靜靜地等到 timeout', () => {
    const s = session('reentrant')
    const file = join(s.root, 'r.json')
    expect(() =>
      withContractLock(file, () => {
        withContractLock(file, () => 'never')
      }),
    ).toThrow(/CONTRACT_LOCK_REENTRANT/u)
    expect(existsSync(`${file}.lock`), '炸完之後鎖沒收').toBe(false)
  })

  it('目錄還不存在時也拿得到鎖（withContractLock 自己建目錄）', () => {
    const s = session('mkdir')
    const file = join(s.root, 'nested', 'deep', 'c.json')
    expect(withContractLock(file, () => 'ok')).toBe('ok')
    expect(existsSync(`${file}.lock`), '收工後鎖檔還在').toBe(false)
  })

  it('等鎖是真的等：對方 400ms 後放手，預設 timeout 內要成功', async () => {
    const s = session('wait')
    s.run(['init', '--goal', 'g'])
    writeFileSync(s.lock, String(process.pid)) // 這個 runner 自己是活著的持有者

    const child = spawn('node', [CLI, 'add', 'W1', 'x'], {
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, CLAUDE_CODE_SESSION_ID: 'wait' },
      stdio: 'ignore',
    })
    setTimeout(() => rmSync(s.lock, { force: true }), 400)
    const rc = await new Promise((resolve) => child.on('close', resolve))

    // timeout 被改成 0（或小於 400ms）的話這裡是 2：等鎖的迴圈等於沒有
    expect(rc, '對方 400ms 就放手了，預設 timeout 內卻沒等到').toBe(0)
    expect(s.read().items.map((i) => i.id)).toEqual(['W1'])
  }, 15000)
})

describe('hook 路徑不得安靜地多花 3 秒（複審 BLOCKER 3）', () => {
  const wedge = (id) => {
    const s = session(id)
    s.run(['init', '--goal', 'g'])
    s.run(['add', 'W1', 'x'])
    writeFileSync(s.lock, String(liveStranger())) // 新鮮的活鎖 = 一定搶不到
    return s
  }

  // 卡死時的舊行為實測 3.04s（hook 預算是 5 秒）。上界抓 1.5s：
  // 現況約 0.3s（含 node 啟動），退回 3000ms 的話一定超過。
  const BUDGET_MS = 1500

  it('autostart 搶不到鎖時立刻放棄、fail-open、不開帳', () => {
    const s = wedge('hook-autostart')
    const t0 = Date.now()
    const r = spawnSync('node', [AUTOSTART], {
      input: JSON.stringify({ session_id: 'hook-autostart', prompt: '/loop 清 backlog' }),
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root },
      encoding: 'utf8',
    })
    const elapsed = Date.now() - t0
    expect(r.status, 'autostart 不是 fail-open').toBe(0)
    expect(r.stdout, 'autostart 不該有輸出').toBe('')
    expect(elapsed, `autostart 卡鎖時等了 ${elapsed}ms —— 每一次 prompt 都要付這筆`).toBeLessThan(
      BUDGET_MS,
    )
  }, 15000)

  it('stop-guard 搶不到鎖時照常裁決，而且不多等', () => {
    const s = wedge('hook-guard')
    const t0 = Date.now()
    const r = spawnSync('node', [GUARD], {
      input: JSON.stringify({ session_id: 'hook-guard' }),
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, CLAUDE_STOP_GUARD_MODE: 'enforce' },
      encoding: 'utf8',
    })
    const elapsed = Date.now() - t0
    expect(JSON.parse(r.stdout).decision, '裁決被鎖影響了').toBe('block')
    expect(elapsed, `stop-guard 卡鎖時等了 ${elapsed}ms`).toBeLessThan(BUDGET_MS)
  }, 15000)

  // ── 端到端：鎖卡死時 STOP_GUARD_STALLED 仍然可達（複審 BLOCKER 2）────────
  //
  // 這一條刻意跑**真的 hook**、看**真的檔案**：計數器改走 append-only log 是
  // 動態 claim（「這條路真的還通嗎」），只有從被測程序外觀察才算 witness
  // （`docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`）。
  it('鎖卡死 → 第一次 Stop 擋、第二次誠實故障，而 interventionCount 一直是 0', () => {
    const s = wedge('stalled')
    const stop = () =>
      spawnSync('node', [GUARD], {
        input: JSON.stringify({ session_id: 'stalled', stop_hook_active: true }),
        env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, CLAUDE_STOP_GUARD_MODE: 'enforce' },
        encoding: 'utf8',
      })

    const first = stop()
    expect(JSON.parse(first.stdout).decision, '第一次就該擋').toBe('block')
    expect(first.stderr, '寫回失敗被靜默吞掉了 —— 那正是上一版最難查的地方').toMatch(
      /介入記錄寫不回 contract/u,
    )

    const second = stop()
    const out = JSON.parse(second.stdout)
    expect(
      out.stopReason,
      'contract 寫不回 → interventionCount 永遠 0 → STOP_GUARD_STALLED 又不可達',
    ).toMatch(/STOP_GUARD_STALLED/u)
    expect(out.continue).toBe(false)

    // 歸因：這一條不是靠 contract 欄位過的——那一欄確實一路都是 0。
    expect(s.read().interventionCount, '前提沒成立：contract 其實寫得進去').toBe(0)

    // 2026-08-28 R17：`stallSource` 本來只活在 `decide()` 的回傳值裡，註解卻寫著
    // 「那件事本身要看得見」——production 沒有任何人看得見。現在它進 log 也進
    // stopReason，這裡兩邊都驗（不然那句話還是比實作大）。
    expect(out.stopReason, 'stopReason 沒說是哪一條路救的').toMatch(/判準來源：log/u)
    const rows = readFileSync(join(s.root, 'stop-guard.log.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(
      rows.filter((r) => r.why === 'STOP_GUARD_STALLED').map((r) => r.stallSource),
      'log 沒記 stallSource —— 那句「要看得見」就還是空話'
    ).toEqual(['log'])
  }, 20000)

  it('鎖沒卡住時，同樣兩次 Stop 走的是 contract 那條路（誤報側：log 不得自己亂數）', () => {
    const s = session('stalled-ok')
    s.run(['init', '--goal', 'g', '--mode', 'enforce'])
    s.run(['add', 'W1', 'x'])
    const stop = () =>
      spawnSync('node', [GUARD], {
        input: JSON.stringify({ session_id: 'stalled-ok', stop_hook_active: true }),
        env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, CLAUDE_STOP_GUARD_MODE: 'enforce' },
        encoding: 'utf8',
      })
    expect(JSON.parse(stop().stdout).decision).toBe('block')
    expect(s.read().interventionCount, '鎖沒卡住時 contract 就該寫得進去').toBe(1)
    expect(JSON.parse(stop().stdout).stopReason).toMatch(/STOP_GUARD_STALLED/u)
  }, 20000)

  it('hook 的等鎖上限遠小於 CLI 的（常數本身也要看得見）', () => {
    expect(HOOK_LOCK_TIMEOUT_MS).toBeGreaterThan(0)
    expect(HOOK_LOCK_TIMEOUT_MS, 'hook 的等鎖上限跟 CLI 一樣長 = 沒有分開').toBeLessThan(1000)
  })
})
