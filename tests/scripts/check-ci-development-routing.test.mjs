import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import YAML from 'yaml'
import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'
const roots = []
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-routing-'))
  roots.push(dir)
  fs.cpSync('.github', path.join(dir, '.github'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'config'))
  fs.copyFileSync(
    'config/ci-runner-migration.json',
    path.join(dir, 'config/ci-runner-migration.json')
  )
  return dir
}
function run(root) {
  return spawnSync(process.execPath, ['scripts/check-ci-development-routing.mjs', root], {
    encoding: 'utf8',
  })
}
function edit(root, file, from, to) {
  const target = path.join(root, file)
  const source = fs.readFileSync(target, 'utf8')
  // 錨點必須恰好一處：零處＝mutation 沒套上卻照樣跑，多處＝改到哪一處由順序決定。
  expect(source.split(from)).toHaveLength(2)
  fs.writeFileSync(
    target,
    source.replace(from, () => to)
  )
}
function rejects(root, ...messages) {
  const result = run(root)
  expect(result.status).toBe(1)
  for (const message of messages) expect(result.stderr).toContain(message)
}
const CALLEE = '.github/workflows/ci-runner-bootstrap.yml'
const CALLER = '.github/workflows/ci-queue-slo.yml'
const CALLEE_DRIFT = 'bootstrap callee trigger, topology or permission scope drift'
const CALLEE_TOP_PERMISSIONS = 'permissions:\n  contents: read\n\njobs:'
const CALLEE_JOB_PERMISSIONS = '    permissions:\n      contents: read\n'
const CALLEE_TIMEOUT = '    timeout-minutes: 45\n'
const CALLEE_LABEL = 'runs-on: [self-hosted, jcv-staging-ci-1307-20261009]'
const CALLER_JOB_PERMISSIONS = '  runner-bootstrap:\n    permissions:\n      contents: read\n'
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})
describe('bootstrap activation boundary', () => {
  it('permits the preserved baseline and dedicated bootstrap', () => {
    const result = run(fixture())
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('[ci-development-routing] bootstrap dispatch isolated')
  })
  it.each(['always()', 'true', "${{ inputs.limit == 'bootstrap-1a' }}"])(
    'rejects bootstrap predicate %s',
    (predicate) => {
      const dir = fixture()
      edit(
        dir,
        '.github/workflows/ci-queue-slo.yml',
        "${{ github.event_name == 'workflow_dispatch' && inputs.limit == 'bootstrap-1a' }}",
        predicate
      )
      const result = run(dir)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('bootstrap dispatch predicate drift')
    }
  )
  it.each([
    'ci.yml',
    'backlog-sentinel.yml',
    'nightly-health.yml',
    'runner-cancel-canary.yml',
    'visual-canonical-gate.yml',
    'weekly-health.yml',
  ])('rejects standard workflow drift %s', (file) => {
    const dir = fixture()
    fs.appendFileSync(path.join(dir, '.github/workflows', file), '\n# drift\n')
    expect(run(dir).stderr).toContain('standard workflow changed before migration acceptance')
    expect(run(dir).status).toBe(1)
  })
  it('rejects standard development label registration in another workflow', () => {
    const dir = fixture()
    fs.writeFileSync(
      path.join(dir, '.github/workflows/extra.yml'),
      'jobs:\n  unapproved:\n    runs-on: [self-hosted, jcv-code-dev-ci]\n'
    )
    expect(run(dir).stderr).toContain('standard development label is not activated')
  })
  it.each([
    ['nightly-full.yml', 'verify-full'],
    ['vitest-shadow.yml', 'vitest-shadow'],
  ])('rejects route drift in %s:%s', (file, job) => {
    const dir = fixture()
    edit(dir, `.github/workflows/${file}`, 'ubuntu-24.04', 'ubuntu-latest')
    rejects(dir, `${file}:${job}: route differs from immutable baseline inventory`)
  })
  it('rejects reclassification of the candidate as active', () => {
    const dir = fixture()
    edit(dir, 'config/ci-runner-migration.json', 'bootstrap-only', 'migration')
    expect(run(dir).stderr).toContain('separately accepted activation evidence')
  })
  it.each(['other/repo/.github/workflows/bootstrap.yml@main', './.github/workflows/ci.yml'])(
    'rejects a different bootstrap callee %s',
    (uses) => {
      const dir = fixture()
      edit(
        dir,
        '.github/workflows/ci-queue-slo.yml',
        './.github/workflows/ci-runner-bootstrap.yml',
        uses
      )
      expect(run(dir).stderr).toContain('same-commit approved workflow')
      expect(run(dir).status).toBe(1)
    }
  )
  it.each(['secrets: inherit', 'strategy: {matrix: {os: [linux]}}'])(
    'rejects additional caller capabilities %s',
    (extra) => {
      const dir = fixture()
      fs.appendFileSync(path.join(dir, '.github/workflows/ci-queue-slo.yml'), `    ${extra}\n`)
      expect(run(dir).stderr).toContain('same-commit approved workflow')
    }
  )
  it('rejects direct callee dispatch', () => {
    const dir = fixture()
    edit(dir, '.github/workflows/ci-runner-bootstrap.yml', 'workflow_call:', 'workflow_dispatch:')
    expect(run(dir).stderr).toContain('callee trigger, topology or permission scope drift')
  })
  it('rejects callee action tag substitution', () => {
    const dir = fixture()
    edit(
      dir,
      '.github/workflows/ci-runner-bootstrap.yml',
      '11d5960a326750d5838078e36cf38b85af677262',
      'v4'
    )
    expect(run(dir).stderr).toContain('bootstrap action is not pinned')
  })
  it('rejects an unknown reusable job without a runner label', () => {
    const dir = fixture()
    fs.writeFileSync(
      path.join(dir, '.github/workflows/extra.yml'),
      'jobs:\n  unapproved:\n    uses: other/repo/.github/workflows/extra.yml@main\n'
    )
    expect(run(dir).status).toBe(1)
    expect(run(dir).stderr).toContain('route differs from immutable baseline inventory')
  })
})
describe('bootstrap callee capability boundary', () => {
  it.each([
    ['contents write', 'permissions:\n  contents: write\n\njobs:'],
    ['extra id-token', 'permissions:\n  contents: read\n  id-token: write\n\njobs:'],
    ['extra read scope', 'permissions:\n  actions: read\n  contents: read\n\njobs:'],
    ['write-all', 'permissions: write-all\n\njobs:'],
    ['absent', 'jobs:'],
  ])('rejects callee top-level permissions %s', (_name, replacement) => {
    const dir = fixture()
    edit(dir, CALLEE, CALLEE_TOP_PERMISSIONS, replacement)
    rejects(dir, CALLEE_DRIFT)
  })
  it.each([
    ['contents write', '    permissions:\n      contents: write\n'],
    ['extra id-token', '    permissions:\n      contents: read\n      id-token: write\n'],
    ['write-all', '    permissions: write-all\n'],
  ])('rejects callee job permissions %s', (_name, replacement) => {
    const dir = fixture()
    edit(dir, CALLEE, CALLEE_JOB_PERMISSIONS, replacement)
    rejects(dir, CALLEE_DRIFT)
  })
  it.each([
    'strategy: {matrix: {shard: [1]}}',
    "container: {image: 'node:20'}",
    "services: {redis: {image: 'redis:7'}}",
    'secrets: inherit',
    'environment: production',
    'concurrency: {group: ci-CI-refs/heads/main, cancel-in-progress: true}',
    'if: always()',
    'continue-on-error: true',
    "env: {CI_EXTRA: '1'}",
  ])('rejects callee job capability %s', (extra) => {
    const dir = fixture()
    if (extra === 'if: always()')
      edit(
        dir,
        CALLEE,
        "${{ vars.CI_HOSTED_AVAILABLE != 'true' || github.event_name == 'workflow_dispatch' }}",
        'always()'
      )
    else edit(dir, CALLEE, CALLEE_TIMEOUT, `${CALLEE_TIMEOUT}    ${extra}\n`)
    rejects(dir, CALLEE_DRIFT)
  })
  // 44／46／'45'／表達式都保留 job key 集合不變，只有 timeout 等值條件攔得到。
  it.each([
    ['shorter', '    timeout-minutes: 44\n'],
    ['longer', '    timeout-minutes: 46\n'],
    ['runner default', '    timeout-minutes: 360\n'],
    ['string', "    timeout-minutes: '45'\n"],
    ['expression', '    timeout-minutes: ${{ 45 }}\n'],
    ['absent', ''],
  ])('rejects callee timeout %s', (_name, replacement) => {
    const dir = fixture()
    edit(dir, CALLEE, CALLEE_TIMEOUT, replacement)
    rejects(dir, CALLEE_DRIFT)
  })
  it.each([
    '[self-hosted, jcv-code-dev-ci]',
    '[self-hosted, jcv-dev]',
    '[self-hosted]',
    '[self-hosted, jcv-staging-ci-1307-20261009, jcv-code-dev-ci]',
    'jcv-staging-ci-1307-20261009',
    'ubuntu-24.04',
    '{group: jcv-code-dev, labels: [self-hosted, jcv-staging-ci-1307-20261009]}',
  ])('rejects callee runner label %s', (label) => {
    const dir = fixture()
    edit(dir, CALLEE, CALLEE_LABEL, `runs-on: ${label}`)
    rejects(dir, 'bootstrap callee must use its dedicated label')
  })
  it.each([
    ['inputs', 'workflow_call:\n    inputs: {limit: {type: string, required: false}}\n'],
    ['secrets', 'workflow_call:\n    secrets: {token: {required: false}}\n'],
    ['second trigger', 'workflow_call:\n  workflow_dispatch:\n'],
  ])('rejects callee trigger schema %s', (_name, replacement) => {
    const dir = fixture()
    edit(dir, CALLEE, 'workflow_call:\n', replacement)
    rejects(dir, CALLEE_DRIFT)
  })
  it('rejects an additional callee job even on the dedicated label', () => {
    const dir = fixture()
    edit(
      dir,
      CALLEE,
      '        run: npm run build\n',
      "        run: npm run build\n  second-job:\n    runs-on: [self-hosted, jcv-staging-ci-1307-20261009]\n    timeout-minutes: 45\n    steps:\n      - run: 'true'\n"
    )
    rejects(
      dir,
      CALLEE_DRIFT,
      'ci-runner-bootstrap.yml:second-job: route differs from immutable baseline inventory'
    )
  })
})
describe('bootstrap caller capability boundary', () => {
  it.each([
    ['contents write', '  runner-bootstrap:\n    permissions:\n      contents: write\n'],
    [
      'extra read scope',
      '  runner-bootstrap:\n    permissions:\n      actions: read\n      contents: read\n',
    ],
    ['write-all', '  runner-bootstrap:\n    permissions: write-all\n'],
  ])('rejects caller job permissions %s', (_name, replacement) => {
    const dir = fixture()
    edit(dir, CALLER, CALLER_JOB_PERMISSIONS, replacement)
    rejects(dir, 'bootstrap permission scope drift')
  })
  it('rejects a second caller job of the bootstrap callee', () => {
    const dir = fixture()
    edit(
      dir,
      CALLER,
      '    uses: ./.github/workflows/ci-runner-bootstrap.yml\n',
      "    uses: ./.github/workflows/ci-runner-bootstrap.yml\n  runner-bootstrap-again:\n    permissions:\n      contents: read\n    if: ${{ github.event_name == 'workflow_dispatch' }}\n    uses: ./.github/workflows/ci-runner-bootstrap.yml\n"
    )
    rejects(
      dir,
      'ci-queue-slo.yml:runner-bootstrap-again: route differs from immutable baseline inventory'
    )
  })
})

