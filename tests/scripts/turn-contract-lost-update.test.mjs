// @ts-check
//
// contract 有**三個** writer，而 read-modify-write 中間沒有任何 isolation。
//
// 2026-08-28 Codex R15（PR #1035 head `0ee98a6f`）：`isSettled` 已經被 CLI 與
// autostart 共用了，但 `scripts/claude-stop-guard.mjs` 的 `persistIntervention()`
// 是第三個 writer——讀一次、算一次、`writeContractAtomic` 蓋回去，中間沒有鎖也
// 沒有 CAS。他給的確定性交錯（在 read 之後、rename 之前插入一筆 `W1(ready)`）
// 產出：
//
//     {"itemsAfter":[],"interventionCount":1}
//
// 那筆 W1 憑空消失。**atomic rename 只防半截 JSON，不防 stale writer 蓋掉新工作**
// ——atomicity 不是 isolation，這兩件事一直被我混在一起講。
//
// 這一組同時驗兩層：
//   1. CAS（`updateContractAtomic`）：注入一個「在 read 與 write 之間改檔案」的
//      hook，重現 lost-update，然後證明它會重讀重算而不是盲蓋。
//   2. OS 互斥鎖：跨 process、從被測程序**外**觀察（鐵律 16：動態 claim 要外部
//      witness），用真的 CLI subprocess。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { persistIntervention } from '../../scripts/claude-stop-guard.mjs'
import { autostartOnce } from '../../scripts/turn-contract-autostart.mjs'
import { emptyContract, stateHash } from '../../scripts/lib/turn-contract.mjs'

const CLI = join(process.cwd(), 'scripts/turn-contract.mjs')
/** @type {string[]} */
const boxes = []

afterAll(() => {
  for (const b of boxes) rmSync(b, { recursive: true, force: true })
})

const baseContract = (overrides = {}) => ({
  schema: 1,
  sessionId: 's1',
  turnId: 't1',
  mode: 'enforce',
  rootGoal: '清 backlog',
  items: [],
  leases: [],
  deliverables: [],
  terminal: null,
  interventionCount: 0,
  revision: 0,
  updatedAt: '2026-08-28T00:00:00.000Z',
  ...overrides,
})

/** 假硬碟 + 可注入的交錯點。`beforeWrite` 落在「讀完、算完、還沒寫」那一刻。 */
const fakeDisk = (contract) => {
  let disk = `${JSON.stringify(contract, null, 2)}\n`
  return {
    read: () => JSON.parse(disk),
    deps: (beforeWrite) => ({
      readFile: () => disk,
      writeFile: (/** @type {string} */ _p, /** @type {string} */ d) => {
        disk = d
      },
      beforeWrite,
    }),
    /** 第三個 writer 直接寫檔（不走鎖）——正是 R15 描述的那種交錯。 */
    interleaveAdd: (id) => {
      const other = JSON.parse(disk)
      other.items.push({ id, title: `poll PR ${id}`, state: 'ready' })
      other.revision = (other.revision ?? 0) + 1
      disk = `${JSON.stringify(other, null, 2)}\n`
    },
  }
}

