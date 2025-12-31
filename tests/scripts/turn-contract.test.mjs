import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  TERMINAL_REASONS,
  emptyContract,
  evaluate,
  shouldGiveUp,
  stateHash,
  validateShape,
} from '../../scripts/lib/turn-contract.mjs'
import {
  decide,
  loggedInterventions,
  persistIntervention,
  stopReasonFor,
} from '../../scripts/claude-stop-guard.mjs'

// 2026-08-25。這支測試的驗收標準來自 Codex 對本 repo 一個 session transcript 的量測：
// 至少 19 次可核實的停擺（15 次使用者直接催 + 4 次 regex 漏報），
// 從上一個 end_turn 到催促的中位間隔 61.4 分鐘。
//
// 關鍵：鐵律 19 的自測（「拿掉最後一個 tool call，交付物有沒有變少」）對那 21 個
// 應被擋下的案例 **21/21 都會 PASS**——最後一個 tool call 全都有實質產出（開 PR、跑驗證）。
// 它測 local action value，不測 global terminality。下面每一條都是在測後者。

const NOW = '2026-08-25T00:00:00.000Z'
const base = (over = {}) => ({
  ...emptyContract({ sessionId: 's1', turnId: 't1', rootGoal: '把 backlog 清完', now: NOW }),
  ...over,
})

describe('validateShape', () => {
  it('terminal.reason 只能是列舉值 —— 「CI 還在跑」不是理由', () => {
    const bad = validateShape(base({ terminal: { reason: 'CI 還在跑' } }))
    expect(bad.join('\n')).toContain('terminal.reason 非法')
    for (const r of TERMINAL_REASONS) {
      expect(validateShape(base({ terminal: { reason: r } }))).toEqual([])
    }
  })

  it('壞掉的 contract 不得被當成「沒有 contract」', () => {
    expect(validateShape(null)).not.toEqual([])
    expect(validateShape({ schema: 99 }).length).toBeGreaterThan(0)
  })

  // 2026-08-28 R16：`revision` 的驗證上一版是**裝飾**——把它整段刪掉，
  // 186 條全綠。CAS 靠這一欄對帳，一個 `"3"` 或 `-1` 會讓「被誰蓋過」變成猜的。
  it('revision 存在時必須是非負整數（不存在則不管：舊 contract 沒有這一欄）', () => {
    expect(validateShape(base({ revision: 0 })), 'revision=0 是合法的').toEqual([])
    expect(validateShape(base({ revision: 7 }))).toEqual([])
    const { revision: _drop, ...noRevision } = base()
    expect(validateShape(noRevision), '舊 contract 沒有 revision 不該被判違規').toEqual([])
    for (const bad of ['3', -1, 1.5, null, {}]) {
      expect(
        validateShape(base({ revision: bad })).join('\n'),
        `revision=${JSON.stringify(bad)} 沒被擋下`,
      ).toContain('revision 必須是非負整數')
    }
  })
})

