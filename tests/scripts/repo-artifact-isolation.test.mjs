// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CONSUMERS = [
  'tests/scripts/podcast-cron.test.mjs',
  'tests/scripts/podcast-context-routing.test.mjs',
  'tests/scripts/podcast-context-clock.test.mjs',
  'tests/integration/podcast-mvp-e2e.test.mjs',
  'tests/scripts/render-podcast-dashboard.test.mjs',
  'tests/scripts/check-backlog-triage-anchors.test.js',
  'tests/scripts/check-owner-decision-refs.test.js',
]
const DOCUMENTS = [
  'docs/audits/2026-07-project-backlog/outside-worklist-triage.json',
  'docs/decisions/2026-08-29-redesign-owner-decisions.md',
  'docs/decisions/2026-08-30-event-prediction-self-evolution-loop.md',
  'docs/podcast/tracking-universe.md',
]

// Watch producer families, including their directories, rather than the whole
// .tmp root whose mtime unrelated parallel tests may change. Same-byte rewrites
// and create/delete inside an existing family directory still leave evidence.
function snapshot() {
  const found = {}
  function visit(relative) {
    const absolute = path.join(ROOT, relative)
    if (!existsSync(absolute)) return
    const st = lstatSync(absolute, { bigint: true })
    found[relative] = {
      inode: String(st.ino),
      mtimeNs: String(st.mtimeNs),
      kind: st.isDirectory() ? 'directory' : st.isSymbolicLink() ? 'symlink' : 'file',
      sha: st.isFile() ? createHash('sha256').update(readFileSync(absolute)).digest('hex') : null,
    }
    if (st.isDirectory()) {
      for (const entry of readdirSync(absolute).sort()) visit(path.join(relative, entry))
    }
  }
  for (const file of DOCUMENTS) visit(file)
  const scratch = path.join(ROOT, '.tmp')
  if (existsSync(scratch)) {
    for (const entry of readdirSync(scratch).sort()) {
      if (/^(?:podcast(?:-|$)|test-podcast)|\.backup(?:\.|$)/.test(entry))
        visit(path.join('.tmp', entry))
    }
    // server-health is itself a protected runtime directory; observing its
    // metadata catches a podcast marker created and removed between snapshots.
    const health = path.join(scratch, 'server-health')
    if (existsSync(health)) visit('.tmp/server-health')
  }
  return found
}

it('child consumers leave repo runtime families and tracked documents untouched', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'repo-artifact-witness-'))
  const report = path.join(temp, 'vitest.json')
  try {
    // An absent consumer must fail before Vitest can interpret a partial list.
    for (const file of CONSUMERS) expect(existsSync(path.join(ROOT, file)), file).toBe(true)
    const before = snapshot()
    const child = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        ...CONSUMERS,
        '--maxWorkers=3',
        '--reporter=json',
        `--outputFile=${report}`,
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 }
    )
    const after = snapshot()
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((file) => JSON.stringify(before[file]) !== JSON.stringify(after[file]))
      .sort()
    // External evidence comes first: never let passing consumer assertions hide
    // repo writes, even when the writer restores the original bytes afterward.
    expect(changed, `repo artifact changes: ${changed.join(', ')}`).toEqual([])
    const diff = spawnSync('git', ['diff', '--quiet', '--', ...DOCUMENTS], { cwd: ROOT })
    expect(diff.status, 'tracked documents must have no git diff').toBe(0)
    expect(child.error, `${child.stdout}\n${child.stderr}`).toBeUndefined()
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0)
    expect(existsSync(report), 'child must produce a report').toBe(true)
    const results = JSON.parse(readFileSync(report, 'utf8')).testResults
    expect(results.map((result) => path.relative(ROOT, result.name)).sort()).toEqual(
      [...CONSUMERS].sort()
    )
    console.log(
      'repo artifacts unchanged; child consumers:',
      results
        .map(
          (result) => `${path.relative(ROOT, result.name)}=${result.assertionResults.length} passed`
        )
        .join('; ')
    )
    for (const file of CONSUMERS) {
      const result = results.find((result) => result.name === path.join(ROOT, file))
      expect(result.status, file).toBe('passed')
      expect(
        result.assertionResults.length,
        `${file}: zero tests is not acceptance`
      ).toBeGreaterThan(0)
      expect(
        result.assertionResults.every((test) => test.status === 'passed'),
        file
      ).toBe(true)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}, 150000)

