#!/usr/bin/env node
// @ts-check
// Offline routing proof, not a GitHub dispatch or runner isolation boundary.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { resolveBudgetLane } from './lib/ci-verify-local-steps.mjs'

// PD-23 starts from merged PD-22; PD-31 pins hosted labels and PD-35 selects the
// development pool and its default budgets. Trigger eligibility retains the baseline.
export const BASELINE_REF = 'bac7ff8fe4fde8630914879f5863fbc9a6034413'
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIRECTORY = '.github/workflows'
const NATIVE_JOBS = new Set([
  'ci-queue-slo.yml:runner-bootstrap',
  'ci-runner-bootstrap.yml:runner-bootstrap',
  'runner-cancel-canary.yml:runner-cancel-victim',
  'runner-cancel-canary.yml:runner-cancel-successor',
])
const expressions = new Map()
const knownPaths = new Set([
  'vars.CI_HOSTED_AVAILABLE',
  'github.event_name',
  'github.event.action',
  'github.event.label.name',
  'github.event.pull_request.head.repo.full_name',
  'github.event.pull_request.head.ref',
  'github.event.pull_request.number',
  'github.repository',
  'github.ref_name',
  'github.ref',
  'github.sha',
  'github.workflow',
  'github.run_id',
  'github.event.workflow_run.event',
  'github.event.workflow_run.conclusion',
  'github.event.pull_request.head.repo.fork',
  'inputs.source_run',
  'inputs.runner',
  'inputs.limit',
  'inputs.role',
  'needs.detect-paths.result',
  'needs.detect-paths.outputs.pool',
  'needs.detect-paths.outputs.agent-bridge',
  'needs.detect-paths.outputs.visual',
  'needs.runner-canary-preflight.result',
  'needs.runner-canary-preflight.outputs.eligible',
])

// Github expressions compare strings without regard to case; falsy excludes empty arrays/objects.
const truthy = (value) => ![false, null, 0, '', undefined].includes(value)
const numeric = (value) => {
  if (value === null || value === undefined || value === '') return 0
  if (typeof value === 'object') return NaN
  return Number(value)
}
const equal = (a, b) =>
  typeof a === typeof b
    ? typeof a === 'string'
      ? a.toLowerCase() === b.toLowerCase()
      : a === b
    : numeric(a) === numeric(b)

/** Parse only the routing subset we can prove. Unknown syntax/context fails closed.
 * @param {string} raw
 */
