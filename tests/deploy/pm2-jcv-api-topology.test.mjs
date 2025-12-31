// @ts-check
/**
 * #1125 — the tracked-stocks shadow-write drain keeps its per-key slot in process memory,
 * so its convergence guarantee holds only while ONE jcv-api process writes a key.
 * `scripts/vercel-api-server-topology.mjs` refuses the two topologies the process can
 * observe (a Node cluster worker, a default-named PM2 fork instance ≥ 1). A PM2
 * `instance_var` rename is NOT observable from inside, so the deploy config is pinned here
 * to the default-named single fork instance — the same contract the bridge carries for
 * #907 (tests/deploy/pm2-agent-bridge-topology.test.mjs). A second API process under
 * ANOTHER supervisor or VM is out of reach of both the guard and this pin (decision §2.2:
 * that needs shared-store per-key fencing, not claimed by this PR).
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ecosystemPath = path.join(repoRoot, 'deploy', 'pm2-ecosystem.config.cjs')

function loadJcvApiApp() {
  const output = execFileSync(
    process.execPath,
    ['-e', `console.log(JSON.stringify(require(${JSON.stringify(ecosystemPath)}).apps))`],
    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env } }
  )
  const apps = JSON.parse(output)
  const app = apps.find((entry) => entry.name === 'jcv-api')
  if (!app) throw new Error('jcv-api app missing from deploy/pm2-ecosystem.config.cjs')
  return app
}

describe('PM2 jcv-api topology (#1125)', () => {
  it('runs jcv-api as a single fork-mode process with the default instance variable', () => {
    const app = loadJcvApiApp()
    // Explicit, not defaulted (Codex R26): the contract must be visible in the file that
    // deploy drift would edit, not implied by PM2's defaults.
    expect(app.exec_mode).toBe('fork')
    expect(app.instances).toBe(1)
    // the runtime guard reads NODE_APP_INSTANCE; a rename would blind it.
    expect(app.instance_var).toBe('NODE_APP_INSTANCE')
    expect(app.env?.NODE_APP_INSTANCE).toBeUndefined()
  })

  it('boots the guarded entry (the topology gate lives in the script PM2 starts)', () => {
    const app = loadJcvApiApp()
    expect(path.basename(app.script)).toBe('vercel-api-server.mjs')
  })
})
