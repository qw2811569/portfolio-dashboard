// @ts-check
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_JOBS,
  budgetsAt,
  exitCode,
  readbackRun,
  readbackRunJobs,
} from '../../scripts/ci-step-budget-readback.mjs'

const HEAD = 'd'.repeat(40)
const WORKFLOW = `
jobs:
  verify-local:
    timeout-minutes: 10
    env:
      BUDGET_BUILD_MIN: '5'
      BUDGET_FINAL_GUARD_MIN: '2'
    steps:
      - id: build
        name: build it
      - id: final-guard
        name: report
`
const MANIFEST = {
  job: 'verify-local',
  reserveMinutes: 3,
  steps: [
    { id: 'build', name: 'build it', if: null, sha256: '0'.repeat(64) },
    { id: 'final-guard', name: 'report', if: 'always()', sha256: '0'.repeat(64) },
  ],
}
const at = (/** @type {number} */ s) =>
  new Date(Date.parse('2026-10-04T05:00:00Z') + s * 1000).toISOString()
const step = (
  /** @type {string} */ name,
  /** @type {number} */ from,
  /** @type {number} */ to,
  conclusion = 'success'
) => ({
  name,
  status: 'completed',
  conclusion,
  started_at: at(from),
  completed_at: at(to),
})
const job = (/** @type {Record<string, unknown>} */ extra = {}) => ({
  id: 5,
  name: 'verify-local',
  run_id: 42,
  run_attempt: 1,
  head_sha: HEAD,
  status: 'completed',
  conclusion: 'success',
  started_at: at(0),
  completed_at: at(400),
  steps: [
    step('Set up job', 0, 1),
    step('build it', 1, 200),
    step('report', 200, 210),
    step('Complete job', 210, 211),
  ],
  ...extra,
})
const b64 = (/** @type {string} */ text) => ({
  encoding: 'base64',
  content: Buffer.from(text).toString('base64'),
})

/** 假 API：路徑 → 回應；沒列到的路徑丟錯（同 gh api 非零） */
function fakeApi(/** @type {Record<string, unknown>} */ overrides = {}) {
  /** @type {Record<string, unknown>} */
  const routes = {
    'actions/runs/42': { status: 'completed', run_attempt: 1, head_sha: HEAD },
    'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
      total_count: 2,
      jobs: [job(), { name: 'detect-paths' }],
    },
    [`contents/.github/workflows/ci.yml?ref=${HEAD}`]: b64(WORKFLOW),
    [`contents/config/ci-verify-local-steps.json?ref=${HEAD}`]: b64(JSON.stringify(MANIFEST)),
    ...overrides,
  }
  return (/** @type {string} */ path) => {
    if (!(path in routes)) throw new Error(`gh api ${path} 失敗：Not Found (HTTP 404)`)
    return routes[path]
  }
}

