// @ts-check
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  apiCaughtUp,
  checkHead,
  checkOutcomes,
  fetchThisJob,
  readFilters,
  run,
  usageReport,
} from '../../scripts/ci-verify-local-final.mjs'
import { readManifest } from '../../scripts/lib/ci-verify-local-steps.mjs'

const MANIFEST = readManifest()
const STEPS = MANIFEST.steps

// 期望值獨立寫死，不從 manifest 的 if 推：dashboard＋tests-changed 的 PR（例如只改測試）
const FILTERS_TESTS_ONLY = {
  dashboard: true,
  'app-changed': false,
  'tests-changed': true,
  'a11y-e2e': false,
  'backlog-tracker': false,
}
const RUN_TESTS_ONLY = [
  'detect-guard',
  'checkout',
  'setup-node',
  'runner-profile',
  'no-gitlink',
  'skill-adapters',
  'content-boundary',
  'pre-delete',
  'npm-ci',
  'tscheck-new',
  'static',
  'launcher-smoke',
  'playwright-install',
  'tests',
]
const SKIP_TESTS_ONLY = [
  'backlog-tracker',
  'dev-server-start',
  'a11y-e2e',
  'hpi-e2e',
  'chips-verdict-e2e',
  'evidence-witness',
  'build',
  'dev-server-stop',
]
const outcomesFor = (/** @type {string[]} */ ran, /** @type {string[]} */ skipped) =>
  Object.fromEntries([
    ...ran.map((id) => [id, { outcome: 'success', conclusion: 'success', outputs: {} }]),
    ...skipped.map((id) => [id, { outcome: 'skipped', conclusion: 'skipped', outputs: {} }]),
  ])

describe('readFilters', () => {
  const env = {
    DETECT_DASHBOARD: 'true',
    DETECT_APP_CHANGED: 'false',
    DETECT_TESTS_CHANGED: 'true',
    DETECT_A11Y_E2E: 'false',
    DETECT_BACKLOG_TRACKER: 'false',
  }
  it('五個都是 true／false → 讀得到', () => {
    expect(readFilters(env)).toEqual({ filters: FILTERS_TESTS_ONLY, problems: [] })
  })
  it.each([[undefined], [''], ['True'], ['1']])('有一個是 %j → 紅', (value) => {
    const { filters, problems } = readFilters({ ...env, DETECT_A11Y_E2E: value })
    expect(filters).toBe(null)
    expect(problems.join('\n')).toContain('a11y-e2e（DETECT_A11Y_E2E）')
  })
})

describe('checkOutcomes', () => {
  it('只改測試的 PR：該跑的都 success、其他 skipped → 沒問題', () => {
    const { problems, rows } = checkOutcomes(
      STEPS,
      FILTERS_TESTS_ONLY,
      outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    )
    expect(problems).toEqual([])
    expect(rows.filter((r) => r.expected === 'success').map((r) => r.id)).toEqual(RUN_TESTS_ONLY)
    expect(rows.filter((r) => r.expected === 'skipped').map((r) => r.id)).toEqual(SKIP_TESTS_ONLY)
  })

  it('該跑的 tests 被跳過（if 被改成恆假）→ 紅', () => {
    const outcomes = outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    outcomes.tests = { outcome: 'skipped', conclusion: 'skipped', outputs: {} }
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, outcomes).problems).toEqual([
      'tests 該跑（if 成立），outcome 卻是 skipped',
    ])
  })

  it('#1126 tests-only PR cannot skip its Chromium prerequisite', () => {
    const outcomes = outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    outcomes['playwright-install'] = { outcome: 'skipped', conclusion: 'skipped', outputs: {} }
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, outcomes).problems).toEqual([
      'playwright-install 該跑（if 成立），outcome 卻是 skipped',
    ])
  })

  it('不該跑的 build 跑了 → 紅', () => {
    const outcomes = outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    outcomes.build = { outcome: 'success', conclusion: 'success', outputs: {} }
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, outcomes).problems).toEqual([
      'build 不該跑（if 不成立），outcome 卻是 success',
    ])
  })

  it('timeout／失敗的步驟（outcome failure）→ 紅', () => {
    const outcomes = outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    outcomes.static = { outcome: 'failure', conclusion: 'failure', outputs: {} }
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, outcomes).problems).toEqual([
      'static 該跑（if 成立），outcome 卻是 failure',
    ])
  })

  it('缺一步 → 紅', () => {
    const outcomes = outcomesFor(RUN_TESTS_ONLY, SKIP_TESTS_ONLY)
    delete outcomes['pre-delete']
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, outcomes).problems).toEqual([
      'pre-delete：steps context 裡沒有這一步的 outcome',
    ])
  })

  it('STEP_OUTCOMES 不是物件 → 紅', () => {
    expect(checkOutcomes(STEPS, FILTERS_TESTS_ONLY, null).problems[0]).toContain(
      'STEP_OUTCOMES 不是物件'
    )
  })
})