describe('evaluate — 應該擋下來的形狀', () => {
  it('沒提 terminal → NO_TERMINAL_PROPOSAL', () => {
    const v = evaluate(base())
    expect(v.ok).toBe(false)
    expect(v.codes).toContain('NO_TERMINAL_PROPOSAL')
  })

  it('還有 ready item → READY_WORK_REMAINS，且點名是哪一個', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'complete' },
        items: [{ id: 'W7', title: 'poll PR #1014', state: 'ready' }],
      })
    )
    expect(v.codes).toContain('READY_WORK_REMAINS')
    expect(v.actionable.join('\n')).toContain('W7')
  })

  it('依賴未完成的 ready item 不算可做（避免誤報）', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'awaiting_user_signature', exactAction: '簽 matrix', exactQuestion: '簽不簽？' },
        items: [
          { id: 'W1', state: 'blocked_user' },
          { id: 'W2', state: 'ready', dependsOn: ['W1'] },
        ],
      })
    )
    expect(v.codes).not.toContain('READY_WORK_REMAINS')
  })

  it('running item 沒有 runner owner → UNOWNED_RUNNING_WORK', () => {
    const v = evaluate(
      base({ terminal: { reason: 'scheduled' }, items: [{ id: 'W3', state: 'running', owner: 'claude' }] })
    )
    expect(v.codes).toContain('UNOWNED_RUNNING_WORK')
  })

  it('背景 lease 沒有 receipt 也沒有 wake → 沒有東西會叫醒這個 session', () => {
    const v = evaluate(
      base({ terminal: { reason: 'scheduled' }, leases: [{ id: 'L1', kind: 'ci', state: 'running' }] })
    )
    expect(v.codes).toContain('BACKGROUND_WITHOUT_REENTRY')
  })

  it('live 訊號裡不存在的 running lease → STALE_LEASE（幾十分鐘前的 running 不可信）', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'complete' },
        leases: [{ id: 'L1', kind: 'ci', state: 'running', receipt: 'r1' }],
      }),
      { background_tasks: [], session_crons: [] }
    )
    expect(v.codes).toContain('STALE_LEASE')
    expect(v.actionable.join('\n')).toContain('去讀結果')
  })

  it('required deliverable 不存在 → DELIVERABLE_MISSING', () => {
    const v = evaluate(
      base({ terminal: { reason: 'complete' }, deliverables: [{ path: 'docs/x.md', required: true }] }),
      {},
      () => false
    )
    expect(v.codes).toContain('DELIVERABLE_MISSING')
  })

  it('宣稱卡在使用者、卻還有自己做得完的事 → FALSE_USER_BLOCKER', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'awaiting_user_signature', exactAction: 'a', exactQuestion: 'q' },
        items: [
          { id: 'W1', state: 'blocked_user' },
          { id: 'W2', state: 'ready' },
        ],
      })
    )
    expect(v.codes).toContain('FALSE_USER_BLOCKER')
  })

  it('user blocker 沒說清楚要對方做什麼 → BLOCKER_EVIDENCE_MISSING', () => {
    const v = evaluate(
      base({ terminal: { reason: 'awaiting_user_authorization' }, items: [{ id: 'W1', state: 'blocked_user' }] })
    )
    expect(v.codes).toContain('BLOCKER_EVIDENCE_MISSING')
  })

  it('terminal=complete 但還有 item 沒 done → TERMINAL_TEXT_CONTRADICTION', () => {
    const v = evaluate(
      base({ terminal: { reason: 'complete' }, items: [{ id: 'W1', state: 'needs_supervision', owner: 'runner:r1' }] })
    )
    expect(v.codes).toContain('TERMINAL_TEXT_CONTRADICTION')
  })
})

describe('evaluate — 應該放行的形狀（誤報殺 gate，這幾條同等重要）', () => {
  it('全部 done、無 lease、deliverable 齊 → 放行', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'complete' },
        items: [{ id: 'W1', state: 'done' }],
        deliverables: [{ path: 'docs/x.md', required: true }],
      }),
      {},
      () => true
    )
    expect(v).toMatchObject({ ok: true, codes: [] })
  })

  it('只剩使用者授權、且說清楚要他做什麼 → 放行（真的只能等他時不要騷擾）', () => {
    const v = evaluate(
      base({
        terminal: {
          reason: 'awaiting_user_authorization',
          exactAction: '回 Mac mini 貼 token',
          exactQuestion: 'token 放好了嗎？',
        },
        items: [{ id: 'W1', state: 'blocked_user' }],
      })
    )
    expect(v.ok).toBe(true)
  })

  it('scheduled + 有 wakeId + 沒有 ready item → 放行', () => {
    const v = evaluate(
      base({
        terminal: { reason: 'scheduled' },
        items: [{ id: 'W1', state: 'running', owner: 'runner:r9' }],
        leases: [{ id: 'L1', kind: 'scheduled_wake', state: 'running', wakeId: 'w-1' }],
      }),
      { session_crons: [{ id: 'w-1' }], background_tasks: [] }
    )
    expect(v.ok).toBe(true)
  })
})

describe('自激迴圈的誠實故障', () => {
  it('狀態毫無進展且已擋過一次 → 放棄再擋', () => {
    const c = base({ interventionCount: 1 })
    const h = stateHash(c)
    expect(shouldGiveUp(c, h, h)).toBe(true)
  })

  it('狀態有變 → 繼續擋', () => {
    const c = base({ interventionCount: 5 })
    expect(shouldGiveUp(c, 'old', stateHash(c))).toBe(false)
  })

  it('stateHash 不含 updatedAt（否則每次都不同，永遠判成有進展）', () => {
    const a = base({ updatedAt: '2026-01-01T00:00:00Z' })
    const b = base({ updatedAt: '2026-12-31T00:00:00Z' })
    expect(stateHash(a)).toBe(stateHash(b))
  })
})

