// Fixed GitHub API boundary data. Expected step names and trees are independent of production constants.
export const MAIN = 'a'.repeat(40)
export const HEAD = 'b'.repeat(40)
export const TREE = 'c'.repeat(40)
export const OTHER_TREE = 'd'.repeat(40)
export const MERGE = 'e'.repeat(40)
export const REPO = 'witness/repo'
export const SEGMENTS = ['verify-static', 'verify-tests', 'verify-browser']
export const SEGMENT_HEAVY_NAMES = {
  'verify-static': ['verify:local:static (lint + typecheck + checks)'],
  'verify-tests': ['Install Playwright Chromium', 'verify:local:tests (vitest)'],
  'verify-browser': [
    'test:launcher-smoke',
    'Install Playwright Chromium',
    'Start local dev server',
    'a11y e2e (browser accessibility tree)',
    'HPI consumers e2e (hook to three surfaces)',
    'chips verdict geometry e2e (375 / 1280)',
    'e2e evidence output witness (screenshots stay out of tracked trees)',
    'verify:local:build (build + health + smoke + spectrum + global tap-target + overlay)',
    'Stop local dev server',
  ],
}
export const HEAVY_NAMES = [
  'verify:local:static (lint + typecheck + checks)',
  'test:launcher-smoke',
  'Install Playwright Chromium',
  'verify:local:tests (vitest)',
  'Start local dev server',
  'a11y e2e (browser accessibility tree)',
  'HPI consumers e2e (hook to three surfaces)',
  'chips verdict geometry e2e (375 / 1280)',
  'e2e evidence output witness (screenshots stay out of tracked trees)',
  'verify:local:build (build + health + smoke + spectrum + global tap-target + overlay)',
  'Stop local dev server',
]
const COMMON_GUARDS = [
  'Refuse to pass when detect-paths did not succeed',
  'Checkout',
  'Setup Node.js',
  'Bind recovery identity and report runner capacity',
  'Install dependencies',
  'Check @ts-check on new src files',
  'Step outcomes and time budget report',
]
const STATIC_GUARDS = [
  'check:no-gitlink-entries (embedded repo guard)',
  'check:agent-skill-adapters (Codex skill 入口 guard)',
  'check:content-boundary (內容回流 guard)',
  'check:pre-delete (鐵律 17 破壞性裁決跨模型複審)',
]
const guardsFor = (seg) => (seg === 'verify-static' ? [...COMMON_GUARDS, ...STATIC_GUARDS] : COMMON_GUARDS)
const step = (name, conclusion = 'success') => ({ name, status: 'completed', conclusion })
const checkoutBlock = (name) => `  ${name}:
    steps:
      - name: Checkout
        id: checkout
        uses: actions/checkout@v4
        with:
          fetch-depth: 0
          ref: \${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}`
export const WORKFLOW = `name: CI
jobs:
${SEGMENTS.map(checkoutBlock).join('\n')}
  verify-local:
    needs: [detect-paths, verify-static, verify-tests, verify-browser]
    steps:
      - name: detect-paths and all three verify jobs must be success
        id: verify-gate
        run: 'true'
`

