// Gate：CI 排隊 SLO 是不是**可執行的**，而且量的是真的會排隊的 self-hosted job（#1064）。
//
// 原本它是散文（「merge 後兩週重測 p90，沒降到 ≤2:00 就 roll back」）：
// 沒有 owner、沒有指令、沒有 schedule、沒有 artifact，唯一的計算器還在
// gitignored 的 `.tmp/ci-runner/survey.md` 附錄裡（Codex review #931 F3）。
//
// 這支守四件事：門檻沒被偷偷放寬、量不到不得偽裝成合格（含「只量到 hosted 樣本」）、
// 排隊起點不含 needs 依賴的等待、p90 的算法本身正確。

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

import {
  DEFAULT_JOB,
  DEFAULT_JOBS,
  MIN_SAMPLES,
  WATCHED,
  formatSeconds,
  percentile,
  queueStartMs,
  runnerPool,
} from '../../scripts/check-ci-queue-slo.mjs'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/check-ci-queue-slo.mjs')

/**
 * 求值 `runs-on` 那個 GitHub 表達式，回傳實際會選到的 runner。
 *
 * 為什麼不能比字串：Codex 在 `${{ ... }}` 最前面加一個 `false &&`，
 * `workflow_dispatch` / `self-hosted` / `ubuntu-24.04` 三個子串**全都還在**，
 * 於是「contains」型的斷言 14/14 全綠——而 escape hatch 已經永遠選不到
 * self-hosted 了。跟 pr-scope 的 C6 同一個病：比對條件內容擋不住語意繳械。
 *
 * 只支援這一個表達式用到的東西：`( )`、`&&`、`||`、`==`、字串字面值、
 * `fromJSON('[...]')`、以及 `github.*` / `inputs.*` 的 context 查找。
 * 看到不認得的東西就 throw——**不要猜**，猜錯的方向是「測試通過但語意不對」。
 *
 * @param {string} raw `${{ ... }}` 或純字串
 * @param {Record<string, any>} context
 */

/**
 * 把表達式切成 token，**每一個字元都要被消耗掉**。
 *
 * 上一版寫 `source.match(/…/g)`。`String.match` 加 `g` 只回傳有匹配到的片段，
 * **沒匹配到的字元靜默消失**——所以 `!true && (...)` 會被切成
 * `['true','&&','(',...]`，那個 `!` 不見了。Codex #931 F1 就是拿這個打的：
 * 他把 production expression 包成 `!true && (...)`，三個既有情境仍分別得到
 * `['self-hosted','jcv-dev']` / `ubuntu-24.04` / `ubuntu-24.04`，斷言全綠，
 * 而 GitHub 端 `!true && ...` 是 falsy——escape lane 已經死了。
 *
 * 檔頭那句「看到不認得的東西就 throw」當時是假的：宣稱與實作對不上，
 * 而假的誠實訊號比沒有訊號更危險。改用 sticky regex 從頭掃到尾，
 * 掃不動就報位置。
 */
function tokenize(source) {
  const pattern = /\s+|'[^']*'|\(|\)|&&|\|\||==|[A-Za-z_][\w.-]*/y
  const tokens = []
  let index = 0
  while (index < source.length) {
    pattern.lastIndex = index
    const matched = pattern.exec(source)
    if (!matched) {
      throw new Error(
        `不認得的字元 ${JSON.stringify(source[index])}（位置 ${index}）——不要猜，` +
          '猜錯的方向是「測試通過但語意不對」'
      )
    }
    if (matched[0].trim() !== '') tokens.push(matched[0])
    index = pattern.lastIndex
  }
  return tokens
}

function evaluateRunsOn(raw, context) {
  const text = String(raw).trim()
  const match = text.match(/^\$\{\{([\s\S]+)\}\}$/)
  if (!match) return text // 沒有表達式就是寫死的值

  const tokens = tokenize(match[1])
  let pos = 0
  const peek = () => tokens[pos]
  const take = () => tokens[pos++]

  const lookup = (path) => path.split('.').reduce((node, key) => node?.[key], context)

  function primary() {
    const token = take()
    if (token === '(') {
      const value = orExpr()
      if (take() !== ')') throw new Error('括號沒收尾')
      return value
    }
    if (token?.startsWith("'")) return token.slice(1, -1)
    if (token === 'fromJSON') {
      if (take() !== '(') throw new Error('fromJSON 後面不是括號')
      const value = orExpr()
      if (take() !== ')') throw new Error('fromJSON 沒收尾')
      return JSON.parse(value)
    }
    if (token === 'true') return true
    if (token === 'false') return false
    if (token === undefined) throw new Error('表達式提早結束')
    return lookup(token)
  }

  function eqExpr() {
    let left = primary()
    while (peek() === '==') {
      take()
      left = left === primary()
    }
    return left
  }

  function andExpr() {
    let left = eqExpr()
    while (peek() === '&&') {
      take()
      const right = eqExpr()
      // GitHub 的 `&&` 回傳的是值不是布林（falsy 就回左邊）
      left = left ? right : left
    }
    return left
  }

  function orExpr() {
    let left = andExpr()
    while (peek() === '||') {
      take()
      const right = andExpr()
      left = left ? left : right
    }
    return left
  }

  const value = orExpr()
  if (pos !== tokens.length) throw new Error(`表達式有沒吃完的 token：${tokens.slice(pos)}`)
  return value
}

