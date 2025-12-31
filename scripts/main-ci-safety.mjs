#!/usr/bin/env node
// @ts-check
/** Independent watch; the operator switches the runner only after both policy PRs land. */
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import {
  assertSafetyDependencies,
  heartbeat,
  initState,
  loadState,
  reconcileState,
  repinState,
  resumeState,
  tick,
} from './lib/main-ci-safety.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    state: { type: 'string' },
    repo: { type: 'string' },
    baseline: { type: 'string' },
    'rollback-root': { type: 'string' },
    once: { type: 'boolean', default: false },
    'lease-held': { type: 'boolean', default: false },
    'ack-journal': { type: 'string' },
    'expect-tool-digest': { type: 'string' },
  },
})
const path = values.state && resolve(values.state)
if (!path) throw new Error('--state is required; never use an implicit per-worktree journal')
const mode = positionals[0]
if (mode === 'init') {
  if (!values.repo || !values.baseline || !values['rollback-root'])
    throw new Error('init needs --repo --baseline --rollback-root')
  console.log(
    JSON.stringify(initState(path, values.repo, values.baseline, values['rollback-root']))
  )
} else if (mode === 'status') {
  console.log(JSON.stringify(loadState(path), null, 2))
} else if (mode === 'reconcile') {
  const result = reconcileState(path, values['ack-journal'])
  console.log(JSON.stringify(result, null, 2))
  if (!result.proved) process.exitCode = 1
} else if (mode === 'repin') {
  console.log(
    JSON.stringify(repinState(path, values['ack-journal'], values['expect-tool-digest']), null, 2)
  )
} else if (mode === 'resume') {
  console.log(JSON.stringify(resumeState(path, values['ack-journal']), null, 2))
} else if (mode === 'watch') {
  if (!values['lease-held']) {
    const child = spawn(
      'flock',
      [
        '--nonblock',
        `${path}.watch-lock`,
        process.execPath,
        fileURLToPath(import.meta.url),
        'watch',
        '--state',
        path,
        '--lease-held',
        ...(values.once ? ['--once'] : []),
      ],
      { stdio: 'inherit' }
    )
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => child.kill(signal))
    process.exitCode = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => done(code ?? 1))
    })
  } else {
    assertSafetyDependencies()
    do {
      const state = tick(path)
      heartbeat(path, state)
      console.log(
        JSON.stringify({
          phase: state.phase,
          baseline: state.baseline,
          at: new Date().toISOString(),
        })
      )
      if (values.once) break
      await new Promise((done) => setTimeout(done, 30_000))
    } while (true)
  }
} else {
  throw new Error(
    'usage: main-ci-safety.mjs init|watch|status|resume|reconcile|repin --state <absolute path>'
  )
}
