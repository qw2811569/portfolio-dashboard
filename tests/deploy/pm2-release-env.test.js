// @ts-check

import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ecosystemPath = path.join(repoRoot, 'deploy', 'pm2-ecosystem.config.cjs')

function loadApps(env) {
  const childEnv = { ...process.env }
  for (const [name, value] of Object.entries(env)) {
    if (value == null) delete childEnv[name]
    else childEnv[name] = value
  }
  const output = execFileSync(
    process.execPath,
    ['-e', `console.log(JSON.stringify(require(${JSON.stringify(ecosystemPath)}).apps))`],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: childEnv,
    }
  )
  return JSON.parse(output)
}

describe('PM2 release cwd environment', () => {
  it('keeps PM2 runtime identity on /current while release code roots stay absolute', () => {
    const release = '/var/www/app/releases/release-a'
    const runtime = '/var/www/app/current'
    const source = '/home/chenkuichen/app/portfolio-dashboard'
    const apps = loadApps({
      DEPLOY_REPO_DIR: release,
      DEPLOY_RUNTIME_DIR: runtime,
      DEPLOY_SOURCE_REPO_DIR: source,
      DEPLOY_ENV_DIR: source,
      STORAGE_LOCAL_DATA_DIR: '',
      AGENT_BRIDGE_DATA_ROOT: '',
      WORKSPACE_ROOT: '',
      VM_PROJECT_PATH: '',
    })
    const api = apps.find((app) => app.name === 'jcv-api')
    const bridge = apps.find((app) => app.name === 'agent-bridge')
    const webhook = apps.find((app) => app.name === 'jcv-deploy-webhook')

    expect(api).toMatchObject({
      cwd: runtime,
      script: path.join(runtime, 'scripts', 'vercel-api-server.mjs'),
      env: {
        VERCEL_API_ROOT: path.join(release, 'api'),
        EXPECTED_REPO_DIR: release,
        DEPLOY_RUNTIME_DIR: runtime,
        DEPLOY_SOURCE_REPO_DIR: source,
        DEPLOY_ENV_DIR: source,
        STORAGE_LOCAL_DATA_DIR: path.join(source, 'data'),
        WORKSPACE_ROOT: source,
        VM_PROJECT_PATH: source,
      },
    })
    expect(bridge).toMatchObject({
      cwd: runtime,
      script: path.join(runtime, 'agent-bridge-standalone', 'server.mjs'),
      env: {
        DEPLOY_RUNTIME_DIR: runtime,
        DEPLOY_ENV_DIR: source,
        DEPLOY_SOURCE_REPO_DIR: source,
        AGENT_BRIDGE_DATA_ROOT: path.join(source, 'agent-bridge-standalone', 'data'),
        STORAGE_LOCAL_DATA_DIR: path.join(source, 'data'),
        WORKSPACE_ROOT: source,
        VM_PROJECT_PATH: source,
      },
    })
    expect(webhook).toMatchObject({
      cwd: runtime,
      script: path.join(runtime, 'scripts', 'vm-deploy-webhook.mjs'),
      env: {
        DEPLOY_REPO_DIR: release,
        DEPLOY_RUNTIME_DIR: runtime,
        ATOMIC_DEPLOY_SCRIPT: path.join(release, 'scripts', 'vm-atomic-deploy.sh'),
        PM2_ECOSYSTEM: path.join(release, 'deploy', 'pm2-ecosystem.config.cjs'),
      },
    })
  })

  it('preserves explicit canary roots and keeps legacy cwd path identities unchanged', () => {
    const source = '/home/chenkuichen/app/portfolio-dashboard'
    const canaryApps = loadApps({
      DEPLOY_REPO_DIR: '/var/www/app/releases/canary',
      DEPLOY_SOURCE_REPO_DIR: source,
      STORAGE_LOCAL_DATA_DIR: '/var/lib/jcv-deploy/canary/api-data',
      AGENT_BRIDGE_DATA_ROOT: '/var/lib/jcv-deploy/canary/bridge-data',
      WORKSPACE_ROOT: source,
      VM_PROJECT_PATH: source,
    })
    expect(canaryApps.find((app) => app.name === 'jcv-api').env.STORAGE_LOCAL_DATA_DIR).toBe(
      '/var/lib/jcv-deploy/canary/api-data'
    )
    expect(canaryApps.find((app) => app.name === 'agent-bridge').env.AGENT_BRIDGE_DATA_ROOT).toBe(
      '/var/lib/jcv-deploy/canary/bridge-data'
    )

    const legacyApps = loadApps({
      DEPLOY_REPO_DIR: source,
      DEPLOY_RUNTIME_DIR: null,
      DEPLOY_SOURCE_REPO_DIR: source,
      DEPLOY_ENV_DIR: '',
      STORAGE_LOCAL_DATA_DIR: '',
      AGENT_BRIDGE_DATA_ROOT: '',
      WORKSPACE_ROOT: '',
      VM_PROJECT_PATH: '',
    })
    const legacyApi = legacyApps.find((app) => app.name === 'jcv-api')
    const legacyBridge = legacyApps.find((app) => app.name === 'agent-bridge')
    const legacyWebhook = legacyApps.find((app) => app.name === 'jcv-deploy-webhook')
    expect(legacyApi.cwd).toBe(source)
    expect(legacyApi.script).toBe(path.join(source, 'scripts', 'vercel-api-server.mjs'))
    expect(legacyApi.env.VERCEL_API_ROOT).toBe(path.join(source, 'api'))
    expect(legacyApi.env.EXPECTED_REPO_DIR).toBe(source)
    expect(legacyApi.env.STORAGE_LOCAL_DATA_DIR).toBe(path.join(source, 'data'))
    expect(legacyApi.env.WORKSPACE_ROOT).toBe(source)
    expect(legacyBridge.env.AGENT_BRIDGE_DATA_ROOT).toBe(
      path.join(source, 'agent-bridge-standalone', 'data')
    )
    expect(legacyBridge.env.WORKSPACE_ROOT).toBe(source)
    expect(legacyBridge.env.VM_PROJECT_PATH).toBe(source)
    expect(legacyBridge.cwd).toBe(source)
    expect(legacyBridge.script).toBe(path.join(source, 'agent-bridge-standalone', 'server.mjs'))
    expect(legacyWebhook.cwd).toBe(source)
    expect(legacyWebhook.script).toBe(path.join(source, 'scripts', 'vm-deploy-webhook.mjs'))
    expect(legacyWebhook.env.DEPLOY_REPO_DIR).toBe(source)
  })
})
