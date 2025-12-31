// @vitest-environment node
// @ts-check

import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { describe, expect, it } from 'vitest'
import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'
import { withVisualPreviews } from '../visual/support/ci-visual-preview.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/visual-canonical-gate.yml')
const SPEC_PATH = path.join(REPO_ROOT, 'tests/visual/canonical/daily-waiting.spec.mjs')
const SEED_HELPER_PATH = path.join(REPO_ROOT, 'tests/visual/canonical/_fixtures/seed.mjs')
const PLAYWRIGHT_CONFIG_PATH = path.join(REPO_ROOT, 'playwright.config.mjs')

function readSource(filePath) {
  return readFileSync(filePath, 'utf8')
}

function visualPaths(workflow) {
  const detector = workflow.jobs['detect-paths']
  expect(workflow.on.pull_request.paths).toBeUndefined()
  expect(workflow.jobs['canonical-visual'].needs).toBe('detect-paths')
  const filter = detector.steps.find((step) => step.id === 'filter')
  expect(filter.uses).toBe('dorny/paths-filter@v3')
  expect(detector.outputs.visual).toBe('${{ steps.filter.outputs.visual }}')
  return YAML.parse(filter.with.filters).visual
}

describe('canonical visual gate config lockdown', () => {
  it.each([undefined, '', 'false', 'true'])(
    'ships the charter PR gate on the correct runner with CI_HOSTED_AVAILABLE=%s',
    (value) => {
      expect(existsSync(WORKFLOW_PATH)).toBe(true)
      const workflow = YAML.parse(readSource(WORKFLOW_PATH))

      expect(visualPaths(workflow)).toEqual(
        expect.arrayContaining([
          'src/**',
          'docs/design-handoff/**',
          'docs/charters/**',
          'scripts/capture-canonical-baselines.mjs',
          '.github/workflows/visual-canonical-gate.yml',
          'tests/visual/**',
          'playwright.config.mjs',
        ])
      )
      expect(workflow.concurrency['cancel-in-progress']).toBe(true)
      expect(
        evaluate(workflow.jobs['canonical-visual']['runs-on'], {
          vars: { CI_HOSTED_AVAILABLE: value },
        })
      ).toEqual(value === 'true' ? 'ubuntu-24.04' : ['self-hosted', 'jcv-code-dev-ci'])
      expect(JSON.stringify(workflow)).toContain('playwright install --with-deps chromium webkit')
      expect(JSON.stringify(workflow)).toContain('github.event.pull_request.head.sha')
      expect(JSON.stringify(workflow)).toContain('git archive')
      expect(JSON.stringify(workflow)).toContain('--update-snapshots=none')
      expect(JSON.stringify(workflow)).toContain('canonical-chromium')
      expect(JSON.stringify(workflow)).toContain('canonical-webkit')
    }
  )

  it('collects native package evidence before browser installation and uploads failures', () => {
    const workflow = YAML.parse(readSource(WORKFLOW_PATH))
    const steps = workflow.jobs['canonical-visual'].steps
    const preflight = steps.findIndex(
      (step) => step.run === 'python3 scripts/ci-webkit-package-preflight.py'
    )
    expect(preflight).toBeGreaterThanOrEqual(0)
    for (const value of [undefined, '', 'false', 'true'])
      expect(
        evaluate(
          steps[preflight].if,
          {
            vars: { CI_HOSTED_AVAILABLE: value },
            status: 'success',
          },
          true
        )
      ).toBe(value !== 'true')
    expect(preflight).toBeLessThan(steps.findIndex((step) => step.name === 'Setup Node'))
    expect(preflight).toBeLessThan(
      steps.findIndex((step) => step.run === 'npx playwright install --with-deps chromium webkit')
    )
    const upload = steps.find((step) => step.name === 'Upload comparison evidence')
    expect(upload.if).toBe("always() && steps.visual-work.outputs.dir != ''")
    expect(upload.with.path).toBe('${{ steps.visual-work.outputs.dir }}/evidence/')
    const allocate = steps.find((step) => step.id === 'visual-work')
    expect(allocate.run).toContain('mktemp -d "${RUNNER_TEMP:?}/canonical-visual.XXXXXX"')
    const compare = steps.find((step) => step.name === 'Compare both browsers against PR base')
    expect(compare.env.VISUAL_BASELINE_DIR).toBe(
      '${{ steps.visual-work.outputs.dir }}/evidence/baselines'
    )
    expect(compare.env.PLAYWRIGHT_JSON_OUTPUT_FILE).toBe(
      '${{ steps.visual-work.outputs.dir }}/evidence/results.json'
    )
    expect(compare.run).toContain('--output="$VISUAL_WORK/evidence/diffs"')
    expect(visualPaths(workflow)).toEqual(
      expect.arrayContaining([
        'config/ci-webkit-packages.json',
        'scripts/ci-webkit-package-preflight.py',
      ])
    )
  })

  it('rejects unsafe package plans through the real preflight process', () => {
    const result = spawnSync('python3', ['tests/scripts/ci_webkit_package_preflight_test.py'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 45_000,
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  }, 60_000)

  it('uploads the actual solver-failure evidence even though browser installation never runs', async () => {
    const workflow = YAML.parse(readSource(WORKFLOW_PATH))
    const steps = workflow.jobs['canonical-visual'].steps
    const allocate = steps.find((step) => step.id === 'visual-work')
    const preflight = steps.find(
      (step) => step.run === 'python3 scripts/ci-webkit-package-preflight.py'
    )
    const install = steps.find(
      (step) => step.run === 'npx playwright install --with-deps chromium webkit'
    )
    const upload = steps.find((step) => step.uses === 'actions/upload-artifact@v4')
    expect(steps.indexOf(allocate)).toBeLessThan(steps.indexOf(preflight))
    expect(steps.indexOf(preflight)).toBeLessThan(steps.indexOf(install))
    expect(steps.indexOf(preflight)).toBeLessThan(steps.indexOf(upload))

    const root = await mkdtemp(path.join(tmpdir(), 'webkit-failure-'))
    try {
      for (const dir of ['bin', 'config', 'scripts', 'runner temp'])
        await mkdir(path.join(root, dir))
      for (const file of [
        'scripts/ci-webkit-package-preflight.py',
        'config/ci-webkit-packages.json',
      ])
        await copyFile(path.join(REPO_ROOT, file), path.join(root, file))
      const stubs = {
        'apt-get': '[ "$1" = -s ] || exit 99\nprintf "fixture solver failed\\n" >&2\nexit 100',
        'dpkg-query': 'if [ "$#" = 1 ]; then echo "fixture 1"; else printf installed; fi',
        dpkg: 'printf amd64',
      }
      for (const [name, command] of Object.entries(stubs))
        await writeFile(path.join(root, 'bin', name), `#!/bin/sh\n${command}\n`, { mode: 0o755 })
      const env = {
        ...process.env,
        GITHUB_OUTPUT: path.join(root, 'step output'),
        RUNNER_TEMP: path.join(root, 'runner temp'),
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
      }
      const run = (step, extra = {}) =>
        spawnSync('bash', ['-eo', 'pipefail', '-c', step.run], {
          cwd: root,
          env: { ...env, ...extra },
          encoding: 'utf8',
          timeout: 20_000,
        })
      const allocated = run(allocate)
      expect(allocated.status, allocated.stderr).toBe(0)
      const dir = /^dir=(.+)$/m.exec(await readFile(env.GITHUB_OUTPUT, 'utf8'))?.[1]
      expect(dir).toBeTruthy()
      const context = { status: 'success', vars: { CI_HOSTED_AVAILABLE: 'false' } }
      const outputRef = 'steps.visual-work.outputs.dir'
      const expand = (value) => value.replace('${{ steps.visual-work.outputs.dir }}', dir)
      expect(evaluate(preflight.if, context, true)).toBe(true)
      const result = run(preflight, {
        WEBKIT_PACKAGE_EVIDENCE_DIR: expand(preflight.env.WEBKIT_PACKAGE_EVIDENCE_DIR),
      })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('WEBKIT_PACKAGE_SIMULATION_FAILED')

      context.status = 'failure'
      expect(evaluate(install.if, context, true)).toBe(false)
      // The routing evaluator does not implement arbitrary step outputs. Substitute the
      // known nonempty output for the condition, and use the actual path for artifact reads.
      expect(evaluate(upload.if.replace(outputRef, "'allocated'"), context, true)).toBe(true)
      const uploadDir = expand(upload.with.path)
      expect((await readdir(uploadDir)).sort()).toEqual([
        'apt-plan-before.txt',
        'dpkg-freeze-before.txt',
        'native-package-plan.json',
      ])
      expect(await readFile(path.join(uploadDir, 'apt-plan-before.txt'), 'utf8')).toContain(
        'fixture solver failed'
      )
      expect(
        JSON.parse(await readFile(path.join(uploadDir, 'native-package-plan.json'), 'utf8'))
      ).toMatchObject({ aptSimulationExit: 100, mutationPerformed: false })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('runs revision-only freeze reader inventory and head scope unit cases', () => {
    const result = spawnSync('python3', ['tests/scripts/visual_zlib_evidence_test.py'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 15_000,
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('keeps the daily waiting spec row-driven', () => {
    expect(existsSync(SPEC_PATH)).toBe(true)
    const source = readSource(SPEC_PATH)

    expect(source).toContain("import { seedCanonicalState } from './_fixtures/seed.mjs'")
    expect(source).toContain('CANONICAL_ROW')
    expect(source).toContain('docs/charters/sample-row-daily-waiting.yml')
    expect(source).toContain('loadRow(rowPath)')
    expect(source).toContain('resolveCaptureTargets(row)')
    expect(source).toContain('await seedCanonicalState(page, row.captureState)')
    expect(source).toContain('toHaveScreenshot')
    expect(source).toContain('row.visualGate.blocking')
    expect(source).not.toContain('console.warn')
    expect(source).toContain('maxDiffPixels: 0')
    expect(source).toContain('await pages[0].screenshot')
    expect(source).toContain('testInfo.snapshotPath(screenshotName)')
    expect(source).not.toContain('window.localStorage.clear()')
    expect(source).not.toContain('localStorage.setItem')
    expect(source).not.toContain('page.route(')
    expect(source).not.toContain('stubOwnerCloudBootstrap')
    expect(source).not.toContain('addInitScript')
  })

  it('centralizes canonical state seed schema in a shared helper', async () => {
    expect(existsSync(SEED_HELPER_PATH)).toBe(true)
    const source = readSource(SEED_HELPER_PATH)
    const { seedCanonicalState } = await import(pathToFileURL(SEED_HELPER_PATH).href)

    expect(typeof seedCanonicalState).toBe('function')
    expect(seedCanonicalState).toHaveLength(2)
    expect(source).toContain('export async function seedCanonicalState(page, captureState)')
    expect(source).toContain('Capture-state schema:')
    expect(source).toContain('Storage seed schema and purpose:')
    expect(source).toContain('API stub schema and purpose:')
    expect(source).toContain('pf-onboarding-completed-v1')
    expect(source).toContain('`pf-${PORTFOLIO_ID}-last-active-tab-v1`')
    expect(source).toContain('`pf-${PORTFOLIO_ID}-daily-report-v1`')
    expect(source).toContain('window.__designState = designState')
    expect(source).toContain("page.route('**/api/brain**'")
    expect(source).toContain("page.route('**/api/research*'")
  })

  it('adds canonical Playwright projects with baseline and diff paths', () => {
    const source = readSource(PLAYWRIGHT_CONFIG_PATH)

    expect(source).toContain("name: 'canonical-chromium'")
    expect(source).toContain("name: 'canonical-webkit'")
    expect(source).toContain("testDir: './tests/visual/canonical'")
    expect(source).toContain("snapshotPathTemplate: '{snapshotDir}/{arg}{ext}'")
    expect(source).toContain('snapshotDir: process.env.VISUAL_BASELINE_DIR')
    expect(source.match(/\.\.\.canonicalSnapshots/g)).toHaveLength(2)
    expect(source).toContain("outputDir: 'tests/visual/diffs/chromium'")
    expect(source).toContain("outputDir: 'tests/visual/diffs/webkit'")
    expect(source).toContain('maxDiffPixels: 0')
  })

  it('keeps two jobs’ real preview pairs separate and closes them even if a comparison fails', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'visual-preview-test-'))
    const urls = []
    const failed = new Error('comparison failed')
    let allListening
    const ready = new Promise((resolve) => {
      allListening = resolve
    })
    try {
      async function build(label) {
        const root = path.join(temp, label)
        await mkdir(path.join(root, 'dist'), { recursive: true })
        await writeFile(path.join(root, 'dist/index.html'), label)
        return root
      }
      async function job(label) {
        const [base, head] = await Promise.all([build(`${label}-base`), build(`${label}-head`)])
        return withVisualPreviews(base, head, async ({ baseUrl, headUrl }) => {
          urls.push(baseUrl, headUrl)
          if (urls.length === 4) allListening()
          await ready
          const text = await Promise.all(
            [baseUrl, headUrl].map(async (url) => {
              const response = await fetch(`${url}/portfolio/me/daily`, {
                headers: { accept: 'text/html' },
              })
              expect(response.ok).toBe(true)
              return response.text()
            })
          )
          expect(text).toEqual([`${label}-base`, `${label}-head`])
          if (label === 'second') throw failed
        })
      }
      const results = await Promise.allSettled(
        ['first', 'second'].map((label) =>
          job(label).catch((error) => {
            allListening()
            throw error
          })
        )
      )
      expect(results).toEqual([
        { status: 'fulfilled', value: undefined },
        { status: 'rejected', reason: failed },
      ])
      expect(new Set(urls).size).toBe(4)
      await Promise.all(urls.map((url) => expect(fetch(url)).rejects.toThrow()))
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  })
})