describe('persistIntervention 不得蓋掉第三個 writer 的工作（Codex R15）', () => {
  it('read 之後、write 之前插入一筆 W1(ready) → W1 必須還在', () => {
    const c = baseContract()
    const io = fakeDisk(c)
    /** @type {number[]} */
    const attempts = []
    const out = persistIntervention(
      { file: '/f.json', current: stateHash(c), contract: c },
      io.deps(({ attempt }) => {
        attempts.push(attempt)
        if (attempt === 1) io.interleaveAdd('W1')
      }),
    )

    // 走不到的斷言等於零：先證明 CAS 真的重試過，下面兩條才有意義。
    expect(attempts, 'CAS 沒有偵測到交錯、沒有重試 —— 下面兩條在測空氣').toEqual([1, 2])

    const final = io.read()
    expect(
      final.items.map((/** @type {any} */ i) => i.id),
      'W1 被 stale writer 蓋掉了 —— 這就是 R15 的 itemsAfter:[]',
    ).toEqual(['W1'])
    expect(final.interventionCount, 'interventionCount 沒寫進去').toBe(1)
    expect(out?.count).toBe(1)
  })

  it('對方一直在改 → 寧可不寫，也不拿舊快照蓋掉', () => {
    const c = baseContract()
    const io = fakeDisk(c)
    let n = 0
    const out = persistIntervention(
      { file: '/f.json', current: stateHash(c), contract: c },
      io.deps(() => {
        n += 1
        io.interleaveAdd(`W${n}`)
      }),
    )
    // 2026-08-28 R16：這裡本來斷言 `toBeNull()`。null 跟「沒有要記的事」
    // 完全分不開——寫回失敗因此變成靜默的，`STOP_GUARD_STALLED` 也就沒人
    // 知道為什麼不動。失敗現在必須說得出「失敗了、為什麼」。
    expect(out?.persisted, 'CAS 一直失敗卻回報成功').toBe(false)
    expect(out?.count, '沒寫進去卻報了一個 count').toBeNull()
    expect(out?.error, '寫回失敗卻沒留下任何原因').toMatch(/CONTRACT_CAS_EXHAUSTED/u)
    const final = io.read()
    expect(final.items.length, '插進去的每一筆都要在').toBe(n)
    expect(n, '重試次數應該是 maxAttempts').toBe(5)
    expect(final.interventionCount, '放棄了卻還是寫了一份舊快照上去').toBe(0)
  })

  it('沒有人插隊 → 一次寫成，CAS 不得誤殺正常路徑', () => {
    const c = baseContract()
    const io = fakeDisk(c)
    /** @type {number[]} */
    const attempts = []
    const out = persistIntervention(
      { file: '/f.json', current: stateHash(c), contract: c },
      io.deps(({ attempt }) => attempts.push(attempt)),
    )
    expect(attempts, '沒有交錯卻重試了 —— CAS 誤報').toEqual([1])
    expect(out?.count).toBe(1)
    expect(io.read().interventionCount).toBe(1)
    expect(io.read().revision, 'revision 沒有遞增').toBe(1)
  })

  it('count 從**當下讀到的**那份算，不從呼叫端帶進來的舊快照算', () => {
    // 交錯的那一份已經有 lastStateHash 與 interventionCount=2；
    // 重算之後應該是 3，不是「舊快照的 0 + 1」。
    const c = baseContract()
    const hash = stateHash(c)
    const io = fakeDisk(c)
    let fired = false
    const out = persistIntervention(
      { file: '/f.json', current: hash, contract: c },
      io.deps(() => {
        if (fired) return
        fired = true
        const other = io.read()
        other.lastStateHash = hash
        other.interventionCount = 2
        io.deps(undefined).writeFile('/f.json', `${JSON.stringify(other, null, 2)}\n`)
      }),
    )
    expect(out?.count, '拿舊快照算 count → 永遠是 1，STOP_GUARD_STALLED 又變成不可達').toBe(3)
    expect(io.read().interventionCount).toBe(3)
  })
})

