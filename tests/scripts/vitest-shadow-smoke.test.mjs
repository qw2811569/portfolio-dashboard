import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FULL_VITEST_COMMAND,
  ciTestsBinding,
  classify,
  judgeSourceJobs,
  smoke,
} from '../../scripts/vitest-shadow-selection.mjs'

const modified = (...files) => files.map((path) => ({ status: 'M', path }))
const CI = '.github/workflows/ci.yml'
const realCi = readFileSync(CI, 'utf8')
const fullRun = '        run: npm run verify:local:tests\n'
const stepName = 'verify:local:tests (vitest)'

describe('Vitest shadow selection policy', () => {
  it('pins existing smoke tests with a reason for each', () => {
    expect(Object.keys(smoke).length).toBeGreaterThan(0)
    for (const [path, reason] of Object.entries(smoke)) {
      expect(path).toMatch(/^tests\/.+\.test\.(?:js|jsx|mjs)$/)
      expect(existsSync(path)).toBe(true)
      expect(reason.trim().length).toBeGreaterThan(0)
    }
  })

  it.each([
    'package.json',
    'package-lock.json',
    'vitest.config.js',
    'tests/setup.js',
    'tests/_helpers/sample.js',
    'config/ci.json',
    'scripts/check.mjs',
    '.github/workflows/ci.yml',
    'tests/fixtures/sample.js',
    'src/example/__fixtures__/sample.js',
    'src/index.css',
    'api/foo.js',
    'tests/example.test.js',
  ])('falls back when diff contains %s even with a source match', (path) => {
    expect(classify(modified('src/feature.js', path))).toMatchObject({
      path,
      reason: expect.any(String),
    })
  })

  it('uses the 30-file boundary and never ignores a deleted source file', () => {
    const files = Array.from({ length: 30 }, (_, i) => `src/feature-${i}.js`)
    expect(classify(modified(...files))).toEqual({ inputs: files })
    expect(classify(modified(...files, 'docs/notes.md'))).toEqual({
      reason: 'more than 30 changed paths',
    })
    expect(classify([{ status: 'D', path: files[0] }])).toMatchObject({ path: files[0] })
    expect(classify(modified('src/feature.js', 'docs/notes.md'))).toEqual({
      inputs: ['src/feature.js'],
    })
  })
})

describe('Vitest shadow full-suite provenance', () => {
  it('binds the real CI workflow and package script to the full-suite command', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.scripts['verify:local:tests']).toBe(FULL_VITEST_COMMAND)
    expect(ciTestsBinding(realCi)).toMatchObject({ fingerprint: expect.any(String) })
  })

  it.each([
    [
      'a same-named step that is not the full suite',
      (y) => y.replace(fullRun, "        run: 'true'\n"),
    ],
    [
      'an extra command in the same step',
      (y) => y.replace(fullRun, fullRun + '        shell: sh\n'),
    ],
    [
      'a duplicate step name',
      (y) => y.replace(fullRun, fullRun + `      - name: '${stepName}'\n        run: 'true'\n`),
    ],
    ['a workflow-level env', (y) => y.replace('\njobs:\n', '\nenv:\n  X: y\njobs:\n')],
    [
      'a checkout of another ref',
      (y) =>
        y.replaceAll(
          'github.event.pull_request.head.sha || github.sha }}\n\n      - name: Setup',
          'github.sha }}\n\n      - name: Setup'
        ),
    ],
  ])('rejects %s', (_, mutate) => {
    const mutated = mutate(realCi)
    expect(mutated).not.toBe(realCi)
    expect(ciTestsBinding(mutated)).toMatchObject({ reason: expect.any(String) })
  })

  const run = { id: 7, run_attempt: 2, head_sha: 'a'.repeat(40) }
  const job = (over = {}, step = {}) => ({
    name: 'verify-tests',
    run_id: 7,
    run_attempt: 2,
    head_sha: 'a'.repeat(40),
    status: 'completed',
    steps: [{ name: stepName, status: 'completed', conclusion: 'failure', ...step }],
    ...over,
  })
  const inv = (...jobs) => ({ total_count: jobs.length, jobs })

  it('accepts only one completed verify-tests attempt with a finished full-suite step', () => {
    expect(judgeSourceJobs(run, inv(job()))).toEqual({ measured: true, conclusion: 'failure' })
    for (const bad of [
      inv(job({ name: 'verify-local' })),
      inv(job({ run_attempt: 1 })),
      inv(job({ head_sha: 'b'.repeat(40) })),
      inv(job({}, { conclusion: 'skipped' })),
      inv(job(), job()),
      { total_count: 2, jobs: [job()] },
      undefined,
    ])
      expect(judgeSourceJobs(run, bad)).toMatchObject({ measured: false })
  })
})

