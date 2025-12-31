import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { fixtureNow } from '../snapshot-http-outcome/io.mjs'
const root = process.env.SNAPSHOT_HTTP_WITNESS_ROOT
const { runServerHealthReport } = await import('../../../scripts/server-health-report.mjs')
const healthOptions = {
  now: new Date(fixtureNow),
  outputDir: path.join(root, 'health'),
  writeFiles: false,
  // Default readMarker is deliberately NOT replaced: real readLastSuccessMarker.
  fetchImpl: async () => new Response('unavailable', { status: 503 }),
  runCommand: async () => ({ ok: true, stdout: '[]', stderr: '', exitCode: 0 }),
  readdir: async () => [],
  stat: async () => ({ mtimeMs: Date.now() }),
  statfs: async () => ({ blocks: 100, bfree: 60, bavail: 60, bsize: 4096 }),
  readChipsCorrectnessArtifact: async () => null,
  webhookRetryDelaysMs: [],
  env: {},
}
const { report } = await runServerHealthReport(healthOptions)
writeFileSync(path.join(root, 'health.json'), JSON.stringify(report))

const { runDeepScan } = await import('../../../scripts/deep-scan.mjs')
const { report: deepScan } = await runDeepScan({
  now: new Date(fixtureNow),
  writeFiles: false,
  targets: [
    { name: 'fixture', apiOrigin: 'http://localhost:3002', publicOrigin: 'http://localhost:3002' },
  ],
  // Same IO configuration; deep-scan still calls real health runner/readMarker.
  serverHealthRunner: (options) => runServerHealthReport({ ...healthOptions, ...options }),
  fetchImpl: healthOptions.fetchImpl,
  runCommand: healthOptions.runCommand,
  retryDelayMs: 0,
  maxAttempts: 1,
})
writeFileSync(path.join(root, 'deep-scan.json'), JSON.stringify(deepScan))
