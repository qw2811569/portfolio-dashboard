import { describe, expect, it } from 'vitest'
import {
  auditRouting,
  evaluate,
  loadBaseline,
  loadWorkflows,
} from '../../scripts/check-workflow-runner-routing.mjs'

const baseline = loadBaseline()
const current = loadWorkflows(process.cwd())
const subset = (source, file) => new Map([[file, structuredClone(source.get(file))]])

describe('actual workflow runner routing against the immutable main', () => {
  it('the pinned PD-22 baseline with reviewed policy overlays is safe in hosted mode', () => {
    expect(auditRouting(baseline, baseline).errors).toEqual([])
  }, 30000)

  it.each(['ubuntu-latest', 'ubuntu-22.04', 'ubuntu-26.04'])(
    'rejects a hosted route drifting from the exact pin to %s',
    (label) => {
      const workflows = subset(current, 'ci.yml')
      const job = workflows.get('ci.yml').jobs['verify-local']
      expect(job['runs-on']).toContain("'ubuntu-24.04'")
      job['runs-on'] = job['runs-on'].replace('ubuntu-24.04', label)
      const errors = auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')
      expect(errors).toContain('verify-local: PR_HOSTED')
      expect(errors).toContain('verify-local: MOVABLE_HOSTED')
      expect(errors).not.toContain('BASELINE unset/false')
    }
  )

  it('covers every current job and preserves unset and false behavior', () => {
    const result = auditRouting(current, baseline)
    expect(result.errors).toEqual([])
    expect(current.size).toBe(13)
    expect(new Set(result.rows.map((row) => `${row.file}:${row.id}`)).size).toBe(22)
    const shadow = result.rows.filter((row) => row.id === 'vitest-shadow')
    expect(shadow.find((row) => row.event === 'workflow_run←pull_request')).toMatchObject({
      file: 'vitest-shadow.yml',
      unset: new Set(['SKIP', '["self-hosted","jcv-code-dev-ci"]']),
      true: new Set(['SKIP', 'ubuntu-24.04']),
    })
    for (const row of shadow.filter((row) => row.event !== 'workflow_run←pull_request')) {
      expect([...row.unset]).toEqual(['SKIP'])
      expect([...row.true]).toEqual(['SKIP'])
    }
    const nightly = result.rows.find((row) => row.file === 'nightly-full.yml')
    expect(nightly).toMatchObject({
      id: 'verify-full',
      event: 'schedule',
      unset: new Set(['SKIP', '["self-hosted","jcv-code-dev-ci"]']),
      true: new Set(['SKIP', 'ubuntu-24.04']),
    })
    for (const row of result.rows.filter((row) => /pull_request/.test(row.event)))
      expect(
        [...row.true].every((runner) => ['ubuntu-24.04', 'SKIP'].includes(runner)),
        row
      ).toBe(true)
  }, 30000)

  it.each([
    ['ci.yml', 'verify-static'],
    ['ci.yml', 'verify-tests'],
    ['ci.yml', 'verify-browser'],
    ['ci.yml', 'verify-local'],
    ['visual-canonical-gate.yml', 'canonical-visual'],
    ['pr-scope.yml', 'pr-scope'],
  ])('rejects a restored self-hosted PR job: %s:%s', (file, id) => {
    const workflows = subset(current, file)
    workflows.get(file).jobs[id]['runs-on'] = ['self-hosted', 'jcv-code-dev-ci']
    expect(auditRouting(workflows, subset(baseline, file)).errors.join('\n')).toContain('PR_HOSTED')
  })

  it('rejects a changed self-hosted fallback even when hosted remains safe', () => {
    const workflows = subset(current, 'pr-scope.yml')
    workflows.get('pr-scope.yml').jobs['pr-scope']['runs-on'] = workflows
      .get('pr-scope.yml')
      .jobs['pr-scope']['runs-on'].replace('jcv-code-dev-ci', 'jcv-other')
    const errors = auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.join('\n')
    expect(errors).toContain('BASELINE unset/false')
    expect(errors).not.toContain('PR_HOSTED')
  })

  it('rejects removal of the availability condition from a heavy job', () => {
    const workflows = subset(current, 'ci.yml')
    workflows.get('ci.yml').jobs['verify-local']['runs-on'] = 'ubuntu-24.04'
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'verify-local: BASELINE unset/false'
    )
  })

  it('rejects changed eligibility, dependencies and workflow triggers', () => {
    for (const mutate of [
      (doc) => {
        doc.jobs['pr-scope'].if = 'false'
      },
      (doc) => {
        doc.jobs['pr-scope'].needs = 'new-gate'
      },
      (doc) => {
        doc.on.pull_request.types = ['opened']
      },
    ]) {
      const workflows = subset(current, 'pr-scope.yml')
      mutate(workflows.get('pr-scope.yml'))
      expect(auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.join('\n')).toContain(
        'BASELINE'
      )
    }
  })

  it('rejects PR callers of the native reusable workflow if its guard is removed', () => {
    const workflows = subset(current, 'ci-runner-bootstrap.yml')
    delete workflows.get('ci-runner-bootstrap.yml').jobs['runner-bootstrap'].if
    const errors = auditRouting(workflows, subset(baseline, 'ci-runner-bootstrap.yml')).errors.join(
      '\n'
    )
    expect(errors).toContain('PR_HOSTED invariant violated (workflow_call←pull_request)')
    expect(errors).toContain('workflow_call←workflow_run←pull_request')
  })

  it('keeps the native dispatch and disables automatic PR replay in hosted mode', () => {
    const result = auditRouting(current, baseline)
    const native = result.rows.find(
      (row) =>
        row.file === 'ci-runner-bootstrap.yml' && row.event === 'workflow_call←workflow_dispatch'
    )
    expect([...native.true]).toContain('["self-hosted","jcv-staging-ci-1307-20261009"]')
    const recover = result.rows.find(
      (row) => row.file === 'ci-hosted-fallback.yml' && row.event === 'workflow_run←pull_request'
    )
    expect([...recover.true]).toEqual(['SKIP'])
  }, 30000)

  it('cannot silently accept a dynamic shell producer or a matrix', () => {
    const workflows = subset(current, 'ci.yml')
    workflows.get('ci.yml').jobs['detect-paths'].steps[0].run = 'node arbitrary-script.mjs'
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'unsupported pool shell'
    )
    workflows.get('ci.yml').jobs['verify-local'].strategy = { matrix: { os: ['ubuntu-24.04'] } }
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'matrix routing'
    )
  })

  it.each(['pull_request', 'pull_request_target', 'workflow_run'])(
    'checks all PR event families, including newly added %s',
    (event) => {
      const workflow = { on: { [event]: null }, jobs: { test: { 'runs-on': ['self-hosted'] } } }
      const workflows = new Map([['unsafe.yml', workflow]])
      expect(auditRouting(workflows, workflows).errors.join('\n')).toContain('PR_HOSTED')
    }
  )

  it('expands a local reusable call with the inherited PR event', () => {
    const workflows = new Map([
      [
        'caller.yml',
        { on: 'pull_request', jobs: { call: { uses: './.github/workflows/callee.yml' } } },
      ],
      ['callee.yml', { on: 'workflow_call', jobs: { native: { 'runs-on': ['self-hosted'] } } }],
    ])
    expect(auditRouting(workflows, workflows).errors.join('\n')).toContain(
      'caller.yml:call: PR_HOSTED'
    )
    workflows.get('caller.yml').jobs.call.uses = 'someone/else/.github/workflows/callee.yml@main'
    expect(auditRouting(workflows, workflows).errors.join('\n')).toContain('unresolvable reusable')
  })
})