// Re-pin intentionally: these must fail semantic gates even if someone updates the digest.
function repin(root, file) {
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.baselineWorkflowDigests[file] = createHash('sha256')
    .update(fs.readFileSync(path.join(root, '.github/workflows', file)))
    .digest('hex')
  fs.writeFileSync(target, JSON.stringify(manifest))
}
it('P1 periodic controller cannot be restored by re-pinning its digest', () => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci-hosted-fallback.yml',
    'on:\n',
    "on:\n  schedule:\n    - cron: '7,22,37,52 * * * *'\n"
  )
  repin(root, 'ci-hosted-fallback.yml')
  rejects(root, 'fallback controller trigger/trusted checkout/permission drift')
})
it('controller rejects the obsolete CI pool even with a matching route inventory and digest', () => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci-hosted-fallback.yml',
    `fromJSON('["self-hosted","jcv-code-dev-ci"]')`,
    `fromJSON('["self-hosted","jcv-ci-1"]')`
  )
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.baselineRoutes['ci-hosted-fallback.yml:recover'] = ['self-hosted', 'jcv-ci-1']
  fs.writeFileSync(target, JSON.stringify(manifest))
  repin(root, 'ci-hosted-fallback.yml')
  rejects(root, 'fallback controller trigger/trusted checkout/permission drift')
})
it('hosted admission cannot be restored by re-pinning the workflow', () => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci.yml',
    `printf 'pool=["self-hosted","jcv-code-dev-ci"]\\n' >> "$GITHUB_OUTPUT"`,
    `printf 'pool="ubuntu-24.04"\\n' >> "$GITHUB_OUTPUT"`
  )
  repin(root, 'ci.yml')
  rejects(root, 'P1 self-hosted selection must not execute hosted admission or inventory')
})
it('dispatch detection rejects the obsolete CI pool even with a re-pinned workflow and inventory', () => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci.yml',
    `fromJSON('["self-hosted","jcv-code-dev-ci"]')`,
    `fromJSON('["self-hosted","jcv-ci-1"]')`
  )
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.baselineRoutes['ci.yml:detect-paths'] = manifest.baselineRoutes[
    'ci.yml:detect-paths'
  ].replace('jcv-code-dev-ci', 'jcv-ci-1')
  fs.writeFileSync(target, JSON.stringify(manifest))
  repin(root, 'ci.yml')
  rejects(root, 'P1 self-hosted selection must not execute hosted admission or inventory')
})

