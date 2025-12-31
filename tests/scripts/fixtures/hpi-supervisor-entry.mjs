// Test entry for the supervisor subprocess witnesses: the real `runSupervisor`, with the scripted fake worker
// (hpi-fake-worker.mjs), shrunk timings and an injected policy resolver. Everything else — signal handling,
// stdout as the only journal writer, child reaping, the exit code — is the production code path.
//   HPI_TEST_TIMINGS  JSON of TIMINGS overrides
//   HPI_TEST_POLICY   JSON map portfolioId → policy id (absent ⇒ unmapped)
//   HPI_TEST_ACCEPT_LOG  file that gets one line per frame type the supervisor accepted
//   HPI_TEST_REAL_WORKER '1' ⇒ fork api/_lib/hpi-runner/worker.js instead of the fake
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { tokenGatedTimers } from './hpi-token-gated-timers.mjs'

import { TIMINGS, runSupervisor } from '../../../scripts/compute-holdings-price-index.mjs'

const timings = { ...TIMINGS, ...JSON.parse(process.env.HPI_TEST_TIMINGS || '{}') }
const policy = JSON.parse(process.env.HPI_TEST_POLICY || '{}')

// The first timeout in runSupervisor is the auth watchdog (immediately after fork).
// W12 alone opts in; the real-worker witness below verifies that this callback still emits
// the exact auth terminal. No production timer or other subprocess witness is changed.
const gated =
  process.env.HPI_TEST_TOKEN_GATE === '1'
    ? tokenGatedTimers(
        { setTimeout, clearTimeout },
        () => {
          process.send({ type: 'hpi-w12-auth-armed' })
        },
        timings.authWatchdogMs
      )
    : null
const openGate = (message) => {
  if (message?.type === 'hpi-w12-token-observed') gated?.open()
}
if (gated) {
  if (!process.send) throw new Error('W12 token gate requires an IPC observer')
  process.on('message', openGate)
}

runSupervisor({
  ...(gated ? { timers: gated } : {}),
  // HPI_TEST_REAL_WORKER=1: keep the production worker path (W12 runs the real worker)
  ...(process.env.HPI_TEST_REAL_WORKER === '1'
    ? {}
    : { workerPath: fileURLToPath(new URL('./hpi-fake-worker.mjs', import.meta.url)) }),
  timings,
  resolvePolicyId: (pid) => policy[pid] ?? null,
  onAccept: (type) => {
    if (process.env.HPI_TEST_ACCEPT_LOG)
      appendFileSync(process.env.HPI_TEST_ACCEPT_LOG, `${type}\n`)
  },
}).then(
  (code) => {
    process.removeListener('message', openGate)
    if (gated && process.connected) process.disconnect()
    process.exitCode = code
  },
  (error) => {
    process.stderr.write(`entry failure: ${error?.stack ?? error}\n`)
    process.removeListener('message', openGate)
    if (gated && process.connected) process.disconnect()
    process.exitCode = 99
  }
)
