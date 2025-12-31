// @ts-check
// @vitest-environment node
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const routingPath = path.join(repo, 'tests/api/finmind-day-cache-routing.test.js')

// Copy the ACTUAL routing suite and insert only fault/observer cases. Its it
// registration, seed implementation and afterEach wiring remain under test.
function instrumentRouting(source, mode) {
  const prelude = `
import { appendFileSync, existsSync } from 'node:fs'
import { setTimeout as witnessDelay } from 'node:timers/promises'
const witnessEvents = process.env.DAY_CACHE_WITNESS_EVENTS
const record = (event, root) => appendFileSync(witnessEvents, JSON.stringify({event, root})+'\\n')
let firstRoot
let gated = false
async function gate() {
  record('seed-pending', firstRoot)
  while (!existsSync(process.env.DAY_CACHE_WITNESS_RELEASE)) await witnessDelay(10)
}
const gatedIO = {
  async mkdir(dir, options) {
    if (!gated) { gated = true; await gate() }
    await mkdir(dir, options)
    record('seed-mkdir', firstRoot)
  },
  async writeFile(...args) {
    await writeFile(...args)
    record(existsSync(process.env.DAY_CACHE_WITNESS_CLEANED) ? 'late-seed-write-after-cleanup' : 'seed-write', firstRoot)
  },
}
function fixtureEvent(event, root) {
  if (!firstRoot && event === 'fixture-start') firstRoot = root
  record(event, root)
  if (event === 'afterEach-clean-done') appendFileSync(process.env.DAY_CACHE_WITNESS_CLEANED, 'cleaned')
}
`
  const removalFault =
    mode === 'enotempty'
      ? `
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, async rm(...args) {
    record('removal-attempt', args[0])
    throw Object.assign(new Error('ENOTEMPTY witness removal failure'), { code: 'ENOTEMPTY' })
  } }
})
`
      : ''
  let result = source
  const fixed = source.includes('installDayCacheFixture({')
  const root = fixed ? 'cacheFixture.root' : 'ISOLATED_CACHE_BASE'
  if (fixed) {
    result = result.replace(
      'cacheFixture = installDayCacheFixture({',
      `cacheFixture = installDayCacheFixture({
      io: gatedIO,
      onEvent: fixtureEvent,
      drainTimeoutMs: ${mode === 'hung' ? 150 : 5000},`
    )
  } else {
    // Allows the SAME external oracle to be run against the pre-fix source.
    result = result.replace(
      'async function seedDayCache(dataset, code, dateToRow) {',
      'async function seedDayCache(dataset, code, dateToRow) { await gate()'
    )
    result = result.replace(
      'await mkdir(path.dirname(file), { recursive: true })',
      'await gatedIO.mkdir(path.dirname(file), { recursive: true })'
    )
    result = result.replace(/await writeFile\(/, 'await gatedIO.writeFile(')
    result = result.replace(
      'vi.restoreAllMocks()',
      `fixtureEvent('fixture-start', ${root}); vi.restoreAllMocks()`
    )
    result = result.replace(
      'global.fetch = originalFetch\n    await cleanCacheDirs()',
      `global.fetch = originalFetch\n    fixtureEvent('cleanup-start', ${root})\n    await cleanCacheDirs()\n    fixtureEvent('afterEach-clean-done', ${root})`
    )
  }
  const seedBody = `
    try { await seedDayCache('valuation', '2330', { '2026-05-04': { date: '2026-05-04', PER: 20 } }) }
    catch (error) { record('seed-cancelled', firstRoot); throw error }
    record('handler-continuation', firstRoot)
  `
  const handlerBody = `
    const { default: handler } = await import('../../api/finmind.js?_t=' + randomUUID())
    global.fetch = vi.fn(async () => {
      await gate()
      return { ok: true, status: 200, json: async () => ({ status: 200, data: [
        { date: '2026-05-04', stock_id: '2330', PER: 20, PBR: 3, dividend_yield: 2 },
      ] }) }
    })
    await handler({ method: 'GET', query: { dataset: 'valuation', code: '2330', start_date: '2026-05-04', end_date: '2026-05-05' } }, createMockResponse())
    const cacheFile = path.join(firstRoot, 'day', 'valuation', '2330', '2026-05-04.json')
    expect(JSON.parse(await readFile(cacheFile, 'utf8')).row.per).toBe(20)
    record('handler-cache-write', firstRoot)
    record('handler-finished', firstRoot)
  `
  const body =
    mode === 'seed'
      ? seedBody
      : mode === 'handler'
        ? handlerBody
        : `
    await mkdir(${root}, {recursive: true})
    ${mode === 'hung' ? "record('seed-pending', firstRoot); await new Promise(() => {})" : mode === 'enotempty' ? "record('body-complete', firstRoot)" : "await gate(); throw new Error('late-writer-failure')"}
  `
  const cases = `
  it('#1349 witness timeout', async () => { ${body} }, ${mode === 'handler' ? 5000 : 200})
  it('#1349 witness next test', async () => {
    vi.useRealTimers()
    await witnessDelay(250)
    const recreated = existsSync(firstRoot)
    record(recreated ? 'next-test-observed-recreated-root' : 'next-test-observed-clean-root', firstRoot)
    record('next-test-root', ${root})
    expect(recreated).toBe(false)
    expect(existsSync(${root})).toBe(false)
    ${mode === 'seed' ? "expect((await readFile(witnessEvents, 'utf8'))).not.toContain('handler-continuation')" : ''}
  })
`
  const anchor = '  // #1294: exercise the actual handler'
  if (!result.includes(anchor)) throw new Error('routing witness insertion anchor missing')
  return prelude + removalFault + result.replace(anchor, cases + '\n' + anchor)
}

async function replay(mode) {
  const root = await mkdtemp(path.join(os.tmpdir(), `day-cache-witness-${mode}-`))
  const roots = path.join(root, 'roots')
  const eventsPath = path.join(root, 'events.jsonl')
  const releasePath = path.join(root, 'release')
  const reportPath = path.join(root, 'report.json')
  let child,
    stdout = '',
    stderr = '',
    watchdog
  try {
    await mkdir(path.join(root, 'tests/api'), { recursive: true })
    await mkdir(path.join(root, 'tests/helpers'), { recursive: true })
    await mkdir(roots)
    await writeFile(eventsPath, '')
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}')
    await symlink(path.join(repo, 'node_modules'), path.join(root, 'node_modules'))
    await symlink(path.join(repo, 'api'), path.join(root, 'api'))
    await writeFile(
      path.join(root, 'tests/helpers/day-cache-fixture.mjs'),
      await readFile(path.join(repo, 'tests/helpers/day-cache-fixture.mjs'), 'utf8')
    )
    await writeFile(
      path.join(root, 'tests/api/finmind-day-cache-routing.test.js'),
      instrumentRouting(await readFile(routingPath, 'utf8'), mode)
    )
    await writeFile(
      path.join(root, 'vitest.config.mjs'),
      `export default {test: {
      environment: 'node', setupFiles: [], include: ['tests/api/finmind-day-cache-routing.test.js'],
      maxWorkers: 1, minWorkers: 1, hookTimeout: 10000,
    }}`
    )
    child = spawn(
      process.execPath,
      [
        path.join(repo, 'node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        path.join(root, 'vitest.config.mjs'),
        '-t',
        '#1349 witness',
        '--reporter=default',
        '--reporter=json',
        '--outputFile.json',
        reportPath,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          TMPDIR: roots,
          DAY_CACHE_WITNESS_EVENTS: eventsPath,
          DAY_CACHE_WITNESS_RELEASE: releasePath,
          DAY_CACHE_WITNESS_CLEANED: path.join(root, 'cleaned'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    child.stdout.on('data', (data) => {
      stdout += data
    })
    child.stderr.on('data', (data) => {
      stderr += data
    })
    let ended = false
    const completion = new Promise((resolve, reject) => {
      child.once('error', (error) => {
        ended = true
        resolve({ code: null, signal: 'spawn-error', error: error.message })
      })
      child.once('exit', (code, signal) => {
        ended = true
        resolve({ code, signal })
      })
    })
    watchdog = setTimeout(() => child.kill('SIGKILL'), 25000)
    let released = false
    while (!ended) {
      const events = readFileSync(eventsPath, 'utf8')
      // Legacy cleanup returns immediately: release AFTER it. Fixed cleanup is
      // blocked draining the gate: release while it waits, so it can finish.
      if (!released && mode !== 'hung' && events.includes('cleanup-start')) {
        await delay(30)
        await writeFile(releasePath, 'release')
        released = true
      }
      await delay(10)
    }
    const outcome = await completion
    const events = readFileSync(eventsPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
    const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null
    const remaining = readdirSync(roots)
    const evidence = { mode, outcome, events, remaining, report, stdout, stderr }
    if (process.env.DAY_CACHE_EVIDENCE_DIR) {
      await mkdir(process.env.DAY_CACHE_EVIDENCE_DIR, { recursive: true })
      await writeFile(
        path.join(process.env.DAY_CACHE_EVIDENCE_DIR, `${mode}.json`),
        JSON.stringify(evidence, null, 2)
      )
    }
    return evidence
  } finally {
    clearTimeout(watchdog)
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await new Promise((resolve) => child.once('exit', resolve))
    }
    await rm(root, { recursive: true, force: true })
  }
}

function assertions(result) {
  expect(result.outcome, result.stderr).toEqual({ code: 1, signal: null })
  expect(result.report, result.stdout + result.stderr).not.toBeNull()
  return result.report.testResults
    .flatMap((suite) => suite.assertionResults)
    .filter((test) => test.fullName.includes('#1349 witness'))
}

it('seed timeout cancels continuation and cannot recreate either case root', async () => {
  const result = await replay('seed')
  const tests = assertions(result)
  expect(tests.map((test) => test.status)).toEqual(['failed', 'passed'])
  expect(result.stdout + result.stderr).toContain('Test timed out in 200ms')
  const events = result.events.map(({ event }) => event)
  expect(events).toContain('seed-pending')
  expect(events).toContain('seed-cancelled')
  expect(events).not.toContain('seed-write')
  expect(events).not.toContain('late-seed-write-after-cleanup')
  expect(events).not.toContain('handler-continuation')
  expect(events).not.toContain('next-test-observed-recreated-root')
  expect(events.indexOf('seed-mkdir')).toBeLessThan(events.indexOf('afterEach-clean-done'))
  expect(
    result.events.filter(({ event }) => event === 'fixture-start').map(({ root }) => root)[0]
  ).not.toBe(
    result.events.filter(({ event }) => event === 'fixture-start').map(({ root }) => root)[1]
  )
  expect(result.remaining).toEqual([])
}, 30000)

it('timeout during the real handler drains its late cache writes before cleanup', async () => {
  const result = await replay('handler')
  const tests = assertions(result)
  expect(tests.map((test) => test.status)).toEqual(['failed', 'passed'])
  expect(result.stdout + result.stderr).toContain('Test timed out in 5000ms')
  const events = result.events.map(({ event }) => event)
  expect(events).toContain('seed-pending')
  expect(events).toContain('handler-cache-write')
  expect(events.indexOf('handler-finished')).toBeGreaterThan(events.indexOf('cleanup-start'))
  expect(events.indexOf('handler-finished')).toBeLessThan(events.indexOf('afterEach-clean-done'))
  expect(result.remaining).toEqual([])
}, 30000)

it('a hung body fails bounded drain and blocks the next fixture before env/root changes', async () => {
  const result = await replay('hung')
  const tests = assertions(result)
  expect(tests.map((test) => test.status)).toEqual(['failed', 'failed'])
  expect(tests[0].failureMessages.join('\n')).toContain('did not drain within 150ms; root retained')
  const events = result.events.map(({ event }) => event)
  expect(events.filter((event) => event === 'fixture-start')).toHaveLength(1)
  expect(events).toContain('cleanup-failed')
  expect(events).not.toContain('afterEach-clean-done')
  expect(events).not.toContain('next-test-root')
  expect(result.remaining).toHaveLength(1)
}, 30000)

it('a late non-cancellation body error remains visible after cleanup', async () => {
  const result = await replay('failure')
  const tests = assertions(result)
  expect(tests.map((test) => test.status)).toEqual(['failed', 'passed'])
  expect(tests[0].failureMessages.join('\n')).toContain('late-writer-failure')
  expect(result.remaining).toEqual([])
}, 30000)

it('ENOTEMPTY after drain remains an error and quarantines the scope without retry', async () => {
  const result = await replay('enotempty')
  const tests = assertions(result)
  expect(tests.map((test) => test.status)).toEqual(['failed', 'failed'])
  expect(tests[0].failureMessages.join('\n')).toContain('ENOTEMPTY witness removal failure')
  const events = result.events.map(({ event }) => event)
  expect(events.filter((event) => event === 'fixture-start')).toHaveLength(1)
  expect(events.filter((event) => event === 'removal-attempt')).toHaveLength(1)
  expect(events.indexOf('body-complete')).toBeLessThan(events.indexOf('removal-attempt'))
  expect(events).toContain('cleanup-failed')
  expect(events).not.toContain('afterEach-clean-done')
  expect(result.remaining).toHaveLength(1)
}, 30000)