describe('stop guard adapter', () => {
  const withContract = (contract, over = {}) =>
    decide(
      { session_id: 's1', ...over.payload },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(contract),
        pathExists: () => true,
        ...over.deps,
      }
    )

  it('沒有 contract 檔 → 放行（普通問答不干涉）', () => {
    const d = decide({ session_id: 's1' }, { contractPath: '/fake/c.json', fileExists: () => false })
    expect(d).toMatchObject({ allow: true, why: 'NO_ACTIVE_CONTRACT' })
  })

  // 2026-08-25 Codex R8：這條原本不設 mode（＝ shadow）卻期望 `allow: false`。
  // 那正好把「shadow 也會 block」這個 bug 釘成了契約——**測試在守一個錯的行為**。
  // header／decision doc／HOOKS-INSTALL 三處都寫「shadow 永遠放行，只寫 log」。
  it('enforce · 有檔但壞掉 → 不放行（把檔弄壞不能變成繞過方式）', () => {
    const d = decide(
      { session_id: 's1' },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () => '{ not json',
        mode: 'enforce',
        contractRoot: () => '/fake',
        readLog: () => '',
      }
    )
    expect(d).toMatchObject({ allow: false, why: 'CONTRACT_UNREADABLE' })
  })

  it('shadow · 有檔但壞掉 → **放行**，只把 verdict 記下來', () => {
    const d = decide(
      { session_id: 's1' },
      { contractPath: '/fake/c.json', fileExists: () => true, readFile: () => '{ not json' }
    )
    expect(d, 'shadow 竟然 block 了——三份文件都說它永遠放行').toMatchObject({
      allow: true,
      why: 'CONTRACT_UNREADABLE',
    })
    expect(d.verdict.codes, 'shadow 放行不代表不記帳').toContain('INVALID_RECEIPT')
  })

  it('shadow 模式：verdict 不過也放行，但 verdict 仍被算出來', () => {
    const d = withContract(base({ mode: 'shadow' }))
    expect(d.allow).toBe(true)
    expect(d.verdict.ok).toBe(false)
    expect(d.verdict.codes).toContain('NO_TERMINAL_PROPOSAL')
  })

  it('enforce 模式：verdict 不過就擋', () => {
    const d = withContract(base({ mode: 'enforce' }))
    expect(d).toMatchObject({ allow: false, why: 'VERDICT_PENDING' })
  })

  it('enforce 但 verdict 過 → 放行', () => {
    const d = withContract(base({ mode: 'enforce', terminal: { reason: 'complete' } }))
    expect(d).toMatchObject({ allow: true, why: 'VERDICT_OK' })
  })
})

// ── 2026-08-25 · Codex Round 4 抓到的三個 production bug ────────────────────
// 三個都是「宣告了但沒接電」的變體：驗證器自殺、保護沒有 producer、閘門看錯欄位。
// 每一條下面都附了修法前的實測行為，退回去就會紅。

describe('Codex R4 P1-1：非陣列 items 會炸掉驗證器本身', () => {
  // 修法前：validateShape 第 88 行記下「items 不是陣列」，第 91 行立刻
  // `for (const it of contract.items || [])` 迭代同一個值。`{}` 是 truthy，
  // 於是 `TypeError: object is not iterable` —— evaluate 的 early return 永遠到不了。
  for (const [name, bad] of [
    ['物件', {}],
    ['字串', 'x'],
    ['數字', 5],
    ['null', null],
  ]) {
    it(`items 是${name} → 回 INVALID_RECEIPT，不丟錯`, () => {
      expect(() => evaluate(base({ items: bad }))).not.toThrow()
      const v = evaluate(base({ items: bad }))
      expect(v.ok).toBe(false)
      expect(v.codes).toContain('INVALID_RECEIPT')
    })
    it(`leases 是${name} → 同上`, () => {
      const v = evaluate(base({ leases: bad }))
      expect(v.ok).toBe(false)
      expect(v.codes).toContain('INVALID_RECEIPT')
    })
    it(`deliverables 是${name} → 同上`, () => {
      const v = evaluate(base({ deliverables: bad }))
      expect(v.ok).toBe(false)
      expect(v.codes).toContain('INVALID_RECEIPT')
    })
  }

  it('stateHash 對非陣列也不丟錯（它跑在 guard 的 hot path 上）', () => {
    expect(() => stateHash(base({ items: {}, leases: 'x', deliverables: 7 }))).not.toThrow()
  })

  it('enforce · evaluate 丟錯 → CONTRACT_UNREADABLE，不是整支 crash', () => {
    // 根因修掉了，但下一個沒想到的 shape 還是要有網。直接讓 evaluate 丟錯來測這層。
    const d = decide(
      { session_id: 's1' },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(base({ deliverables: [{ path: 'x.md' }] })),
        pathExists: () => {
          throw new Error('boom')
        },
        mode: 'enforce',
        contractRoot: () => '/fake',
        readLog: () => '',
      }
    )
    expect(d).toMatchObject({ allow: false, why: 'CONTRACT_UNREADABLE' })
    expect(d.verdict.codes).toContain('INVALID_RECEIPT')
  })
})