describe('bounded GitHub expression evaluator', () => {
  const ctx = { status: 'success', vars: { CI_HOSTED_AVAILABLE: '' } }
  it.each([
    ["${{ false && fromJSON('bad') || 'ok' }}", 'ok'],
    ["${{ !false && ('TRUE' == 'true') }}", true],
    ["${{ null == false && '' == false }}", true],
    ["${{ fromJSON('[]') && 'array-is-truthy' }}", 'array-is-truthy'],
    ['${{ false || true && false }}', false],
  ])('uses precedence, coercion and short circuit: %s', (expression, expected) => {
    expect(evaluate(expression, ctx)).toEqual(expected)
  })
  it.each([
    '${{ true @ false }}',
    '${{ matrix.os }}',
    '${{ vars.UNKNOWN }}',
    '${{ unknown() }}',
    "${{ ('x' }}",
    '${{ true false }}',
  ])('rejects syntax or context outside its proof scope: %s', (expression) => {
    expect(() => evaluate(expression, ctx)).toThrow()
  })
  it('applies implicit success and explicit status functions', () => {
    expect(evaluate('true', { status: 'failure' }, true)).toBe(false)
    expect(evaluate('always()', { status: 'failure' }, true)).toBe(true)
    expect(evaluate('${{ !cancelled() }}', { status: 'cancelled' }, true)).toBe(false)
  })
})