function compile(raw) {
  const source = raw.trim().replace(/^\$\{\{([\s\S]*)\}\}$/u, '$1')
  if (expressions.has(source)) return expressions.get(source)
  const tokens = []
  const pattern = /\s+|'(?:[^']|'')*'|&&|\|\||==|!=|[!(),]|[A-Za-z_][\w.-]*/y
  for (let offset = 0; offset < source.length; ) {
    pattern.lastIndex = offset
    const match = pattern.exec(source)
    if (!match) throw new Error(`unsupported expression at ${offset}: ${source}`)
    if (match[0].trim()) tokens.push(match[0])
    offset = pattern.lastIndex
  }
  const references = new WeakMap(),
    paths = new Set(),
    comparisons = []
  let hasStatusFunction = false
  const refs = (fn) => [...references.get(fn)]
  const node = (run, ...operands) => {
    references.set(run, new Set(operands.flatMap(refs)))
    return run
  }
  let index = 0
  const take = () => tokens[index++]
  function primary() {
    const token = take()
    if (token === '!') {
      const operand = primary()
      return node((ctx) => !truthy(operand(ctx)), operand)
    }
    if (token === '(') {
      const operand = or()
      if (take() !== ')') throw new Error(`missing closing parenthesis: ${source}`)
      return operand
    }
    if (token?.startsWith("'")) {
      const value = token.slice(1, -1).replaceAll("''", "'")
      return node(() => value)
    }
    if (['true', 'false', 'null'].includes(token)) {
      const value = JSON.parse(token)
      return node(() => value)
    }
    if (['fromJSON', 'always', 'success', 'failure', 'cancelled'].includes(token)) {
      if (take() !== '(') throw new Error(`missing function parenthesis: ${source}`)
      const operand = token === 'fromJSON' ? or() : null
      if (take() !== ')') throw new Error(`invalid function arguments: ${source}`)
      if (operand) return node((ctx) => JSON.parse(operand(ctx)), operand)
      hasStatusFunction = true
      const result = node((ctx) => token === 'always' || ctx.status === token)
      references.set(result, new Set(['$status']))
      return result
    }
    if (!knownPaths.has(token)) throw new Error(`unsupported context: ${token}`)
    paths.add(token)
    const result = node((ctx) => token.split('.').reduce((value, key) => value?.[key], ctx) ?? '')
    references.set(result, new Set([token]))
    return result
  }
  function comparison() {
    let left = primary()
    while (['==', '!='].includes(tokens[index])) {
      const operator = take(),
        a = left,
        b = primary()
      comparisons.push({ left: a, right: b, leftPaths: refs(a), rightPaths: refs(b) })
      left = node((ctx) => equal(a(ctx), b(ctx)) === (operator === '=='), a, b)
    }
    return left
  }
  function and() {
    let left = comparison()
    while (tokens[index] === '&&') {
      take()
      const a = left,
        b = comparison()
      left = node((ctx) => (truthy(a(ctx)) ? b(ctx) : a(ctx)), a, b)
    }
    return left
  }
  function or() {
    let left = and()
    while (tokens[index] === '||') {
      take()
      const a = left,
        b = and()
      left = node((ctx) => (truthy(a(ctx)) ? a(ctx) : b(ctx)), a, b)
    }
    return left
  }
  const run = or()
  if (index !== tokens.length) throw new Error(`unconsumed expression: ${source}`)
  const result = { run, paths, hasStatusFunction, comparisons }
  expressions.set(source, result)
  return result
}

// All comparison branches in the supported predicates must be represented below.
// A new free-form value or cross-context comparison needs an explicit model extension.
const domains = {
  'inputs.source_run': ['', '100'],
  'github.event.action': ['', 'opened', 'synchronize', 'reopened', 'labeled'],
  'github.event.label.name': ['', 'ci:merge-ready', 'other'],
  'needs.detect-paths.outputs.visual': ['', 'false', 'true'],
  'vars.CI_HOSTED_AVAILABLE': ['', 'false', 'true'],
  'github.event_name': [
    'pull_request',
    'pull_request_target',
    'workflow_run',
    'workflow_dispatch',
    'push',
    'schedule',
  ],
  'github.event.workflow_run.event': [
    '',
    'pull_request',
    'pull_request_target',
    'push',
    'workflow_dispatch',
    'schedule',
    'workflow_run',
  ],
  'github.event.workflow_run.conclusion': [
    '',
    'failure',
    'startup_failure',
    'success',
    'cancelled',
    'timed_out',
    'neutral',
    'skipped',
    'action_required',
    'stale',
  ],
  'github.event.pull_request.head.repo.fork': [false, true],
  'inputs.runner': ['', 'hosted', 'self-hosted'],
  'inputs.limit': ['', '100', 'bootstrap-1a'],
  'inputs.role': ['', 'none', 'victim', 'successor'],
  'needs.detect-paths.result': ['', 'success', 'failure', 'cancelled', 'skipped'],
  'needs.runner-canary-preflight.result': ['', 'success', 'failure', 'cancelled', 'skipped'],
  'needs.detect-paths.outputs.agent-bridge': ['', 'false', 'true'],
  'needs.runner-canary-preflight.outputs.eligible': ['', 'false', 'true'],
}

