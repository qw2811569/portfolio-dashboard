// @ts-check
// Bootstrap activation stays gated. PD-22 permits hosted preparation only behind CI_HOSTED_AVAILABLE.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import YAML from 'yaml'

const root = process.argv[2] || process.cwd()
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, 'config/ci-runner-migration.json'), 'utf8')
)
/** @type {string[]} */
const errors = []
if (manifest.phase !== 'bootstrap-only' || manifest.status !== 'bootstrap-candidate-not-activated')
  errors.push(
    'migration requires separately accepted activation evidence; bootstrap gate rejects it'
  )
for (const [name, expected] of Object.entries(manifest.baselineWorkflowDigests || {})) {
  const actual = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(root, '.github/workflows', name)))
    .digest('hex')
  if (actual !== expected)
    errors.push(`${name}: standard workflow changed before migration acceptance`)
}
const baselineFiles = [
  'backlog-sentinel.yml',
  'ci.yml',
  'pr-scope.yml',
  'ci-hosted-fallback.yml',
  'nightly-health.yml',
  'runner-cancel-canary.yml',
  'visual-canonical-gate.yml',
  'weekly-health.yml',
]
if (
  // Hosted lane candidate is rebased to this immutable main; staging bootstrap
  // activation is still separately gated. Only the reviewed P1 routes change.
  manifest.baseSha !== 'fda6ceb78c66b898b8c0e4001c02c596b2bc4547' ||
  JSON.stringify(Object.keys(manifest.baselineWorkflowDigests || {}).sort()) !==
    JSON.stringify(baselineFiles.sort())
)
  errors.push('standard workflow baseline is incomplete')
// Legacy registration retention does not select the current P1 pool (PD-35).
// Staging bootstrap activation still requires its separate acceptance evidence.
if (typeof manifest.runner21Retained !== 'boolean')
  errors.push('runner21 retention must be explicitly boolean')
const runnerLabel = 'jcv-code-dev-ci'
const requestedLabels = ['self-hosted', runnerLabel]
const lane = manifest.hostedLane
if (
  !lane ||
  lane.status !== 'candidate-canary-pending' ||
  'activationVariable' in lane ||
  'fallbackRunnerId' in lane ||
  JSON.stringify(lane.requestedLabels) !== JSON.stringify(requestedLabels) ||
  'budgetPolicy' in lane ||
  lane.heavyAdmission !== 'disabled' ||
  lane.controller !== 'ci-hosted-fallback.yml' ||
  lane.canaryRequired !== true
)
  errors.push('hosted light lane requires P1 development routes and separately reviewed admission')