const apiStep = (
  /** @type {string} */ name,
  /** @type {number} */ seconds,
  conclusion = 'success'
) => ({
  name,
  status: 'completed',
  conclusion,
  started_at: '2026-10-04T05:00:00Z',
  completed_at: new Date(Date.parse('2026-10-04T05:00:00Z') + seconds * 1000).toISOString(),
})
const BUDGETS = {
  BUDGET_STATIC_MIN: '17',
  BUDGET_TESTS_MIN: '30',
  BUDGET_CHECKOUT_MIN: '2',
}

describe('usageReport', () => {
  const steps = STEPS.filter((s) => ['checkout', 'static', 'tests'].includes(s.id))
  it('≥80% 發 warning，其他只印', () => {
    const job = {
      steps: [apiStep('Checkout', 5), apiStep(steps[1].name, 900), apiStep(steps[2].name, 1500)],
    }
    const { lines, warnings } = usageReport(steps, BUDGETS, job)
    expect(lines).toEqual([
      'checkout\t預算 2 分\t實際 5 秒\t4%\tsuccess',
      'static\t預算 17 分\t實際 900 秒\t88%\tsuccess',
      'tests\t預算 30 分\t實際 1500 秒\t83%\tsuccess',
    ])
    expect(warnings).toEqual([
      'static 用了預算的 88%（900 秒／17 分）——接近原生 timeout',
      'tests 用了預算的 83%（1500 秒／30 分）——接近原生 timeout',
    ])
  })

  it('≥100% → 「超過預算」，不是「接近」（fixture run 的 dashboard-work 65 秒／1 分）', () => {
    const job = { steps: [apiStep('Checkout', 130)] }
    expect(usageReport(steps.slice(0, 1), BUDGETS, job).warnings).toEqual([
      'checkout 超過預算：130 秒／2 分（108%）——原生 timeout 已觸發或即將觸發',
    ])
  })

  it('找不到 job → warning，不是 0%', () => {
    expect(usageReport(steps, BUDGETS, null)).toEqual({
      lines: [],
      warnings: ['使用率無法量測：jobs API 裡找不到本 job（不是 0%）'],
    })
  })

  it('步驟還沒完成或 API 沒有 → 無法量測，不印百分比', () => {
    const job = {
      steps: [
        { ...apiStep('Checkout', 5), status: 'in_progress' },
        apiStep(steps[2].name, 60, 'skipped'),
      ],
    }
    const { lines, warnings } = usageReport(steps, BUDGETS, job)
    expect(lines).toEqual([
      'checkout\t預算 2 分\t無法量測（status in_progress）',
      'static\t預算 17 分\t無法量測（API 裡同名步驟 0 筆）',
      'tests\t預算 30 分\t未執行（skipped）',
    ])
    expect(warnings).toEqual([
      'checkout 使用率無法量測：status in_progress',
      'static 使用率無法量測：API 裡同名步驟 0 筆',
    ])
  })
})

const ENV = {
  GITHUB_API_URL: 'https://api.example',
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_ATTEMPT: '2',
  GITHUB_TOKEN: 't',
  RUNNER_NAME: 'jcv-dev-runner',
  EXPECTED_HEAD_SHA: 'a'.repeat(40),
}
/** 一筆屬於 ENV 這個 run／attempt／head 的 verify-local job */
const myJob = (/** @type {Record<string, unknown>} */ extra = {}) => ({
  id: 7,
  name: 'verify-local',
  runner_name: 'jcv-dev-runner',
  run_id: 42,
  run_attempt: 2,
  head_sha: 'a'.repeat(40),
  steps: [],
  ...extra,
})
const page = (/** @type {unknown[]} */ jobs, total = jobs.length) => ({ total_count: total, jobs })
const jsonResponse = (/** @type {unknown} */ body, status = 200) =>
  /** @type {Response} */ (
    /** @type {unknown} */ ({ ok: status < 400, status, json: async () => body })
  )