describe('Codex R4 P1-1b：lastStateHash / interventionCount 要有 producer', () => {
  // 修法前全 repo 只有 consumer：shouldGiveUp 讀的兩欄從來沒人寫，
  // `(contract.interventionCount || 0) >= 1` 永遠 false，STOP_GUARD_STALLED 不可達。
  const stub = (contract) => {
    let disk = JSON.stringify(contract)
    return {
      deps: { readFile: () => disk, writeFile: (_p, d) => (disk = d) },
      read: () => JSON.parse(disk),
    }
  }

  it('第一次介入寫下 hash 與 count=1', () => {
    const c = base({ items: [{ id: 'i1', title: '沒做完', state: 'pending' }] })
    const io_ = stub(c)
    const out = persistIntervention({ file: '/f.json', current: stateHash(c), contract: c }, io_.deps)
    expect(out.count).toBe(1)
    expect(io_.read().lastStateHash).toBe(stateHash(c))
    expect(io_.read().interventionCount).toBe(1)
  })

  it('同一狀態再次介入 → count 累加；狀態變了 → 歸 1', () => {
    const c = base({ items: [{ id: 'i1', title: '沒做完', state: 'pending' }] })
    const io_ = stub(c)
    const d = { file: '/f.json', current: stateHash(c), contract: c }
    persistIntervention(d, io_.deps)
    expect(persistIntervention(d, io_.deps).count).toBe(2)
    const moved = base({ items: [{ id: 'i1', title: '沒做完', state: 'done' }] })
    expect(persistIntervention({ ...d, current: stateHash(moved) }, io_.deps).count).toBe(1)
  })

  it('寫回的兩欄不能改變 stateHash，否則指紋永遠不相等、保護一樣是死的', () => {
    const c = base({ items: [{ id: 'i1', title: 'x', state: 'pending' }] })
    const before = stateHash(c)
    const io_ = stub(c)
    persistIntervention({ file: '/f.json', current: before, contract: c }, io_.deps)
    expect(stateHash(io_.read())).toBe(before)
  })

  it('端到端：介入兩次之後 STOP_GUARD_STALLED 真的觸發（修法前永遠 VERDICT_PENDING）', () => {
    const c = base({ mode: 'enforce', items: [{ id: 'i1', title: '沒做完', state: 'pending' }] })
    const io_ = stub(c)
    const run = () => {
      const d = decide(
        { session_id: 's1', stop_hook_active: true },
        { contractPath: '/f.json', fileExists: () => true, readFile: io_.deps.readFile, pathExists: () => true }
      )
      if (d.why === 'VERDICT_PENDING') persistIntervention(d, io_.deps)
      return d.why
    }
    expect(run()).toBe('VERDICT_PENDING')
    expect(run()).toBe('STOP_GUARD_STALLED')
  })

  // 2026-08-28 複審 F4：上一輪的 commit message 有一列 mutation 寫著
  // 「STALLED 訊息退回『連續兩次』→ 1 紅」。實測**只改措辭是 224 全綠**——
  // 那顆 mutant 的紅完全來自同時被改掉的另一個東西（`stallSource` 欄）。
  // 根因是那句話當時內嵌在 `isMain` 區塊裡，單元測試呼叫不到它，
  // 全檔對 STALLED 的斷言都只 `toMatch(/STOP_GUARD_STALLED/u)`，沒有一條碰措辭。
  // production 已抽成 `stopReasonFor()`，下面兩條讓它真的有牙。
  it('STALLED 訊息不得寫死「連續兩次」（判準是 >= 1，可能更多次才觸發）', () => {
    const msg = stopReasonFor({
      why: 'STOP_GUARD_STALLED',
      stallSource: 'contract',
      verdict: { codes: ['READY_WORK_REMAINS'] },
    })
    expect(msg, '措辭退回寫死的「連續兩次」了').toMatch(/連續至少兩次/u)
    expect(msg, '判準來源沒印出來——看訊息的人分不出是 contract 還是 log 救的').toMatch(
      /判準來源：contract/u
    )
  })

  it('CONTRACT_UNREADABLE_GAVE_UP 走另一條訊息（不得共用 STALLED 的措辭）', () => {
    const msg = stopReasonFor({ why: 'CONTRACT_UNREADABLE_GAVE_UP', file: '/f.json' })
    expect(msg).toMatch(/CONTRACT_UNREADABLE_GAVE_UP/u)
    expect(msg, '讀不出來卻報成「狀態毫無進展」——那是假原因').not.toMatch(/毫無進展/u)
  })

  it('寫回失敗不得影響裁決，但**不得靜默**（R16：裸 catch 讓保護又變成不可達）', () => {
    const c = base()
    const failures = []
    const out = persistIntervention(
      { file: '/f.json', current: 'h', contract: c },
      {
        readFile: () => {
          throw new Error('EACCES')
        },
        writeFile: () => {},
        onPersistFailure: (d, note) => failures.push([d.file, note]),
      }
    )
    // 上一版回 null——而 null 也是「根本沒有要記的事」的回傳值，兩者分不開，
    // 於是 `CONTRACT_LOCK_TIMEOUT` 被吞掉、interventionCount 永遠 0、
    // STOP_GUARD_STALLED 結構性不可達（R4 那個 bug 的第二次發生）。
    expect(out?.persisted, '寫回失敗卻回報成功').toBe(false)
    expect(out?.error, '失敗原因被吞掉了').toMatch(/EACCES/u)
    expect(failures, '寫回失敗完全沒有可觀察的出口').toEqual([['/f.json', expect.stringMatching(/EACCES/u)]])
  })
})

