import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  FULL_SMOKE_SUMMARY_SCHEMA,
  fullSmokeDir,
  fullSmokeSummaryPath,
} from './lib/full-smoke-summary.mjs'

const ROOT_DIR = process.cwd()
const PLAYWRIGHT_RESULTS_DIR = resolve(ROOT_DIR, 'test-results')
const PLAYWRIGHT_RESULTS_JSON = resolve(PLAYWRIGHT_RESULTS_DIR, 'results.json')
const PLAYWRIGHT_ARTIFACTS_DIR = resolve(ROOT_DIR, '.playwright-artifacts')
const PLAYWRIGHT_EVIDENCE_DIR = resolve(PLAYWRIGHT_ARTIFACTS_DIR, 'evidence')
// #18 (decision 2026-10-03-e2e-evidence-output, D5a): one run's summary, report and evidence stay artifacts. The
// summary lives at a FIXED path so a consumer (the monthly restore rehearsal) reads this run's list instead of
// guessing the latest report; an ordinary run never rewrites the tracked signoff or anything under docs/.
const FULL_SMOKE_DIR = fullSmokeDir(ROOT_DIR)
const FULL_SMOKE_SUMMARY_JSON = fullSmokeSummaryPath(ROOT_DIR)
const FULL_SMOKE_SUMMARY_MD = resolve(FULL_SMOKE_DIR, 'summary.md')
const FULL_SMOKE_REPORT_DIR = resolve(FULL_SMOKE_DIR, 'playwright-report')
// the report previews render into an artifact too (Codex R6 F1: the renderer's default target is tracked docs/)
const FULL_SMOKE_PREVIEW_DIR = resolve(PLAYWRIGHT_ARTIFACTS_DIR, 'full-smoke-previews')
const LOCAL_DEV_URL = String(process.env.FULL_SMOKE_LOCAL_URL || 'http://127.0.0.1:3002').trim()
const PROD_URL = String(process.env.FULL_SMOKE_PROD_URL || 'http://34.80.207.76').trim()
const VM_DASHBOARD_URL = String(
  process.env.FULL_SMOKE_VM_URL || 'https://35.236.155.62.sslip.io/agent-bridge/dashboard/'
).trim()
const VM_PROGRESS_URL = String(
  process.env.FULL_SMOKE_PROGRESS_URL ||
    'https://35.236.155.62.sslip.io/portfolio-report/progress.json'
).trim()
const SKIP_REMOTE_CHECKS = String(process.env.FULL_SMOKE_SKIP_REMOTE_CHECKS || '').trim() === '1'

function logStep(message) {
  console.log(`\n==> ${message}`)
}

function runCommand(command, args, extraEnv = {}) {
  const printable = [command, ...args].join(' ')
  logStep(printable)
  const result = spawnSync(command, args, {
    cwd: ROOT_DIR,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  })

  if (result.status !== 0) {
    throw new Error(`${printable} failed with exit code ${result.status ?? 'null'}`)
  }
}

function runCommandAllowFailure(command, args, extraEnv = {}) {
  const printable = [command, ...args].join(' ')
  logStep(printable)
  const result = spawnSync(command, args, {
    cwd: ROOT_DIR,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  })

  return {
    printable,
    status: result.status ?? 1,
  }
}

function curlStatus(url) {
  const status = execFileSync('curl', ['-sSL', '-o', '/dev/null', '-w', '%{http_code}', url], {
    cwd: ROOT_DIR,
    env: process.env,
    encoding: 'utf8',
  }).trim()

  if (status !== '200') {
    throw new Error(`curl ${url} returned HTTP ${status}`)
  }

  console.log(`HTTP 200 · ${url}`)
}

function curlJson(url) {
  const body = execFileSync('curl', ['-sSL', url], {
    cwd: ROOT_DIR,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  })

  let parsed
  try {
    parsed = JSON.parse(body)
  } catch (error) {
    throw new Error(`curl ${url} returned invalid JSON: ${error.message}`)
  }

  if (!Array.isArray(parsed.items)) {
    throw new Error(`curl ${url} JSON parsed but missing items[]`)
  }

  console.log(`JSON valid · ${url} · items=${parsed.items.length}`)
}

