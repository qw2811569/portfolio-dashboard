// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D5a; Codex R6 F1): an ordinary full-smoke run leaves every tracked
// file alone — the signoff, and the report-preview PNGs its renderer used to rewrite under docs/. Observed from
// outside: the REAL scripts/full-smoke.mjs and the REAL scripts/render-portfolio-report-previews.mjs (copied as real
// files) run in an isolated git root; only the browser (`playwright`), npm / npx / curl are stand-ins. The parent
// compares every tracked file before / after, on the success path and on a renderer failure.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO = process.cwd()
const PREVIEW_ASSETS = [
  'dashboard',
  'holdings',
  'events',
  'news',
  'daily',
  'research',
  'trade',
  'log',
].flatMap((name) => [`mockup-${name}-preview.png`, `mobile-${name}-preview.png`])
const roots = []

const STUB_NPX = `#!/bin/sh
# stands in for: npx playwright test tests/e2e --reporter=html,json
mkdir -p test-results .playwright-artifacts/evidence .playwright-artifacts/golden-home-chromium/screenshots
printf '%s' '{"suites":[{"specs":[{"tests":[{"status":"expected","results":[{"status":"passed"}]}]}]}]}' > test-results/results.json
printf '<html>this run</html>' > test-results/index.html
printf 'PNG' > .playwright-artifacts/golden-home-chromium/screenshots/01-home.png
printf '%s' '{"project":"chromium","screenshots":[".playwright-artifacts/golden-home-chromium/screenshots/01-home.png"],"blockingErrorCount":0}' > .playwright-artifacts/evidence/chromium-golden-home.json
exit 0
`

/** a `playwright` stand-in: no browser; screenshot() writes a marker where it is told and logs the target */
const FAKE_PLAYWRIGHT = `import { appendFileSync } from 'node:fs'
const log = (p) => appendFileSync(process.env.FAKE_PLAYWRIGHT_LOG, p + '\\n')
const page = {
  goto: async () => {},
  close: async () => {},
  screenshot: async (options) => { if (options.path) throw new Error('Unexpected browser write'); log('SHOT'); return Buffer.from('RENDERED') },
}
const browser = {
  newPage: async () => page,
  newContext: async () => ({ newPage: async () => page, close: async () => {} }),
  close: async () => {},
}
const launch = async () => {
  if (process.env.FAKE_PLAYWRIGHT_FAIL === '1') throw new Error('fake browser failed to launch')
  return browser
}
export const chromium = { launch }
export const webkit = { launch }
`

/** the tracked bytes of every file in `root`, by repo path */
function trackedBytes(root) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  return Object.fromEntries(
    files.map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  )
}