it('native child rejects missing or repo output paths before any writer runs', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'podcast-path-guard-'))
  try {
    const before = snapshot()
    const script = `
      import assert from 'node:assert/strict'
      import { readFileSync, symlinkSync } from 'node:fs'
      import path from 'node:path'
      import { runPodcastCron, writeCrashHealth } from ${JSON.stringify(path.join(ROOT, 'scripts/podcast-cron.mjs'))}
      import { writeLoadCrashHealth } from ${JSON.stringify(path.join(ROOT, 'scripts/podcast-cron-bootstrap.mjs'))}
      import { renderDashboard } from ${JSON.stringify(path.join(ROOT, 'scripts/render-podcast-dashboard.mjs'))}
      const root = ${JSON.stringify(ROOT)}
      const temp = ${JSON.stringify(temp)}
      const opts = { now: new Date('2026-06-01T08:40:00Z'), outputRoot: path.join(temp, 'episodes'),
        healthPath: path.join(temp, 'health.json'), dashboardOutputPath: path.join(temp, 'index.html') }
      for (const field of ['outputRoot', 'healthPath', 'dashboardOutputPath']) {
        const missing = { ...opts }; delete missing[field]
        await assert.rejects(runPodcastCron(missing), new RegExp('requires explicit ' + field))
        await assert.rejects(runPodcastCron({ ...opts, [field]: path.join(root, '.tmp', 'podcast-guard') }), /must be outside repo/)
      }
      symlinkSync(root, path.join(temp, 'repo-link'), 'dir')
      await assert.rejects(runPodcastCron({ ...opts, healthPath: path.join(temp, 'repo-link', '.tmp', 'podcast-guard') }), /must be outside repo/)
      await assert.rejects(renderDashboard(), /requires explicit outputPath/)
      await assert.rejects(renderDashboard({ outputPath: path.join(root, '.tmp', 'podcast-guard') }), /must be outside repo/)
      await assert.rejects(writeCrashHealth(opts.now, new Error('fixture')), /requires explicit healthPath/)
      await assert.rejects(writeCrashHealth(opts.now, new Error('fixture'), { healthPath: path.join(root, '.tmp', 'podcast-guard') }), /must be outside repo/)
      // Bootstrap must swallow guard failures and still leave repo artifacts untouched.
      const crash = (healthPath) => writeLoadCrashHealth(opts.now, new Error('fixture'), { healthPath, publishPath: null })
      const blocked = { healthWritten: false, publishWritten: false }
      const bootstrapResults = []
      for (const [flag, value] of [['NODE_ENV', 'test'], ['VITEST', 'true'], ['VITEST_WORKER_ID', '1']]) {
        for (const key of ['NODE_ENV', 'VITEST', 'VITEST_WORKER_ID', 'PODCAST_BOOTSTRAP_HEALTH_PATH']) delete process.env[key]
        process.env[flag] = value
        bootstrapResults.push(await crash())
        bootstrapResults.push(await crash(path.join(root, '.tmp', 'server-health', 'podcast-cron-latest.json')))
        bootstrapResults.push(await crash(path.join(temp, 'repo-link', '.tmp', 'podcast-guard')))
        process.env.PODCAST_BOOTSTRAP_HEALTH_PATH = path.join(root, '.tmp', 'server-health', 'podcast-cron-latest.json')
        bootstrapResults.push(await crash())
        delete process.env.PODCAST_BOOTSTRAP_HEALTH_PATH
        const explicitPath = path.join(temp, 'bootstrap-explicit-' + flag + '.json')
        assert.deepEqual(await crash(explicitPath), { healthWritten: true, publishWritten: false })
        const marker = JSON.parse(readFileSync(explicitPath, 'utf8'))
        assert.equal(marker.crashed, true)
        assert.equal(marker.as_of, opts.now.toISOString())
        assert.equal(marker.last_error, 'module-load: fixture')
        const envPath = path.join(temp, 'bootstrap-env-' + flag + '.json')
        process.env.PODCAST_BOOTSTRAP_HEALTH_PATH = envPath
        assert.deepEqual(await crash(), { healthWritten: true, publishWritten: false })
        assert.equal(JSON.parse(readFileSync(envPath, 'utf8')).as_of, opts.now.toISOString())
      }
      for (const result of bootstrapResults) assert.deepEqual(result, blocked)
      console.log('bootstrap boundaries: missing / repo / symlink / env repo blocked; temp opts / env written')
      console.log('native write boundaries: missing / repo / symlink paths rejected')
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PODCAST_DASHBOARD_OUTPUT_PATH: '',
        PODCAST_BOOTSTRAP_HEALTH_PATH: '',
      },
    })
    const after = snapshot()
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((file) => JSON.stringify(before[file]) !== JSON.stringify(after[file]))
      .sort()
    expect(changed, `repo artifact changes: ${changed.join(', ')}`).toEqual([])
    expect(child.error).toBeUndefined()
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
