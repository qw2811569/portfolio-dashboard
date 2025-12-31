import { readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createOfficialCollector } from '../api/_lib/valuation-raw-ledger.js'
import { runOfficialBackfill } from '../api/_lib/valuation-official-backfill.js'
import { humanDate } from '../api/_lib/valuation-official-b1.js'

export async function runOfflineCli(args) {
  const options = new Map()
  for (let i = 0; i < args.length; i += 2) {
    if (!['--offline', '--ledger', '--report', '--max-days'].includes(args[i]) || !args[i + 1] || options.has(args[i])) throw new Error('invalid-cli-options')
    options.set(args[i], args[i + 1])
  }
  if (!options.has('--offline') || !options.has('--ledger') || !options.has('--report')) throw new Error('offline-bundle-ledger-report-required')
  const bundlePath = resolve(options.get('--offline'))
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8'))
  if (bundle.synthetic !== true) throw new Error('only-synthetic-offline-bundle-authorized')
  const root = resolve(options.get('--ledger'))
  const collector = createOfficialCollector({ root, transport: async (request) => {
    const response = bundle.responses.find((entry) => entry.market === request.market && entry.kind === request.kind && entry.date === request.date)
    if (!response) throw new Error('fixture-response-missing')
    const path = resolve(dirname(bundlePath), response.file)
    if (relative(dirname(bundlePath), path).startsWith('..')) throw new Error('fixture-path-outside-bundle')
    return { bytes: await readFile(path), httpStatus: response.httpStatus, evidence: response.evidence }
  } })
  const maxDays = options.has('--max-days') ? Number(options.get('--max-days')) : Infinity
  const report = await runOfficialBackfill({ ...bundle, collector, root, maxDays })
  await writeFile(resolve(options.get('--report')), JSON.stringify(report, null, 2) + '\n')
  for (const attempt of report.attempts) process.stdout.write(`${humanDate(attempt.date)} ${attempt.status}\n`)
  process.stdout.write(`receipt=${report.receiptId} coverageComplete=${report.coverageComplete}\n`)
  return report
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runOfflineCli(process.argv.slice(2)).then((report) => { if (!report.coverageComplete) process.exitCode = 2 }).catch((error) => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  })
}
