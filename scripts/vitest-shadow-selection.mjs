import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
// No package import here: classification and provenance run before the PR's dependencies
// are installed. Vitest is resolved from the checkout only after both pass (see `select`).
import smokeManifest from './vitest-shadow-smoke.json' with { type: 'json' }

export const smoke = Object.freeze(smokeManifest)

// The full-suite command the source CI must have run for a sample to be measurable.
export const FULL_VITEST_COMMAND =
  'node scripts/check-test-output-isolation.mjs -- vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs && node scripts/check-test-output-isolation.mjs -- vitest run tests/scripts/check-append-only-prettier-stable.test.mjs --maxWorkers=1'
const CI_WORKFLOW = '.github/workflows/ci.yml'
const TESTS_STEP = 'verify:local:tests (vitest)'

const sharedInput =
  /^(?:package(?:-lock)?\.json$|vitest\.config\.[^/]+$|tests\/(?:setup|_helpers\/)|(?:config|scripts|\.github)\/)/
// Inputs that can change the source CI's workflow or full-suite command when edited by the PR.
const commandChain =
  /^(?:package(?:-lock)?\.json$|\.npmrc$|\.nvmrc$|\.node-version$|(?:vite|vitest)\.config\.[^/]+$|tests\/(?:setup|_helpers\/)|(?:config|scripts|\.github)\/)/
const fixture = /(?:^|\/)(?:fixtures?|_fixtures|__fixtures__)(?:\/|$)/i
const source = /^src\/.+\.(?:js|jsx|ts|tsx|mjs)$/
const docs = /^(?:docs\/.*|[^/]+)\.md$/
const sha = /^[a-f0-9]{40}$/

export function classify(changes) {
  if (changes.length > 30) return { reason: 'more than 30 changed paths' }
  const inputs = []
  for (const { status, path } of changes) {
    if (!['A', 'M'].includes(status)) return { reason: 'deleted or non-regular change', path }
    if (sharedInput.test(path)) return { reason: 'shared config, setup, or tooling input', path }
    if (fixture.test(path)) return { reason: 'fixture input', path }
    if (source.test(path)) inputs.push(path)
    else if (!docs.test(path)) return { reason: 'non-source input outside the import graph', path }
  }
  return inputs.length ? { inputs } : { reason: 'no changed source files' }
}

const unmeasured = (reason) => ({ measured: false, reason })

// Attempt identity from the jobs API. A matching step name alone is not the command;
// `ciTestsBinding` and `provenance` bind what that step actually ran.
export function judgeSourceJobs(run, inventory) {
  if (!Array.isArray(inventory?.jobs) || inventory.total_count !== inventory.jobs.length)
    return unmeasured('incomplete source job inventory')
  const jobs = inventory.jobs.filter((job) => job?.name === 'verify-local')
  const job = jobs[0]
  const tests = job?.steps?.filter((step) => step?.name === TESTS_STEP) ?? []
  if (
    jobs.length !== 1 ||
    job.run_id !== run?.id ||
    job.run_attempt !== run?.run_attempt ||
    job.head_sha !== run?.head_sha ||
    job.status !== 'completed' ||
    tests.length !== 1 ||
    tests[0].status !== 'completed' ||
    !['success', 'failure'].includes(tests[0].conclusion)
  )
    return unmeasured('source attempt has no completed full Vitest result')
  return { measured: true, conclusion: tests[0].conclusion }
}

const stepAllowed = /^(?:      - name: .+|        (?:name|id|timeout-minutes|if|run): .+)$/
const checkoutRef =
  "          ref: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}"

