// Helper child process for cron-lock.race.test.js · invoked via child_process.fork.
// Not a vitest test file (the `.race-child.mjs` suffix prevents auto-discovery).
import { acquireLock } from '../../../api/_lib/cron-lock.js'

const opts = JSON.parse(process.argv[2] || '{}')

process.send?.({ status: 'ready', pid: process.pid })

process.on('message', (message) => {
  if (message?.type === 'finish') {
    process.exit(0)
  }
  if (message?.type !== 'start') return

  acquireLock(opts.name, { ttlMs: opts.ttlMs || 5000 })
    .then((handle) => {
      process.send?.({
        status: 'acquired',
        token: handle.token,
        pid: process.pid,
      })
    })
    .catch((err) => {
      process.send?.({
        status: 'locked',
        code: err?.code || 'unknown',
        message: String(err?.message || ''),
      })
    })
})