// Offline end-to-end check of the real CLI entry from a policy copy outside the checkout,
// using only synthetic Git metadata and a harmless Vitest stub.
describe('Vitest shadow CLI: classify before loading Vitest', () => {
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (root, file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  const commit = (root, files, message) => {
    for (const [file, text] of Object.entries(files)) write(root, file, text)
    git(root, 'add', '-A')
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
    return git(root, 'rev-parse', 'HEAD')
  }
  const pkg = (scripts = {}) =>
    JSON.stringify({ scripts: { 'verify:local:tests': FULL_VITEST_COMMAND, ...scripts } })

  const vitestStub = `import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
export async function createVitest() {
  writeFileSync(process.env.STUB_MARKER, 'loaded')
  const files = JSON.parse(process.env.STUB_FILES).map((f) => ({ moduleId: resolve(f) }))
  return {
    config: {},
    globTestSpecifications: async () => files,
    getRelevantTestSpecifications: async () => files.slice(0, 1),
    close: async () => {},
  }
}
`

  function fixture({ base = {}, head = {}, mainAfter = null, installStub = true } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'vitest-shadow-'))
    const repo = join(root, 'repo')
    const policy = join(root, 'policy')
    mkdirSync(repo)
    mkdirSync(policy)
    for (const file of ['vitest-shadow-selection.mjs', 'vitest-shadow-smoke.json'])
      copyFileSync(resolve('scripts', file), join(policy, file))
    git(repo, 'init', '-q', '-b', 'main')
    const mergeBase = commit(
      repo,
      { [CI]: realCi, 'package.json': pkg(), 'src/a.js': 'export const a = 1\n', ...base },
      'base'
    )
    git(repo, 'checkout', '-q', '-b', 'feature')
    const headSha = commit(repo, { 'src/a.js': 'export const a = 2\n', ...head }, 'head')
    git(repo, 'checkout', '-q', 'main')
    let trusted = mergeBase
    for (const [i, files] of [mainAfter ?? []].flat().entries())
      trusted = commit(repo, files, `main ${i}`)
    git(repo, 'checkout', '-q', headSha)
    if (installStub) {
      write(
        repo,
        'node_modules/vitest/package.json',
        JSON.stringify({ name: 'vitest', type: 'module', exports: { './node': './node.js' } })
      )
      write(repo, 'node_modules/vitest/node.js', vitestStub)
    }
    const source = join(root, 'source.json')
    const sourceRun = { id: 7, run_attempt: 2, head_sha: headSha }
    const sourceJob = {
      name: 'verify-tests',
      run_id: 7,
      run_attempt: 2,
      head_sha: headSha,
      status: 'completed',
      steps: [{ name: stepName, status: 'completed', conclusion: 'success' }],
    }
    writeFileSync(
      source,
      JSON.stringify({ run: sourceRun, inventory: { total_count: 1, jobs: [sourceJob] } })
    )
    return { root, repo, policy, mergeBase, headSha, trusted, source, sourceJob, sourceRun }
  }

  function cli(fx, phase, overrides = {}) {
    const output = join(fx.root, `${phase}.out`)
    writeFileSync(output, '')
    const marker = join(fx.root, 'vitest-loaded')
    const files = [...Object.keys(smoke), 'tests/a.test.js'].sort()
    const env = {
      ...process.env,
      GITHUB_OUTPUT: output,
      STUB_MARKER: marker,
      STUB_FILES: JSON.stringify(files),
    }
    delete env.GITHUB_STEP_SUMMARY
    Object.assign(
      env,
      { VITEST_SHADOW_TRUSTED_MAIN: fx.trusted, VITEST_SHADOW_SOURCE: fx.source },
      overrides
    )
    const stdout = execFileSync(
      process.execPath,
      [join(fx.policy, 'vitest-shadow-selection.mjs'), phase, fx.mergeBase, fx.headSha],
      { cwd: fx.repo, env, encoding: 'utf8', timeout: 20000 }
    )
    return {
      receipt: JSON.parse(stdout),
      next: readFileSync(output, 'utf8').trim(),
      loaded: existsSync(marker),
    }
  }

  it.each([
    ['a lockfile change', { 'package-lock.json': '{}\n' }, 'package-lock.json'],
    ['a mixed tooling change', { 'scripts/x.mjs': 'x\n' }, 'scripts/x.mjs'],
  ])(
    'returns full for %s without Vitest installed or loaded',
    (_, head, path) => {
      for (const installStub of [false, true]) {
        const fx = fixture({ head, installStub })
        const out = cli(fx, 'classify')
        expect(out.receipt).toMatchObject({ mode: 'full', path, sample: 'Unmeasured' })
        expect(out.next).toBe('')
        expect(out.loaded).toBe(false)
      }
    },
    30000
  )

  it('keeps a valid related selection measurable and loads Vitest only after classification', () => {
    const fx = fixture({ mainAfter: { 'docs/later.md': 'later\n' } })
    const first = cli(fx, 'classify')
    expect(first.receipt).toMatchObject({ mode: 'related', sample: 'measured' })
    expect(first.next).toBe('next=select')
    expect(first.loaded).toBe(false)
    const second = cli(fx, 'select')
    expect(second.loaded).toBe(true)
    expect(second.receipt).toMatchObject({
      mode: 'related+smoke',
      sample: 'measured',
      sourceConclusion: 'success',
      relatedFiles: [[...Object.keys(smoke), 'tests/a.test.js'].sort()[0]],
    })
  }, 30000)

  const notFull = { [CI]: realCi.replace(fullRun, '        run: npm run test:quick\n') }
  it.each([
    ['the same step name runs a different command', { base: notFull }],
    [
      'main changed the verify-tests job after the fork',
      {
        mainAfter: { [CI]: realCi.replace(fullRun, fullRun + '        # changed\n') },
      },
    ],
    [
      'the package script is not the full suite',
      { base: { 'package.json': pkg({ 'verify:local:tests': 'vitest run tests/a.test.js' }) } },
    ],
    [
      'npm would run a pre hook first',
      { base: { 'package.json': pkg({ 'preverify:local:tests': 'true' }) } },
    ],
  ])(
    'records Unmeasured and does not load Vitest when %s',
    (_, spec) => {
      const fx = fixture(spec)
      for (const phase of ['classify', 'select']) {
        const out = cli(fx, phase)
        expect(out.receipt).toMatchObject({ mode: 'unmeasured', sample: 'Unmeasured' })
        expect(out.next).toBe('')
        expect(out.loaded).toBe(false)
      }
    },
    30000
  )

  it.each([
    ['the attempt does not match', (fx) => ({ ...fx.sourceJob, run_attempt: 1 })],
    ['the trusted record is missing', null],
  ])(
    'records Unmeasured when %s',
    (_, mutate) => {
      const fx = fixture()
      if (mutate)
        writeFileSync(
          fx.source,
          JSON.stringify({ run: fx.sourceRun, inventory: { total_count: 1, jobs: [mutate(fx)] } })
        )
      const out = cli(
        fx,
        'classify',
        mutate ? {} : { VITEST_SHADOW_SOURCE: join(fx.root, 'missing.json') }
      )
      expect(out.receipt).toMatchObject({ mode: 'unmeasured', sample: 'Unmeasured' })
      expect(out.next).toBe('')
      expect(out.loaded).toBe(false)
    },
    30000
  )
})