// Match the inventory/digests too: availability must not depend on stale pins.
function routePolicy(root, retained, label) {
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.runner21Retained = retained
  manifest.hostedLane.requestedLabels = ['self-hosted', label]
  for (const file of ['ci.yml', 'ci-hosted-fallback.yml']) {
    const workflowPath = path.join(root, '.github/workflows', file)
    fs.writeFileSync(
      workflowPath,
      fs.readFileSync(workflowPath, 'utf8').replaceAll('jcv-code-dev-ci', label)
    )
    const doc = YAML.parse(fs.readFileSync(workflowPath, 'utf8'))
    for (const [key, job] of Object.entries(doc.jobs))
      manifest.baselineRoutes[`${file}:${key}`] = job['runs-on']
    manifest.baselineWorkflowDigests[file] = createHash('sha256')
      .update(fs.readFileSync(workflowPath))
      .digest('hex')
  }
  fs.writeFileSync(target, JSON.stringify(manifest))
}
it.each([true, false])(
  'legacy registration retained=%s does not change the P1 development pool',
  (retained) => {
    const root = fixture()
    routePolicy(root, retained, 'jcv-code-dev-ci')
    expect(run(root).status).toBe(0)
  }
)
it.each([
  [true, 'jcv-dev'],
  [false, 'jcv-dev'],
  [true, 'jcv-ci-1'],
  [false, 'jcv-ci-1'],
])(
  'registration retained=%s cannot restore obsolete pool %s even after re-pinning',
  (retained, label) => {
    const root = fixture()
    routePolicy(root, retained, label)
    rejects(root, 'P1 self-hosted heavy/fallback route drift')
  }
)
it.each([undefined, 'true', 'false', null, 1])(
  'retention policy must be explicit boolean: %s',
  (value) => {
    const root = fixture()
    const target = path.join(root, 'config/ci-runner-migration.json')
    const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
    manifest.runner21Retained = value
    fs.writeFileSync(target, JSON.stringify(manifest))
    rejects(root, 'runner21 retention must be explicitly boolean')
  }
)
it.each([
  'ci-hosted-fallback-controller',
  'ci-hosted-fallback-${{ github.event.workflow_run.id }}',
])('waiting sources cannot share concurrency group %s even after re-pinning', (group) => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci-hosted-fallback.yml',
    'group: ci-hosted-fallback-${{ github.event.workflow_run.id }}-${{ github.event.workflow_run.run_attempt }}',
    `group: ${group}`
  )
  repin(root, 'ci-hosted-fallback.yml')
  rejects(root, 'fallback controller trigger/trusted checkout/permission drift')
})
it('controller may not cancel an active recovery for the same source attempt', () => {
  const root = fixture()
  edit(
    root,
    '.github/workflows/ci-hosted-fallback.yml',
    'cancel-in-progress: false',
    'cancel-in-progress: true'
  )
  repin(root, 'ci-hosted-fallback.yml')
  rejects(root, 'fallback controller trigger/trusted checkout/permission drift')
})