function runSmoke({ failRenderer = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'full-smoke-witness-'))
  roots.push(root)
  const stubs = path.join(root, '.stubs')
  for (const dir of [
    'scripts/lib',
    'docs/release',
    'docs/portfolio-spec-report/assets',
    'node_modules/playwright',
  ])
    mkdirSync(path.join(root, dir), { recursive: true })
  mkdirSync(stubs, { recursive: true })
  // real files, not symlinks: import.meta / cwd must resolve inside the isolated root
  for (const file of [
    'scripts/full-smoke.mjs',
    'scripts/lib/full-smoke-summary.mjs',
    'scripts/lib/preview-output.mjs',
    'scripts/render-portfolio-report-previews.mjs',
    'docs/release/internal-beta-signoff.md',
  ])
    copyFileSync(path.join(REPO, file), path.join(root, file))
  // tracked placeholders under the renderer's default target: any write there changes their bytes
  for (const name of PREVIEW_ASSETS)
    writeFileSync(path.join(root, 'docs/portfolio-spec-report/assets', name), `ORIGINAL ${name}`)
  writeFileSync(
    path.join(root, 'node_modules/playwright/package.json'),
    JSON.stringify({ name: 'playwright', type: 'module', exports: './index.js' })
  )
  writeFileSync(path.join(root, 'node_modules/playwright/index.js'), FAKE_PLAYWRIGHT)
  writeFileSync(
    path.join(root, '.gitignore'),
    '.playwright-artifacts/\ntest-results/\n.stubs/\nnode_modules/\nrender.log\n'
  )
  for (const [name, body] of [
    ['npx', STUB_NPX],
    ['npm', '#!/bin/sh\nexit 0\n'],
    ['curl', "#!/bin/sh\nprintf '200'\n"],
  ]) {
    writeFileSync(path.join(stubs, name), body)
    chmodSync(path.join(stubs, name), 0o755)
  }
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=witness', '-c', 'user.email=witness@example.invalid', ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      }
    )
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'witness root')
  const before = trackedBytes(root)
  const renderLog = path.join(root, 'render.log')
  writeFileSync(renderLog, '')
  const result = spawnSync(process.execPath, ['scripts/full-smoke.mjs'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${stubs}:${process.env.PATH}`,
      FULL_SMOKE_SKIP_REMOTE_CHECKS: '1',
      FAKE_PLAYWRIGHT_LOG: renderLog,
      FAKE_PLAYWRIGHT_FAIL: failRenderer ? '1' : '',
    },
  })
  return {
    root,
    result,
    before,
    after: trackedBytes(root),
    status: git('status', '--porcelain', '--untracked-files=no'),
    head: git('rev-parse', 'HEAD').trim(),
    rendered: readFileSync(renderLog, 'utf8').split('\n').filter(Boolean),
  }
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('full-smoke · an ordinary run (observed from outside)', () => {
  /** @type {ReturnType<typeof runSmoke>} */
  let run
  beforeAll(() => {
    run = runSmoke()
  })

  it('passes', () => {
    expect(run.result.status, `${run.result.stdout}\n${run.result.stderr}`).toBe(0)
  })

  it('leaves every tracked file byte-identical — the signoff and the 16 report previews — and writes nothing under docs/', () => {
    expect(PREVIEW_ASSETS).toHaveLength(16)
    expect(run.after).toEqual(run.before)
    expect(run.status).toBe('')
    expect(existsSync(path.join(run.root, 'docs/qa'))).toBe(false)
  })

  it('the real renderer ran and wrote every preview into the artifact directory', () => {
    // the child reports real paths (macOS /var is a symlink to /private/var)
    const previews = realpathSync(path.join(run.root, '.playwright-artifacts/full-smoke-previews'))
    const runDirs = readdirSync(previews)
    expect(runDirs).toHaveLength(1)
    const runDir = path.join(previews, runDirs[0])
    const receipt = JSON.parse(readFileSync(path.join(runDir, 'receipt.json'), 'utf8'))
    expect(receipt.files.map((file) => file.filename).sort()).toEqual([...PREVIEW_ASSETS].sort())
    expect(run.rendered).toHaveLength(16)
    for (const name of PREVIEW_ASSETS)
      expect(readFileSync(path.join(runDir, name), 'utf8')).toBe('RENDERED')
  })

  it('leaves this run’s summary, report and evidence as artifacts at the fixed path', () => {
    const summary = JSON.parse(
      readFileSync(path.join(run.root, '.playwright-artifacts/full-smoke/summary.json'), 'utf8')
    )
    expect(summary).toMatchObject({
      schema: 'full-smoke-summary-v1',
      sourceSha: run.head,
      reportDir: '.playwright-artifacts/full-smoke/playwright-report',
      previewsDir: '.playwright-artifacts/full-smoke-previews',
      receipts: ['.playwright-artifacts/evidence/chromium-golden-home.json'],
      screenshots: [
        {
          path: '.playwright-artifacts/golden-home-chromium/screenshots/01-home.png',
          receipt: '.playwright-artifacts/evidence/chromium-golden-home.json',
        },
      ],
      playwright: { passed: 1, failed: 0, exitStatus: 0 },
    })
    expect(
      readFileSync(
        path.join(run.root, '.playwright-artifacts/full-smoke/playwright-report/index.html'),
        'utf8'
      )
    ).toBe('<html>this run</html>')
  })
})

describe('full-smoke · the renderer fails', () => {
  /** @type {ReturnType<typeof runSmoke>} */
  let run
  beforeAll(() => {
    run = runSmoke({ failRenderer: true })
  })

  it('the smoke fails, and nothing tracked was written on the way', () => {
    expect(run.result.status).not.toBe(0)
    expect(`${run.result.stderr}`).toMatch(/render-portfolio-report-previews\.mjs .*failed/u)
    expect(run.after).toEqual(run.before)
    expect(run.status).toBe('')
    expect(run.rendered).toEqual([])
  })
})