// ── 跨 process 的互斥鎖：從被測程序外觀察 ──────────────────────────────────
describe('CLI 的 read-modify-write 真的拿鎖（真 subprocess）', () => {
  const session = (id) => {
    const root = mkdtempSync(join(tmpdir(), 'tc-lock-'))
    boxes.push(root)
    const run = (args, env = {}) =>
      spawnSync('node', [CLI, ...args], {
        env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: root, CLAUDE_CODE_SESSION_ID: id, ...env },
        encoding: 'utf8',
      })
    const file = join(root, `${id}.json`)
    return { root, run, file, read: () => JSON.parse(readFileSync(file, 'utf8')) }
  }

  // 2026-08-28 R17：複審在上一輪的無牙掃描裡點名這一顆——
  // `next.revision = (Number.isInteger(current?.revision) ? current.revision : 0) + 1`
  // 改成 `current.revision + 1` → 214 全綠。它不是裝飾，是走得到的分支：
  // 外部工具（或舊版本）寫出來的 contract 可以沒有 `revision` 欄。
  // 校準：套上那個 mutant，同一條流程 `add` 仍然 rc=0，但寫出去的是
  // `"revision": null`（`NaN` 經 JSON.stringify 變成 null）——**壞的方向是靜默**。
  it('contract 沒有 `revision` 欄時，下一次寫入要從 1 開始（不是 NaN）', () => {
    const s = session('no-revision')
    s.run(['init', '--goal', 'g'])
    const c = JSON.parse(readFileSync(s.file, 'utf8'))
    delete c.revision
    writeFileSync(s.file, `${JSON.stringify(c, null, 2)}\n`)

    expect(s.run(['add', 'W1', 'x']).status).toBe(0)
    expect(s.read().revision, 'revision 沒有從 1 重新起算（NaN 會被寫成 null）').toBe(1)
  })

  it('鎖被**活著的**別人持有 → 不寫、明講、contract 一個 byte 都不動', () => {
    const s = session('locked')
    s.run(['init', '--goal', 'g'])
    s.run(['add', 'W1', '第一筆'])
    const before = readFileSync(s.file, 'utf8')

    // 這個 test runner 自己就是那個「活著的持有者」——child 看到的是別人的 pid。
    writeFileSync(`${s.file}.lock`, String(process.pid))
    const r = s.run(['add', 'W2', '第二筆'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })

    expect(r.status, '鎖被別人拿著卻照寫不誤').not.toBe(0)
    expect(`${r.stdout}${r.stderr}`).toMatch(/CONTRACT_LOCK_TIMEOUT/u)
    expect(readFileSync(s.file, 'utf8'), 'contract 被動到了').toBe(before)

    // 放掉鎖 → 同一個指令必須成功（誤報側：擋住合法流程的 gate 會被關掉）
    rmSync(`${s.file}.lock`)
    const ok = s.run(['add', 'W2', '第二筆'])
    expect(ok.status, `放掉鎖之後仍然寫不進去：${ok.stdout}${ok.stderr}`).toBe(0)
    expect(s.read().items.map((/** @type {any} */ i) => i.id)).toEqual(['W1', 'W2'])
  })

  it('持有者已經死掉留下的鎖不得把 CLI 卡死（reaper 要跑得到）', () => {
    const s = session('stale')
    s.run(['init', '--goal', 'g'])
    // 跑一個一定會結束的 process，拿它已回收的 pid 當「死掉的持有者」
    const corpse = spawnSync('node', ['-e', 'process.exit(0)'])
    expect(corpse.pid, '拿不到死 pid，這條在測空氣').toBeGreaterThan(0)
    writeFileSync(`${s.file}.lock`, String(corpse.pid))

    const r = s.run(['add', 'W1', 'x'], { CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '500' })
    expect(r.status, `死掉的持有者把 CLI 卡死了：${r.stdout}${r.stderr}`).toBe(0)
    expect(s.read().items.map((/** @type {any} */ i) => i.id)).toEqual(['W1'])
    expect(existsSync(`${s.file}.lock`), '鎖檔沒有被釋放').toBe(false)
  })

  it('每次寫入 revision 遞增，且正常收工不留鎖檔', () => {
    const s = session('rev')
    s.run(['init', '--goal', 'g'])
    expect(s.read().revision, 'init 應該是全新的第 0 版').toBe(0)
    s.run(['add', 'W1', 'x'])
    expect(s.read().revision).toBe(1)
    s.run(['state', 'W1', 'done'])
    expect(s.read().revision).toBe(2)
    s.run(['terminal', 'complete'])
    expect(s.read().revision).toBe(3)
    expect(existsSync(`${s.file}.lock`), 'CLI 收工後鎖檔還在').toBe(false)
  })

  // autostart 的 `isMain` 區塊在此之前**沒有任何測試跑過它**（測試只打 `decide()`）。
  // 「加了守衛就要證明守衛跑得到」——不然那個 withContractLock 只是看起來有。
  it('autostart 也在鎖內重判：搶不到鎖時 fail-open 且不開帳', () => {
    const s = session('autostart')
    const AUTOSTART = join(process.cwd(), 'scripts/turn-contract-autostart.mjs')
    const spawnAutostart = (env = {}) =>
      spawnSync('node', [AUTOSTART], {
        input: JSON.stringify({ session_id: 'autostart', prompt: '/loop 清 backlog' }),
        env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, ...env },
        encoding: 'utf8',
      })

    // 先鎖住（這個 test runner 是活著的持有者），autostart 應該什麼都不做但 exit 0
    writeFileSync(`${s.file}.lock`, String(process.pid))
    const blocked = spawnAutostart({ CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300' })
    expect(blocked.status, 'autostart 不是 fail-open —— 它壞掉會影響每一次 prompt').toBe(0)
    expect(blocked.stdout, 'autostart 不該有輸出').toBe('')
    expect(existsSync(s.file), '搶不到鎖卻還是開了帳').toBe(false)

    // 放掉鎖 → 同一份 payload 必須真的開帳（誤報側）
    rmSync(`${s.file}.lock`)
    const ok = spawnAutostart()
    expect(ok.status).toBe(0)
    expect(existsSync(s.file), '/loop 是確定性入口，應該開帳').toBe(true)
    const c = JSON.parse(readFileSync(s.file, 'utf8'))
    expect(c.mode).toBe('shadow')
    expect(c.revision, '新開的 contract 應該是第 0 版').toBe(0)

    // 已經有一份沒結案的 → 不覆蓋
    spawnSync('node', [CLI, 'add', 'W1', 'x'], {
      env: { ...process.env, CLAUDE_TURN_CONTRACT_ROOT: s.root, CLAUDE_CODE_SESSION_ID: 'autostart' },
      encoding: 'utf8',
    })
    spawnAutostart()
    expect(
      JSON.parse(readFileSync(s.file, 'utf8')).items.map((/** @type {any} */ i) => i.id),
      'autostart 把還沒結案的 contract 蓋掉了',
    ).toEqual(['W1'])
  })

  // ── 2026-08-28 R16：「鎖內重判」要有牙 ────────────────────────────────
  //
  // 複審的 mutant M10：把鎖內的 `decide(payload)` 改回沿用鎖外的 `probe`
  // （也就是 check-then-act 那個洞原樣退回）→ 153/153 全綠。原因是既有測試
  // 只驗「拿不到鎖時不開帳」，沒有任何一條驗「**等鎖那段時間裡別人開了帳**」——
  // 而那正是這個守衛存在的唯一理由（`feedback_assertion_on_an_unreached_path_is_empty`）。
  //
  // `autostartOnce` 的 `afterLock` 就是為了讓這一刻可以被確定性重現：
  // 鎖已經拿到、還沒重新判斷。
  it('autostart 在等鎖時別人開了帳 → 鎖內重判必須看得到，不得覆蓋', () => {
    const root = mkdtempSync(join(tmpdir(), 'tc-relock-'))
    boxes.push(root)
    const previous = process.env.CLAUDE_TURN_CONTRACT_ROOT
    process.env.CLAUDE_TURN_CONTRACT_ROOT = root
    try {
      const file = join(root, 'relock.json')
      const payload = { session_id: 'relock', prompt: '/loop 清 backlog' }

      // 前置：什麼都還沒有，所以鎖外的 probe 一定判「要開」。
      expect(existsSync(file), '前置條件沒成立：contract 不該已經存在').toBe(false)

      const active = {
        ...emptyContract({ sessionId: 'relock', turnId: 't', rootGoal: '別人的工作', now: '2026-08-28T00:00:00.000Z' }),
        items: [{ id: 'W1', title: '別人剛登記的', state: 'ready' }],
      }
      const out = autostartOnce(payload, {
        // 鎖拿到了、還沒重判：這一刻另一個 writer 開了帳
        afterLock: () => writeFileSync(file, `${JSON.stringify(active, null, 2)}\n`),
      })

      expect(out, '沿用鎖外的舊判斷 → 把別人剛開的帳整個蓋掉').toBe('SKIPPED')
      expect(
        JSON.parse(readFileSync(file, 'utf8')).items.map((/** @type {any} */ i) => i.id),
        '別人登記的 W1 被 autostart 吃掉了',
      ).toEqual(['W1'])
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_TURN_CONTRACT_ROOT
      else process.env.CLAUDE_TURN_CONTRACT_ROOT = previous
    }
  })

  it('沒有人插隊時 autostart 照常開帳（誤報側）', () => {
    const root = mkdtempSync(join(tmpdir(), 'tc-relock-ok-'))
    boxes.push(root)
    const previous = process.env.CLAUDE_TURN_CONTRACT_ROOT
    process.env.CLAUDE_TURN_CONTRACT_ROOT = root
    try {
      const out = autostartOnce({ session_id: 'ok', prompt: '/loop 清 backlog' })
      expect(out, '/loop 是確定性入口，應該開帳').toBe('CREATED')
      expect(JSON.parse(readFileSync(join(root, 'ok.json'), 'utf8')).mode).toBe('shadow')
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_TURN_CONTRACT_ROOT
      else process.env.CLAUDE_TURN_CONTRACT_ROOT = previous
    }
  })

  it('8 個 CLI 同時 add → 8 筆都要在（last-write-wins 會吃掉其中幾筆）', async () => {
    const s = session('parallel')
    s.run(['init', '--goal', 'g'])
    const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    await Promise.all(
      ids.map(
        (id) =>
          new Promise((resolve) => {
            const p = spawn('node', [CLI, 'add', id, `工作 ${id}`], {
              env: {
                ...process.env,
                CLAUDE_TURN_CONTRACT_ROOT: s.root,
                CLAUDE_CODE_SESSION_ID: 'parallel',
                // CI 上機器忙的時候不要因為搶不到鎖而變成假紅
                CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '20000',
              },
              stdio: 'ignore',
            })
            p.on('close', resolve)
          }),
      ),
    )
    expect(s.read().items.map((/** @type {any} */ i) => i.id).sort()).toEqual(ids)
    expect(s.read().revision, '每一次寫入都要留下一個 revision').toBe(ids.length)
  }, 30000)
})