// R4-MC/MD: updating the digest cannot broaden production-runner demand.
it.each(['removed', 'cancelled'])(
  'controller trigger %s is rejected even after re-pinning',
  (mutation) => {
    const root = fixture()
    const file = path.join(root, '.github/workflows/ci-hosted-fallback.yml')
    const doc = YAML.parse(fs.readFileSync(file, 'utf8'))
    if (mutation === 'removed') delete doc.jobs.recover.if
    else
      doc.jobs.recover.if = doc.jobs.recover.if.replace(
        "github.event.workflow_run.conclusion == 'startup_failure'",
        "github.event.workflow_run.conclusion == 'startup_failure' || github.event.workflow_run.conclusion == 'cancelled'"
      )
    fs.writeFileSync(file, YAML.stringify(doc))
    repin(root, 'ci-hosted-fallback.yml')
    rejects(root, 'fallback controller trigger/trusted checkout/permission drift')
  }
)

it.each([
  ['ci.yml', 'detect-paths', 'P1 self-hosted selection'],
  ['pr-scope.yml', 'pr-scope', 'pr-scope requires the hosted availability switch'],
])('rejects a re-pinned light route without its quota switch: %s', (file, job, message) => {
  const root = fixture()
  const workflowPath = path.join(root, '.github/workflows', file)
  const doc = YAML.parse(fs.readFileSync(workflowPath, 'utf8'))
  doc.jobs[job]['runs-on'] = 'ubuntu-24.04'
  fs.writeFileSync(workflowPath, YAML.stringify(doc))
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.baselineRoutes[`${file}:${job}`] = 'ubuntu-24.04'
  fs.writeFileSync(target, JSON.stringify(manifest))
  repin(root, file)
  rejects(root, message)
})

