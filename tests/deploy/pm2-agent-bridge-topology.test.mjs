// @ts-check
/**
 * #907 — the bridge's in-memory auth limiter is only a limiter while ONE bridge process
 * serves the port. `server/process-topology.mjs` refuses the two topologies the process can
 * observe (a Node cluster worker, a default-named PM2 fork instance ≥ 1). A PM2 `instance_var`
 * rename is NOT observable from inside, so the deploy config is pinned here to the
 * default-named single fork instance instead; changing this shape must change the limiter
 * first. A second bridge under ANOTHER supervisor is out of reach of both the guard and this
 * pin — a residual limitation the README documents, not something this file guards.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ecosystemPath = path.join(repoRoot, 'deploy', 'pm2-ecosystem.config.cjs')

function loadAgentBridgeApp() {
  const output = execFileSync(
    process.execPath,
    ['-e', `console.log(JSON.stringify(require(${JSON.stringify(ecosystemPath)}).apps))`],
    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env } }
  )
  const apps = JSON.parse(output)
  const app = apps.find((entry) => entry.name === 'agent-bridge')
  if (!app) throw new Error('agent-bridge app missing from deploy/pm2-ecosystem.config.cjs')
  return app
}

describe('PM2 agent-bridge topology (#907)', () => {
  it('runs agent-bridge as a single fork-mode process with the default instance variable', () => {
    const app = loadAgentBridgeApp()
    // Explicit, not defaulted (Codex R1): the contract must be visible in the file that
    // deploy drift would edit, not implied by PM2's defaults.
    expect(app.exec_mode).toBe('fork')
    expect(app.instances).toBe(1)
    // the runtime guard reads NODE_APP_INSTANCE; a rename would blind it.
    expect(app.instance_var).toBe('NODE_APP_INSTANCE')
    expect(app.env?.NODE_APP_INSTANCE).toBeUndefined()
  })

  it('documents that PM2 auto-restarts the bridge (a restart resets the in-memory limiter)', () => {
    const app = loadAgentBridgeApp()
    // The README threat model says any restart — operator or autorestart after a crash —
    // clears every lockout. Keep the config and the doc telling the same story.
    expect(app.autorestart).toBe(true)
  })
})
