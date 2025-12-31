// @ts-check
/**
 * agent-bridge startup detection (2026-07-16).
 *
 * PM2 6.0.14 fork mode spawns `node .../ProcessContainerFork.js`, which overwrites process.title to
 * "node <script>" (all that /proc/<pid>/cmdline then shows — the source that misled the first fix)
 * and loads the real entry via `import(process.env.pm_exec_path)`. So inside server.mjs argv[1] is
 * the WRAPPER, not our script; pm_exec_path is the reliable "what PM2 was told to run" signal.
 * Verified on jcv-dev: the agent-bridge environ had pm_exec_path=…/server.mjs.
 *
 * These drive the exported pure predicate with injected shapes — no re-implementation of the logic.
 */
import path from 'node:path'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import { describe, expect, it } from 'vitest'

import {
  isMainModule,
  resolveLaunchEntry,
  SERVER_ENTRY_FILE,
} from '../../agent-bridge-standalone/server/config.mjs'

const NODE = '/usr/bin/node'
const PM2_FORK_WRAPPER = '/home/chenkuichen/.npm-global/lib/node_modules/pm2/lib/ProcessContainerFork.js'

describe('agent-bridge · isMainModule / resolveLaunchEntry', () => {
  it('real PM2 fork shape (argv[1]=ProcessContainerFork.js, pm_exec_path=entry) → main', () => {
    // The exact production shape Codex reproduced against PM2 v6.0.14 source + the jcv-dev environ.
    const opts = { argv: [NODE, PM2_FORK_WRAPPER], pmExecPath: SERVER_ENTRY_FILE }
    expect(resolveLaunchEntry(opts)).toBe(SERVER_ENTRY_FILE)
    // The whole bug: argv[1] is the wrapper. Trusting argv[1] blindly leaves this false → 9527 dead.
    expect(isMainModule(opts)).toBe(true)
  })

  it('normal `node server.mjs` (and spawn) → main', () => {
    const opts = { argv: [NODE, SERVER_ENTRY_FILE], pmExecPath: undefined }
    expect(isMainModule(opts)).toBe(true)
  })

  it('PM2 literal /current entry matches the ESM real release entry', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'agent-bridge-current-'))
    const current = path.join(root, 'current')
    const repoRoot = path.resolve(path.dirname(SERVER_ENTRY_FILE), '..')
    try {
      await symlink(repoRoot, current, 'dir')
      const pmExecPath = path.join(current, 'agent-bridge-standalone', 'server.mjs')
      expect(pmExecPath).not.toBe(SERVER_ENTRY_FILE)
      expect(
        isMainModule({ argv: [NODE, PM2_FORK_WRAPPER], pmExecPath })
      ).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('imported by a test runner (argv[1]=vitest, no PM2 wrapper) → NOT main', () => {
    // An ESM import must never auto-start the server on 9527.
    const opts = { argv: [NODE, '/repo/node_modules/vitest/vitest.mjs'], pmExecPath: undefined }
    expect(isMainModule(opts)).toBe(false)
  })

  it('pm_exec_path is only trusted inside the PM2 wrapper, not for an arbitrary launcher', () => {
    // A non-PM2 launcher whose argv[1] is some other script must NOT be hijacked to main just because
    // a stray pm_exec_path is in the environment.
    const opts = {
      argv: [NODE, '/repo/scripts/some-other-launcher.mjs'],
      pmExecPath: SERVER_ENTRY_FILE,
    }
    expect(resolveLaunchEntry(opts)).toBe('/repo/scripts/some-other-launcher.mjs')
    expect(isMainModule(opts)).toBe(false)
  })

  it('PM2 wrapper but pm_exec_path points at a different app → NOT main (a sibling PM2 process)', () => {
    const other = path.join(path.dirname(SERVER_ENTRY_FILE), 'workers', 'tw-events-worker.mjs')
    const opts = { argv: [NODE, PM2_FORK_WRAPPER], pmExecPath: other }
    expect(isMainModule(opts)).toBe(false)
  })

  it('no argv[1] and no pm_exec_path → NOT main (no false positive)', () => {
    expect(resolveLaunchEntry({ argv: [NODE], pmExecPath: undefined })).toBe(null)
    expect(isMainModule({ argv: [NODE], pmExecPath: undefined })).toBe(false)
    expect(isMainModule({ argv: [], pmExecPath: undefined })).toBe(false)
  })

  it('no argv[1] but a LEAKED pm_exec_path → still NOT main (env alone is not trusted)', () => {
    // `node --eval ''` / REPL has argv=[execPath]. An inherited pm_exec_path from an unrelated PM2
    // process must NOT hijack this to main. Only a real wrapper identity in argv[1] justifies it.
    expect(resolveLaunchEntry({ argv: [NODE], pmExecPath: SERVER_ENTRY_FILE })).toBe(null)
    expect(isMainModule({ argv: [NODE], pmExecPath: SERVER_ENTRY_FILE })).toBe(false)
  })

  // Every wrapper basename in PM2_WRAPPER_BASENAMES must resolve via pm_exec_path — otherwise a
  // member is dead code (removing it wouldn't red any test). fork today, cluster/Bun forward-compat.
  it.each([
    ['fork', 'ProcessContainerFork.js'],
    ['fork+bun', 'ProcessContainerForkBun.js'],
    ['cluster', 'ProcessContainer.js'],
    ['cluster+bun', 'ProcessContainerBun.js'],
  ])('PM2 %s wrapper (%s) resolves via pm_exec_path', (_mode, wrapperName) => {
    const wrapper = `/home/chenkuichen/.npm-global/lib/node_modules/pm2/lib/${wrapperName}`
    expect(isMainModule({ argv: [NODE, wrapper], pmExecPath: SERVER_ENTRY_FILE })).toBe(true)
  })
})