// ── 2026-08-28 R16：自激迴圈保護不得跟被保護的東西共用儲存 ────────────────
//
// 上一輪的修法把 `interventionCount` 的寫回放到互斥鎖後面。複審實測：鎖卡死
// （pid 重用）之後 `persistIntervention` 每次都丟 `CONTRACT_LOCK_TIMEOUT`，
// 裸 catch 吞掉回 null，`interventionCount` 永遠 0，`shouldGiveUp` 的 `>= 1`
// 永遠 false ——`STOP_GUARD_STALLED` **又變成結構性不可達**（R4 那個 bug 的
// 第二次發生），而且這次連 log 都不留。
//
// 第二個計數來源用 append-only log：它不上鎖、不 read-modify-write，
// contract 寫不進去的時候它照樣寫得進去。
describe('R16：contract 寫不回時 STOP_GUARD_STALLED 仍然可達', () => {
  const pending = () =>
    base({ mode: 'enforce', items: [{ id: 'i1', title: '沒做完', state: 'pending' }] })
  const HASH = stateHash(pending())
  const row = (over = {}) =>
    JSON.stringify({ file: '/f.json', why: 'VERDICT_PENDING', allow: false, current: HASH, ...over })

  const decideWith = (log) =>
    decide(
      { session_id: 's1', stop_hook_active: true },
      {
        contractPath: '/f.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(pending()), // 硬碟上的 contract 永遠是 count=0
        pathExists: () => true,
        contractRoot: () => '/fake',
        readLog: () => log,
      },
    )

  it('前置：contract 自己的 interventionCount 真的沒動（不然下面在測別的東西）', () => {
    expect(pending().interventionCount, '前置條件沒成立').toBe(0)
    expect(shouldGiveUp(pending(), pending().lastStateHash, HASH), 'contract 這條路本來就會通').toBe(
      false,
    )
  })

  it('log 裡有一筆「同一份、同一個狀態、真的擋過」→ 放行並誠實故障', () => {
    const d = decideWith(`${row()}\n`)
    expect(d.why, 'contract 寫不回，逃生口就永遠不通').toBe('STOP_GUARD_STALLED')
    expect(d.allow).toBe(true)
    expect(d.stallSource, '救的是哪一條路要看得見').toBe('log')
  })

  it('log 是空的 → 照常擋（第一次要讓人看到）', () => {
    expect(decideWith('').why).toBe('VERDICT_PENDING')
  })

  it('狀態指紋不一樣 → 不算（那是「有進展」，不是卡住）', () => {
    expect(decideWith(`${row({ current: 'another-hash' })}\n`).why).toBe('VERDICT_PENDING')
    expect(decideWith(`${row({ current: null })}\n`).why).toBe('VERDICT_PENDING')
  })

  it('別份 contract 的紀錄不算', () => {
    expect(decideWith(`${row({ file: '/other.json' })}\n`).why).toBe('VERDICT_PENDING')
  })

  it('**shadow 模式的紀錄不算** —— 沒擋過就不算使用者看到過', () => {
    // 這是 R8 學過的同一課（`alreadyBlockedForUnreadable` 的 allow===false）。
    // 少了這個條件，一份在 shadow 下跑了幾十輪的 contract 一改成 enforce
    // 就會第一次 Stop 直接放行——把逃生口變成後門。
    expect(decideWith(`${row({ allow: true })}\n`).why).toBe('VERDICT_PENDING')
  })

  it('`stop_hook_active` 沒有時不放行（它仍然是必要條件）', () => {
    const d = decide(
      { session_id: 's1' },
      {
        contractPath: '/f.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(pending()),
        pathExists: () => true,
        contractRoot: () => '/fake',
        readLog: () => `${row()}\n`,
      },
    )
    expect(d.why).toBe('VERDICT_PENDING')
  })

  it('半截的 log 行不得讓計數器整個失效', () => {
    expect(decideWith(`{壞掉的一行\n${row()}\n`).why).toBe('STOP_GUARD_STALLED')
  })

  it('loggedInterventions 直接打：數的是「同一份 + 同一狀態 + 真的擋過」', () => {
    const log = [row(), row(), row({ allow: true }), row({ file: '/x.json' }), ''].join('\n')
    expect(loggedInterventions('/f.json', HASH, { contractRoot: () => '/fake', readLog: () => log })).toBe(2)
    expect(loggedInterventions('', HASH, { contractRoot: () => '/fake', readLog: () => log })).toBe(0)
    expect(loggedInterventions('/f.json', '', { contractRoot: () => '/fake', readLog: () => log })).toBe(0)
  })

  // ── 2026-08-28 R17：**回歸**。log 版計數器必須跟 contract 版一樣會 reset ──
  //
  // R16 的 `loggedInterventions` 掃整份 log 數「這個 file+hash 曾經擋過幾次」，
  // 永遠不 reset；`persistIntervention` 的 contract 版在 hash 變動時會歸 1。
  // 兩者 OR 之後，contract 那條的 reset 語意被抵銷。複審實測（enforce，同一份）：
  //
  //   Stop#1(active=false) block → `state W1 done`(H0→H1) → Stop#2 block
  //   → `state W1 ready`(H1→H0，回訪舊狀態) → Stop#3
  //       parent c241caa4：block ／ R16 2010d1b6：放行 STOP_GUARD_STALLED
  //
  // 「上一版擋得住、這一版擋不住」＝回歸，方向還是 fail-open，而且印出去的
  // 「連續兩次 Stop 而狀態毫無進展」是假的——這條 trace 中間明明有進展。
  it('回訪舊狀態不算「連續」：中間有進展就要重新起算（R16 的回歸）', () => {
    const OTHER = 'hash-after-progress'
    // 舊狀態擋過一次 → 狀態變了（有進展）→ 又回到舊狀態。
    // 「曾經擋過」是 1，但「連續擋過」是 0。
    const log = [
      row(),
      row({ current: OTHER }),
      '',
    ].join('\n')
    expect(
      loggedInterventions('/f.json', HASH, { contractRoot: () => '/fake', readLog: () => log }),
      '中間那筆「狀態不一樣」是進展的證據，更早的 block 不算連續'
    ).toBe(0)
    expect(decideWith(log).why, '回訪舊狀態被當成卡住 → guard 少擋一輪').toBe('VERDICT_PENDING')
  })

  it('進展之後**再次**卡住，仍然數得到（reset 不得把逃生口一起關掉）', () => {
    const OTHER = 'hash-after-progress'
    const log = [row(), row({ current: OTHER }), row(), ''].join('\n')
    expect(
      loggedInterventions('/f.json', HASH, { contractRoot: () => '/fake', readLog: () => log })
    ).toBe(1)
    expect(decideWith(log).why).toBe('STOP_GUARD_STALLED')
  })

  it('沒有 `current` 的紀錄不是進展的證據（跳過，但不打斷連續）', () => {
    // NO_ACTIVE_CONTRACT / VERDICT_OK / CONTRACT_UNREADABLE 這些列 `current` 是 null，
    // 它們不證明狀態變過。當成進展會把逃生口關掉，當成 block 會把它變後門——
    // 兩邊都不對，正確處置是「不算證據」。
    const log = [row(), JSON.stringify({ file: '/f.json', why: 'VERDICT_OK', allow: true, current: null }), ''].join('\n')
    expect(
      loggedInterventions('/f.json', HASH, { contractRoot: () => '/fake', readLog: () => log })
    ).toBe(1)
  })

  it('contract 這條路還通的時候，來源要標成 contract（兩條路不得互相冒充）', () => {
    const stalledContract = base({
      mode: 'enforce',
      items: [{ id: 'i1', title: '沒做完', state: 'pending' }],
      interventionCount: 1,
    })
    stalledContract.lastStateHash = stateHash(stalledContract)
    const d = decide(
      { session_id: 's1', stop_hook_active: true },
      {
        contractPath: '/f.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(stalledContract),
        pathExists: () => true,
        contractRoot: () => '/fake',
        readLog: () => '',
      },
    )
    expect(d.why).toBe('STOP_GUARD_STALLED')
    expect(d.stallSource).toBe('contract')
  })
})