describe('review regression: reject unproved predicate and producer changes', () => {
  it('rejects a self-hosted branch for PR #2 instead of sampling only PR #1', () => {
    const workflows = subset(current, 'pr-scope.yml')
    const job = workflows.get('pr-scope.yml').jobs['pr-scope']
    job['runs-on'] = job['runs-on'].replace(
      "vars.CI_HOSTED_AVAILABLE == 'true'",
      "vars.CI_HOSTED_AVAILABLE == 'true' && github.ref != 'refs/pull/2/merge'"
    )
    expect(auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.length).toBeGreaterThan(
      0
    )
  })

  it.each(['eligibility', 'runner'])('does not invent a dependency for %s', (kind) => {
    const workflows = subset(current, 'pr-scope.yml')
    const job = workflows.get('pr-scope.yml').jobs['pr-scope']
    if (kind === 'eligibility') job.if = "needs.detect-paths.result == 'success'"
    else
      job['runs-on'] = job['runs-on'].replace(
        "vars.CI_HOSTED_AVAILABLE == 'true'",
        "vars.CI_HOSTED_AVAILABLE == 'true' && needs.detect-paths.result == 'success'"
      )
    expect(auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.length).toBeGreaterThan(
      0
    )
  })

  it('compares eligibility when the direct dependency was skipped', () => {
    const workflows = subset(current, 'ci.yml')
    workflows.get('ci.yml').jobs['verify-local'].if =
      "!cancelled() && needs.detect-paths.result != 'skipped'"
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'BASELINE'
    )
  })

  it.each(['output', 'filter'])('rejects disabling the real eligibility producer: %s', (kind) => {
    const workflows = subset(current, 'ci.yml')
    const detector = workflows.get('ci.yml').jobs['detect-paths']
    if (kind === 'output') detector.outputs['agent-bridge'] = 'false'
    else detector.steps.find((step) => step.id === 'filter').if = 'false'
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'BASELINE'
    )
  })

  it('distinguishes a quoted status-function name from a function call', () => {
    const workflows = subset(current, 'ci.yml')
    workflows.get('ci.yml').jobs['verify-local'].if =
      "needs.detect-paths.result != 'cancelled' && 'always(' != ''"
    expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
      'BASELINE'
    )
    expect(evaluate("'always(' != ''", { status: 'failure' }, true)).toBe(false)
  })

  it('fails closed on new comparison values outside the declared input domain', () => {
    const workflows = structuredClone(current)
    const job = workflows.get('ci-queue-slo.yml').jobs['queue-slo']
    job['runs-on'] = job['runs-on'].replace(
      "vars.CI_HOSTED_AVAILABLE == 'true'",
      "vars.CI_HOSTED_AVAILABLE == 'true' && inputs.limit != 'unmodeled-limit'"
    )
    expect(auditRouting(workflows, baseline).errors.length).toBeGreaterThan(0)
  })
})

it('preserves default budgets even if both job cap and step budget are rebalanced', () => {
  const workflows = subset(current, 'ci.yml')
  const job = workflows.get('ci.yml').jobs['verify-static']
  job.env.BUDGET_STATIC_MIN = job.env.BUDGET_STATIC_MIN.replace("|| '96'", "|| '95'")
  job['timeout-minutes'] = job['timeout-minutes'].replace('|| 135', '|| 134')
  expect(auditRouting(workflows, subset(baseline, 'ci.yml')).errors.join('\n')).toContain(
    'BASELINE unset/false budget changed'
  )
})

