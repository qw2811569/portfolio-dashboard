// @ts-check
//
// `init` 的唯一危險動作是**覆蓋**。
//
// 2026-08-27 Codex R14 實測（PR #1035 head `583fcd96`）：
//
//     turn-contract init --goal old --mode enforce
//     turn-contract add W1 ready
//     turn-contract terminal complete
//     turn-contract init --goal new        ← 無條件覆蓋
//     → mode=shadow · items=[]
//
// enforce 模式、還有一筆 ready 的工作，被清成空的 shadow contract。
//
// 這跟 Codex R11 抓到的 autostart 症狀是**同一個 class**，而當時只修了 autostart
// 那一條路徑。依鐵律 16（同一 class 兩次穿過修法 ＝ 停下重審模型）：
// 錯的是「settlement 判斷跟著呼叫端走」，正解是它只能有一份——
// `isSettled` 因此搬進 `scripts/lib/turn-contract.mjs`，autostart 與 CLI 共用。
//
// 這一組跑**真的 CLI**（spawn），不是另抄一份 snippet：R13 的教訓是讀原始碼
// 或重寫判斷式的測試，對 production 退化沒有分辨力。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const CLI = join(process.cwd(), 'scripts/turn-contract.mjs')
/** @type {string[]} */
const boxes = []

afterAll(() => {
  for (const b of boxes) rmSync(b, { recursive: true, force: true })
})

const session = (id) => {
  const root = mkdtempSync(join(tmpdir(), 'tc-cli-'))
  boxes.push(root)
  const run = (...args) =>
    spawnSync('node', [CLI, ...args], {
      env: {
        ...process.env,
        CLAUDE_TURN_CONTRACT_ROOT: root,
        CLAUDE_CODE_SESSION_ID: id,
      },
      encoding: 'utf8',
    })
  const file = join(root, `${id}.json`)
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  return { root, run, read, file }
}

describe('turn-contract init · 不得覆蓋還沒結案的 contract', () => {
  it('未結案（有一筆 ready）→ 擋下，contract 原封不動', () => {
    const s = session('unfinished')
    s.run('init', '--goal', 'old', '--mode', 'enforce')
    s.run('add', 'W1', 'ready')
    s.run('terminal', 'complete')

    const before = s.read()
    const r = s.run('init', '--goal', 'new')

    expect(r.status, '第二次 init 沒有被擋下——未完成的工作會被蓋掉').not.toBe(0)
    const msg = `${r.stdout}${r.stderr}`
    expect(msg, '擋了但沒說清楚是哪一份、還剩什麼').toMatch(/還沒結案的 contract/u)
    expect(msg, '沒有列出未完成的 item').toMatch(/W1\(ready\)/u)
    expect(msg, '沒有告訴使用者逃生口').toMatch(/--force/u)

    const after = s.read()
    expect(after.mode, 'contract 被動到了').toBe(before.mode)
    expect(after.items, 'items 被清掉了').toEqual(before.items)
    expect(after.rootGoal).toBe('old')
  })

  it('--force → 放行，但把丟掉的東西印在 stderr（不是靜默覆蓋）', () => {
    const s = session('forced')
    s.run('init', '--goal', 'old', '--mode', 'enforce')
    s.run('add', 'W1', 'ready')
    s.run('terminal', 'complete')

    const r = s.run('init', '--goal', 'new', '--force')
    expect(r.status).toBe(0)
    expect(r.stderr, '--force 覆蓋卻沒留痕').toMatch(/丟掉未結案的 contract/u)
    expect(r.stderr, '沒說丟掉幾筆').toMatch(/未完成 1 筆/u)
    expect(s.read().items, '--force 之後應該是全新的空 contract').toEqual([])
  })

  // 誤報也會殺 gate：擋住合法流程的 gate 會被關掉。這兩條是另一側的 witness。
  it('已結案 → 照常放行，不需要 --force', () => {
    const s = session('settled')
    s.run('init', '--goal', 'old', '--mode', 'enforce')
    s.run('add', 'W1', 'ready')
    s.run('state', 'W1', 'done')
    s.run('terminal', 'complete')
    expect(s.run('check').stdout, '前置條件沒成立：這份 contract 其實沒結案').toMatch(/可以停/u)

    const r = s.run('init', '--goal', 'new')
    expect(r.status, '已結案的 contract 卻要 --force 才能開下一輪').toBe(0)
    expect(s.read().rootGoal).toBe('new')
  })

  it('沒有既有 contract → 照常放行', () => {
    const s = session('fresh')
    const r = s.run('init', '--goal', 'x')
    expect(r.status).toBe(0)
    expect(s.read().rootGoal).toBe('x')
  })
})