const ci = YAML.parse(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'))
const heavyRoute = `\${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON(needs.detect-paths.outputs.pool || '["self-hosted","${runnerLabel}"]') }}`
for (const key of [
  'verify-static',
  'verify-tests',
  'verify-browser',
  'verify-local',
  'verify-agent-bridge',
])
  if (ci.jobs?.[key]?.['runs-on'] !== heavyRoute)
    errors.push(`${key}: P1 self-hosted heavy/fallback route drift`)
const detector = ci.jobs?.['detect-paths']
const poolStep = detector?.steps?.find((step) => step.id === 'pool')
const detectRoute = `\${{ (vars.CI_HOSTED_AVAILABLE == 'true' || github.event_name == 'workflow_dispatch' && inputs.runner == 'hosted') && 'ubuntu-24.04' || fromJSON('["self-hosted","${runnerLabel}"]') }}`
if (
  detector?.['runs-on'] !== detectRoute ||
  detector?.outputs?.pool !== '${{ steps.pool.outputs.pool }}' ||
  JSON.stringify(detector?.permissions) !==
    JSON.stringify({ contents: 'read', 'pull-requests': 'read' }) ||
  JSON.stringify(detector?.steps?.map((step) => step.id)) !== JSON.stringify(['pool', 'filter']) ||
  JSON.stringify(Object.keys(poolStep || {}).sort()) !== JSON.stringify(['id', 'name', 'run']) ||
  poolStep?.run !== `printf 'pool=["self-hosted","${runnerLabel}"]\\n' >> "$GITHUB_OUTPUT"\n` ||
  detector?.steps?.[1]?.uses !== 'dorny/paths-filter@v3' ||
  detector?.steps?.[1]?.if !== "github.event_name == 'pull_request'"
)
  errors.push('P1 self-hosted selection must not execute hosted admission or inventory')
const scope = YAML.parse(fs.readFileSync(path.join(root, '.github/workflows/pr-scope.yml'), 'utf8'))
const scopeRoute = `\${{ vars.CI_HOSTED_AVAILABLE == 'true' && 'ubuntu-24.04' || fromJSON('["self-hosted","${runnerLabel}"]') }}`
if (scope.jobs?.['pr-scope']?.['runs-on'] !== scopeRoute)
  errors.push('pr-scope requires the hosted availability switch with a self-hosted default')
const fallback = YAML.parse(
  fs.readFileSync(path.join(root, '.github/workflows/ci-hosted-fallback.yml'), 'utf8')
)
if (
  JSON.stringify(fallback.on?.workflow_run) !==
    JSON.stringify({ workflows: ['CI'], types: ['completed'] }) ||
  fallback.on?.schedule !== undefined ||
  Object.keys(fallback.on || {}).length !== 1 ||
  fallback.jobs?.recover?.if !==
    "vars.CI_HOSTED_AVAILABLE != 'true' && (github.event.workflow_run.event == 'pull_request' && (github.event.workflow_run.conclusion == 'failure' || github.event.workflow_run.conclusion == 'startup_failure'))" ||
  fallback.jobs?.recover?.['runs-on'] !== scopeRoute ||
  fallback.concurrency?.group !==
    'ci-hosted-fallback-${{ github.event.workflow_run.id }}-${{ github.event.workflow_run.run_attempt }}' ||
  fallback.concurrency?.['cancel-in-progress'] !== false ||
  fallback.jobs?.recover?.steps?.[0]?.with?.ref !== '${{ github.sha }}' ||
  fallback.jobs?.recover?.steps?.[0]?.with?.['persist-credentials'] !== false ||
  fallback.jobs?.recover?.steps?.at(-1)?.run !== 'node scripts/ci-hosted-fallback.mjs watch' ||
  JSON.stringify(fallback.jobs?.recover?.permissions) !==
    JSON.stringify({ contents: 'read', 'pull-requests': 'read', actions: 'write', checks: 'read' })
)
  errors.push('fallback controller trigger/trusted checkout/permission drift')
const workflow = YAML.parse(
  fs.readFileSync(path.join(root, '.github/workflows/ci-queue-slo.yml'), 'utf8')
)
const limit = workflow.on?.workflow_dispatch?.inputs?.limit
if (
  !limit ||
  ![undefined, 'string'].includes(limit.type) ||
  limit.options ||
  limit.required !== false ||
  limit.default !== '100'
)
  errors.push('bootstrap dispatch input schema drift')
const bootstrap = workflow.jobs?.['runner-bootstrap']
if (
  !bootstrap ||
  bootstrap.uses !== './.github/workflows/ci-runner-bootstrap.yml' ||
  JSON.stringify(Object.keys(bootstrap).sort()) !== JSON.stringify(['if', 'permissions', 'uses'])
)
  errors.push('bootstrap must call only the same-commit approved workflow')
if (
  bootstrap?.if !==
  "${{ github.event_name == 'workflow_dispatch' && inputs.limit == 'bootstrap-1a' }}"
)
  errors.push('bootstrap dispatch predicate drift')
if (JSON.stringify(bootstrap?.permissions) !== JSON.stringify({ contents: 'read' }))
  errors.push('bootstrap permission scope drift')
const callee = YAML.parse(
  fs.readFileSync(path.join(root, '.github/workflows/ci-runner-bootstrap.yml'), 'utf8')
)
const runner = callee.jobs?.['runner-bootstrap']
if (
  JSON.stringify(Object.keys(callee.on || {})) !== JSON.stringify(['workflow_call']) ||
  callee.on.workflow_call != null ||
  JSON.stringify(Object.keys(callee.jobs || {})) !== JSON.stringify(['runner-bootstrap']) ||
  JSON.stringify(callee.permissions) !== JSON.stringify({ contents: 'read' }) ||
  JSON.stringify(runner?.permissions) !== JSON.stringify({ contents: 'read' }) ||
  JSON.stringify(Object.keys(runner || {}).sort()) !==
    JSON.stringify(['if', 'permissions', 'runs-on', 'steps', 'timeout-minutes']) ||
  runner?.['timeout-minutes'] !== 45 ||
  runner?.if !==
    "${{ vars.CI_HOSTED_AVAILABLE != 'true' || github.event_name == 'workflow_dispatch' }}"
)
  errors.push('bootstrap callee trigger, topology or permission scope drift')
if (
  JSON.stringify(runner?.['runs-on']) !==
  JSON.stringify(['self-hosted', 'jcv-staging-ci-1307-20261009'])
)
  errors.push('bootstrap callee must use its dedicated label')
if (
  workflow.jobs?.['queue-slo']?.if !==
    "${{ github.event_name != 'workflow_dispatch' || inputs.limit != 'bootstrap-1a' }}" ||
  workflow.jobs?.['queue-slo']?.['runs-on'] !== scopeRoute
)
  errors.push('existing queue route or dispatch split drift')
if (
  runner?.steps?.some(
    (/** @type {{ uses?: string }} */ step) =>
      step.uses && !/@[0-9a-f]{40}(?:$|\s)/u.test(step.uses)
  )
)
  errors.push('bootstrap action is not pinned to a full commit')
const developmentJobs = new Set([
  'ci.yml:detect-paths',
  'ci.yml:verify-static',
  'ci.yml:verify-tests',
  'ci.yml:verify-browser',
  'ci.yml:verify-local',
  'ci.yml:verify-agent-bridge',
  'pr-scope.yml:pr-scope',
  'backlog-sentinel.yml:backlog-tracker',
  'ci-hosted-fallback.yml:recover',
  'ci-queue-slo.yml:queue-slo',
  'nightly-health.yml:health',
  'weekly-health.yml:health',
  'visual-canonical-gate.yml:detect-paths',
  'visual-canonical-gate.yml:canonical-visual',
  'runner-cancel-canary.yml:runner-cancel-victim',
  'runner-cancel-canary.yml:runner-cancel-successor',
  'nightly-full.yml:verify-full',
  'vitest-shadow.yml:vitest-shadow',
])
// Add only the two reviewed jobs. The existing digest and route baselines stay intact.
const additionalRoutes = {
  'nightly-full.yml:verify-full': scopeRoute,
  'vitest-shadow.yml:vitest-shadow': scopeRoute,
}
const baselineRoutes = { ...(manifest.baselineRoutes || {}), ...additionalRoutes }
for (const file of fs
  .readdirSync(path.join(root, '.github/workflows'))
  .filter((x) => /\.ya?ml$/u.test(x))) {
  const doc = YAML.parse(fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8'))
  for (const [name, job] of Object.entries(doc.jobs || {})) {
    const key = `${file}:${name}`
    const bootstrapJob =
      key === 'ci-queue-slo.yml:runner-bootstrap' ||
      key === 'ci-runner-bootstrap.yml:runner-bootstrap'
    if (
      !bootstrapJob &&
      (!Object.hasOwn(baselineRoutes, key) ||
        JSON.stringify(job['runs-on']) !== JSON.stringify(baselineRoutes[key]))
    )
      errors.push(`${key}: route differs from immutable baseline inventory`)
    if (
      (JSON.stringify(job['runs-on'] ?? '').includes('jcv-staging-ci') ||
        (JSON.stringify(job['runs-on'] ?? '').includes(runnerLabel) &&
          !developmentJobs.has(key))) &&
      key !== 'ci-runner-bootstrap.yml:runner-bootstrap'
    )
      errors.push(`${file}:${name}: standard development label is not activated`)
  }
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else
  console.log(
    '[ci-development-routing] bootstrap dispatch isolated; eight reviewed workflows match candidate; staging migration pending'
  )