// This representative cannot occur as an accepted comparison literal: validateJob
// rejects literals outside domains. All remaining nonempty strings therefore have
// identical == / != / truthiness behavior in the supported expression language.
const OTHER = '__JCV_OTHER_NONEMPTY__'
const openDomains = new Set([
  'inputs.source_run',
  'github.event.action',
  'github.event.label.name',
  'vars.CI_HOSTED_AVAILABLE',
  'github.event_name',
  'github.event.workflow_run.event',
  'github.event.workflow_run.conclusion',
  'inputs.runner',
  'inputs.limit',
  'inputs.role',
])
const samples = (name) => [...domains[name], ...(openDomains.has(name) ? [OTHER] : [])]

function validateJob(doc, id) {
  const job = doc.jobs[id]
  const dependencies = [job.needs ?? []].flat()
  for (const name of dependencies)
    if (!doc.jobs[name]) throw new Error(`missing declared dependency: ${name}`)
  for (const [key, raw] of [
    ['if', job.if],
    ['runs-on', job['runs-on']],
  ]) {
    if (typeof raw !== 'string' || (key !== 'if' && !raw.includes('${{'))) continue
    const parsed = compile(raw)
    for (const name of parsed.paths) {
      if (name.startsWith('needs.') && !dependencies.includes(name.split('.')[1]))
        throw new Error(`undeclared needs context: ${name}`)
    }
    for (const item of parsed.comparisons) {
      const { left, right, leftPaths, rightPaths } = item
      if (!leftPaths.length && !rightPaths.length) continue
      if (leftPaths.length && rightPaths.length)
        throw new Error('unsupported cross-context comparison')
      const contextPaths = leftPaths.length ? leftPaths : rightPaths
      const value = (leftPaths.length ? right : left)({})
      for (const name of contextPaths) {
        if (
          !domains[name]?.some(
            (candidate) => typeof candidate === typeof value && equal(candidate, value)
          )
        )
          throw new Error(`unsupported comparison branch: ${name} with ${JSON.stringify(value)}`)
      }
    }
  }
}

/** @param {unknown} raw @param {any} ctx @param {boolean} [condition] */
export function evaluate(raw, ctx, condition = false) {
  if (condition && raw === undefined) return ctx.status === 'success'
  if (typeof raw !== 'string') return condition ? truthy(raw) && ctx.status === 'success' : raw
  if (!condition && !raw.includes('${{')) return raw
  const parsed = compile(raw)
  const value = parsed.run(ctx)
  // GitHub applies an implicit success() unless the condition contains a status function.
  return condition ? truthy(value) && (parsed.hasStatusFunction || ctx.status === 'success') : value
}

/** @param {string} root @returns {Map<string, any>} */
export function loadWorkflows(root) {
  return new Map(
    readdirSync(path.join(root, DIRECTORY))
      .filter((file) => /\.ya?ml$/u.test(file))
      .sort()
      .map((file) => [file, YAML.parse(readFileSync(path.join(root, DIRECTORY, file), 'utf8'))])
  )
}