// Returns the verify-local job text up to its full-suite step, or a reason it can't be bound.
export function ciTestsBinding(yaml) {
  const lines = String(yaml).split('\n')
  if (lines.some((line) => /^(?:env|defaults):/.test(line)))
    return { reason: 'workflow-level env or defaults' }
  const starts = lines.flatMap((line, i) => (line === '  verify-local:' ? [i] : []))
  if (starts.length !== 1) return { reason: 'no unique verify-local job' }
  let end = starts[0] + 1
  while (end < lines.length && !/^ {0,2}\S/.test(lines[end])) end++
  const job = lines.slice(starts[0], end)
  if (job.some((line) => /^    defaults:/.test(line))) return { reason: 'job-level defaults' }
  const heads = job.flatMap((line, i) => (/^      - /.test(line) ? [i] : []))
  const blocks = heads.map((at, k) => ({ at, lines: job.slice(at, heads[k + 1] ?? job.length) }))
  const named = (block) =>
    block.lines.some((line) =>
      /^(?:      - |        )name: 'verify:local:tests \(vitest\)'\s*$/.test(line)
    )
  const tests = blocks.filter(named)
  if (tests.length !== 1) return { reason: 'no unique full-suite step' }
  const body = tests[0].lines.filter((line) => line.trim() && !/^\s*#/.test(line))
  const runs = body.filter((line) => /^        run:/.test(line))
  if (
    body.some((line) => !stepAllowed.test(line)) ||
    runs.length !== 1 ||
    runs[0] !== '        run: npm run verify:local:tests'
  )
    return { reason: 'full-suite step is not exactly `npm run verify:local:tests`' }
  const checkouts = blocks.filter((block) =>
    block.lines.some((line) => /^        uses: actions\/checkout@/.test(line))
  )
  if (
    checkouts.length !== 1 ||
    checkouts[0].at > tests[0].at ||
    !checkouts[0].lines.includes(checkoutRef)
  )
    return { reason: 'verify-local does not check out the PR head before the full suite' }
  const testsEnd = tests[0].at + tests[0].lines.length
  return { fingerprint: job.slice(0, testsEnd).join('\n') }
}

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
}

function diff(base, expectedHead, trusted) {
  const head = git('rev-parse', 'HEAD')
  if (![base, expectedHead, trusted].every((id) => sha.test(id ?? '')) || head !== expectedHead)
    throw new Error('missing valid base, trusted main, or unexpected checkout HEAD')
  const from = git('merge-base', base, head)
  const parts = git('diff', '--name-status', '--no-renames', '-z', from, head, '--').split('\0')
  parts.pop()
  if (parts.length % 2 !== 0) throw new Error('unreadable git diff')
  const changes = []
  for (let i = 0; i < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] })
  return { from, head, changes }
}

function tryGit(...args) {
  try {
    return git(...args)
  } catch {
    return null
  }
}