function getHttpStatus(url) {
  const result = spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', url], {
    cwd: ROOT_DIR,
    env: process.env,
    encoding: 'utf8',
  })

  return (result.stdout || '').trim() || '000'
}

function ensureLocalDevServer(url = LOCAL_DEV_URL) {
  const status = getHttpStatus(url)
  if (status === '200') {
    console.log(`local dev server ready · ${url}`)
    return
  }

  runCommand('bash', ['scripts/redeploy-local.sh'])

  const retryStatus = getHttpStatus(url)
  if (retryStatus !== '200') {
    throw new Error(`local dev server did not become healthy at ${url}`)
  }

  console.log(`local dev server bootstrapped · ${url}`)
}

function preparePlaywrightArtifacts() {
  rmSync(PLAYWRIGHT_RESULTS_DIR, { recursive: true, force: true })
  rmSync(PLAYWRIGHT_EVIDENCE_DIR, { recursive: true, force: true })
  // a previous run's summary must not be mistaken for this run's
  rmSync(FULL_SMOKE_DIR, { recursive: true, force: true })
  mkdirSync(PLAYWRIGHT_RESULTS_DIR, { recursive: true })
  mkdirSync(PLAYWRIGHT_ARTIFACTS_DIR, { recursive: true })
}

function collectPlaywrightSummary(node, summary = { total: 0, passed: 0, failed: 0, skipped: 0 }) {
  if (!node || typeof node !== 'object') return summary

  if (Array.isArray(node.tests)) {
    for (const test of node.tests) {
      const lastResult =
        [...(Array.isArray(test.results) ? test.results : [])]
          .reverse()
          .find((result) => typeof result?.status === 'string') || null
      const status = lastResult?.status || test.status || 'unknown'
      summary.total += 1
      if (status === 'passed' || status === 'flaky') summary.passed += 1
      else if (status === 'skipped') summary.skipped += 1
      else summary.failed += 1
    }
  }

  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      collectPlaywrightSummary(value, summary)
    }
  }

  return summary
}

function readPlaywrightEvidence() {
  if (!existsSync(PLAYWRIGHT_EVIDENCE_DIR)) {
    return {
      receipts: [],
      screenshots: [],
      screenshotPaths: [],
      consoleErrorCount: 0,
      ignoredPageErrorCount: 0,
      ignoredResponseErrorCount: 0,
    }
  }

  const receipts = []
  const screenshots = []
  const screenshotPaths = []
  let consoleErrorCount = 0
  let ignoredPageErrorCount = 0
  let ignoredResponseErrorCount = 0

  for (const fileName of readdirSync(PLAYWRIGHT_EVIDENCE_DIR).sort()) {
    if (!fileName.endsWith('.json')) continue
    const receiptPath = join(PLAYWRIGHT_EVIDENCE_DIR, fileName)
    const payload = JSON.parse(readFileSync(receiptPath, 'utf8'))
    const receipt = relative(ROOT_DIR, receiptPath)
    receipts.push(receipt)
    for (const shot of payload.screenshots || []) screenshots.push({ path: shot, receipt })
    screenshotPaths.push(...(payload.screenshots || []))
    consoleErrorCount += Number(payload.blockingErrorCount || 0)
    ignoredPageErrorCount += Number(payload.ignoredPageErrorCount || 0)
    ignoredResponseErrorCount += Number(payload.ignoredResponseErrorCount || 0)
  }

  screenshotPaths.sort()

  return {
    receipts,
    screenshots,
    screenshotPaths,
    consoleErrorCount,
    ignoredPageErrorCount,
    ignoredResponseErrorCount,
  }
}

function copyPlaywrightReport() {
  rmSync(FULL_SMOKE_REPORT_DIR, { recursive: true, force: true })
  mkdirSync(FULL_SMOKE_DIR, { recursive: true })
  cpSync(PLAYWRIGHT_RESULTS_DIR, FULL_SMOKE_REPORT_DIR, { recursive: true })
  return FULL_SMOKE_REPORT_DIR
}

function sourceSha() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT_DIR, encoding: 'utf8' }).trim()
}