describe('readbackRun', () => {
  it('每一步與 job 都量得到；runner 步驟沒有預算照列秒數', () => {
    const result = readbackRun(fakeApi(), 42)
    expect(result.unmeasurable).toBe(null)
    expect(result.rows.map((r) => [r.id, r.seconds, r.budget, r.level])).toEqual([
      [null, 1, null, null],
      ['build', 199, 5, 'ok'],
      ['final-guard', 10, 2, 'ok'],
      [null, 1, null, null],
    ])
    expect(result.job).toMatchObject({ seconds: 400, cap: 10, level: 'ok' })
    expect(exitCode([result])).toBe(0)
  })

  it('步驟 ≥100% → over，exit 1', () => {
    const slow = job({ steps: [step('build it', 0, 330), step('report', 330, 331)] })
    const result = readbackRun(
      fakeApi({
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': { total_count: 1, jobs: [slow] },
      }),
      42
    )
    expect(result.rows[0]).toMatchObject({ id: 'build', seconds: 330, level: 'over' })
    expect(exitCode([result])).toBe(1)
  })

  it('job 總時間 ≥80% 上限 → warn，exit 1', () => {
    const long = job({ completed_at: at(500) })
    const result = readbackRun(
      fakeApi({
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': { total_count: 1, jobs: [long] },
      }),
      42
    )
    expect(result.job).toMatchObject({ seconds: 500, level: 'warn' })
    expect(exitCode([result])).toBe(1)
  })

  it.each([
    [
      'run 還沒完成',
      { 'actions/runs/42': { status: 'in_progress', run_attempt: 1, head_sha: HEAD } },
      'run 還沒完成',
    ],
    [
      'jobs 清單不完整',
      { 'actions/runs/42/attempts/1/jobs?per_page=100&page=1': { total_count: 3, jobs: [job()] } },
      'jobs 清單不完整（total_count 3，讀到 1）',
    ],
    [
      'job 的 head 不是 run 的 head',
      {
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
          total_count: 1,
          jobs: [job({ head_sha: 'e'.repeat(40) })],
        },
      },
      'job 身分不符',
    ],
    [
      'job 的 attempt 不對',
      {
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
          total_count: 1,
          jobs: [job({ run_attempt: 2 })],
        },
      },
      'job 身分不符',
    ],
    [
      '同名 job 兩筆',
      {
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
          total_count: 2,
          jobs: [job(), job({ id: 6 })],
        },
      },
      '的 verify-local 有 2 筆',
    ],
    [
      '那一版沒有預算表',
      {
        [`contents/.github/workflows/ci.yml?ref=${HEAD}`]: b64(
          'jobs:\n  verify-local:\n    timeout-minutes: 50\n'
        ),
      },
      '沒有步驟預算（這個 commit 早於預算表）',
    ],
    [
      'API 缺宣告的步驟',
      {
        'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
          total_count: 1,
          jobs: [job({ steps: [step('build it', 0, 10)] })],
        },
      },
      '宣告的步驟 final-guard（「report」）在 API 有 0 筆',
    ],
  ])('%s → 量不到，exit 2', (_label, overrides, reason) => {
    const result = readbackRun(fakeApi(overrides), 42)
    expect(result.unmeasurable).toContain(reason)
    expect(exitCode([result])).toBe(2)
  })

  // Codex R8 F7：缺時間、倒退時間不能當成量過、合格
  const withSteps = (
    /** @type {any[]} */ steps,
    /** @type {Record<string, unknown>} */ extra = {}
  ) =>
    fakeApi({
      'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
        total_count: 1,
        jobs: [job({ steps, ...extra })],
      },
    })
  it.each([
    [
      '成功的步驟缺 completed_at',
      [{ ...step('build it', 1, 200), completed_at: null }, step('report', 200, 210)],
      '「build it」',
    ],
    [
      '成功的 post 步驟缺 started_at',
      [
        step('build it', 1, 200),
        step('report', 200, 210),
        { ...step('Post Checkout', 210, 211), started_at: null },
      ],
      '「Post Checkout」',
    ],
    ['成功的步驟時間倒退', [step('build it', 200, 1), step('report', 200, 210)], '「build it」'],
    [
      '有執行的步驟還沒完成',
      [{ ...step('build it', 1, 200), status: 'in_progress' }, step('report', 200, 210)],
      '「build it」',
    ],
  ])('%s → 量不到，exit 2', (_label, steps, name) => {
    const result = readbackRun(withSteps(steps), 42)
    expect(result.unmeasurable).toContain('有執行的步驟時間不完整、倒退或未完成')
    expect(result.unmeasurable).toContain(name)
    expect(exitCode([result])).toBe(2)
  })

  it('job 時間倒退 → 量不到，exit 2', () => {
    const result = readbackRun(
      withSteps(job().steps, { started_at: at(400), completed_at: at(0) }),
      42
    )
    expect(result.unmeasurable).toBe('job 起訖時間缺、無法解析或倒退')
    expect(exitCode([result])).toBe(2)
  })

  it('skipped 步驟沒有時間或時間相同 → N/A，不算 0%，仍 exit 0', () => {
    const steps = [
      { ...step('build it', 5, 5, 'skipped') },
      {
        name: 'report',
        status: 'completed',
        conclusion: 'skipped',
        started_at: null,
        completed_at: null,
      },
    ]
    const result = readbackRun(withSteps(steps), 42)
    expect(result.unmeasurable).toBe(null)
    expect(result.rows.map((r) => [r.id, r.seconds, r.usage, r.level])).toEqual([
      ['build', null, null, null],
      ['final-guard', null, null, null],
    ])
    expect(exitCode([result])).toBe(0)
  })

  it('0 秒的成功步驟合法（API 只到秒）', () => {
    const result = readbackRun(withSteps([step('build it', 7, 7), step('report', 7, 8)]), 42)
    expect(result.unmeasurable).toBe(null)
    expect(result.rows[0]).toMatchObject({ id: 'build', seconds: 0, level: 'ok' })
  })

  // Codex R8 F8：同名會讓預算綁錯、被蓋掉的那一步連缺步驟都查不到
  it('API 裡宣告的名稱出現兩筆 → 量不到', () => {
    const result = readbackRun(
      withSteps([step('build it', 1, 100), step('build it', 100, 200), step('report', 200, 210)]),
      42
    )
    expect(result.unmeasurable).toContain('宣告的步驟 build（「build it」）在 API 有 2 筆')
    expect(exitCode([result])).toBe(2)
  })

  it('步驟宣告裡兩步同名 → 量不到（不靠 Map 覆寫挑一個）', () => {
    const dupManifest = {
      ...MANIFEST,
      steps: [MANIFEST.steps[0], { ...MANIFEST.steps[1], name: 'build it' }],
    }
    const result = readbackRun(
      fakeApi({
        [`contents/config/ci-verify-local-steps.json?ref=${HEAD}`]: b64(
          JSON.stringify(dupManifest)
        ),
      }),
      42
    )
    expect(result.unmeasurable).toContain('步驟宣告的 name「build it」重複')
    expect(exitCode([result])).toBe(2)
  })

  it('預算讀 head commit 那一版，不是別版', () => {
    const paths = []
    const api = fakeApi()
    readbackRun((path) => {
      paths.push(path)
      return api(path)
    }, 42)
    expect(paths.filter((p) => p.startsWith('contents/'))).toEqual([
      `contents/.github/workflows/ci.yml?ref=${HEAD}`,
      `contents/config/ci-verify-local-steps.json?ref=${HEAD}`,
    ])
  })

  it('沒有任何 run → exit 2（量不到不是合格）', () => {
    expect(exitCode([])).toBe(2)
  })
})