// ── 2026-08-25 · Codex R5：contract 壞掉會把 session 卡死 ─────────────────
// 三條路同時堵死，且無法自我修復：
//   1. stop-guard `JSON.parse` 失敗 → CONTRACT_UNREADABLE → enforce 下永遠 block
//   2. STOP_GUARD_STALLED 逃生口不通——它要讀 `contract.lastStateHash`，
//      而 contract 就是讀不出來的那個
//   3. autostart `isSettled` 讀不出來回 false → ALREADY_ACTIVE → 開不了新帳
describe('Codex R5：corrupt contract 的逃生口', () => {
  // 2026-08-25 Codex R7：retry identity 從 `payload.stop_hook_active` 換成
  // **本 guard 自己寫的 append-only log**（那個欄位的語意是「某個 Stop hook 已令
  // Claude 繼續」，不專屬這支 guard，而且所有 matching hooks 並行執行）。
  // 所以測試要注入 log 內容，而不是翻 payload 旗標。
  // `allow` 是必要欄：shadow 模式下 why 一樣是 CONTRACT_UNREADABLE 但 allow=true，
  // 那不算「使用者已經看到過」（Codex R8「從未 block 卻當成第二次」的同型問題）。
  const LOG = (why, allow = false) =>
    JSON.stringify({ at: 'x', file: '/fake/c.json', why, allow }) + '\n'
  const corrupt = (over = {}) =>
    decide(
      { session_id: 's1', ...over.payload },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () => '{{{ 壞掉的 JSON',
        mode: 'enforce',
        contractRoot: () => '/fake',
        readLog: () => over.log ?? '',
        ...over.deps,
      }
    )

  it('第一次讀不出來 → 仍然擋（不能讓「弄壞檔案」變成繞過 guard 最省事的方法）', () => {
    expect(corrupt()).toMatchObject({ allow: false, why: 'CONTRACT_UNREADABLE' })
  })

  it('第二次（log 顯示上一筆同檔也是 unreadable）→ 放行並明講機械失敗', () => {
    const d = corrupt({ log: LOG('CONTRACT_UNREADABLE') })
    expect(d).toMatchObject({ allow: true, why: 'CONTRACT_UNREADABLE_GAVE_UP', stalled: true })
  })

  it('上一筆是別的 why（例如 VERDICT_PENDING）→ 這次仍然擋', () => {
    expect(corrupt({ log: LOG('VERDICT_PENDING') })).toMatchObject({
      allow: false,
      why: 'CONTRACT_UNREADABLE',
    })
  })

  it('上一筆是 shadow 的放行紀錄（allow=true）→ 不算已擋過，這次仍要擋', () => {
    expect(corrupt({ log: LOG('CONTRACT_UNREADABLE', true) })).toMatchObject({
      allow: false,
      why: 'CONTRACT_UNREADABLE',
    })
  })

  it('上一筆 unreadable 但**不是同一份 contract** → 這次仍然擋', () => {
    const other =
      JSON.stringify({ at: 'x', file: '/fake/other.json', why: 'CONTRACT_UNREADABLE', allow: false }) +
      '\n'
    expect(corrupt({ log: other })).toMatchObject({ allow: false, why: 'CONTRACT_UNREADABLE' })
  })

  it('log 最後一行是半截（append 被砍斷）→ 跳過它讀前一筆，不是整個放棄', () => {
    const d = corrupt({ log: LOG('CONTRACT_UNREADABLE') + '{"at":"x","fil' })
    expect(d).toMatchObject({ allow: true, why: 'CONTRACT_UNREADABLE_GAVE_UP' })
  })

  it('`stop_hook_active` 單獨不再是通行證（它是別人的訊號）', () => {
    expect(corrupt({ payload: { stop_hook_active: true }, log: '' })).toMatchObject({
      allow: false,
      why: 'CONTRACT_UNREADABLE',
    })
  })

  it('actionable 要告訴人怎麼脫困，不能只說「壞了」', () => {
    expect(corrupt().verdict.actionable.join('\n')).toMatch(/修好它或刪掉它/u)
  })

  it('evaluate 丟錯走同一條逃生口', () => {
    const d = decide(
      { session_id: 's1' },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () => JSON.stringify(base({ deliverables: [{ path: 'x.md' }] })),
        pathExists: () => {
          throw new Error('boom')
        },
        mode: 'enforce',
        contractRoot: () => '/fake',
        readLog: () => LOG('CONTRACT_UNREADABLE', false),
      }
    )
    expect(d).toMatchObject({ allow: true, why: 'CONTRACT_UNREADABLE_GAVE_UP' })
  })

  it('**正常的 pending 不受逃生口影響** —— stop_hook_active 不是萬能鑰匙', () => {
    const d = decide(
      { session_id: 's1', stop_hook_active: true },
      {
        contractPath: '/fake/c.json',
        fileExists: () => true,
        readFile: () =>
          JSON.stringify(base({ mode: 'enforce', items: [{ id: 'i1', title: 'x', state: 'pending' }] })),
        pathExists: () => true,
      }
    )
    expect(d).toMatchObject({ allow: false, why: 'VERDICT_PENDING' })
  })
})