export function fixture() {
  const proof = {
    schema: 'ci-pr-tree-reuse/v1',
    repo: REPO,
    mainSha: MAIN,
    pr: 42,
    run: 100,
    attempt: 1,
    job: 101,
    head: HEAD,
    checkout: HEAD,
    mainTree: TREE,
    testedTree: TREE,
  }
  const sourceRun = {
    id: 100,
    workflow_id: 9,
    path: '.github/workflows/ci.yml',
    event: 'pull_request',
    run_attempt: 1,
    head_sha: HEAD,
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    status: 'completed',
    conclusion: 'success',
    updated_at: '2026-11-16T01:00:00Z',
    pull_requests: [],
  }
  const sourceJob = {
    id: 101,
    name: 'verify-local',
    run_id: 100,
    run_attempt: 1,
    head_sha: HEAD,
    status: 'completed',
    conclusion: 'success',
    steps: [step('detect-paths and all three verify jobs must be success')],
  }
  const sourceSegmentJobs = {
    'verify-static': {
      id: 111,
      name: 'verify-static',
      run_id: 100,
      run_attempt: 1,
      head_sha: HEAD,
      status: 'completed',
      conclusion: 'success',
      steps: [...guardsFor('verify-static'), ...SEGMENT_HEAVY_NAMES['verify-static']].map((name) =>
        step(name)
      ),
    },
    'verify-tests': {
      id: 112,
      name: 'verify-tests',
      run_id: 100,
      run_attempt: 1,
      head_sha: HEAD,
      status: 'completed',
      conclusion: 'success',
      steps: [...guardsFor('verify-tests'), ...SEGMENT_HEAVY_NAMES['verify-tests']].map((name) =>
        step(name)
      ),
    },
    'verify-browser': {
      id: 113,
      name: 'verify-browser',
      run_id: 100,
      run_attempt: 1,
      head_sha: HEAD,
      status: 'completed',
      conclusion: 'success',
      steps: [...guardsFor('verify-browser'), ...SEGMENT_HEAVY_NAMES['verify-browser']].map((name) =>
        step(name)
      ),
    },
  }
  const mainRun = { ...sourceRun, id: 200, event: 'push', head_branch: 'main', head_sha: MAIN }
  const mainJob = {
    ...sourceJob,
    id: 201,
    run_id: 200,
    head_sha: MAIN,
  }
  const mainSegmentJobs = {
    'verify-static': {
      id: 211,
      name: 'verify-static',
      run_id: 200,
      run_attempt: 1,
      head_sha: MAIN,
      status: 'completed',
      conclusion: 'success',
      steps: [
        ...guardsFor('verify-static').map((name) => step(name)),
        ...SEGMENT_HEAVY_NAMES['verify-static'].map((name) => step(name, 'skipped')),
      ],
    },
    'verify-tests': {
      id: 212,
      name: 'verify-tests',
      run_id: 200,
      run_attempt: 1,
      head_sha: MAIN,
      status: 'completed',
      conclusion: 'success',
      steps: [
        ...guardsFor('verify-tests').map((name) => step(name)),
        ...SEGMENT_HEAVY_NAMES['verify-tests'].map((name) => step(name, 'skipped')),
      ],
    },
    'verify-browser': {
      id: 213,
      name: 'verify-browser',
      run_id: 200,
      run_attempt: 1,
      head_sha: MAIN,
      status: 'completed',
      conclusion: 'success',
      steps: [
        ...guardsFor('verify-browser').map((name) => step(name)),
        ...SEGMENT_HEAVY_NAMES['verify-browser'].map((name) => step(name, 'skipped')),
      ],
    },
  }
  const sourceLog = `2026-11-16T01:00:00.1234567Z [verify-local final] run 100 attempt 1 · checkout HEAD ${HEAD} · 預期 head ${HEAD}\n`
  const responses = {
    [`commits/${MAIN}`]: { sha: MAIN, commit: { tree: { sha: TREE } } },
    [`commits/${HEAD}`]: { sha: HEAD, commit: { tree: { sha: TREE } } },
    [`commits/${MERGE}`]: { sha: MERGE, commit: { tree: { sha: OTHER_TREE } } },
    [`commits/${MAIN}/pulls`]: [{ number: 42 }],
    'pulls/42': {
      number: 42,
      state: 'closed',
      merged: true,
      merge_commit_sha: MAIN,
      merged_at: '2026-11-16T02:00:00Z',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: HEAD, repo: { full_name: REPO } },
    },
    'actions/workflows/ci.yml': {
      id: 9,
      name: 'CI',
      path: '.github/workflows/ci.yml',
      state: 'active',
    },
    sourceRuns: { total_count: 1, workflow_runs: [{ id: 100 }] },
    mainRuns: { total_count: 1, workflow_runs: [mainRun] },
    'actions/runs/100': sourceRun,
    'actions/jobs/111/logs': sourceLog,
    'actions/jobs/112/logs': sourceLog,
    'actions/jobs/113/logs': sourceLog,
    'actions/runs/100/attempts/1/jobs': {
      total_count: 4,
      jobs: [
        sourceSegmentJobs['verify-static'],
        sourceSegmentJobs['verify-tests'],
        sourceSegmentJobs['verify-browser'],
        sourceJob,
      ],
    },
    'actions/runs/200/attempts/1/jobs': {
      total_count: 5,
      jobs: [
        { name: 'detect-paths', status: 'completed', conclusion: 'success' },
        mainSegmentJobs['verify-static'],
        mainSegmentJobs['verify-tests'],
        mainSegmentJobs['verify-browser'],
        mainJob,
      ],
    },
    'contents/.github/workflows/ci.yml': {
      type: 'file',
      path: '.github/workflows/ci.yml',
      encoding: 'base64',
      content: Buffer.from(WORKFLOW).toString('base64'),
    },
  }
  const calls = []
  const api = (resource) => {
    calls.push(resource)
    const url = new URL(resource, 'https://fixture.invalid/')
    let key = url.pathname.slice(1)
    if (key === 'actions/workflows/9/runs')
      key = url.searchParams.get('event') === 'push' ? 'mainRuns' : 'sourceRuns'
    if (!(key in responses)) throw new Error(`unexpected fixture API: ${resource}`)
    const value = responses[key]
    if (value instanceof Error) throw value
    return structuredClone(value)
  }
  const io = {
    api: (repo, resource) => {
      if (repo !== REPO) throw new Error('wrong repository')
      return api(resource)
    },
    jobLog: (_repo, job) =>
      [211, 212, 213].includes(job)
        ? `2026-11-16T02:01:00.1234567Z PD32_REUSE_PROOF=${JSON.stringify(proof)}\n`
        : api(`actions/jobs/${job}/logs`),
  }
  return {
    proof,
    sourceRun,
    sourceJob,
    sourceSegmentJobs,
    mainRun,
    mainJob,
    mainSegmentJobs,
    responses,
    calls,
    api,
    io,
    options: { api, repo: REPO, mainSha: MAIN },
  }
}