// History enumeration must be proven complete, not just parseable. A git stub on PATH wraps the
// real git and only perturbs `git log`; everything else (and every other gate) stays valid.
describe('Vitest shadow CLI: unverifiable workflow history is Unmeasured', () => {
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const stub = `#!/bin/sh
case " $* " in
  *" log "*)
    case "$STUB_GIT_LOG" in
      fail) exit 128 ;;
      hang) sleep 8; exit 0 ;;
      truncate) "$REAL_GIT" "$@" | head -n 1; exit 0 ;;
      partial) "$REAL_GIT" "$@" | head -c 20; exit 0 ;;
      empty) exit 0 ;;
    esac ;;
  *" rev-list "*)
    case "$STUB_GIT_LOG" in count-fail) exit 128 ;; esac ;;
esac
exec "$REAL_GIT" "$@"
`
  const neutral = (n) => ({ [CI]: realCi + `\n# neutral change ${n}\n` })

  function setup() {
    const root = mkdtempSync(join(tmpdir(), 'vitest-shadow-history-'))
    const repo = join(root, 'repo')
    const policy = join(root, 'policy')
    const bin = join(root, 'bin')
    for (const dir of [repo, policy, bin]) mkdirSync(dir)
    for (const file of ['vitest-shadow-selection.mjs', 'vitest-shadow-smoke.json'])
      copyFileSync(resolve('scripts', file), join(policy, file))
    writeFileSync(join(bin, 'git'), stub, { mode: 0o755 })
    const commit = (files, message) => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(dirname(join(repo, file)), { recursive: true })
        writeFileSync(join(repo, file), text)
      }
      git(repo, 'add', '-A')
      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
      return git(repo, 'rev-parse', 'HEAD')
    }
    git(repo, 'init', '-q', '-b', 'main')
    const pkg = JSON.stringify({ scripts: { 'verify:local:tests': FULL_VITEST_COMMAND } })
    const mergeBase = commit({ [CI]: realCi, 'package.json': pkg, 'src/a.js': '1\n' }, 'base')
    git(repo, 'checkout', '-q', '-b', 'feature')
    const head = commit({ 'src/a.js': '2\n' }, 'head')
    git(repo, 'checkout', '-q', 'main')
    commit(neutral(1), 'main 1')
    const trusted = commit(neutral(2), 'main 2')
    git(repo, 'checkout', '-q', head)
    const source = join(root, 'source.json')
    const run = { id: 7, run_attempt: 2, head_sha: head }
    const job = {
      name: 'verify-tests',
      run_id: 7,
      run_attempt: 2,
      head_sha: head,
      status: 'completed',
    }
    job.steps = [{ name: stepName, status: 'completed', conclusion: 'success' }]
    writeFileSync(source, JSON.stringify({ run, inventory: { total_count: 1, jobs: [job] } }))
    return { root, repo, policy, bin, mergeBase, head, trusted, source }
  }

  function classifyWith(fx, mode) {
    const output = join(fx.root, `${mode}.out`)
    writeFileSync(output, '')
    const env = { ...process.env, GITHUB_OUTPUT: output, REAL_GIT: realGit, STUB_GIT_LOG: mode }
    delete env.GITHUB_STEP_SUMMARY
    Object.assign(env, {
      PATH: `${fx.bin}:${process.env.PATH}`,
      VITEST_SHADOW_TRUSTED_MAIN: fx.trusted,
      VITEST_SHADOW_SOURCE: fx.source,
    })
    const stdout = execFileSync(
      process.execPath,
      [join(fx.policy, 'vitest-shadow-selection.mjs'), 'classify', fx.mergeBase, fx.head],
      { cwd: fx.repo, env, encoding: 'utf8', timeout: 30000 }
    )
    return { receipt: JSON.parse(stdout), next: readFileSync(output, 'utf8').trim() }
  }

  it('keeps a complete non-empty history with an unchanged verify-tests job measured', () => {
    const fx = setup()
    expect(
      git(fx.repo, 'log', '--format=%H', `${fx.mergeBase}..${fx.trusted}`, '--', CI).split('\n')
    ).toHaveLength(2)
    expect(classifyWith(fx, 'none')).toMatchObject({
      receipt: { mode: 'related', sample: 'measured' },
      next: 'next=select',
    })
  }, 30000)

  it.each([
    ['git log fails', 'fail'],
    ['git log times out', 'hang'],
    ['git log is cut at a full-SHA line boundary', 'truncate'],
    ['git log is cut mid-SHA', 'partial'],
    ['git log claims success with no output despite real changes', 'empty'],
    ['the completeness count cannot be read', 'count-fail'],
  ])(
    'records Unmeasured when %s, even though every other gate passes',
    (_, mode) => {
      const out = classifyWith(setup(), mode)
      expect(out.receipt).toMatchObject({ mode: 'unmeasured', sample: 'Unmeasured' })
      expect(out.receipt.sampleReason).toMatch(/history/)
      expect(out.next).toBe('')
    },
    30000
  )
})