// ── 2026-08-28 Codex R15：corrupt contract 連 `--force` 都開不了 ─────────────
//
// 他的重現（head `0ee98a6f`）：
//
//     printf '{broken\n' > bad.json
//     CLAUDE_TURN_CONTRACT_ROOT=… CLAUDE_CODE_SESSION_ID=bad \
//       node scripts/turn-contract.mjs init --goal replacement --force
//
// 實測 rc=1 帶 stack trace，broken contract 原封不動。原因是
// `isSettled()` 對讀不出來的檔回 false → 走進「未結案」分支 → 那一支的第二次
// `JSON.parse` 直接 throw，**`--force` 根本沒機會被讀到**。
//
// 而 `--force` 的存在意義就是處理這種狀況：contract 壞掉時使用者唯一的
// 自我修復手段，就是明講「我知道那份沒了，開新的」。
describe('turn-contract init · 讀不出來的 contract', () => {
  const BROKEN = '{broken\n'

  it('不帶 --force → 擋下、rc≠0、不是 stack trace，而且告訴使用者用 --force', () => {
    const s = session('corrupt-blocked')
    s.run('init', '--goal', 'seed') // 先把目錄建出來
    writeFileSync(s.file, BROKEN)

    const r = s.run('init', '--goal', 'replacement')
    expect(r.status, 'corrupt contract 竟然被靜默覆蓋').not.toBe(0)
    const msg = `${r.stdout}${r.stderr}`
    expect(msg, '沒說是讀不出來').toMatch(/讀不出來/u)
    expect(msg, '沒告訴使用者逃生口').toMatch(/--force/u)
    expect(msg, '直接把 stack trace 噴給使用者').not.toMatch(/at JSON\.parse/u)
    expect(readFileSync(s.file, 'utf8'), '擋下了卻還是動到檔案').toBe(BROKEN)
  })

  it('--force → 真的覆蓋成功，並在 stderr 說明原本那份讀不出來', () => {
    const s = session('corrupt-forced')
    s.run('init', '--goal', 'seed')
    writeFileSync(s.file, BROKEN)

    const r = s.run('init', '--goal', 'replacement', '--force')
    expect(r.status, `--force 仍然開不了：${r.stdout}${r.stderr}`).toBe(0)
    expect(r.stderr, '覆蓋了卻沒說原本那份讀不出來').toMatch(/讀不出來/u)

    const after = s.read()
    expect(after.rootGoal).toBe('replacement')
    expect(after.items).toEqual([])
    expect(after.revision, '新開的 contract 應該是第 0 版').toBe(0)
    // 覆蓋完要能繼續用——不然只是把 wedge 從 init 搬到下一個指令
    expect(s.run('add', 'W1', 'x').status).toBe(0)
    expect(s.read().items.map((i) => i.id)).toEqual(['W1'])
    expect(existsSync(`${s.file}.lock`), '收工後鎖檔還在').toBe(false)
  })

  it('init 也在鎖內做「已結案嗎」的判斷（check-then-act 同型洞）', () => {
    // 這個 test runner 自己是活著的鎖持有者 → child 看到別人的 pid，搶不到。
    const s = session('init-locked')
    s.run('init', '--goal', 'old')
    const before = readFileSync(s.file, 'utf8')
    writeFileSync(`${s.file}.lock`, String(process.pid))

    const r = spawnSync('node', [CLI, 'init', '--goal', 'new'], {
      env: {
        ...process.env,
        CLAUDE_TURN_CONTRACT_ROOT: s.root,
        CLAUDE_CODE_SESSION_ID: 'init-locked',
        CLAUDE_TURN_CONTRACT_LOCK_TIMEOUT_MS: '300',
      },
      encoding: 'utf8',
    })
    expect(r.status, 'init 沒拿鎖就覆蓋了').not.toBe(0)
    const msg = `${r.stdout}${r.stderr}`
    expect(msg, '搶不到鎖卻噴 stack trace 給使用者').not.toMatch(/^\s+at /mu)
    expect(msg).toMatch(/拿不到 contract 的鎖/u)
    expect(readFileSync(s.file, 'utf8'), 'contract 被動到了').toBe(before)

    // 誤報側：放掉鎖之後同一個指令要能走完（這裡的 old 還沒結案，所以帶 --force）
    rmSync(`${s.file}.lock`)
    expect(s.run('init', '--goal', 'new', '--force').status, '放掉鎖之後 init 仍然失敗').toBe(0)
    expect(s.read().rootGoal).toBe('new')
  })

  // ── 2026-08-28 R16：JSON 合法 ≠ 形狀合法 ────────────────────────────────
  //
  // 上一輪只修了「JSON.parse 會 throw」那一種，然後直接
  // `(current.items ?? []).filter(...)` 對**沒驗過的資料**迭代。複審換一個值
  // 就穿過去，症狀跟原本那條一字不差（rc=2、檔案沒動、`--force` 無效）：
  //
  //   printf 'null\n'           → Cannot read properties of null (reading 'items')
  //   printf '{"items":"x"}\n'  → (current.items ?? []).filter is not a function
  //
  // 同一個 class 第二次穿過修法 → 停下重審模型（鐵律 16）：不是再列舉 null /
  // string / number，是**先驗形狀再迭代**——那正是 `asArray()` 當初存在的理由。
  // ⚠️ session id 只能用 ASCII：`contractPathFor` 會把非 `[A-Za-z0-9_-]` 換成 `_`，
  // 拿中文標籤當 id 的話測試寫的檔跟 CLI 讀的檔不是同一個（我第一版就這樣，
  // 六條全紅在一個假的理由上）。
  describe.each([
    ['null', 'nul', 'null\n'],
    ['字串當 items', 'str', '{"items":"x"}\n'],
    ['數字當 items', 'num', '{"items":5}\n'],
    ['物件當 items', 'obj', '{"schema":1,"items":{"a":1}}\n'],
    ['整份是陣列', 'arr', '[]\n'],
    ['整份是字串', 'txt', '"hi"\n'],
  ])('parse 得動但不是 contract：%s', (_why, id, payload) => {
    it('不帶 --force → 擋下、說得出哪裡不合法、檔案原封不動', () => {
      const s = session(`shape-${id}`)
      s.run('init', '--goal', 'seed')
      writeFileSync(s.file, payload)

      const r = s.run('init', '--goal', 'replacement')
      expect(r.status, '結構壞掉的 contract 被靜默覆蓋').not.toBe(0)
      const msg = `${r.stdout}${r.stderr}`
      expect(msg, '沒說是結構不合法').toMatch(/結構不合法/u)
      expect(msg, '沒告訴使用者逃生口').toMatch(/--force/u)
      expect(msg, '把 TypeError 直接噴給使用者').not.toMatch(/is not a function|Cannot read properties/u)
      expect(readFileSync(s.file, 'utf8'), '擋下了卻還是動到檔案').toBe(payload)
    })

    it('--force → 真的救得回來，而且覆蓋完能繼續用', () => {
      const s = session(`shape-forced-${id}`)
      s.run('init', '--goal', 'seed')
      writeFileSync(s.file, payload)

      const r = s.run('init', '--goal', 'replacement', '--force')
      expect(r.status, `--force 仍然開不了：${r.stdout}${r.stderr}`).toBe(0)
      expect(r.stderr, '覆蓋了卻沒說原本那份哪裡壞').toMatch(/結構不合法/u)
      expect(s.read().rootGoal).toBe('replacement')
      expect(s.run('add', 'W1', 'x').status, '只是把 wedge 搬到下一個指令').toBe(0)
    })
  })

  it('讀得出來但沒結案的那條路不受影響（訊息要分得開，不能兩種都說「讀不出來」）', () => {
    const s = session('still-r14')
    s.run('init', '--goal', 'old', '--mode', 'enforce')
    s.run('add', 'W1', 'ready')

    const r = s.run('init', '--goal', 'new')
    expect(r.status).not.toBe(0)
    const msg = `${r.stdout}${r.stderr}`
    expect(msg, 'R14 的訊息被 R15 的分支蓋掉了').toMatch(/還沒結案的 contract/u)
    expect(msg, '讀得出來的 contract 被說成讀不出來').not.toMatch(/讀不出來/u)
  })
})