export function rejectionCases() {
  const segForStep = (name) =>
    SEGMENTS.find((seg) => SEGMENT_HEAVY_NAMES[seg].includes(name))
  return [
    [
      'malformed job inventory row',
      (f) => {
        f.responses['actions/runs/100/attempts/1/jobs'].jobs.push(null)
        f.responses['actions/runs/100/attempts/1/jobs'].total_count++
      },
    ],
    [
      'legacy single-job PR run without segments',
      (f) => {
        f.responses['actions/runs/100/attempts/1/jobs'] = {
          total_count: 1,
          jobs: [f.sourceJob],
        }
      },
    ],
    [
      'missing one segment job',
      (f) => {
        const inv = f.responses['actions/runs/100/attempts/1/jobs']
        inv.jobs = inv.jobs.filter((j) => j.name !== 'verify-tests')
        inv.total_count = inv.jobs.length
      },
    ],
    [
      'no associated PR',
      (f) => {
        f.responses[`commits/${MAIN}/pulls`] = []
      },
    ],
    [
      'multiple associated PRs',
      (f) => {
        f.responses[`commits/${MAIN}/pulls`].push({ number: 43 })
      },
    ],
    [
      'malformed PR list',
      (f) => {
        f.responses[`commits/${MAIN}/pulls`] = {}
      },
    ],
    [
      'GitHub API error',
      (f) => {
        f.responses[`commits/${MAIN}`] = new Error('fixture API unavailable')
      },
    ],
    [
      'malformed main tree',
      (f) => {
        delete f.responses[`commits/${MAIN}`].commit.tree.sha
      },
    ],
    [
      'unmerged PR',
      (f) => {
        f.responses['pulls/42'].merged = false
      },
    ],
    [
      'wrong merge commit',
      (f) => {
        f.responses['pulls/42'].merge_commit_sha = MERGE
      },
    ],
    [
      'wrong base',
      (f) => {
        f.responses['pulls/42'].base.ref = 'release'
      },
    ],
    [
      'wrong workflow name',
      (f) => {
        f.responses['actions/workflows/ci.yml'].name = 'Other'
      },
    ],
    [
      'wrong workflow id',
      (f) => {
        f.sourceRun.workflow_id = 10
      },
    ],
    [
      'dispatch source',
      (f) => {
        f.sourceRun.event = 'workflow_dispatch'
      },
    ],
    [
      'head moved after run',
      (f) => {
        f.sourceRun.head_sha = MERGE
      },
    ],
    [
      'source run failed',
      (f) => {
        f.sourceRun.conclusion = 'failure'
      },
    ],
    [
      'source run cancelled',
      (f) => {
        f.sourceRun.conclusion = 'cancelled'
      },
    ],
    [
      'source run rejected before any jobs',
      (f) => {
        f.responses['actions/runs/100/attempts/1/jobs'] = { total_count: 0, jobs: [] }
      },
    ],
    [
      'deferred run',
      (f) => {
        f.sourceJob.name = 'verify-local-deferred'
      },
    ],
    [
      'job failure',
      (f) => {
        f.sourceJob.conclusion = 'failure'
      },
    ],
    [
      'job not completed',
      (f) => {
        f.sourceJob.status = 'in_progress'
      },
    ],
    [
      'job from another head',
      (f) => {
        f.sourceJob.head_sha = MERGE
      },
    ],
    [
      'job from another attempt',
      (f) => {
        f.sourceJob.run_attempt = 2
      },
    ],
    [
      'job inventory incomplete',
      (f) => {
        f.responses['actions/runs/100/attempts/1/jobs'].total_count = 5
      },
    ],
    [
      'duplicate verify-local jobs',
      (f) => {
        f.responses['actions/runs/100/attempts/1/jobs'].jobs.push(structuredClone(f.sourceJob))
        f.responses['actions/runs/100/attempts/1/jobs'].total_count = 5
      },
    ],
    [
      'missing heavy step',
      (f) => {
        f.sourceSegmentJobs['verify-static'].steps = f.sourceSegmentJobs[
          'verify-static'
        ].steps.filter((s) => s.name !== HEAVY_NAMES[0])
      },
    ],
    [
      'duplicate heavy step',
      (f) => {
        f.sourceSegmentJobs['verify-static'].steps.push(step(HEAVY_NAMES[0]))
      },
    ],
    [
      'different tested tree',
      (f) => {
        f.responses[`commits/${HEAD}`].commit.tree.sha = OTHER_TREE
      },
    ],
    [
      'malformed tested tree',
      (f) => {
        f.responses[`commits/${HEAD}`].commit.tree.sha = null
      },
    ],
    [
      'merge ref checkout with same head but different merge tree',
      (f) => {
        f.responses['contents/.github/workflows/ci.yml'].content = Buffer.from(
          WORKFLOW.replace(
            "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}",
            '${{ github.sha }}'
          )
        ).toString('base64')
      },
    ],
    [
      'actual run checked out merge commit despite head checkout source',
      (f) => {
        f.responses['actions/jobs/112/logs'] = f.responses['actions/jobs/112/logs'].replace(
          `checkout HEAD ${HEAD}`,
          `checkout HEAD ${MERGE}`
        )
      },
    ],
    [
      'actual checkout log unavailable on one segment',
      (f) => {
        f.responses['actions/jobs/113/logs'] = new Error('log API unavailable')
      },
    ],
    [
      'actual checkout log missing',
      (f) => {
        f.responses['actions/jobs/111/logs'] = ''
      },
    ],
    [
      'actual checkout log from another attempt',
      (f) => {
        f.responses['actions/jobs/111/logs'] = f.responses['actions/jobs/111/logs'].replace(
          'attempt 1',
          'attempt 2'
        )
      },
    ],
    [
      'actual checkout log duplicated',
      (f) => {
        f.responses['actions/jobs/111/logs'] += f.responses['actions/jobs/111/logs']
      },
    ],
    [
      'malformed workflow source',
      (f) => {
        f.responses['contents/.github/workflows/ci.yml'].content = 'not base64!'
      },
    ],
    [
      'no runs',
      (f) => {
        f.responses.sourceRuns = { total_count: 0, workflow_runs: [] }
      },
    ],
    [
      'malformed runs',
      (f) => {
        f.responses.sourceRuns = { total_count: 1, workflow_runs: {} }
      },
    ],
    [
      'run inventory incomplete',
      (f) => {
        f.responses.sourceRuns.total_count = 2
      },
    ],
    [
      'newer failed run cannot fall back to older green',
      (f) => {
        f.responses.sourceRuns = { total_count: 2, workflow_runs: [{ id: 100 }, { id: 102 }] }
        f.responses['actions/runs/102'] = { ...f.sourceRun, id: 102, conclusion: 'failure' }
      },
    ],
    [
      'run only succeeded after merge',
      (f) => {
        f.sourceRun.updated_at = '2026-11-16T03:00:00Z'
      },
    ],
    ...HEAVY_NAMES.flatMap((name) =>
      ['skipped', 'failure', 'cancelled'].map((outcome) => [
        `${name}: ${outcome}`,
        (f) => {
          const seg = segForStep(name)
          f.sourceSegmentJobs[seg].steps.find((s) => s.name === name).conclusion = outcome
        },
      ])
    ),
    ...['skipped', 'failure', 'cancelled'].map((outcome) => [
      `verify-browser / Install Playwright Chromium: ${outcome}`,
      (f) => {
        f.sourceSegmentJobs['verify-browser'].steps.find(
          (s) => s.name === 'Install Playwright Chromium'
        ).conclusion = outcome
      },
    ]),
  ]
}