export function loadBaseline() {
  const files = execFileSync('git', ['ls-tree', '--name-only', `${BASELINE_REF}:${DIRECTORY}`], {
    cwd: REPO,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter((file) => /\.ya?ml$/u.test(file))
  const baseline = new Map(
    files.map((file) => [
      file,
      YAML.parse(
        execFileSync('git', ['show', `${BASELINE_REF}:${DIRECTORY}/${file}`], {
          cwd: REPO,
          encoding: 'utf8',
        })
      ),
    ])
  )
  // PD-TESTSLIM: pin the new workflow's routing contract alongside the historical
  // baseline. Never derive it from the candidate workflow under audit.
  baseline.set('nightly-full.yml', {
    on: { schedule: [{ cron: '0 18 * * *' }] },
    jobs: {
      'verify-full': {
        'runs-on':
          "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON('[\"self-hosted\",\"jcv-code-dev-ci\"]') }}",
        'timeout-minutes': 360,
      },
    },
  })
  baseline.set('vitest-shadow.yml', {
    on: { workflow_run: { workflows: ['CI'], types: ['completed'] } },
    jobs: {
      'vitest-shadow': {
        if: "github.event.workflow_run.event == 'pull_request'",
        'runs-on':
          "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON('[\"self-hosted\",\"jcv-code-dev-ci\"]') }}",
        'timeout-minutes': 15,
      },
    },
  })
  // 2026-11-16 (PD-31): explicit policy overlay on the immutable source, not the
  // working tree. Preserve all self-hosted routing, eligibility, steps and budgets.
  for (const doc of baseline.values())
    for (const job of Object.values(doc.jobs ?? {}))
      if (typeof job['runs-on'] === 'string')
        job['runs-on'] = job['runs-on'].replaceAll('ubuntu-latest', 'ubuntu-24.04')
  // Reviewed PD-23 policy over a pinned source, never expectations copied from the working tree.
  const ready =
    "(github.event_name != 'pull_request' && !inputs.source_run || github.event_name == 'pull_request' && github.event.action == 'labeled' && github.event.label.name == 'ci:merge-ready')"
  const ci = baseline.get('ci.yml')
  ci.on.pull_request.types = ['opened', 'synchronize', 'reopened', 'labeled']
  ci.jobs['detect-paths'].if = '${{ !inputs.source_run }}'
  ci.jobs['verify-local'].if = '${{ !cancelled() && ' + ready + ' }}'
  ci.jobs['verify-agent-bridge'].if =
    '${{ ' + ready + " && needs.detect-paths.outputs.agent-bridge == 'true' }}"
  const visual = baseline.get('visual-canonical-gate.yml')
  const paths = visual.on.pull_request.paths
  visual.on.pull_request = { types: ['opened', 'synchronize', 'reopened', 'labeled'] }
  visual.jobs['detect-paths'] = {
    if: "github.event.action == 'labeled' && github.event.label.name == 'ci:merge-ready'",
    'runs-on':
      "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON('[\"self-hosted\",\"jcv-dev\"]') }}",
    'timeout-minutes': 5,
    permissions: { contents: 'read', 'pull-requests': 'read' },
    outputs: { visual: '${{ steps.filter.outputs.visual }}' },
    steps: [
      {
        uses: 'dorny/paths-filter@v3',
        id: 'filter',
        with: {
          filters: 'visual:\n' + paths.map((path) => "  - '" + path + "'").join('\n') + '\n',
        },
      },
    ],
  }
  visual.jobs['canonical-visual'].needs = 'detect-paths'
  visual.jobs['canonical-visual'].if =
    "${{ !cancelled() && needs.detect-paths.result != 'skipped' && (needs.detect-paths.result != 'success' || needs.detect-paths.outputs.visual == 'true') }}"
  // 2026-11-17 (PD-35): explicit label overlay on historical source. Bootstrap
  // keeps its dedicated staging label; eligibility, budgets and all other steps stay pinned.
  const developmentRoute = (label) =>
    label.replaceAll('jcv-dev', 'jcv-code-dev-ci').replaceAll('jcv-ci-1', 'jcv-code-dev-ci')
  for (const doc of baseline.values())
    for (const job of Object.values(doc.jobs ?? {})) {
      if (typeof job['runs-on'] === 'string') job['runs-on'] = developmentRoute(job['runs-on'])
      else if (Array.isArray(job['runs-on'])) job['runs-on'] = job['runs-on'].map(developmentRoute)
    }
  const poolStep = ci.jobs['detect-paths'].steps.find((step) => step.id === 'pool')
  poolStep.run = developmentRoute(poolStep.run)
  // CISLIM4: spectrum-spec-only PRs must run the existing browser build chain.
  const filterStep = ci.jobs['detect-paths'].steps.find((step) => step.id === 'filter')
  const filters = YAML.parse(filterStep.with.filters)
  filters['a11y-e2e'].push('tests/e2e/holdingsSpectrumTapTargets.spec.mjs')
  filterStep.with.filters = YAML.stringify(filters)
  // PD-35 round 2: only verify-local's default budget branch changes. The
  // reviewed values are explicit; never learn this oracle from the working tree.
  const developmentBudgets = {
    CHECKOUT: 4,
    SETUP_NODE: 4,
    NPM_CI: 10,
    STATIC: 96,
    LAUNCHER_SMOKE: 26,
    TESTS: 90,
    PLAYWRIGHT_INSTALL: 10,
    A11Y_E2E: 4,
    HPI_E2E: 4,
    CHIPS_VERDICT_E2E: 12,
    EVIDENCE_WITNESS: 9,
    BUILD: 66,
  }
  const heavy = ci.jobs['verify-local']
  heavy['timeout-minutes'] = heavy['timeout-minutes'].replace('|| 154', '|| 360')
  for (const [name, minutes] of Object.entries(developmentBudgets)) {
    const key = `BUDGET_${name}_MIN`
    heavy.env[key] = heavy.env[key].replace(/\|\| '[1-9][0-9]*'/u, `|| '${minutes}'`)
  }
  // PD-72: explicit 3-segment parallel split + verify-local gate overlay.
  const pickEnv = (keys) =>
    Object.fromEntries(keys.map((name) => [`BUDGET_${name}_MIN`, heavy.env[`BUDGET_${name}_MIN`]]))
  const segmentBudgets = {
    'verify-static': {
      cap: 135,
      keys: [
        'DETECT_GUARD',
        'CHECKOUT',
        'SETUP_NODE',
        'RUNNER_PROFILE',
        'NO_GITLINK',
        'SKILL_ADAPTERS',
        'CONTENT_BOUNDARY',
        'PRE_DELETE',
        'NPM_CI',
        'TSCHECK_NEW',
        'STATIC',
        'BACKLOG_TRACKER',
        'FINAL_GUARD',
      ],
    },
    'verify-tests': {
      cap: 129,
      keys: [
        'DETECT_GUARD',
        'CHECKOUT',
        'SETUP_NODE',
        'RUNNER_PROFILE',
        'NPM_CI',
        'TSCHECK_NEW',
        'PLAYWRIGHT_INSTALL',
        'TESTS',
        'FINAL_GUARD',
      ],
    },
    'verify-browser': {
      cap: 164,
      keys: [
        'DETECT_GUARD',
        'CHECKOUT',
        'SETUP_NODE',
        'RUNNER_PROFILE',
        'NPM_CI',
        'TSCHECK_NEW',
        'LAUNCHER_SMOKE',
        'PLAYWRIGHT_INSTALL',
        'DEV_SERVER_START',
        'A11Y_E2E',
        'HPI_E2E',
        'CHIPS_VERDICT_E2E',
        'EVIDENCE_WITNESS',
        'BUILD',
        'DEV_SERVER_STOP',
        'FINAL_GUARD',
      ],
    },
  }
  for (const [seg, spec] of Object.entries(segmentBudgets)) {
    ci.jobs[seg] = {
      needs: 'detect-paths',
      if: heavy.if,
      'runs-on': heavy['runs-on'],
      'timeout-minutes': `\${{ vars.CI_HOSTED_AVAILABLE == 'true' && ${spec.cap} || ${spec.cap} }}`,
      env: pickEnv(spec.keys),
    }
  }
  ci.jobs['verify-local'] = {
    needs: ['detect-paths', 'verify-static', 'verify-tests', 'verify-browser'],
    name: heavy.name,
    if: heavy.if,
    'runs-on': heavy['runs-on'],
    'timeout-minutes': 5,
    env: {},
  }
  return baseline
}

const canonical = (value) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort())
      : item
  )