// 隔離 fixture run 37192951915：前一步已完成、jobs API 仍 in_progress；被跳過的步驟在 API 是 pending
describe('usageReport：API 落後時以 steps context 為準', () => {
  const steps = STEPS.filter((s) => ['static', 'tests', 'final-guard'].includes(s.id))
  it('steps context 說 skipped、API 還是 pending → 未執行，不發 warning；本步不發 warning', () => {
    const job = {
      steps: [
        apiStep(steps[0].name, 600),
        {
          name: steps[1].name,
          status: 'pending',
          conclusion: null,
          started_at: null,
          completed_at: null,
        },
        {
          name: steps[2].name,
          status: 'in_progress',
          conclusion: null,
          started_at: null,
          completed_at: null,
        },
      ],
    }
    const outcomes = { static: { outcome: 'success' }, tests: { outcome: 'skipped' } }
    const { lines, warnings } = usageReport(
      steps,
      { ...BUDGETS, BUDGET_FINAL_GUARD_MIN: '2' },
      job,
      outcomes
    )
    expect(lines).toEqual([
      'static\t預算 17 分\t實際 600 秒\t59%\tsuccess',
      'tests\t預算 30 分\t未執行（skipped）',
      'final-guard\t預算 2 分\t本步執行中（run 結束後讀 API）',
    ])
    expect(warnings).toEqual([])
  })
})

describe('apiCaughtUp', () => {
  const steps = STEPS.filter((s) => ['checkout', 'static', 'tests'].includes(s.id))
  const outcomes = {
    checkout: { outcome: 'success' },
    static: { outcome: 'failure' },
    tests: { outcome: 'skipped' },
  }
  it('已跑完（success／failure）的步驟在 API 都 completed → 跟上了；skipped 的不等', () => {
    const job = {
      steps: [
        { name: 'Checkout', status: 'completed' },
        { name: steps[1].name, status: 'completed' },
        { name: steps[2].name, status: 'pending' },
      ],
    }
    expect(apiCaughtUp(steps, outcomes)(job)).toBe(true)
  })
  it('已失敗的步驟在 API 還是 in_progress → 還沒跟上', () => {
    const job = {
      steps: [
        { name: 'Checkout', status: 'completed' },
        { name: steps[1].name, status: 'in_progress' },
      ],
    }
    expect(apiCaughtUp(steps, outcomes)(job)).toBe(false)
  })
})