// ── 2026-08-25 Codex R7：權威文件與實作分家 ────────────────────────────
// 我改了 code（corrupt contract 第二次放行），**兩份權威文件仍寫「解析失敗＝不放行」**：
//   docs/decisions/2026-08-25-turn-contract-stop-veto.md §5
//   .claude/HOOKS-INSTALL.md 的失敗行為欄
// 程式才是 ground truth，但文件會被下一個人（或下一個模型）當契約讀——
// 這正是 `feedback_doc_banner_is_not_a_fix` 的反面：改了程式沒改文件。
//
// 這條把「文件講的逃生行為」與「code 真的做的」綁在一起：任何一邊變了、另一邊沒跟上就紅。
describe('權威文件與逃生口實作不得分家', () => {
  const read = (f) => readFileSync(f, 'utf8')

  it('decision doc §5 要提到 CONTRACT_UNREADABLE_GAVE_UP 這個實際的 why', () => {
    const doc = read('docs/decisions/2026-08-25-turn-contract-stop-veto.md')
    expect(doc, 'code 會回這個 why，文件沒提＝讀者拿到的是舊契約').toContain(
      'CONTRACT_UNREADABLE_GAVE_UP'
    )
    expect(doc, '不得再寫「解析失敗一律不放行」——那已經不是實作行為').not.toMatch(
      /有檔但解析失敗\s*=\s*不放行/u
    )
    // retry identity 換過一次（`stop_hook_active` → append-only log），文件不能還在講舊的
    expect(doc, 'retry identity 已不是 stop_hook_active，文件要跟上').not.toMatch(
      /第二次（`stop_hook_active`）/u
    )
    expect(doc, '要說明新的 retry identity 是哪個 log').toContain('stop-guard.log.jsonl')
  })

  it('HOOKS-INSTALL 的失敗行為欄要說「第一次」，不是無條件', () => {
    const doc = read('.claude/HOOKS-INSTALL.md')
    const row = doc.split('\n').find((l) => l.includes('claude-stop-guard.mjs') && l.includes('|'))
    expect(row, '找不到 stop-guard 那一列').toBeTruthy()
    expect(row, 'contract 壞掉不是無條件不放行').toMatch(/第一次|first/u)
  })

  it('這兩個 why 常數在 code 裡真的存在（文件對得上的是實作，不是我寫的字）', () => {
    const guard = read('scripts/claude-stop-guard.mjs')
    expect(guard).toContain('CONTRACT_UNREADABLE_GAVE_UP')
    expect(guard).toContain('CONTRACT_UNREADABLE')
  })
})