const events = (doc) =>
  typeof doc.on === 'string'
    ? { [doc.on]: null }
    : Array.isArray(doc.on)
      ? Object.fromEntries(doc.on.map((event) => [event, null]))
      : (doc.on ?? {})
// Input help text is not a trigger predicate; defaults, required, types and options are.
const triggerConfig = (doc) =>
  JSON.parse(
    JSON.stringify(events(doc), (key, value) => (key === 'description' ? undefined : value))
  )

// Enumerate every value used by current job predicates, including failed/missing producers.
// New context names or matrices require an explicit extension rather than a guessed green.
function* scenarios(doc, job, original) {
  const used = new Set()
  for (const candidate of [job, original]) {
    for (const [key, raw] of [
      ['if', candidate?.if],
      ['route', candidate?.['runs-on']],
      ...Object.values(candidate?.with ?? {}).map((raw) => ['with', raw]),
    ]) {
      if (typeof raw !== 'string' || (key !== 'if' && !raw.includes('${{'))) continue
      for (const name of compile(raw).paths) used.add(name)
    }
  }
  const relevant = (name) => (used.has(name) ? samples(name) : [''])
  for (const trigger of Object.keys(events(doc))) {
    const inherited = trigger === 'workflow_call' ? samples('github.event_name') : [trigger]
    for (const event of inherited)
      for (const sourceRun of event === 'workflow_dispatch' ? relevant('inputs.source_run') : [''])
        for (const action of event === 'pull_request' ? relevant('github.event.action') : [''])
          for (const labelName of event === 'pull_request'
            ? relevant('github.event.label.name')
            : [''])
            for (const source of event === 'workflow_run'
              ? samples('github.event.workflow_run.event')
              : [''])
              for (const ref of event === 'pull_request'
                ? ['refs/pull/1/merge', 'refs/pull/1/head']
                : ['refs/heads/main', 'refs/heads/topic'])
                for (const fork of [false, true])
                  for (const conclusion of event === 'workflow_run'
                    ? relevant('github.event.workflow_run.conclusion')
                    : [''])
                    for (const runner of event === 'workflow_dispatch'
                      ? relevant('inputs.runner')
                      : [''])
                      for (const limit of event === 'workflow_dispatch'
                        ? relevant('inputs.limit')
                        : [''])
                        for (const role of event === 'workflow_dispatch'
                          ? relevant('inputs.role')
                          : [''])
                          for (const status of domains['needs.detect-paths.result'])
                            for (const output of ['true', 'false', ''])
                              yield {
                                event:
                                  trigger === 'workflow_call'
                                    ? `workflow_call←${event}${source ? `←${source}` : ''}`
                                    : `${event}${source ? `←${source}` : ''}`,
                                ctx: {
                                  status,
                                  github: {
                                    event_name: event,
                                    ref,
                                    event: {
                                      action,
                                      label: { name: labelName },
                                      workflow_run: { event: source, conclusion },
                                      pull_request: { head: { repo: { fork } } },
                                    },
                                  },
                                  inputs: { runner, limit, role, source_run: sourceRun },
                                  needs: {
                                    'detect-paths': {
                                      result: status,
                                      outputs: { pool: '', 'agent-bridge': output, visual: output },
                                    },
                                    'verify-static': { result: status, outputs: {} },
                                    'verify-tests': { result: status, outputs: {} },
                                    'verify-browser': { result: status, outputs: {} },
                                    'runner-canary-preflight': {
                                      result: status,
                                      outputs: { eligible: output },
                                    },
                                  },
                                },
                              }
  }
}

