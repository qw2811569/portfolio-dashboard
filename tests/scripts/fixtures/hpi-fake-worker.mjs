// Scripted stand-in for api/_lib/hpi-runner/worker.js in the supervisor tests. It speaks only the IPC
// protocol (§3.7 B / G): no store, no credential. Behaviour comes from env:
//   HPI_FAKE_STEPS    JSON array of steps for the worker role:
//                       { frame: { type, stage, payload } }   send one frame (seq / at / runId filled in)
//                       { raw: <any> }                        send exactly this value
//                       { waitAck: true }                     block until a scope_accepted control message
//                       { hang: true }                        stop here (keeps the event loop alive)
//                       { socket: "host:port" }               open a TCP socket and keep it (a pending auth request)
//                       { exitCode: n }                       set process.exitCode and let the process end
//   HPI_FAKE_ROSTER   JSON for the enumerate role: { roster, error } | { raw } | { hang: true } | { silent: true }
//   HPI_FAKE_ON_TERM  'ignore' (default: keep running) | 'exit' (leave at once)
//   HPI_FAKE_PID_DIR  directory where each role writes <role>.pid, for out-of-process checks
//   HPI_FAKE_LOG      file that receives `<role>:sent:<type>` and `worker:recv:<type>` lines, in order
//   HPI_FAKE_STDOUT_NOISE '1' ⇒ each role writes one line to its own stdout at start
import { appendFileSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const argv = process.argv.slice(2)
const arg = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? null : argv[index + 1]
}
const role = arg('--role') === 'enumerate' ? 'enumerator' : 'worker'
const runId = arg('--run-id')
if (process.env.HPI_FAKE_PID_DIR)
  writeFileSync(path.join(process.env.HPI_FAKE_PID_DIR, `${role}.pid`), String(process.pid))
if (process.env.HPI_FAKE_ENV_DIR) {
  const { getFinMindGovernorState } = await import('../../../api/_lib/finmind-governor.js')
  writeFileSync(
    path.join(process.env.HPI_FAKE_ENV_DIR, `${role}.env.json`),
    JSON.stringify({
      FINMIND_HOURLY_CAP: process.env.FINMIND_HOURLY_CAP ?? null,
      governorCapacity: getFinMindGovernorState().capacity,
    })
  )
}
// a child that writes to its own stdout must never reach the supervisor's journal stream
if (process.env.HPI_FAKE_STDOUT_NOISE === '1') process.stdout.write(`NOISE from ${role}\n`)

const keepAlive = () => setInterval(() => {}, 1 << 30)
/** resolve once the message is handed to the OS, so a following disconnect cannot drop it */
const send = (message) =>
  new Promise((resolve, reject) =>
    process.send(message, (error) => {
      if (error) return reject(error)
      if (process.env.HPI_FAKE_LOG)
        appendFileSync(process.env.HPI_FAKE_LOG, `${role}:sent:${message?.type ?? 'roster'}\n`)
      resolve()
    })
  )
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'])
  process.on(signal, () => {
    if (process.env.HPI_FAKE_ON_TERM === 'exit') process.exit(143)
  })

if (role === 'enumerator') {
  const spec = JSON.parse(process.env.HPI_FAKE_ROSTER || '{"roster":["me"],"error":null}')
  if (spec.hang) keepAlive()
  else if (spec.silent) process.exitCode = 0
  else if (Object.hasOwn(spec, 'raw')) await send(spec.raw)
  else await send({ schema: 'hpi-ipc-roster-v1', runId, roster: spec.roster, error: spec.error })
} else {
  const steps = JSON.parse(process.env.HPI_FAKE_STEPS || '[]')
  let seq = 0
  let acked = false
  let resolveAck = () => {}
  process.on('message', (message) => {
    if (process.env.HPI_FAKE_LOG)
      appendFileSync(process.env.HPI_FAKE_LOG, `worker:recv:${message?.type}\n`)
    if (message?.type === 'scope_accepted') {
      acked = true
      resolveAck()
    }
  })
  const sockets = []
  for (const step of steps) {
    if (step.frame) {
      seq += 1
      const { type, stage, payload } = step.frame
      await send({
        schema: 'hpi-ipc-frame-v1',
        type,
        runId,
        seq,
        stage,
        at: new Date().toISOString(),
        payload: payload === '$runId' ? runId : fillRunId(payload),
      })
    } else if (Object.hasOwn(step, 'raw')) {
      seq += 1
      await send(step.raw)
    } else if (step.waitAck) {
      // the ack may already be here (it can overtake the send callback under load)
      if (!acked)
        await new Promise((resolve) => {
          resolveAck = resolve
        })
    } else if (step.socket) {
      const [host, port] = step.socket.split(':')
      sockets.push(net.connect(Number(port), host))
    } else if (step.hang) {
      keepAlive()
      break
    } else if (Object.hasOwn(step, 'exitCode')) {
      process.exitCode = step.exitCode
      process.disconnect()
      break
    }
  }
}

/** terminal payloads are journal receipts; the test cannot know the runId in advance */
function fillRunId(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  return Object.hasOwn(value, 'runId') && value.runId === '$runId' ? { ...value, runId } : value
}