describe('fetchThisJob', () => {
  it('讀指定 attempt、用 total_count 走完分頁、只認本 run 的 verify-local', async () => {
    const urls = []
    const filler = Array.from({ length: 100 }, (_, i) => ({ name: `other-${i}`, runner_name: 'x' }))
    const mine = myJob()
    const fetchImpl = /** @type {typeof fetch} */ (
      async (url) => {
        urls.push(String(url))
        return jsonResponse(String(url).endsWith('page=1') ? page(filler, 101) : page([mine], 101))
      }
    )
    const { job } = await fetchThisJob(ENV, fetchImpl, { waitMs: 0 })
    expect(job).toBe(mine)
    expect(urls).toEqual([
      'https://api.example/repos/o/r/actions/runs/42/attempts/2/jobs?per_page=100&page=1',
      'https://api.example/repos/o/r/actions/runs/42/attempts/2/jobs?per_page=100&page=2',
    ])
  })

  // Codex R6 F5：1001 筆、前十頁各 100，第 1001 筆讀不到——不完整的清單不挑
  it('total_count 1001 只讀得到 1000 → null，不從不完整的清單挑', async () => {
    const fetchImpl = /** @type {typeof fetch} */ (
      async (url) => {
        const n = Number(/page=(\d+)/.exec(String(url))?.[1])
        const jobs = Array.from({ length: 100 }, (_, i) =>
          n === 10 && i === 0 ? myJob() : { name: `other-${n}-${i}`, runner_name: 'x' }
        )
        return jsonResponse(page(jobs, 1001))
      }
    )
    expect(await fetchThisJob(ENV, fetchImpl, { waitMs: 0, retries: 0 })).toEqual({
      job: null,
      reason: 'jobs 清單不完整（total_count 1001，讀到 1000）',
    })
  })

  it('回應沒有 total_count → null', async () => {
    const fetchImpl = /** @type {typeof fetch} */ (async () => jsonResponse({ jobs: [myJob()] }))
    expect(await fetchThisJob(ENV, fetchImpl, { waitMs: 0, retries: 0 })).toEqual({
      job: null,
      reason: '回應沒有 total_count',
    })
  })

  it.each([
    ['run_id 不同', { run_id: 99 }],
    ['run_attempt 不同', { run_attempt: 1 }],
    ['head_sha 不同', { head_sha: 'b'.repeat(40) }],
  ])('%s → null，不把別的 run 的 job 當本 job', async (_label, extra) => {
    const fetchImpl = /** @type {typeof fetch} */ (async () => jsonResponse(page([myJob(extra)])))
    const { job, reason } = await fetchThisJob(ENV, fetchImpl, { waitMs: 0, retries: 0 })
    expect(job).toBe(null)
    expect(reason).toContain('找到的 job 不是本 run 的')
  })

  it('一直 HTTP 500 → 重試 3 次後回 null 與原因', async () => {
    let calls = 0
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => {
        calls++
        return jsonResponse({}, 500)
      }
    )
    expect(await fetchThisJob(ENV, fetchImpl, { waitMs: 0 })).toEqual({
      job: null,
      reason: 'HTTP 500',
    })
    expect(calls).toBe(4)
  })

  it.each([[401], [403], [404]])('HTTP %i → 不重試，直接回原因', async (status) => {
    let calls = 0
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => {
        calls++
        return jsonResponse({}, status)
      }
    )
    expect(await fetchThisJob(ENV, fetchImpl, { waitMs: 0 })).toEqual({
      job: null,
      reason: `HTTP ${status}`,
    })
    expect(calls).toBe(1)
  })

  it('API 還沒跟上（settled 不成立）→ 再讀一次，跟上了才回', async () => {
    let calls = 0
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => {
        calls++
        const status = calls === 1 ? 'in_progress' : 'completed'
        return jsonResponse(page([myJob({ steps: [{ name: 'x', status }] })]))
      }
    )
    const { job } = await fetchThisJob(ENV, fetchImpl, {
      waitMs: 0,
      settled: (j) => j.steps[0].status === 'completed',
    })
    expect(job.steps[0].status).toBe('completed')
    expect(calls).toBe(2)
  })

  it('一直沒跟上 → 等滿 settleRetries 次後照現況回傳（報表會印無法量測）', async () => {
    let calls = 0
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => {
        calls++
        return jsonResponse(page([myJob()]))
      }
    )
    const { job, reason } = await fetchThisJob(ENV, fetchImpl, {
      waitMs: 0,
      settleRetries: 2,
      settled: () => false,
    })
    expect(job?.id).toBe(7)
    expect(reason).toBe('')
    expect(calls).toBe(3)
  })

  it('同名 job 兩筆 → null，不挑一筆', async () => {
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => jsonResponse(page([myJob({ id: 1 }), myJob({ id: 2 })]))
    )
    expect(await fetchThisJob(ENV, fetchImpl, { retries: 0 })).toEqual({
      job: null,
      reason: '本 attempt 的 jobs 裡 verify-local 有 2 筆',
    })
  })

  it('缺 token 等環境變數 → null，不打 API', async () => {
    const fetchImpl = /** @type {typeof fetch} */ (
      async () => {
        throw new Error('should not be called')
      }
    )
    const { job, reason } = await fetchThisJob({ ...ENV, GITHUB_TOKEN: undefined }, fetchImpl)
    expect(job).toBe(null)
    expect(reason).toContain('TOKEN')
  })
})