/** Resolve the existing constant producer, never execute workflow shell code. */
function pool(doc, ctx) {
  const producer = doc.jobs?.['detect-paths']
  if (!producer?.outputs?.pool || ctx.status !== 'success') return ''
  if (producer.outputs.pool !== '${{ steps.pool.outputs.pool }}')
    throw new Error('unsupported pool output producer')
  const run = producer.steps?.find((step) => step.id === 'pool')?.run
  const match = /^printf 'pool=(.+)\\n' >> "\$GITHUB_OUTPUT"\n$/u.exec(run ?? '')
  if (!match) throw new Error('unsupported pool shell producer')
  JSON.parse(match[1])
  return match[1]
}

function runnerName(raw) {
  if (typeof raw === 'string' && raw && !raw.includes('${{')) return raw
  if (
    Array.isArray(raw) &&
    raw.length &&
    raw.every((label) => typeof label === 'string' && label && !label.includes('${{'))
  )
    return JSON.stringify(raw)
  throw new Error(`unsupported/empty runs-on: ${JSON.stringify(raw)}`)
}
const hosted = (name) => name === 'ubuntu-24.04' || name === '["ubuntu-24.04"]'

function route(workflows, file, id, context, seen = []) {
  const key = `${file}:${id}`
  if (seen.includes(key)) throw new Error(`recursive reusable workflow: ${key}`)
  const doc = workflows.get(file),
    job = doc?.jobs?.[id]
  if (!job) throw new Error(`missing reusable job: ${key}`)
  if (job.strategy?.matrix) throw new Error(`${key}: matrix routing needs explicit coverage`)
  const ctx = structuredClone(context)
  // needs contains only direct dependencies of this job, never the caller's graph.
  ctx.needs = Object.fromEntries(
    [job.needs ?? []].flat().map((name) => {
      if (!context.needs[name]) throw new Error(`unsupported dependency model: ${name}`)
      return [name, structuredClone(context.needs[name])]
    })
  )
  if (ctx.needs['detect-paths']) ctx.needs['detect-paths'].outputs.pool = pool(doc, ctx)
  if (!evaluate(job.if, ctx, true)) return ['SKIP']
  if (job.uses) {
    const match = /^\.\/\.github\/workflows\/([^/]+\.ya?ml)$/u.exec(job.uses)
    if (!match || !workflows.has(match[1]) || !('workflow_call' in events(workflows.get(match[1]))))
      throw new Error(`${key}: unresolvable reusable workflow`)
    // Inputs belong to the called workflow, not the caller's dispatch inputs.
    const inputs = Object.fromEntries(
      Object.entries(job.with ?? {}).map(([name, value]) => [name, evaluate(value, ctx)])
    )
    return Object.keys(workflows.get(match[1]).jobs).flatMap((child) =>
      route(workflows, match[1], child, { ...ctx, inputs }, [...seen, key])
    )
  }
  return [runnerName(evaluate(job['runs-on'], ctx))]
}

