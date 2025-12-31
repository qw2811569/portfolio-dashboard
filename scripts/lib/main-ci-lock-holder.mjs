// @ts-check
/** Internal flock child. The parent's stdin pipe is its lifetime; no stale PID lock. */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'

const [ready, release, abandoned, nonce, parentPid] = process.argv.slice(2)
if (!ready || !release || !abandoned || !nonce || !/^\d+$/.test(parentPid || ''))
  throw new Error('invalid internal lock holder invocation')
let finished = false
const released = () => {
  try {
    return readFileSync(release, 'utf8') === nonce
  } catch {
    return false
  }
}
function finish() {
  if (finished) return
  finished = true
  if (!released())
    appendFileSync(
      abandoned,
      `${JSON.stringify({ at: new Date().toISOString(), nonce, parentPid: Number(parentPid) })}\n`
    )
  for (const file of [ready, release]) {
    try {
      if (existsSync(file)) unlinkSync(file)
    } catch {
      /* parent already removed its private artifact */
    }
  }
  process.exit(0)
}
process.stdin.on('end', finish)
process.stdin.on('error', finish)
process.stdin.resume()
process.once('SIGTERM', finish)
process.once('SIGINT', finish)
// Observation only: start ticks distinguish a live process from a recycled PID.
function startTicks(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[19]
  } catch {
    return null
  }
}
writeFileSync(
  ready + '.tmp',
  JSON.stringify({
    nonce,
    parentPid: Number(parentPid),
    holderPid: process.pid,
    lockerPid: process.ppid,
    acquiredAt: Date.now(),
    lockerStartTicks: startTicks(process.ppid),
    holderStartTicks: startTicks(process.pid),
    parentStartTicks: startTicks(parentPid),
  }),
  { mode: 0o600 }
)
renameSync(ready + '.tmp', ready)
setInterval(() => {
  if (released()) finish()
}, 10)