describe('PD-22 budget readback uses the observed runner, not the current variable', () => {
  const conditional = WORKFLOW.replace(
    'timeout-minutes: 10',
    "timeout-minutes: ${{ vars.CI_HOSTED_AVAILABLE == 'true' && 20 || 10 }}"
  ).replace(
    "BUDGET_BUILD_MIN: '5'",
    "BUDGET_BUILD_MIN: ${{ vars.CI_HOSTED_AVAILABLE == 'true' && '15' || '5' }}"
  )
  const api = (resource) => ({
    encoding: 'base64',
    content: Buffer.from(
      resource.includes('manifest') ? JSON.stringify(MANIFEST) : conditional
    ).toString('base64'),
  })
  it.each([
    ['self-hosted', 10, 5],
    ['ubuntu-24.04', 20, 15],
    // Historical jobs keep their original labels after the workflow pin changes.
    ['ubuntu-latest', 20, 15],
    ['ubuntu-22.04', 20, 15],
  ])('selects %s', (label, cap, build) => {
    const result = budgetsAt(api, HEAD, 'workflow', 'manifest', 'verify-local', { labels: [label] })
    expect(result.cap).toBe(cap)
    expect(result.byName.get('build it').budget).toBe(build)
  })
  it('refuses missing or unknown runner identity', () => {
    for (const observed of [null, { labels: ['unknown'] }])
      expect(() => budgetsAt(api, HEAD, 'workflow', 'manifest', 'verify-local', observed)).toThrow()
  })
})

describe('PD-72 readback defaults to the three segments', () => {
  it('DEFAULT_JOBS is the three segments and readbackRunJobs measures all three', () => {
    expect(DEFAULT_JOBS).toEqual(['verify-static', 'verify-tests', 'verify-browser'])
    const splitManifest = {
      job: 'verify-local',
      jobs: ['verify-static', 'verify-tests', 'verify-browser'],
      reserveMinutes: 3,
      steps: [
        { id: 's', name: 'step s', if: null, jobs: ['verify-static'], sha256: '0'.repeat(64) },
        { id: 't', name: 'step t', if: null, jobs: ['verify-tests'], sha256: '0'.repeat(64) },
        { id: 'b', name: 'step b', if: null, jobs: ['verify-browser'], sha256: '0'.repeat(64) },
      ],
    }
    const splitWorkflow = `
jobs:
  verify-static:
    timeout-minutes: 5
    env: { BUDGET_S_MIN: '2' }
  verify-tests:
    timeout-minutes: 5
    env: { BUDGET_T_MIN: '2' }
  verify-browser:
    timeout-minutes: 5
    env: { BUDGET_B_MIN: '2' }
`
    const api = fakeApi({
      'actions/runs/42/attempts/1/jobs?per_page=100&page=1': {
        total_count: 3,
        jobs: [
          job({
            id: 1,
            name: 'verify-static',
            completed_at: at(100),
            steps: [step('step s', 0, 10)],
          }),
          job({
            id: 2,
            name: 'verify-tests',
            completed_at: at(100),
            steps: [step('step t', 0, 20)],
          }),
          job({
            id: 3,
            name: 'verify-browser',
            completed_at: at(100),
            steps: [step('step b', 0, 30)],
          }),
        ],
      },
      [`contents/.github/workflows/ci.yml?ref=${HEAD}`]: b64(splitWorkflow),
      [`contents/config/ci-verify-local-steps.json?ref=${HEAD}`]: b64(
        JSON.stringify(splitManifest)
      ),
    })
    const results = readbackRunJobs(api, 42)
    expect(results.map((r) => [r.jobName, r.unmeasurable, r.rows[0]?.seconds])).toEqual([
      ['verify-static', null, 10],
      ['verify-tests', null, 20],
      ['verify-browser', null, 30],
    ])
    expect(exitCode(results)).toBe(0)
  })
})