// Every commit that changed ci.yml in from..trusted, or null when the list is not proven complete.
// `execFileSync` throws on non-zero exit, signal/timeout, or an over-sized buffer (-> null). Raw
// `--format=%H` output must then be empty or only newline-terminated full SHAs (catches a cut
// mid-line), and `rev-list --count` over the same walk must succeed with the same count (catches a
// cut at a line boundary, or a bogus empty success). Empty is complete only when that count is 0.
function workflowVersions(from, trusted) {
  let raw
  try {
    raw = execFileSync('git', ['log', '--format=%H', `${from}..${trusted}`, '--', CI_WORKFLOW], {
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    return null
  }
  if (raw !== '' && !/^(?:[0-9a-f]{40}\n)+$/.test(raw)) return null
  const list = raw.split('\n').slice(0, -1)
  const count = tryGit('rev-list', '--count', `${from}..${trusted}`, '--', CI_WORKFLOW)
  if (count === null || !/^\d+$/.test(count) || Number(count) !== list.length) return null
  if (new Set(list).size !== list.length) return null
  return list
}

// Bind the source attempt to the workflow and full-suite command it actually ran.
// A pull_request run takes ci.yml from the merge ref (main tip B' at trigger time merged with
// the head) and checks out the head for tests. B' is a main commit between the fork point and
// the trusted main, so every ci.yml version in that range must carry the same verify-local job.
function provenance({ base, from, head, trusted, changes }, sourcePath) {
  let record
  try {
    record = JSON.parse(readFileSync(sourcePath ?? '', 'utf8'))
  } catch {
    return unmeasured('missing trusted source attempt record')
  }
  if (record?.run?.head_sha !== head) return unmeasured('source record is for another head')
  const jobs = judgeSourceJobs(record.run, record.inventory)
  if (!jobs.measured) return jobs

  if (tryGit('merge-base', '--is-ancestor', base, trusted) === null)
    return unmeasured('PR base is not on the trusted main history')
  const forks = (tryGit('merge-base', '--all', trusted, head) ?? '').split('\n').filter(Boolean)
  if (forks.length !== 1 || forks[0] !== from)
    return unmeasured('PR base and trusted main disagree on the fork point')

  const chain = changes.find(({ path }) => commandChain.test(path))
  if (chain) return unmeasured(`PR changes full-suite command input ${chain.path}`)

  const versions = workflowVersions(from, trusted)
  if (!versions)
    return unmeasured('ci.yml history between fork point and trusted main is unverified')
  let fingerprint
  for (const commit of [from, ...versions]) {
    const text = tryGit('show', `${commit}:${CI_WORKFLOW}`)
    const binding = text === null ? { reason: 'missing workflow' } : ciTestsBinding(text)
    if (binding.reason) return unmeasured(`ci.yml at ${commit}: ${binding.reason}`)
    if (fingerprint !== undefined && binding.fingerprint !== fingerprint)
      return unmeasured('main changed the verify-local job between the fork point and trusted main')
    fingerprint = binding.fingerprint
  }

  let scripts
  try {
    scripts = JSON.parse(git('show', `${head}:package.json`)).scripts ?? {}
  } catch {
    return unmeasured('unreadable package.json at PR head')
  }
  if (scripts['verify:local:tests'] !== FULL_VITEST_COMMAND)
    return unmeasured('verify:local:tests is not the full-suite command')
  if (
    scripts['preverify:local:tests'] !== undefined ||
    scripts['postverify:local:tests'] !== undefined
  )
    return unmeasured('npm pre/post hook around verify:local:tests')
  return { measured: true, conclusion: jobs.conclusion }
}

function loadVitest() {
  // Literal package name, resolved from the checkout (cwd), never from the policy copy's
  // location in RUNNER_TEMP: a bare `import('vitest/node')` would look beside the copy.
  // Node 24 loads the ESM entry through require().
  const require = createRequire(resolve('package.json'))
  return require('vitest/node')
}

async function select(inputs) {
  const { createVitest } = loadVitest()
  const vitest = await createVitest('test', { watch: false, run: true })
  try {
    const ids = (specs) => specs.map(({ moduleId }) => relative(process.cwd(), moduleId))
    const available = new Set(ids(await vitest.globTestSpecifications()))
    const smokeFiles = Object.keys(smoke).sort()
    if (!smokeFiles.length || smokeFiles.some((file) => !available.has(file)))
      return { mode: 'full', reason: 'smoke list does not match Vitest collection' }

    const related = new Set()
    // Use the same Vitest filter as `vitest related`, but don't collect or execute tests.
    // An unmapped input needs full even if a different input has matches.
    for (const input of inputs) {
      vitest.config.related = [resolve(input)]
      const matches = ids(await vitest.getRelevantTestSpecifications())
      if (!matches.length)
        return { mode: 'full', reason: 'no related tests for source', path: input }
      for (const file of matches) related.add(file)
    }
    const relatedFiles = [...related].sort()
    return {
      mode: 'related+smoke',
      totalTestFiles: available.size,
      relatedFiles,
      smokeFiles,
      selectedFiles: [...new Set([...relatedFiles, ...smokeFiles])].sort(),
    }
  } finally {
    await vitest.close()
  }
}

// `classify` never loads Vitest or PR dependencies. `select` repeats the same checks and only
// then loads Vitest from the checkout installed between the two phases.
async function decide(phase, base, head) {
  const trusted = process.env.VITEST_SHADOW_TRUSTED_MAIN
  const { from, changes } = diff(base, head, trusted)
  const receipt = { base, mergeBase: from, head, trustedMain: trusted, changes }
  const source = provenance(
    { base, from, head, trusted, changes },
    process.env.VITEST_SHADOW_SOURCE
  )
  receipt.sample = source.measured ? 'measured' : 'Unmeasured'
  if (source.measured) receipt.sourceConclusion = source.conclusion
  else receipt.sampleReason = source.reason

  const { reason, path, inputs } = classify(changes)
  if (reason) return { ...receipt, mode: 'full', reason, path }
  if (!source.measured)
    return {
      ...receipt,
      mode: 'unmeasured',
      reason: 'source full suite unverified; Vitest not loaded',
    }
  if (phase === 'classify') return { ...receipt, mode: 'related', next: 'select' }
  return { ...receipt, ...(await select(inputs)) }
}

async function main() {
  const [phase, base, head] = process.argv.slice(2)
  const started = performance.now()
  let receipt
  try {
    if (!['classify', 'select'].includes(phase)) throw new Error('phase must be classify or select')
    receipt = await decide(phase, base, head)
  } catch (error) {
    receipt = { base, head, mode: 'unmeasured', sample: 'Unmeasured', reason: error.message }
  }
  receipt.selectionMs = Math.round(performance.now() - started)
  if (receipt.next === 'select' && process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, 'next=select\n')
  const json = JSON.stringify(receipt, null, 2)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `\n## Vitest shadow ${phase} (full suite still runs)\n\n` +
        json
          .split('\n')
          .map((line) => `    ${line}`)
          .join('\n') +
        '\n'
    )
  } else {
    console.log(json)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