describe('check-ci-queue-slo', () => {
  it('受監控的是 self-hosted heavy job，門檻 30:00，且帶著處置', () => {
    // #1064：原本只量 hosted 的 detect-paths，結構上不會排隊，SLO 永遠綠。
    // 門檻是依 self-hosted 現實起算的初值；改它要附同口徑實測，不能改完程式就算數。
    expect(DEFAULT_JOB, '預設量的不是 verify-static').toBe('verify-static')
    expect(DEFAULT_JOBS, '預設三段清單被改了').toEqual([
      'verify-static',
      'verify-tests',
      'verify-browser',
    ])
    expect(
      WATCHED,
      'hosted 的 detect-paths 又回到受監控清單 —— #1064 那個假綠儀表'
    ).not.toHaveProperty('detect-paths')
    for (const name of ['verify-static', 'verify-tests', 'verify-browser', 'verify-agent-bridge']) {
      const watched = WATCHED[name]
      expect(watched, `${name} 從受監控清單掉出去了`).toBeTruthy()
      expect(watched.thresholdSeconds, `${name} 門檻被改了`).toBe(1800)
      expect(watched.remedy, '沒有處置的門檻只是一個會叫的鬧鐘').toMatch(/self-hosted/)
      expect(watched.baseline, '沒有基準就講不出「有沒有變好」').toMatch(/3:05:00|verify-local|verify-static/)
    }
  })

  it('WATCHED 的 needs 跟 ci.yml 一致，且每支都路由到 self-hosted', () => {
    // 排隊起點 = max(job.created_at, needs 完成)。needs 寫錯或漏掉，
    // 依賴還在跑的時間就會被算成排隊（或反過來被洗掉）。
    // 腳本在 runner 上不裝依賴、讀不了 YAML，所以 needs 宣告在 WATCHED，這裡守兩邊同步。
    const ci = parseYaml(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8'))
    for (const [name, watched] of Object.entries(WATCHED)) {
      const declared = ci.jobs[name]?.needs
      expect(ci.jobs[name], `ci.yml 沒有 ${name} 這支 job`).toBeTruthy()
      expect([...watched.needs].sort(), `${name} 的 needs 與 ci.yml 不一致`).toEqual(
        [declared ?? []].flat().sort()
      )
      // 靜態 drift gate（不是 runtime 判池）：預設 pool 下這支必須選到 self-hosted。
      const selected = evaluateRunsOn(ci.jobs[name]['runs-on'], {
        github: { event_name: 'pull_request' },
        inputs: {},
        needs: { 'detect-paths': { outputs: { pool: undefined } } },
      })
      expect([selected].flat(), `${name} 不在 self-hosted 上 —— 量它不會量到排隊`).toContain(
        'self-hosted'
      )
    }
  })

  it('runnerPool / queueStartMs 的邊界', () => {
    expect(runnerPool({ labels: ['self-hosted', 'jcv-code-dev-ci'] })).toBe('self-hosted')
    expect(runnerPool({ labels: ['ubuntu-24.04'] })).toBe('hosted')
    expect(runnerPool({})).toBe('unknown')
    expect(runnerPool({ labels: [] })).toBe('unknown')
    expect(runnerPool({ labels: 'self-hosted' }), '字串不是陣列，不猜').toBe('unknown')
    // 還沒起跑時沒有 runner group 可交叉檢查，只看 labels
    expect(
      runnerPool({ labels: ['self-hosted'], started_at: null, runner_group_name: 'GitHub Actions' })
    ).toBe('self-hosted')
    expect(
      runnerPool({ labels: ['ubuntu-24.04'], started_at: 'x', runner_group_name: 'Default' }),
      'labels 說 hosted、卻被 self-hosted group 接走'
    ).toBe('unknown')

    const siblings = [{ name: 'detect-paths', completed_at: '2026-08-01T00:10:00Z' }]
    expect(queueStartMs({ created_at: '2026-08-01T00:00:00Z' }, siblings, ['detect-paths'])).toBe(
      Date.parse('2026-08-01T00:10:00Z')
    )
    expect(queueStartMs({ created_at: '2026-08-01T00:20:00Z' }, siblings, ['detect-paths'])).toBe(
      Date.parse('2026-08-01T00:20:00Z')
    )
    expect(
      Number.isNaN(queueStartMs({ created_at: '2026-08-01T00:20:00Z' }, [], ['detect-paths']))
    ).toBe(true)
    expect(Number.isNaN(queueStartMs({}, siblings, []))).toBe(true)
  })

  it('樣本不足回 2，不回 0', () => {
    // 「量不到」跟「量過而且合格」必須長得不一樣。回 0 的話，CI 完全沒跑的
    // 那兩週會拿到綠燈，而那正是最該警覺的狀態。
    expect(MIN_SAMPLES).toBeGreaterThanOrEqual(20)

    const source = readFileSync(SCRIPT, 'utf8')
    const index = source.indexOf(`waits.length < MIN_SAMPLES`)
    expect(index, '樣本數下限的判斷不見了').toBeGreaterThan(0)
    const block = source.slice(index, index + 400)
    expect(block, '樣本不足時沒有 exit 2').toMatch(/process\.exit\(2\)/)
  })

  it('認不得的 job 沒有預設門檻，要求明確傳 --threshold', () => {
    // 預設一個門檻給沒人量過的 job，等於憑空發明一個 SLO。
    const result = spawnSync(process.execPath, [SCRIPT, '--job', 'no-such-job'], {
      cwd: REPO,
      encoding: 'utf8',
    })
    expect(result.status).toBe(2)
    expect(result.stderr).toMatch(/不在受監控清單裡/)
  })

  it('p90 用線性內插，不是「第 ceil(0.9n) 個」', () => {
    // 取整版本在樣本少的時候會跳一大階，讓「過不過門檻」變成看樣本數。
    // expected 值是手算的，不是從實作反推：
    //   1..10 的 p90 → position = 9 * 0.9 = 8.1 → 9 + (10-9)*0.1 = 9.1
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1, 10)
    //   1..5 的 p50 → position = 4 * 0.5 = 2 → 剛好第三個 = 3
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3)
    // 順序不該影響結果
    expect(percentile([10, 1, 5], 0.5)).toBe(5)
    // 空樣本是 NaN 而不是 0——0 會被當成「等 0 秒，非常好」
    expect(Number.isNaN(percentile([], 0.9))).toBe(true)
  })

  it('formatSeconds 對不可用值印 n/a，不印 0:00', () => {
    // `0:00` 讀起來是「完全沒等」，是最好的結果；把「算不出來」印成那樣
    // 就是假的誠實訊號。
    expect(formatSeconds(NaN)).toBe('n/a')
    expect(formatSeconds(0)).toBe('0:00')
    expect(formatSeconds(125)).toBe('2:05')
    expect(formatSeconds(6147)).toBe('102:27')
  })

  // 多頁情境每次要 spawn 上百次假 gh（每個 run 一次 jobs 請求），單一測試在 CI 滿載下約 16–25 秒，
  // 超過全域 testTimeout 15s。只放寬這幾個多頁測試的時限，斷言不變。
  const MULTI_PAGE_TIMEOUT_MS = 90_000

  /**
   * 造一個可執行的假 `gh`，回指定的 runs 與每個 run 的 jobs，然後跑**真的 CLI**。
   *
   * 必須是單一可執行檔：腳本是 `spawnSync(GH, args)`，`GH` 不能是
   * 「node 加一個檔案」那種兩段式的字串。所以包一層 shell wrapper。
   *
   * fixture 的形狀照 GitHub jobs API：每個 job 帶 `labels`（requested labels）、
   * `runner_group_name`、`created_at`／`started_at`／`completed_at`。
   *
   * @param {{created_at?: string, jobs: object[]}[]} runs
   * @param {string[]} [args]
   */
  function runWithFakeGh(runs, args = [], fake = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'ci-queue-slo-fake-'))
    try {
      const payload = path.join(dir, 'runs.json')
      const requests = path.join(dir, 'requests.log')
      writeFileSync(payload, JSON.stringify({ runs, fake }))

      // 照 GitHub REST 行為：runs 依建立時間新到舊（fixture 陣列順序即新到舊）、
      // 認 `per_page`／`page`／`event`／`created=>=`；repo 層 `actions/runs` 跨 workflow，
      // `actions/workflows/<file>/runs` 只回該 workflow。每一個請求都寫進 log 供斷言。
      const impl = path.join(dir, 'fake-gh.mjs')
      writeFileSync(
        impl,
        [
          "import { appendFileSync, readFileSync } from 'node:fs'",
          `const { runs, fake } = JSON.parse(readFileSync(${JSON.stringify(payload)}, 'utf8'))`,
          "const url = String(process.argv[3] ?? '')",
          `appendFileSync(${JSON.stringify(requests)}, url + '\\n')`,
          'const all = runs.map((run, i) => ({',
          '  id: run.id ?? 1000 + i,',
          "  path: run.workflow ?? '.github/workflows/ci.yml',",
          "  event: run.event ?? 'pull_request',",
          "  created_at: run.created_at ?? '2026-08-01T00:00:00Z',",
          '  jobs: run.jobs,',
          '}))',
          "const [route, query = ''] = url.split('?')",
          'const params = new URLSearchParams(query)',
          'const listMatch = route.match(/actions\\/(?:workflows\\/([^/]+)\\/)?runs$/)',
          'if (listMatch) {',
          "  const perPage = Number(params.get('per_page') ?? 30)",
          "  const page = Number(params.get('page') ?? 1)",
          "  const event = params.get('event')",
          "  const created = params.get('created')",
          '  let list = all.filter((run) => !event || run.event === event)',
          "  if (listMatch[1]) list = list.filter((run) => run.path === '.github/workflows/' + listMatch[1])",
          "  if (created && created.startsWith('>=')) list = list.filter((run) => run.created_at >= created.slice(2))",
          '  let slice = list.slice((page - 1) * perPage, page * perPage)',
          '  // 分頁期間有新 run 插到最前面：下一頁開頭會重複上一頁最後一筆',
          '  if (fake.duplicateAcrossPages && page > 1) slice = list.slice((page - 1) * perPage - 1, page * perPage - 1)',
          '  slice = slice.map(({ jobs, ...run }) => run)',
          "  if (fake.listPayload === 'missing') process.stdout.write(JSON.stringify({ total_count: list.length }))",
          "  else if (fake.listPayload === 'wrong-workflow') process.stdout.write(JSON.stringify({ total_count: list.length, workflow_runs: slice.map((run) => ({ ...run, path: '.github/workflows/pr-scope.yml' })) }))",
          '  else process.stdout.write(JSON.stringify({ total_count: list.length, workflow_runs: slice }))',
          '} else {',
          '  const m = route.match(/runs\\/(\\d+)\\/jobs$/)',
          '  const run = m ? all.find((candidate) => candidate.id === Number(m[1])) : undefined',
          '  if (!run) { process.stderr.write(`HTTP 404: ${url}`); process.exit(1) }',
          "  if (fake.jobsPayload === 'missing') process.stdout.write(JSON.stringify({ total_count: 1 }))",
          '  else process.stdout.write(JSON.stringify({ total_count: run.jobs.length, jobs: run.jobs }))',
          '}',
        ].join('\n')
      )

      const wrapper = path.join(dir, 'gh')
      writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${impl}" "$@"\n`)
      chmodSync(wrapper, 0o755)

      const limitArgs = args.includes('--limit')
        ? []
        : ['--limit', String(Math.min(runs.length, 1000))]
      const result = spawnSync(process.execPath, [SCRIPT, ...limitArgs, ...args], {
        cwd: REPO,
        encoding: 'utf8',
        env: { ...process.env, GH_BIN: wrapper },
      })
      let requested = []
      try {
        requested = readFileSync(requests, 'utf8').split('\n').filter(Boolean)
      } catch {
        // 一個請求都沒發
      }
      return { ...result, requested, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  // ── fixture 積木 ──────────────────────────────────────────────────────────
  // 時間全部是「run 建立後第幾秒」，expected 值用手算，不從實作反推。
  const T0 = Date.parse('2026-08-01T00:00:00Z')
  const at = (seconds) => new Date(T0 + seconds * 1000).toISOString()
  const HOSTED = { labels: ['ubuntu-24.04'], runner_group_name: 'GitHub Actions' }
  const SELF_HOSTED = { labels: ['self-hosted', 'jcv-code-dev-ci'], runner_group_name: 'Default' }

  /** hosted 上的 detect-paths：3 秒起跑，`completed` 秒結束 */
  const detectJob = ({ completed = 13 } = {}) => ({
    name: 'detect-paths',
    status: 'completed',
    conclusion: 'success',
    ...HOSTED,
    created_at: at(0),
    started_at: at(3),
    completed_at: at(completed),
  })

  /** self-hosted 上的重 job；`created` 預設在 detect-paths 結束之後一秒 */
  const heavyJob = ({ name = 'verify-static', created = 14, started, ...rest }) => ({
    name,
    status: 'completed',
    conclusion: 'success',
    ...SELF_HOSTED,
    created_at: at(created),
    started_at: started === null ? null : at(started),
    completed_at: started === null ? null : at(started + 1500),
    ...rest,
  })

  const runOf = (...jobs) => ({ jobs })
  /** 排隊 46 秒（started 60 − anchor 14）的健康 run（涵蓋三段） */
  const healthyRun = () =>
    runOf(
      detectJob(),
      heavyJob({ name: 'verify-static', started: 60 }),
      heavyJob({ name: 'verify-tests', started: 60 }),
      heavyJob({ name: 'verify-browser', started: 60 })
    )
  const repeat = (count, make) => Array.from({ length: count }, make)

  it('self-hosted 排隊 3 小時必須紅 —— 不能拿 hosted 的 detect-paths 印「目標達成」', () => {
    // #1064 的原始症狀：detect-paths（hosted）p90 0:05「✓ 目標達成」，同一時間
    // verify-static（self-hosted）從 run 建立到真正開始排了 3:05:00。
    // 3:05:00 = 11100 秒；anchor = detect-paths 完成的第 13 秒與 job 建立的第 14 秒取大 = 14。
    const runs = repeat(MIN_SAMPLES, () =>
      runOf(
        detectJob(),
        heavyJob({ name: 'verify-static', started: 14 + 11100 }),
        heavyJob({ name: 'verify-tests', started: 60 }),
        heavyJob({ name: 'verify-browser', started: 60 })
      )
    )
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])

    expect(result.status, `3 小時佇列卻沒紅：\n${result.output}`).toBe(1)
    expect(result.output).toMatch(/verify-static/)
    expect(result.output).toMatch(/p90 超過門檻/)
    expect(result.output).toContain('CI_HOSTED_AVAILABLE 設為 false（或刪除）')
    expect(result.output).toContain('PR detect-paths／pr-scope 使用 [self-hosted, jcv-code-dev-ci]')
    expect(result.output).toContain('重跑失敗的 PR workflows')
    expect(result.output).toContain('dispatch runner=self-hosted')
    expect(result.output).toContain('CI_HOSTED_AVAILABLE 設為 true')
    expect(result.output).toContain('verify-local／verify-agent-bridge 仍在 self-hosted')
    expect(result.output, '不該拿 detect-paths 當代表').not.toMatch(/目標達成/)
  })

  it('全部 self-hosted 樣本排隊很短時放行 —— 上面那條不是恆紅', () => {
    const result = runWithFakeGh(repeat(MIN_SAMPLES, healthyRun))
    expect(result.status, `健康佇列沒放行：\n${result.output}`).toBe(0)
    expect(result.output).toMatch(/目標達成/)
    // 46 秒 = 0:46，手算
    expect(result.output).toMatch(/p90 0:46/)
  })

  it('被量的 job 只在 hosted 上跑（沒有任何 self-hosted 樣本）→ exit 2，不印綠', () => {
    // 有人把 verify-static 的 runs-on 搬到 hosted 時，這支不能靜靜去量一個不會排隊的東西。
    const runs = repeat(MIN_SAMPLES, () => runOf(detectJob(), heavyJob({ started: 20, ...HOSTED })))
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])
    expect(result.status, `hosted-only 卻沒有 fail closed：\n${result.output}`).toBe(2)
    expect(result.output).toMatch(/沒有任何 self-hosted 樣本/)
    expect(result.output).not.toMatch(/目標達成/)
  })

  it('明確量 detect-paths（hosted）也 fail closed —— #1064 那個儀表不准復活', () => {
    const result = runWithFakeGh(repeat(MIN_SAMPLES, healthyRun), [
      '--job',
      'detect-paths',
      '--threshold',
      '120',
    ])
    expect(result.status, `量 hosted 的 detect-paths 竟然有結論：\n${result.output}`).toBe(2)
    expect(result.output).toMatch(/沒有任何 self-hosted 樣本/)
  })

  it('needs 依賴的等待不算排隊 —— 起點是依賴 job 完成，不是 run 建立', () => {
    // detect-paths 自己慢到第 2400 秒才完成；verify-local 的 job 物件在第 0 秒就建立，
    // 第 2420 秒開始。真正排隊（等 runner）= 2420 − max(0, 2400) = 20 秒 = 0:20。
    // 舊口徑（started − run.created_at）會算成 40:20，超過門檻假紅。
    const runs = repeat(MIN_SAMPLES, () =>
      runOf(
        detectJob({ completed: 2400 }),
        heavyJob({ name: 'verify-static', created: 0, started: 2420 }),
        heavyJob({ name: 'verify-tests', created: 0, started: 2420 }),
        heavyJob({ name: 'verify-browser', created: 0, started: 2420 })
      )
    )
    const result = runWithFakeGh(runs)
    expect(result.status, `依賴等待被算成排隊：\n${result.output}`).toBe(0)
    expect(result.output).toMatch(/p90 0:20/)
  })

  it('re-run 的排隊從那次 job 建立起算，不從原 run 建立起算', () => {
    // run 在 T0 建立，verify-local 隔天（第 86400 秒）re-run，30 秒後開始。
    // 舊口徑會算成 24 小時。
    const runs = repeat(MIN_SAMPLES, () =>
      runOf(
        detectJob(),
        heavyJob({ name: 'verify-static', created: 86400, started: 86430 }),
        heavyJob({ name: 'verify-tests', created: 86400, started: 86430 }),
        heavyJob({ name: 'verify-browser', created: 86400, started: 86430 })
      )
    )
    const result = runWithFakeGh(runs)
    expect(result.status, `re-run 被算成排隊一整天：\n${result.output}`).toBe(0)
    expect(result.output).toMatch(/p90 0:30/)
  })

  it('依賴 job 不在同一個 run 的 jobs 裡 → 該樣本量不到，不拿 run 建立時間硬算', () => {
    const runs = repeat(MIN_SAMPLES, () => runOf(heavyJob({ created: 0, started: 2420 })))
    const result = runWithFakeGh(runs)
    expect(result.status, `缺依賴錨點卻給了結論：\n${result.output}`).toBe(2)
    expect(result.output).toMatch(/找不到依賴 job/)
  })

  for (const [label, patch] of [
    ['labels 欄位缺漏', { labels: undefined }],
    ['labels 是空陣列', { labels: [] }],
    [
      'labels 說 self-hosted、實際 runner group 是 GitHub hosted',
      { runner_group_name: 'GitHub Actions' },
    ],
  ]) {
    it(`${label} → fail closed（exit 2），不猜它在哪個池`, () => {
      const runs = [
        ...repeat(MIN_SAMPLES, healthyRun),
        runOf(detectJob(), heavyJob({ started: 60, ...patch })),
      ]
      const result = runWithFakeGh(runs, ['--job', 'verify-static'])
      expect(result.status, `${label} 卻給了結論：\n${result.output}`).toBe(2)
      expect(result.output).toMatch(/判斷不了它跑在哪個 runner 池/)
      expect(result.output).not.toMatch(/目標達成/)
    })
  }

  /** self-hosted 上從未起跑就結束的 job */
  const neverStartedJob = (conclusion, status = 'completed') =>
    heavyJob({ started: null, conclusion, status, runner_name: '', steps: [] })

  it('拿不到 runner（沒起跑就結束）必須紅 —— 不是排隊慢，是拿不到資源', () => {
    // Codex 複驗實證的 false green：20 個正常樣本加 1 個
    // `started_at=null / conclusion=failure` 的 job，舊版 CLI 回 RC=0。
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      runOf(detectJob(), neverStartedJob('failure')),
    ]
    const result = runWithFakeGh(runs)

    expect(result.status, `拿不到 runner 卻回 0：\n${result.output}`).toBe(1)
    expect(result.output).toMatch(/完全沒有起跑/)
    expect(result.output, '沒有印處置 —— 被叫醒的人不知道要做什麼').toMatch(/處置：/)
  })

  it('樣本不足時，拿不到 runner 仍然要紅 —— availability 不能被 sample gate 蓋掉', () => {
    // 拿不到 runner 的真實形狀就是樣本變少；讓「樣本不足（exit 2）」蓋掉
    // 「拿不到 runner（exit 1）」就是本末倒置。
    const runs = [...repeat(3, healthyRun), runOf(detectJob(), neverStartedJob('failure'))]
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])

    expect(result.status, `樣本不足時把拿不到 runner 蓋掉了：\n${result.output}`).toBe(1)
    expect(result.output, '報成「量不到」而不是「拿不到 runner」').toMatch(/完全沒有起跑/)
    expect(result.output, '不該報成樣本不足').not.toMatch(/判斷不了/)
  })

  it('預設三段中任一段慢／拿不到 runner／樣本不足都會讓整支 CLI 非零', () => {
    const slowBrowser = repeat(MIN_SAMPLES, () =>
      runOf(
        detectJob(),
        heavyJob({ name: 'verify-static', started: 60 }),
        heavyJob({ name: 'verify-tests', started: 60 }),
        heavyJob({ name: 'verify-browser', started: 14 + 3600 })
      )
    )
    expect(runWithFakeGh(slowBrowser).status).toBe(1)

    const missingTests = repeat(MIN_SAMPLES, () =>
      runOf(
        detectJob(),
        heavyJob({ name: 'verify-static', started: 60 }),
        heavyJob({ name: 'verify-browser', started: 60 })
      )
    )
    expect(runWithFakeGh(missingTests).status).toBe(2)
  })

  it('cancelled／還在排隊 不算拿不到 runner（skipped 另見下方 native 形狀）', () => {
    // cancel-in-progress 的正常 churn、正常的進行中，都會沒有 started_at
    // （Qwen 第二輪 NF1）。誤報比漏報更快讓人不理這支。
    // skipped 的舊 null 形狀也保留：兩種形狀都不得算拿不到 runner。
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      runOf(detectJob(), neverStartedJob('cancelled')),
      runOf(detectJob(), neverStartedJob('skipped')),
      runOf(detectJob(), neverStartedJob(null, 'queued')),
    ]
    const result = runWithFakeGh(runs)
    expect(result.status, `正常 churn 被當成拿不到 runner：\n${result.output}`).toBe(0)
  })

  // ── #1064 FIX1：skipped 不是樣本 ─────────────────────────────────────────
  // 真 API 的 skipped 長這樣（run 38730710246 的 verify-agent-bridge）：
  // started_at 有值（= created_at）、completed_at 早於 started_at、
  // runner_id=null、steps=[]、runner_group_name=null。
  // 以 `started_at` 非空判斷「有起跑」會把它算成 waited≈0 的樣本。
  const nativeSkippedJob = (name = 'verify-static') => ({
    name,
    status: 'completed',
    conclusion: 'skipped',
    labels: ['self-hosted', 'jcv-code-dev-ci'],
    runner_group_name: null,
    runner_id: null,
    runner_name: null,
    steps: [],
    created_at: at(14),
    started_at: at(14),
    completed_at: at(13),
  })
  /** 真的跑過的 job（failure／cancelled 也有 runner 與 steps） */
  const executedJob = (conclusion, started) =>
    heavyJob({ started, conclusion, runner_id: 21, steps: [{ name: 'Set up job' }] })

  it('FIX1：全是 native skipped × MIN_SAMPLES → exit 2、有效樣本 0、不印目標達成', () => {
    const runs = repeat(MIN_SAMPLES, () => runOf(detectJob(), nativeSkippedJob()))
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])
    expect(result.status, `skipped 湊滿樣本印了綠：\n${result.output}`).toBe(2)
    expect(result.output).not.toMatch(/目標達成/)
    expect(result.output).toMatch(/只有 0 個 self-hosted 樣本/)
    expect(result.output, '要看得出 skipped 被排除').toMatch(/排除 skipped 20 個/)
  })

  it('FIX1：18 skipped ＋ 2 個真起跑等 10800 秒 → exit 2（只有 2 筆有效），不得 exit 0', () => {
    const runs = [
      ...repeat(18, () => runOf(detectJob(), nativeSkippedJob())),
      ...repeat(2, () => runOf(detectJob(), heavyJob({ started: 14 + 10800 }))),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])
    expect(result.status, `skipped 稀釋 p90 後放行：\n${result.output}`).toBe(2)
    expect(result.output).toMatch(/只有 2 個 self-hosted 樣本/)
    expect(result.output).not.toMatch(/目標達成/)
  })

  it('FIX1：已實際執行的 failure／cancelled 仍計入樣本，不被整批排除', () => {
    // 10 個 success ＋ 5 failure ＋ 5 cancelled（皆有 runner_id 與 steps，等 46 秒）。
    // 若把「非 success」整批排除，樣本只剩 10 → exit 2；正確是 20 筆全算 → exit 0。
    const runs = [
      ...repeat(10, healthyRun),
      ...repeat(5, () => runOf(detectJob(), executedJob('failure', 60))),
      ...repeat(5, () => runOf(detectJob(), executedJob('cancelled', 60))),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--json'])
    expect(result.status, `已執行的 failure／cancelled 被排除：\n${result.output}`).toBe(0)
    expect(result.output).toMatch(/"samples": 20/)
    expect(result.output).toMatch(/目標達成/)
  })

  it('FIX1：足量有效樣本 ＋ skipped → skipped 只是被排除，不影響判決', () => {
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      ...repeat(5, () => runOf(detectJob(), nativeSkippedJob())),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--json'])
    expect(result.status, `skipped 干擾了判決：\n${result.output}`).toBe(0)
    expect(result.output).toMatch(/"samples": 20/)
    expect(result.output).toMatch(/"skipped": 5/)
    expect(result.output).toMatch(/排除 skipped 5 個/)
    expect(result.output).toMatch(/p90 0:46/)
  })

  it('FIX1：大量 skipped 不會把真實的慢 p90 稀釋成綠', () => {
    // 15 個等 46 秒 ＋ 5 個等 3600 秒（p90 紅），再混 40 個 skipped（入樣 waited≈0 會稀釋成綠）。
    const runs = [
      ...repeat(15, healthyRun),
      ...repeat(5, () => runOf(detectJob(), heavyJob({ started: 14 + 3600 }))),
      ...repeat(40, () => runOf(detectJob(), nativeSkippedJob())),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static'])
    expect(result.status, `skipped 稀釋了 p90：\n${result.output}`).toBe(1)
    expect(result.output).toMatch(/p90 超過門檻/)
  })

  it('FIX2：p50 合格、p90 超標 → exit 1（判決用 p90，不是 p50）', () => {
    // 17 筆 46 秒 ＋ 3 筆 3600 秒，n=20：p90 位置 (20-1)*0.9=17.1，
    // sorted[17]、sorted[18] 都是 3600 → p90=3600；p50 位置 9.5，sorted[9]、sorted[10] 都是 46 → p50=46。
    const runs = [
      ...repeat(17, healthyRun),
      ...repeat(3, () => runOf(detectJob(), heavyJob({ started: 14 + 3600 }))),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--json'])
    expect(result.output).toMatch(/"p50": 46/)
    expect(result.output).toMatch(/"p90": 3600/)
    expect(result.status, `p50 合格、p90 超標卻放行：\n${result.output}`).toBe(1)
    expect(result.output).toMatch(/p90 超過門檻/)
    expect(result.output).not.toMatch(/目標達成/)
  })

  // ── 2026-12-04 樣本集合：只掃 CI workflow、真的分頁、上限與錯誤 fail closed ───────
  // 現場：自然 45138154609／46388276250 各 13/20、dispatch 47317158899 14/20。
  // 根因：舊查詢是 repo 層 `actions/runs?event=pull_request&per_page=min(limit,100)`，
  // 單頁。PR scope、Visual Canonical Gate 等 workflow 的 PR run 吃掉約 65% 的 100 筆，
  // 窗口只剩約 1–3 天的 CI run；傳 >100 也只拿一頁。
  // 這組 fixture 不是「多拿到樣本就算好」：上限仍是上限、樣本下限 20 與門檻 1800 不動、
  // 樣本不足仍紅、慢佇列仍紅。
  const OTHER = '.github/workflows/pr-scope.yml'
  const otherRun = () => ({ workflow: OTHER, jobs: [{ name: 'scope', ...HOSTED }] })
  /** PD-23 後非 merge-ready 的 CI run：verify-local 未求值、名稱是原始表達式，conclusion=skipped */
  const deferredRun = () =>
    runOf(detectJob(), {
      ...nativeSkippedJob(),
      name: "(github.event_name != 'pull_request') && 'verify-local' || 'verify-local-deferred'",
    })
  const parseJson = (output) =>
    JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))

  it('集合：只掃 CI workflow 的 pull_request run —— 別的 workflow 不得吃掉 --limit', () => {
    // 100 筆較新的 pr-scope run ＋ 20 筆 CI healthy。舊查詢單頁 100 筆全是 pr-scope → 0 樣本。
    const runs = [...repeat(100, otherRun), ...repeat(MIN_SAMPLES, healthyRun)]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '100', '--json'])
    expect(result.status, `別的 workflow 吃掉了量測窗：\n${result.output}`).toBe(0)
    const list = result.requested.filter((url) => !/\/jobs/.test(url))
    expect(list.length).toBeGreaterThan(0)
    for (const url of list) {
      expect(url).toMatch(/actions\/workflows\/ci\.yml\/runs\?/)
      expect(url).toMatch(/event=pull_request/)
    }
    const json = parseJson(result.output)
    expect(json.workflow).toBe('.github/workflows/ci.yml')
    expect(json.runsScanned).toBe(MIN_SAMPLES)
    expect(json.samples).toBe(MIN_SAMPLES)
  })

  it('頁界：--limit >100 必須真的分頁，不能默默只拿第一頁', () => {
    // 130 筆 deferred（沒有 verify-static）＋ 20 筆 healthy，共 150。舊碼 per_page=100 單頁 → 0 樣本。
    const runs = [...repeat(130, deferredRun), ...repeat(MIN_SAMPLES, healthyRun)]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '150', '--json'])
    expect(result.status, `第二頁沒拿：\n${result.output}`).toBe(0)
    const json = parseJson(result.output)
    expect(json.runsScanned).toBe(150)
    expect(json.samples).toBe(MIN_SAMPLES)
    expect(json.runsWithoutJob, '未求值的 deferred run 要計數，不是消失').toBe(130)
    expect(json.truncated).toBe(false)
    expect(result.requested.filter((url) => /[?&]page=2(&|$)/.test(url))).toHaveLength(1)
  })

  it('上限：--limit 是上限，不是「拿到夠為止」—— 截斷照實標示、樣本不足仍紅', () => {
    const runs = [...repeat(130, deferredRun), ...repeat(MIN_SAMPLES, healthyRun)]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '100', '--json'])
    expect(result.status, `超過上限去湊樣本：\n${result.output}`).toBe(2)
    const json = parseJson(result.output)
    expect(json.runsScanned).toBe(100)
    expect(json.samples).toBe(0)
    expect(json.truncated, '還有更舊的 run 沒掃要講').toBe(true)
    expect(result.output).toMatch(/只有 0 個 self-hosted 樣本/)
    expect(result.output).toMatch(/上限/)
    expect(result.output).not.toMatch(/目標達成/)
  })

  it('防重：分頁期間新 run 插入造成跨頁重複 → 同一 run 只算一次', () => {
    // 110 筆 healthy。duplicateAcrossPages 讓第 2 頁開頭重複第 1 頁最後一筆（新 run 插到最前面的形狀）。
    const runs = [...repeat(110, healthyRun)]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '110', '--json'], { duplicateAcrossPages: true })
    expect(result.status, result.output).toBe(0)
    const json = parseJson(result.output)
    expect(json.duplicateRuns).toBe(1)
    expect(json.samples, '重複 run 被算兩次').toBe(json.runsScanned)
    const jobCalls = result.requested.filter((url) => /\/jobs/.test(url))
    expect(new Set(jobCalls).size, '同一 run 的 jobs 被抓兩次').toBe(jobCalls.length)
  })

  it('窗口：--since 下界跨頁照樣生效，且輸出實際涵蓋的時間範圍', () => {
    const day = (n) => `2026-11-${String(n).padStart(2, '0')}T12:00:00Z`
    // 新到舊：30 筆 11-30、30 筆 11-25（皆 healthy）、50 筆 11-10（慢，窗外）
    const runs = [
      ...repeat(30, () => ({ ...healthyRun(), created_at: day(30) })),
      ...repeat(30, () => ({ ...healthyRun(), created_at: day(25) })),
      ...repeat(50, () => ({
        ...runOf(detectJob(), heavyJob({ started: 14 + 7200 })),
        created_at: day(10),
      })),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '1000', '--since', '2026-11-20', '--json'])
    expect(result.status, result.output).toBe(0)
    const json = parseJson(result.output)
    expect(json.runsScanned).toBe(60)
    expect(json.windowNewest).toBe(day(30))
    expect(json.windowOldest).toBe(day(25))
    expect(json.truncated).toBe(false)
  })

  it('多頁下的 20 樣本下限：19 筆仍是量不到（exit 2），20 筆才有判決', () => {
    const nineteen = [...repeat(120, deferredRun), ...repeat(MIN_SAMPLES - 1, healthyRun)]
    const short = runWithFakeGh(nineteen, ['--job', 'verify-static', '--limit', '1000'])
    expect(short.status, short.output).toBe(2)
    expect(short.output).toMatch(/只有 19 個 self-hosted 樣本（需要 20）/)
    const twenty = [...repeat(120, deferredRun), ...repeat(MIN_SAMPLES, healthyRun)]
    expect(runWithFakeGh(twenty, ['--job', 'verify-static', '--limit', '1000']).status).toBe(0)
  }, MULTI_PAGE_TIMEOUT_MS)

  it('門檻上下：多頁下 p90 恰 1800 放行、1801 紅（門檻不動）', () => {
    const at1800 = [
      ...repeat(120, deferredRun),
      ...repeat(MIN_SAMPLES, () => runOf(detectJob(), heavyJob({ started: 14 + 1800 }))),
    ]
    const at1801 = [
      ...repeat(120, deferredRun),
      ...repeat(MIN_SAMPLES, () => runOf(detectJob(), heavyJob({ started: 14 + 1801 }))),
    ]
    expect(runWithFakeGh(at1800, ['--job', 'verify-static', '--limit', '1000']).status).toBe(0)
    const red = runWithFakeGh(at1801, ['--job', 'verify-static', '--limit', '1000'])
    expect(red.status, red.output).toBe(1)
    expect(red.output).toMatch(/p90 超過門檻/)
  }, MULTI_PAGE_TIMEOUT_MS)

  it('pool／needs：多頁混 hosted、缺錨點時各自計數，不混入樣本', () => {
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      ...repeat(90, deferredRun),
      ...repeat(3, () => runOf(detectJob(), heavyJob({ started: 20, ...HOSTED }))),
      ...repeat(2, () => runOf(heavyJob({ created: 0, started: 9000 }))),
    ]
    const result = runWithFakeGh(runs, ['--job', 'verify-static', '--limit', '1000', '--json'])
    expect(result.status, result.output).toBe(0)
    const json = parseJson(result.output)
    expect(json).toMatchObject({
      samples: 20,
      hostedSkipped: 3,
      unanchored: 2,
      runsWithoutJob: 90,
      runsScanned: 115,
    })
  }, MULTI_PAGE_TIMEOUT_MS)

  it('可觀測性：cancelled 樣本、進行中、時間戳反向各自計數；反向不靜默丟棄', () => {
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      runOf(detectJob(), executedJob('cancelled', 60)),
      runOf(detectJob(), neverStartedJob(null, 'queued')),
    ]
    const ok = parseJson(runWithFakeGh(runs, ['--job', 'verify-static', '--json']).output)
    expect(ok).toMatchObject({ samples: 21, cancelledSamples: 1, pending: 1, invalidWait: 0 })

    // started 早於排隊起點：資料矛盾，記下並 fail closed，不當成「沒這筆」。
    const bad = runWithFakeGh(
      [...runs, runOf(detectJob({ completed: 500 }), heavyJob({ started: 100 }))],
      ['--job', 'verify-static', '--json']
    )
    expect(bad.status, bad.output).toBe(2)
    expect(parseJson(bad.output).invalidWait).toBe(1)
    expect(bad.output).not.toMatch(/目標達成/)
  })

  it('--json 綠燈時 stdout 仍是純 JSON —— artifact queue-slo.json 要能 parse', () => {
    const result = runWithFakeGh(repeat(MIN_SAMPLES, healthyRun), ['--json'])
    expect(result.status, result.output).toBe(0)
    expect(JSON.parse(result.stdout).jobs.map((j) => [j.job, j.samples])).toEqual([
      ['verify-static', MIN_SAMPLES],
      ['verify-tests', MIN_SAMPLES],
      ['verify-browser', MIN_SAMPLES],
    ])
    expect(result.stderr).toMatch(/目標達成/)
  })

  for (const [label, fake] of [
    ['runs 回應缺 workflow_runs', { listPayload: 'missing' }],
    ['runs 回應混入別的 workflow', { listPayload: 'wrong-workflow' }],
    ['jobs 回應缺 jobs 陣列', { jobsPayload: 'missing' }],
  ]) {
    it(`API 形狀不對（${label}）→ exit 2 fail closed，不印綠也不算成 p90 紅`, () => {
      const result = runWithFakeGh(repeat(MIN_SAMPLES, healthyRun), [], fake)
      expect(result.status, result.output).toBe(2)
      expect(result.output, '要講是 API 回應形狀錯，不是樣本不足').toMatch(/API 回應/)
      expect(result.output).not.toMatch(/目標達成/)
    })
  }

  for (const limit of ['0', '-1', 'abc', '1.5', '1001']) {
    it(`--limit ${limit} 不是 1..1000 的整數 → exit 2，不打 API`, () => {
      const result = runWithFakeGh(repeat(MIN_SAMPLES, healthyRun), ['--limit', limit])
      expect(result.status, result.output).toBe(2)
      expect(result.requested).toHaveLength(0)
    })
  }

  it('timed_out 仍然算拿不到 runner', () => {
    // allowlist 的反向那半：排除 cancelled 不能順手把真的失敗也放掉。
    const runs = [
      ...repeat(MIN_SAMPLES, healthyRun),
      runOf(detectJob(), neverStartedJob('timed_out')),
    ]
    const result = runWithFakeGh(runs)
    expect(result.status, 'timed_out 且從未起跑卻放行了').toBe(1)
  })

  it('額度用盡時有一條不吃 hosted 額度的 escape hatch', () => {
    // pull_request uses the PR merge workflow: a routing PR can change its own runner.
    // Dispatch remains an independent explicit override for existing branches.
    const ci = parseYaml(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8'))
    const triggers = ci.on ?? ci[true]

    const input = triggers.workflow_dispatch?.inputs?.runner
    expect(input, 'workflow_dispatch 沒有 runner input —— escape hatch 選不到').toBeTruthy()
    expect(input.options, 'runner 選項裡沒有 self-hosted').toContain('self-hosted')

    // **求值，不是比字串。** Codex 在 `${{ }}` 最前面加一個 `false &&`，
    // 三個子串全都還在，contains 型的斷言 14/14 全綠——而 escape hatch
    // 已經永遠選不到 self-hosted 了。
    const runsOn = ci.jobs['detect-paths']['runs-on']

    expect(
      evaluateRunsOn(runsOn, {
        github: { event_name: 'workflow_dispatch' },
        inputs: { runner: 'self-hosted' },
      }),
      'workflow_dispatch 選 self-hosted 時沒有拉回 self-hosted —— escape hatch 是死的'
    ).toEqual(['self-hosted', 'jcv-code-dev-ci'])

    expect(
      evaluateRunsOn(runsOn, {
        github: { event_name: 'workflow_dispatch' },
        inputs: { runner: 'hosted' },
      }),
      'workflow_dispatch 但選 hosted 時應該還是 hosted'
    ).toBe('ubuntu-24.04')

    for (const value of [undefined, '', 'false', 'true', 'invalid']) {
      const context = {
        github: { event_name: 'pull_request' },
        inputs: {},
        vars: { CI_HOSTED_AVAILABLE: value },
      }
      const expected = value === 'true' ? 'ubuntu-24.04' : ['self-hosted', 'jcv-code-dev-ci']
      expect(evaluateRunsOn(runsOn, context)).toEqual(expected)
      const scope = parseYaml(
        readFileSync(path.join(REPO, '.github/workflows/pr-scope.yml'), 'utf8')
      )
      expect(Object.keys(scope.on)).toEqual(['pull_request'])
      expect(evaluateRunsOn(scope.jobs['pr-scope']['runs-on'], context)).toEqual(expected)
      for (const runner of ['hosted', 'self-hosted']) {
        expect(
          evaluateRunsOn(runsOn, {
            ...context,
            github: { event_name: 'workflow_dispatch' },
            inputs: { runner },
          })
        ).toEqual(
          value === 'true' || runner === 'hosted'
            ? 'ubuntu-24.04'
            : ['self-hosted', 'jcv-code-dev-ci']
        )
      }
    }
  })

  it('heavy lane keeps both runners eligible while runner21 is retained', () => {
    const ci = parseYaml(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8'))
    for (const name of [
      'verify-static',
      'verify-tests',
      'verify-browser',
      'verify-local',
      'verify-agent-bridge',
    ]) {
      for (const [pool, expected] of [
        [undefined, ['self-hosted', 'jcv-code-dev-ci']],
        ['', ['self-hosted', 'jcv-code-dev-ci']],
        ['["self-hosted","jcv-code-dev-ci"]', ['self-hosted', 'jcv-code-dev-ci']],
      ])
        expect(
          evaluateRunsOn(ci.jobs[name]['runs-on'], {
            needs: { 'detect-paths': { outputs: { pool } } },
          })
        ).toEqual(expected)
    }
  })

  // Codex #931 F1。上一版的 tokenizer 用 `source.match(/…/g)`，沒匹配到的字元
  // 靜默消失，所以 `!true && (原式)` 會被切成 `['true','&&','(',…]`——那個 `!`
  // 不見了，上面三個斷言仍然分別得到 self-hosted / ubuntu / ubuntu，全綠。
  // 而 GitHub 端 `!true && ...` 是 falsy，escape lane 已經死了。
  //
  // 這一組守的不是「`!` 這個字元」，是**「求值器不准把看不懂的東西吞掉」**
  // 這個性質本身。所以除了 `!` 之外，也餵幾個這個表達式語法裡不存在的字元。
  it('求值器不准吞掉看不懂的字元 —— 吞掉就會給出語意相反的綠燈', () => {
    const workflow = parseYaml(readFileSync(path.join(REPO, '.github/workflows/ci.yml'), 'utf8'))
    const runsOn = String(workflow.jobs['detect-paths']['runs-on'])
    const inner = runsOn.match(/^\$\{\{([\s\S]+)\}\}$/)[1]
    const dispatchSelfHosted = {
      github: { event_name: 'workflow_dispatch' },
      inputs: { runner: 'self-hosted' },
    }

    // 先確認未動手腳的原式在這個 context 下確實選 self-hosted，
    // 否則下面的 throw 可能只是因為根本沒走到那條路。
    expect(evaluateRunsOn(runsOn, dispatchSelfHosted)).toEqual(['self-hosted', 'jcv-code-dev-ci'])

    // Codex 的原始 defeat：三個既有斷言全綠，語意卻反了。
    expect(
      () => evaluateRunsOn(`\${{ !true && (${inner}) }}`, dispatchSelfHosted),
      '`!` 被吞掉了 —— GitHub 端這條是 falsy，escape lane 已死而測試還綠'
    ).toThrow(/不認得的字元/)

    for (const defeat of [
      `\${{ !(${inner}) }}`,
      `\${{ ${inner} , 'ubuntu-24.04' }}`,
      `\${{ ${inner} > 'x' }}`,
      `\${{ ${inner} != 'x' }}`,
    ]) {
      expect(() => evaluateRunsOn(defeat, dispatchSelfHosted), defeat).toThrow(/不認得的字元/)
    }
  })

  it('求值器對認得的東西照樣求得動 —— 上面那條不是「什麼都 throw」', () => {
    // 誤報也會殺掉 gate：一個「看到什麼都 throw」的求值器，
    // 跟一個「什麼都吞」的求值器，一樣沒有分辨力。
    expect(evaluateRunsOn("${{ 'a' == 'a' && 'yes' || 'no' }}", {})).toBe('yes')
    expect(evaluateRunsOn("${{ 'a' == 'b' && 'yes' || 'no' }}", {})).toBe('no')
    expect(evaluateRunsOn('${{ fromJSON(\'["x","y"]\') }}', {})).toEqual(['x', 'y'])
    expect(evaluateRunsOn('ubuntu-24.04', {}), '寫死的值原樣回傳').toBe('ubuntu-24.04')
    expect(
      evaluateRunsOn("${{   github.event_name   ==   'push'   }}", {
        github: { event_name: 'push' },
      }),
      '多餘空白不該被當成不認得的字元'
    ).toBe(true)
  })

  it('真的接上一條會執行的鏈 —— 不是只有指令存在', () => {
    // rebase 後的獨立稽核抓到：全 repo 對 `ci-queue-slo` 的引用只有
    // package.json 的定義、腳本自己、和這支測試——**沒有任何鏈會執行它**。
    // 而它自己的 docblock 引的正是鐵律 15「做成一支可重跑指令**並接上
    // CLI／CI／timer**」與「工具存在≠工具會跑」。做了一支工具來關那條 finding，
    // 然後犯了同一個病。
    const workflow = parseYaml(
      readFileSync(path.join(REPO, '.github/workflows/ci-queue-slo.yml'), 'utf8')
    )
    // YAML 的 `on:` 會被解析成布林 true（Norway problem 的近親），兩個 key 都收
    const triggers = workflow.on ?? workflow[true]
    expect(triggers, 'workflow 沒有 trigger —— 那它永遠不會跑').toBeTruthy()
    expect(
      triggers.schedule,
      '沒有 schedule —— 驗收條件是「兩週後重量」，沒有排程就沒有人會被叫醒'
    ).toBeTruthy()

    const steps = workflow.jobs['queue-slo'].steps
    const runner = steps.find((step) => /check-ci-queue-slo\.mjs/.test(step.run ?? ''))
    expect(runner, 'workflow 沒有真的呼叫那支腳本').toBeTruthy()
    // FIX1/F3：不只確認「有呼叫腳本」，要確認它**量的對象**。
    // 把 `--job verify-local` 換成 `--job detect-paths`，排程會因沒有預設門檻而 exit 2、
    // 永遠量不到。從實際 step 的 run: 取 CLI 參數（處理 `\` 續行）。
    const command = String(runner.run).replace(/\\\r?\n/g, ' ')
    const invocation = command.split('\n').find((line) => /check-ci-queue-slo\.mjs/.test(line))
    const tokens = invocation.trim().split(/\s+/)
    const jobFlags = tokens.flatMap((token, index) =>
      token === '--job' ? [tokens[index + 1]] : []
    )
    expect(jobFlags, 'measure step 的 --job 必須恰好涵蓋三段').toEqual([
      'verify-static',
      'verify-tests',
      'verify-browser',
    ])
    for (const target of jobFlags)
      expect(Object.keys(WATCHED), '--job 的對象不在 WATCHED').toContain(target)

    expect(
      runner.env?.GH_BIN,
      'hosted runner 沒有 /opt/homebrew/bin/gh —— 不設 GH_BIN 會 spawn 失敗，而那看起來像「量不到」'
    ).toBeTruthy()

    // artifact 是 Codex F3 列的四項之一（owner / schedule / artifact / 指令）
    // **偵測器不能跟被偵測對象同一個 failure domain。** 這支要偵測的就是
    // 「hosted 額度用盡導致拿不到 runner」，放在 hosted 上等於額度真的用完時
    // 它自己也起不來——那兩週會安靜無聲，正好是最該叫醒人的時候
    // （Qwen 第二輪 B5）。
    expect(
      JSON.stringify(workflow.jobs['queue-slo']['runs-on']),
      'SLO checker 跑在 hosted 上 —— 跟它要監控的東西同一個 quota domain'
    ).toContain('self-hosted')

    const upload = steps.find((step) => /upload-artifact/.test(step.uses ?? ''))
    expect(upload, '量到的數字沒有留檔').toBeTruthy()
    expect(
      String(upload.if ?? '').replace(/\s|\$\{\{|\}\}/g, ''),
      '紅燈那次的數字才是最需要留下來的'
    ).toBe('always()')
  })

  describe('measure step 的 pipeline 不得吞掉 CLI 的非零 exit（F4）', () => {
    // 未指定 shell 的 Linux step 是 `bash -e {0}`，**沒有** pipefail（GitHub 文件：
    // 只有顯式 `shell: bash` 才是 `bash --noprofile --norc -eo pipefail {0}`）。
    // 所以 `node … | tee` 的 exit 取決於 run 裡自己寫的 `set -o pipefail`：
    // 拿掉它，CLI 的 exit 1／2 會被 tee 的 0 蓋掉，排程永遠綠，而本檔其他測試全過。
    // 這裡從 YAML 取**真實的 run 字串**，用 bash 真跑，node 以 PATH stub 取代。
    const workflowPath = path.join(REPO, '.github/workflows/ci-queue-slo.yml')

    function loadMeasure(source = readFileSync(workflowPath, 'utf8')) {
      const workflow = parseYaml(source)
      const job = workflow.jobs['queue-slo']
      const step = job.steps.find((s) => /check-ci-queue-slo\.mjs/.test(s.run ?? ''))
      expect(step, 'workflow 沒有 measure step').toBeTruthy()
      return { workflow, job, step }
    }

    /**
     * F5：GitHub 決定 shell 的順序是 step → job defaults → workflow defaults。
     * 只接受未指定（runner 用 `bash -e {0}`）或 `bash`（官方模板 `bash --noprofile --norc -eo pipefail {0}`）；
     * 其他 shell（例如 `sh`＝dash 不認 `set -o pipefail`）會讓量測根本啟動不了，測試必須紅。
     */
    function effectiveShell({ workflow, job, step }) {
      return step.shell ?? job.defaults?.run?.shell ?? workflow.defaults?.run?.shell
    }
    function shellArgv(shell) {
      if (shell === undefined) return ['bash', ['-e']]
      if (shell === 'bash') return ['bash', ['--noprofile', '--norc', '-eo', 'pipefail']]
      return null
    }

    /** 執行 measure step 的 run；`${{ … }}` 只把 limit 那個 expression 解成字面值 100。 */
    function runMeasure(run, stubExit, shell = undefined) {
      const argv = shellArgv(shell)
      expect(
        argv,
        `measure step 的有效 shell 是 ${JSON.stringify(shell)}，不是未指定或 bash`
      ).not.toBeNull()
      const dir = mkdtempSync(path.join(tmpdir(), 'slo-pipeline-'))
      try {
        const bin = path.join(dir, 'bin')
        const work = path.join(dir, 'work')
        spawnSync('mkdir', ['-p', bin, work])
        // stub 取代 `node`：記下參數，輸出 JSON，以指定 code 結束
        writeFileSync(
          path.join(bin, 'node'),
          [
            '#!/bin/bash',
            'echo "$@" > "$STUB_ARGS"',
            `echo '{"stub":true,"exit":'"$STUB_EXIT"'}'`,
            'exit "$STUB_EXIT"',
            '',
          ].join('\n')
        )
        chmodSync(path.join(bin, 'node'), 0o755)
        const resolved = run.replace(/\$\{\{\s*github\.event\.inputs\.limit[^}]*\}\}/g, '100')
        expect(resolved, '仍有未解析的 ${{ }}').not.toMatch(/\$\{\{/)
        writeFileSync(path.join(work, 'step.sh'), resolved)
        const argsFile = path.join(dir, 'args.txt')
        // 與 runner 依有效 shell 的模板一致（未指定＝`bash -e {0}`；bash＝`-eo pipefail`）
        const result = spawnSync(argv[0], [...argv[1], path.join(work, 'step.sh')], {
          cwd: work,
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            STUB_EXIT: String(stubExit),
            STUB_ARGS: argsFile,
          },
          encoding: 'utf8',
        })
        let measurement = ''
        try {
          measurement = readFileSync(path.join(work, 'queue-slo.json'), 'utf8')
        } catch {
          // 沒檔就留空字串，由斷言報
        }
        let args = ''
        try {
          args = readFileSync(argsFile, 'utf8')
        } catch {
          // stub 沒被呼叫
        }
        return { status: result.status, measurement, args }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it.each([
      [0, '足量合格'],
      [1, 'p90 超標'],
      [2, '有效樣本不足（量不到）'],
    ])('CLI exit %i（%s）→ step 的 exit 相同，且 measurement 仍留檔', (code) => {
      const loaded = loadMeasure()
      const result = runMeasure(String(loaded.step.run), code, effectiveShell(loaded))
      expect(result.args, 'stub 沒被呼叫 —— run 沒有真的走到 node').toMatch(
        /check-ci-queue-slo\.mjs.*--job verify-static --job verify-tests --job verify-browser.*--limit 100.*--json/
      )
      expect(result.status, `CLI exit ${code} 被 pipeline 吞掉 —— 少了 pipefail，排程會假綠`).toBe(
        code
      )
      expect(JSON.parse(result.measurement), '失敗時也要留下可讀的 measurement').toEqual({
        stub: true,
        exit: code,
      })
    })

    it('measure step 的有效 shell（step → job defaults → workflow defaults）是未指定或 bash', () => {
      const loaded = loadMeasure()
      const shell = effectiveShell(loaded)
      expect(shellArgv(shell), `有效 shell ${JSON.stringify(shell)}`).not.toBeNull()
    })

    it('measure step 與 job 都沒有啟用 continue-on-error', () => {
      const { job, step } = loadMeasure()
      const off = (v) => v === undefined || v === false || v === 'false'
      expect(off(step['continue-on-error']), 'measure step 啟用了 continue-on-error').toBe(true)
      expect(off(job['continue-on-error']), 'queue-slo job 啟用了 continue-on-error').toBe(true)
    })
  })

  it('import 這支不會打 GitHub API', () => {
    // run-guard。沒有它的話，光是 import 就會去打網路——測試被網路綁架，
    // 而且 CI 上會多打幾百次 API。今天才在 `check-research-reviews` 修過同型問題。
    const source = readFileSync(SCRIPT, 'utf8')
    expect(source, '缺 run-guard：import 進來就會執行 main()').toMatch(
      /if \(invokedDirectly\) main\(\)/
    )
  })
})
