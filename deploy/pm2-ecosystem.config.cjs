const path = require('node:path')

// Derive RELEASE_ROOT from the file's own location (deploy/ → ..) so it works on any host
// regardless of where the repo is checked out. Previously hardcoded to my local path,
// which broke the VM webhook when pm2 reloaded without DEPLOY_REPO_DIR in the shell env.
const RELEASE_ROOT = process.env.DEPLOY_REPO_DIR || path.resolve(__dirname, '..')
const PM2_RUNTIME_ROOT = process.env.DEPLOY_RUNTIME_DIR || RELEASE_ROOT
const DEPLOY_SOURCE_REPO_DIR = process.env.DEPLOY_SOURCE_REPO_DIR || RELEASE_ROOT
const DEPLOY_ENV_DIR = process.env.DEPLOY_ENV_DIR || DEPLOY_SOURCE_REPO_DIR
const STORAGE_LOCAL_DATA_DIR =
  process.env.STORAGE_LOCAL_DATA_DIR || path.join(DEPLOY_SOURCE_REPO_DIR, 'data')
const AGENT_BRIDGE_DATA_ROOT =
  process.env.AGENT_BRIDGE_DATA_ROOT ||
  path.join(DEPLOY_SOURCE_REPO_DIR, 'agent-bridge-standalone', 'data')
const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || DEPLOY_SOURCE_REPO_DIR
const VM_PROJECT_PATH = process.env.VM_PROJECT_PATH || DEPLOY_SOURCE_REPO_DIR

module.exports = {
  apps: [
    {
      name: 'jcv-api',
      script: path.join(PM2_RUNTIME_ROOT, 'scripts', 'vercel-api-server.mjs'),
      cwd: PM2_RUNTIME_ROOT,
      interpreter: 'node',
      // #1125: the tracked-stocks shadow-write drain is per-process memory, so exactly one
      // fork-mode process with the default instance variable — explicit, not PM2's default
      // (pinned by tests/deploy/pm2-jcv-api-topology.test.mjs; the runtime guard in
      // scripts/vercel-api-server-topology.mjs refuses the shapes it can observe).
      exec_mode: 'fork',
      instances: 1,
      instance_var: 'NODE_APP_INSTANCE',
      autorestart: true,
      min_uptime: '30s',
      max_restarts: 5,
      watch: false,
      time: true,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: '3000',
        VERCEL_API_ROOT: path.join(RELEASE_ROOT, 'api'),
        EXPECTED_REPO_DIR: RELEASE_ROOT,
        DEPLOY_RUNTIME_DIR: PM2_RUNTIME_ROOT,
        LOAD_LOCAL_DOTENV: '1',
        DEPLOY_SOURCE_REPO_DIR,
        DEPLOY_ENV_DIR,
        STORAGE_LOCAL_DATA_DIR,
        WORKSPACE_ROOT,
        VM_PROJECT_PATH,
        APP_BUILD_SHA: process.env.APP_BUILD_SHA || '',
      },
    },
    {
      name: 'agent-bridge',
      script: path.join(PM2_RUNTIME_ROOT, 'agent-bridge-standalone', 'server.mjs'),
      cwd: PM2_RUNTIME_ROOT,
      interpreter: 'node',
      // #907: the bridge's auth limiter is process-memory, so exactly one fork-mode
      // process with the default instance variable (the values PM2 would default to,
      // made explicit and pinned by tests/deploy/pm2-agent-bridge-topology.test.mjs).
      exec_mode: 'fork',
      instances: 1,
      instance_var: 'NODE_APP_INSTANCE',
      autorestart: true,
      watch: false,
      time: true,
      min_uptime: '30s',
      max_restarts: 5,
      env: {
        NODE_ENV: 'production',
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_PORT: '9527',
        DEPLOY_RUNTIME_DIR: PM2_RUNTIME_ROOT,
        DEPLOY_SOURCE_REPO_DIR,
        DEPLOY_ENV_DIR,
        AGENT_BRIDGE_DATA_ROOT,
        STORAGE_LOCAL_DATA_DIR,
        WORKSPACE_ROOT,
        VM_PROJECT_PATH,
      },
    },
    {
      name: 'jcv-deploy-webhook',
      script: path.join(PM2_RUNTIME_ROOT, 'scripts', 'vm-deploy-webhook.mjs'),
      cwd: PM2_RUNTIME_ROOT,
      interpreter: 'node',
      autorestart: true,
      watch: false,
      time: true,
      min_uptime: '30s',
      max_restarts: 5,
      env: {
        NODE_ENV: 'production',
        WEBHOOK_HOST: '127.0.0.1',
        WEBHOOK_PORT: '3010',
        WEBHOOK_PATH: '/github/webhook',
        // RELEASE_ROOT is load-bearing: webhook boot reads .env.local from this release, and the
        // deploy script/ecosystem paths below must not follow /current during a swap.
        DEPLOY_REPO_DIR: RELEASE_ROOT,
        DEPLOY_RUNTIME_DIR: PM2_RUNTIME_ROOT,
        DEPLOY_SOURCE_REPO_DIR,
        DEPLOY_ENV_DIR,
        DEPLOY_BRANCH: 'main',
        DEPLOY_DIST_SOURCE_DIR: 'dist',
        DEPLOY_TARGET_ROOT: '/var/www/app',
        ATOMIC_DEPLOY_SCRIPT: path.join(RELEASE_ROOT, 'scripts', 'vm-atomic-deploy.sh'),
        PM2_ECOSYSTEM: path.join(RELEASE_ROOT, 'deploy', 'pm2-ecosystem.config.cjs'),
        PM2_ONLY: 'jcv-api,agent-bridge,jcv-deploy-webhook',
        // R31+1: NODE_ENV=production above makes npm 8+ omit devDependencies on `npm ci`,
        // and pm2 had cached an older `DEPLOY_INSTALL_COMMAND=npm install --ignore-scripts`
        // which compounded the issue (dev deps never installed → vite missing → build failed
        // silently → `dist/` stayed stale → user saw R31 bug-fix UI for 2 days). Pin the
        // install command here so dev deps (vite / @vitejs/plugin-react / vitest) are always
        // installed before `npm run build`.
        // 2026-11-26: switched back to `npm ci --include=dev`. `npm install` re-sorts
        // package-lock.json whenever its root devDependencies are out of npm's order
        // (#1496 appended two entries), and vm-deploy-release refuses a build that mutated
        // a tracked file — every deploy from 2026-10-22 to 2026-11-25 (137 runs) failed with
        // "build mutated exact-SHA tracked input: M package-lock.json". `npm ci` never
        // writes the lockfile. The earlier concern (optional per-OS binaries) does not
        // reproduce: CI's Linux runners install this lockfile with `npm ci` on every run.
        DEPLOY_INSTALL_COMMAND: 'npm ci --include=dev --no-audit --no-fund',
      },
    },
  ],
}