/** @param {any} step */
function normalizeFilter(step) {
  if (step.uses !== 'dorny/paths-filter@v3') return step
  return { ...step, with: { ...step.with, filters: YAML.parse(step.with.filters) } }
}

/** @param {Map<string, any>} workflows @param {Map<string, any>} baseline */
export function auditRouting(workflows, baseline) {
  const errors = new Set(),
    rows = new Map()
  for (const file of new Set([...workflows.keys(), ...baseline.keys()])) {
    const doc = workflows.get(file),
      before = baseline.get(file)
    if (!doc || !before) errors.add(`${file}: workflow inventory changed from baseline`)
    if (!doc) continue
    let defaultJobs
    try {
      defaultJobs = resolveBudgetLane(doc, false).jobs
    } catch (error) {
      errors.add(`${file}: ${error.message}`)
      continue
    }
    if (!Object.keys(doc.jobs ?? {}).length) errors.add(`${file}: no jobs`)
    if (before && canonical(triggerConfig(doc)) !== canonical(triggerConfig(before)))
      errors.add(`${file}: BASELINE trigger changed`)
    if (
      before &&
      canonical(Object.keys(doc.jobs ?? {}).sort()) !==
        canonical(Object.keys(before.jobs ?? {}).sort())
    )
      errors.add(`${file}: BASELINE job inventory changed`)
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      const original = before?.jobs?.[id]
      const budgetValues = (source) =>
        Object.fromEntries(
          Object.entries(source?.env ?? {}).filter(([key]) => key.startsWith('BUDGET_'))
        )
      if (
        original &&
        (canonical(defaultJobs[id]?.['timeout-minutes']) !==
          canonical(resolveBudgetLane(before, false).jobs[id]['timeout-minutes']) ||
          canonical(budgetValues(defaultJobs[id])) !==
            canonical(budgetValues(resolveBudgetLane(before, false).jobs[id])))
      )
        errors.add(`${file}:${id}: BASELINE unset/false budget changed`)
      if (
        original &&
        (canonical(job.outputs) !== canonical(original.outputs) ||
          (job.outputs &&
            canonical(job.steps?.map(normalizeFilter)) !==
              canonical(original.steps?.map(normalizeFilter))))
      )
        errors.add(`${file}:${id}: BASELINE output producer changed`)
      if (before && canonical(job.needs) !== canonical(before.jobs?.[id]?.needs))
        errors.add(`${file}:${id}: BASELINE dependency changed`)
      try {
        validateJob(doc, id)
      } catch (error) {
        errors.add(`${file}:${id}: ${error.message}`)
        continue
      }
      for (const scenario of scenarios(doc, job, original)) {
        const key = `${file}:${id}:${scenario.event}`
        if (!rows.has(key))
          rows.set(key, { file, id, event: scenario.event, unset: new Set(), true: new Set() })
        const row = rows.get(key)
        for (const availability of samples('vars.CI_HOSTED_AVAILABLE')) {
          const ctx = { ...scenario.ctx, vars: { CI_HOSTED_AVAILABLE: availability } }
          try {
            const actual = route(workflows, file, id, ctx)
            for (const name of actual) row[availability === 'true' ? 'true' : 'unset'].add(name)
            if (
              availability === 'true' &&
              (/pull_request/u.test(scenario.event) ||
                scenario.event.includes(OTHER) ||
                scenario.event.endsWith('workflow_run')) &&
              actual.some((name) => name !== 'SKIP' && !hosted(name))
            )
              errors.add(
                `${file}:${id}: PR_HOSTED invariant violated (${scenario.event}): ${actual.join(', ')}`
              )
            if (
              availability === 'true' &&
              !NATIVE_JOBS.has(`${file}:${id}`) &&
              actual.some((name) => name !== 'SKIP' && !hosted(name))
            )
              errors.add(`${file}:${id}: MOVABLE_HOSTED invariant violated: ${actual.join(', ')}`)
            if (availability !== 'true' && before?.jobs?.[id]) {
              const expected = route(baseline, file, id, ctx)
              if (canonical(actual) !== canonical(expected))
                errors.add(
                  `${file}:${id}: BASELINE unset/false route or eligibility changed: ${expected} -> ${actual}`
                )
            }
          } catch (error) {
            errors.add(`${file}:${id}: ${error.message}`)
          }
        }
      }
    }
  }
  return { errors: [...errors], rows: [...rows.values()] }
}

export function formatTable(rows) {
  return [
    'workflow | job | event | unset / false | true',
    '--- | --- | --- | --- | ---',
    ...rows.map((row) =>
      [
        row.file,
        row.id,
        row.event,
        [...row.unset].sort().join(' / '),
        [...row.true].sort().join(' / '),
      ].join(' | ')
    ),
  ].join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 2 || args[0] !== '--root'))
      throw new Error('usage: check-workflow-runner-routing.mjs [--root DIR]')
    const result = auditRouting(loadWorkflows(path.resolve(args[1] ?? REPO)), loadBaseline())
    console.log(`Baseline origin/main: ${BASELINE_REF}\n${formatTable(result.rows)}`)
    if (result.errors.length) throw new Error(result.errors.join('\n'))
    console.log(
      '[workflow-runner-routing] PASS: PR hosted invariant; unset/false baseline preserved'
    )
  } catch (error) {
    console.error(`[workflow-runner-routing] FAIL: ${error.message}`)
    process.exitCode = 1
  }
}