describe('R2 complete comparison classes', () => {
  it.each(['only-100', 'not-empty', 'other-limit'])(
    'checks free text dispatch limit: %s',
    (kind) => {
      const workflows = structuredClone(current)
      const job = workflows.get('ci-queue-slo.yml').jobs['queue-slo']
      const condition =
        kind === 'only-100'
          ? "inputs.limit == '100'"
          : kind === 'not-empty'
            ? "inputs.limit != ''"
            : "(inputs.limit == '' || inputs.limit == '100' || inputs.limit == 'bootstrap-1a')"
      job.if = `(${job.if.replace(/^\$\{\{|\}\}$/g, '')}) && (github.event_name != 'workflow_dispatch' || ${condition})`
      expect(auditRouting(workflows, baseline).errors.join('\n')).toContain('BASELINE')
    }
  )
  it.each(['other-conclusion', 'empty-conclusion'])('rejects a PR VM branch for %s', (kind) => {
    const workflows = subset(current, 'ci-hosted-fallback.yml')
    const job = workflows.get('ci-hosted-fallback.yml').jobs.recover
    const condition =
      kind === 'empty-conclusion'
        ? "github.event.workflow_run.conclusion == ''"
        : "github.event.workflow_run.conclusion != '' && github.event.workflow_run.conclusion != 'failure' && github.event.workflow_run.conclusion != 'startup_failure' && github.event.workflow_run.conclusion != 'success' && github.event.workflow_run.conclusion != 'cancelled'"
    job.if = `(${job.if}) || (vars.CI_HOSTED_AVAILABLE == 'true' && github.event.workflow_run.event == 'pull_request' && (${condition}))`
    job['runs-on'] = ['self-hosted', 'jcv-code-dev-ci']
    expect(
      auditRouting(workflows, subset(baseline, 'ci-hosted-fallback.yml')).errors.join('\n')
    ).toContain('PR_HOSTED')
  })
  it('checks other inherited caller events', () => {
    const workflows = subset(current, 'ci-runner-bootstrap.yml')
    const job = workflows.get('ci-runner-bootstrap.yml').jobs['runner-bootstrap']
    const known = [
      'pull_request',
      'pull_request_target',
      'workflow_run',
      'workflow_dispatch',
      'push',
      'schedule',
    ]
      .map((value) => `github.event_name == '${value}'`)
      .join(' || ')
    job.if = `(${job.if.replace(/^\$\{\{|\}\}$/g, '')}) && (${known})`
    expect(
      auditRouting(workflows, subset(baseline, 'ci-runner-bootstrap.yml')).errors.join('\n')
    ).toContain('BASELINE')
  })
  it('checks every non-true variable class too', () => {
    const workflows = subset(current, 'pr-scope.yml')
    workflows.get('pr-scope.yml').jobs['pr-scope'].if =
      "vars.CI_HOSTED_AVAILABLE == '' || vars.CI_HOSTED_AVAILABLE == 'false' || vars.CI_HOSTED_AVAILABLE == 'true'"
    expect(auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.join('\n')).toContain(
      'BASELINE'
    )
  })
})

it('treats an unclassified reusable caller as potentially untrusted', () => {
  const workflows = subset(current, 'ci-runner-bootstrap.yml')
  const job = workflows.get('ci-runner-bootstrap.yml').jobs['runner-bootstrap']
  const other = [
    'pull_request',
    'pull_request_target',
    'workflow_run',
    'workflow_dispatch',
    'push',
    'schedule',
  ]
    .map((value) => `github.event_name != '${value}'`)
    .join(' && ')
  job.if = `(${job.if.replace(/^\$\{\{|\}\}$/g, '')}) || (vars.CI_HOSTED_AVAILABLE == 'true' && ${other})`
  expect(
    auditRouting(workflows, subset(baseline, 'ci-runner-bootstrap.yml')).errors.join('\n')
  ).toContain('PR_HOSTED')
})

it('requires a non-native push-only job to use hosted too', () => {
  const workflows = subset(current, 'backlog-sentinel.yml')
  workflows.get('backlog-sentinel.yml').jobs['backlog-tracker']['runs-on'] = [
    'self-hosted',
    'jcv-code-dev-ci',
  ]
  expect(
    auditRouting(workflows, subset(baseline, 'backlog-sentinel.yml')).errors.join('\n')
  ).toContain('MOVABLE_HOSTED')
})

it.each(['jcv-dev', 'jcv-ci-1'])('rejects restoring the obsolete self-hosted pool %s', (label) => {
  const workflows = subset(current, 'pr-scope.yml')
  const job = workflows.get('pr-scope.yml').jobs['pr-scope']
  job['runs-on'] = job['runs-on'].replace('jcv-code-dev-ci', label)
  expect(auditRouting(workflows, subset(baseline, 'pr-scope.yml')).errors.join('\n')).toContain(
    'BASELINE unset/false route or eligibility changed'
  )
})