// Codex R6 F1：外部真 HTTP server、真 global fetch，從被測函式外量牆鐘時間
describe('fetchThisJob：整個讀取有總時限', () => {
  /** @type {http.Server | null} */
  let server = null
  afterEach(async () => {
    if (server) await new Promise((resolve) => server?.close(() => resolve(undefined)))
    server = null
  })
  const listen = async (/** @type {http.RequestListener} */ handler) => {
    server = http.createServer(handler)
    await new Promise((resolve) => server?.listen(0, '127.0.0.1', () => resolve(undefined)))
    const address = /** @type {import('node:net').AddressInfo} */ (server.address())
    return { ...ENV, GITHUB_API_URL: `http://127.0.0.1:${address.port}` }
  }
  const timed = async (/** @type {() => Promise<unknown>} */ fn) => {
    const t0 = performance.now()
    const value = await fn()
    return { value, ms: performance.now() - t0 }
  }

  it('header 一直不回 → 時限到就停，不等 server', async () => {
    const env = await listen(() => {})
    const { value, ms } = await timed(() =>
      fetchThisJob(env, fetch, { deadlineMs: 400, waitMs: 50 })
    )
    expect(value).toMatchObject({ job: null })
    expect(/** @type {any} */ (value).reason).toMatch(/逾時|時限/u)
    expect(ms).toBeLessThan(1500)
  })

  it('header 回了、body 寫一半卡住 → 時限到就停', async () => {
    const env = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"total_count":1,"jobs":[')
    })
    const { value, ms } = await timed(() =>
      fetchThisJob(env, fetch, { deadlineMs: 400, waitMs: 50 })
    )
    expect(value).toMatchObject({ job: null })
    expect(ms).toBeLessThan(1500)
  })

  it('找到了但 API 一直沒跟上、每次又很慢 → 時限到照現況回傳找到的 job', async () => {
    const env = await listen((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(page([myJob()])))
      }, 120)
    })
    const { value, ms } = await timed(() =>
      fetchThisJob(env, fetch, { deadlineMs: 500, waitMs: 50, settled: () => false })
    )
    expect(/** @type {any} */ (value).job?.id).toBe(7)
    expect(ms).toBeLessThan(1500)
  })
})

describe('checkHead（Codex R6 F4：只印不比等於沒驗）', () => {
  const sha = 'c'.repeat(40)
  it('相同 → 沒問題', () => {
    expect(checkHead(sha, () => sha)).toEqual({ head: sha, problem: null })
  })
  it('不同 → 紅', () => {
    expect(checkHead('0'.repeat(40), () => sha).problem).toBe(
      `checkout 的 HEAD ${sha} 不是要驗的 ${'0'.repeat(40)}`
    )
  })
  it.each([[undefined], [''], ['abc']])('預期 head 是 %j → 紅', (expected) => {
    expect(checkHead(expected, () => sha).problem).toContain('EXPECTED_HEAD_SHA 缺或不是 40 位 hex')
  })
  it('git 讀不到 → 紅', () => {
    expect(
      checkHead(sha, () => {
        throw new Error('not a git repository')
      }).problem
    ).toBe('checkout 的 HEAD 讀不到')
  })
})