it('#1126 browser prerequisite keeps the accepted heavy runner route and budgets', () => {
  const ci = YAML.parse(fs.readFileSync('.github/workflows/ci.yml', 'utf8'))
  const manifest = JSON.parse(fs.readFileSync('config/ci-runner-migration.json', 'utf8'))
  for (const name of ['verify-static', 'verify-tests', 'verify-browser', 'verify-local']) {
    expect(ci.jobs[name]['runs-on']).toBe(manifest.baselineRoutes[`ci.yml:${name}`])
  }
  expect(ci.jobs['verify-static']['timeout-minutes']).toBe(
    "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 135 || 135 }}"
  )
  const testsJob = ci.jobs['verify-tests']
  expect(testsJob.env.BUDGET_PLAYWRIGHT_INSTALL_MIN).toBe(
    "${{ vars.CI_HOSTED_AVAILABLE == 'true' && '10' || '10' }}"
  )
  expect(testsJob['timeout-minutes']).toBe(
    "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 129 || 129 }}"
  )
  expect(testsJob.steps.findIndex((step) => step.id === 'playwright-install')).toBeLessThan(
    testsJob.steps.findIndex((step) => step.id === 'tests')
  )
  const browserJob = ci.jobs['verify-browser']
  expect(browserJob.env.BUDGET_PLAYWRIGHT_INSTALL_MIN).toBe(
    "${{ vars.CI_HOSTED_AVAILABLE == 'true' && '10' || '10' }}"
  )
  expect(browserJob['timeout-minutes']).toBe(
    "${{ vars.CI_HOSTED_AVAILABLE == 'true' && 164 || 164 }}"
  )
  expect(run(fixture()).status).toBe(0)
})

it('keeps the reviewed visual gate on the P1 development pool with preinstalled OS dependencies', () => {
  const doc = YAML.parse(fs.readFileSync('.github/workflows/visual-canonical-gate.yml', 'utf8'))
  const manifest = JSON.parse(fs.readFileSync('config/ci-runner-migration.json', 'utf8'))
  for (const value of ['', 'false', 'true'])
    expect(
      evaluate(doc.jobs['canonical-visual']['runs-on'], { vars: { CI_HOSTED_AVAILABLE: value } })
    ).toEqual(value === 'true' ? 'ubuntu-24.04' : ['self-hosted', 'jcv-code-dev-ci'])
  expect(manifest.baselineRoutes['visual-canonical-gate.yml:canonical-visual']).toBe(
    doc.jobs['canonical-visual']['runs-on']
  )
  expect(
    doc.jobs['canonical-visual'].steps.find(
      (step) => step.run === 'python3 scripts/ci-webkit-package-preflight.py'
    ).if
  ).toBe("vars.CI_HOSTED_AVAILABLE != 'true'")
  expect(
    doc.jobs['canonical-visual'].steps.some(
      (step) => step.run === 'npx playwright install --with-deps chromium webkit'
    )
  ).toBe(true)
})

it('heavy hosted permission cannot lose its variable guard even after all pins are updated', () => {
  const root = fixture()
  const workflowPath = path.join(root, '.github/workflows/ci.yml')
  const doc = YAML.parse(fs.readFileSync(workflowPath, 'utf8'))
  doc.jobs['verify-local']['runs-on'] = 'ubuntu-24.04'
  fs.writeFileSync(workflowPath, YAML.stringify(doc))
  const target = path.join(root, 'config/ci-runner-migration.json')
  const manifest = JSON.parse(fs.readFileSync(target, 'utf8'))
  manifest.baselineRoutes['ci.yml:verify-local'] = 'ubuntu-24.04'
  fs.writeFileSync(target, JSON.stringify(manifest))
  repin(root, 'ci.yml')
  rejects(root, 'P1 self-hosted heavy/fallback route drift')
})