/**
 * The run's machine-readable summary (fixed path) and a human one beside it — both artifacts. The tracked
 * `docs/release/internal-beta-signoff.md` is a historical record; publishing a new signoff is a separate, reviewed
 * archival step (decision D5b), not a side effect of running the smoke.
 */
function writeRunSummary({ runId, startedAt, summary, evidence, reportDir, playwrightStatus }) {
  mkdirSync(FULL_SMOKE_DIR, { recursive: true })
  const payload = {
    schema: FULL_SMOKE_SUMMARY_SCHEMA,
    runId,
    startedAt,
    sourceSha: sourceSha(),
    playwright: { ...summary, exitStatus: playwrightStatus },
    reportDir: relative(ROOT_DIR, reportDir),
    previewsDir: relative(ROOT_DIR, FULL_SMOKE_PREVIEW_DIR),
    receipts: evidence.receipts,
    screenshots: evidence.screenshots,
    consoleErrorCount: evidence.consoleErrorCount,
    ignoredPageErrorCount: evidence.ignoredPageErrorCount,
    ignoredResponseErrorCount: evidence.ignoredResponseErrorCount,
  }
  writeFileSync(FULL_SMOKE_SUMMARY_JSON, `${JSON.stringify(payload, null, 2)}\n`)
  const lines = [
    `# full-smoke ${runId}`,
    '',
    `- source: \`${payload.sourceSha}\``,
    `- Playwright: \`${summary.passed} passed / ${summary.failed} failed / ${summary.skipped} skipped / ${summary.total} total\``,
    `- console errors: \`${evidence.consoleErrorCount}\``,
    `- HTML report: \`${payload.reportDir}/index.html\``,
    '- screenshots (artifacts of this run):',
    ...evidence.screenshotPaths.map((path) => `  - \`${path}\``),
    '',
  ]
  writeFileSync(FULL_SMOKE_SUMMARY_MD, lines.join('\n'))
  return payload
}

try {
  const startedAt = new Date().toISOString()
  const runId = startedAt.replace(/[:.]/g, '')
  ensureLocalDevServer()

  runCommand('npm', ['run', 'verify:local'])
  runCommand('npm', ['run', 'build'])
  rmSync(FULL_SMOKE_PREVIEW_DIR, { recursive: true, force: true })
  runCommand('node', [
    'scripts/render-portfolio-report-previews.mjs',
    '--out',
    relative(ROOT_DIR, FULL_SMOKE_PREVIEW_DIR),
  ])

  if (!SKIP_REMOTE_CHECKS) {
    curlStatus(PROD_URL)
    curlStatus(VM_DASHBOARD_URL)
    curlJson(VM_PROGRESS_URL)
  }

  preparePlaywrightArtifacts()
  const playwrightRun = runCommandAllowFailure(
    'npx',
    ['playwright', 'test', 'tests/e2e', '--reporter=html,json'],
    {
      PLAYWRIGHT_HTML_OUTPUT_DIR: 'test-results',
      PLAYWRIGHT_HTML_OPEN: 'never',
      PLAYWRIGHT_JSON_OUTPUT_NAME: 'test-results/results.json',
    }
  )

  if (!existsSync(PLAYWRIGHT_RESULTS_JSON)) {
    throw new Error('playwright smoke did not produce test-results/results.json')
  }

  const playwrightJson = JSON.parse(readFileSync(PLAYWRIGHT_RESULTS_JSON, 'utf8'))
  const summary = collectPlaywrightSummary(playwrightJson)
  const evidence = readPlaywrightEvidence()
  const reportDir = copyPlaywrightReport()
  writeRunSummary({
    runId,
    startedAt,
    summary,
    evidence,
    reportDir,
    playwrightStatus: playwrightRun.status,
  })
  console.log(`full-smoke summary · ${relative(ROOT_DIR, FULL_SMOKE_SUMMARY_JSON)}`)

  if (playwrightRun.status !== 0) {
    throw new Error(`${playwrightRun.printable} failed with exit code ${playwrightRun.status}`)
  }

  console.log('\nfull smoke passed · ship gate may proceed to owner signoff')
} catch (error) {
  console.error(`\nfull smoke failed · halt ship\n${error.message}`)
  process.exit(1)
}