describe('run：成敗只看步驟結果，API 失敗不改 exit code', () => {
  const staticSteps = MANIFEST.steps.filter((s) => s.jobs?.includes('verify-static'))
  const baseEnv = {
    ...ENV,
    GITHUB_JOB: 'verify-static',
    DETECT_DASHBOARD: 'true',
    DETECT_APP_CHANGED: 'false',
    DETECT_TESTS_CHANGED: 'true',
    DETECT_A11Y_E2E: 'false',
    DETECT_BACKLOG_TRACKER: 'false',
    STEP_OUTCOMES: JSON.stringify(
      outcomesFor(
        RUN_TESTS_ONLY.filter((id) => staticSteps.some((s) => s.id === id)),
        SKIP_TESTS_ONLY.filter((id) => staticSteps.some((s) => s.id === id))
      )
    ),
  }
  const failingApi = /** @type {typeof fetch} */ (async () => jsonResponse({}, 503))
  const readHead = () => 'a'.repeat(40)

  it('步驟都對、API 讀不到 → exit 0，印「無法量測（不是 0%）」', async () => {
    const lines = []
    const code = await run({
      env: baseEnv,
      fetchImpl: failingApi,
      out: (l) => lines.push(l),
      waitMs: 0,
      readHead,
    })
    expect(code).toBe(0)
    expect(lines.join('\n')).toContain('::warning::使用率無法量測：HTTP 503（不是 0%）')
  })

  it('該跑的步驟被跳過 → exit 1', async () => {
    const outcomes = JSON.parse(baseEnv.STEP_OUTCOMES)
    outcomes.static = { outcome: 'skipped', conclusion: 'skipped', outputs: {} }
    const lines = []
    const code = await run({
      env: { ...baseEnv, STEP_OUTCOMES: JSON.stringify(outcomes) },
      fetchImpl: failingApi,
      out: (l) => lines.push(l),
      waitMs: 0,
      readHead,
    })
    expect(code).toBe(1)
    expect(lines).toContain('::error::static 該跑（if 成立），outcome 卻是 skipped')
  })

  it.each(['skipped', 'failure', 'cancelled', 'timed_out', '(missing)'])(
    'PR-1 required launcher outcome %s → final exit 1',
    async (outcome) => {
      const browserSteps = MANIFEST.steps.filter((s) => s.jobs?.includes('verify-browser'))
      expect(browserSteps.filter((s) => s.id === 'launcher-smoke')).toHaveLength(1)
      const outcomes = outcomesFor(
        RUN_TESTS_ONLY.filter((id) => browserSteps.some((s) => s.id === id)),
        SKIP_TESTS_ONLY.filter((id) => browserSteps.some((s) => s.id === id))
      )
      if (outcome === '(missing)') delete outcomes['launcher-smoke']
      else outcomes['launcher-smoke'] = { outcome, conclusion: 'success', outputs: {} }
      const lines = []
      const code = await run({
        env: { ...baseEnv, GITHUB_JOB: 'verify-browser', STEP_OUTCOMES: JSON.stringify(outcomes) },
        fetchImpl: failingApi,
        out: (l) => lines.push(l),
        waitMs: 0,
        readHead,
      })
      expect(code).toBe(1)
      expect(lines.join('\n')).toContain('::error::launcher-smoke')
    }
  )

  it('filter 缺值 → exit 1', async () => {
    const lines = []
    const code = await run({
      env: { ...baseEnv, DETECT_DASHBOARD: '' },
      fetchImpl: failingApi,
      out: (l) => lines.push(l),
      waitMs: 0,
      readHead,
    })
    expect(code).toBe(1)
  })

  it('步驟都對，但 checkout 的 HEAD 不是要驗的 commit → exit 1', async () => {
    const lines = []
    const code = await run({
      env: baseEnv,
      fetchImpl: failingApi,
      out: (l) => lines.push(l),
      waitMs: 0,
      readHead: () => 'b'.repeat(40),
    })
    expect(code).toBe(1)
    expect(lines).toContain(
      `::error::checkout 的 HEAD ${'b'.repeat(40)} 不是要驗的 ${'a'.repeat(40)}`
    )
  })

  it('STEP_OUTCOMES 不是 JSON → exit 1', async () => {
    const code = await run({
      env: { ...baseEnv, STEP_OUTCOMES: '{' },
      fetchImpl: failingApi,
      out: () => {},
      waitMs: 0,
      readHead,
    })
    expect(code).toBe(1)
  })

  it('缺或未知的 GITHUB_JOB → fail closed exit 1', async () => {
    for (const badJob of [undefined, 'verify-local', 'unknown-job']) {
      const code = await run({
        env: { ...baseEnv, GITHUB_JOB: badJob },
        fetchImpl: failingApi,
        out: () => {},
        waitMs: 0,
        readHead,
      })
      expect(code, String(badJob)).toBe(1)
    }
  })

  it('fetchThisJob 依 GITHUB_JOB 從多段 jobs 中挑出自己', async () => {
    const jobs = ['verify-static', 'verify-tests', 'verify-browser', 'verify-local'].map(
      (name, i) => myJob({ id: 10 + i, name })
    )
    const fetchImpl = /** @type {typeof fetch} */ (async () => jsonResponse(page(jobs)))
    const { job } = await fetchThisJob({ ...ENV, GITHUB_JOB: 'verify-tests' }, fetchImpl, {
      waitMs: 0,
    })
    expect(job?.name).toBe('verify-tests')
    expect(job?.id).toBe(11)
  })
})
