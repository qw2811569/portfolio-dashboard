import { describe, it, expect, vi } from 'vitest'
import { loadVmRuntimeEnvironment } from '../../../scripts/lib/publish-shared-research-vm.mjs'

describe('publisher actual runtime environment boundary', () => {
  const releaseDir = '/var/www/app/releases/approved'
  // Real `pm2 jlist` shape: the ecosystem config's `env:{...}` block (deploy/pm2-ecosystem.config.cjs)
  // is flattened directly onto pm2_env, e.g. `pm2_env.DEPLOY_ENV_DIR` — never nested under a
  // `pm2_env.env` sub-object. scripts/vm-deploy-release.mjs:187 and
  // scripts/server-health-report.mjs:502 both read it this way against the live box.
  function fixture() {
    const app = { name: 'jcv-api', pm2_env: { status: 'online', pm_cwd: '/var/www/app/current',
      DEPLOY_ENV_DIR: '/home/example/source' } }
    // loadEnv stands in for the real loadDotEnvLocal reading the release's actual .env.local —
    // that dotenv file, not anything on pm2_env, is where STORAGE_PRIMARY_RESEARCH actually
    // comes from on the live box (confirmed live-ssh: PM2's own env never lists it directly).
    const loadEnv = vi.fn(({ env }) => { env.STORAGE_PRIMARY_RESEARCH = 'gcs' })
    const options = { releaseDir, cwd: releaseDir, env: {},
      realpath: vi.fn(() => releaseDir), exists: vi.fn(() => true),
      exec: vi.fn(() => JSON.stringify([app])), loadEnv }
    return { app, options }
  }
  it('loads the PM2 environment directory, not the immutable release directory', () => {
    const {options} = fixture()
    expect(loadVmRuntimeEnvironment(options).envDir).toBe('/home/example/source')
    expect(options.loadEnv).toHaveBeenCalledWith({repoDir:'/home/example/source',env:options.env})
    expect(options.env.STORAGE_PRIMARY_RESEARCH).toBe('gcs')
  })
  it('does not let a fabricated pm2_env.env.STORAGE_PRIMARY_RESEARCH paper over a real loadEnv failure', () => {
    // Regression for the removed "copy PM2 env strings" loop + `app.env?.DEPLOY_ENV_DIR`
    // fallback: those read a `pm2_env.env` sub-object that real `pm2 jlist` never produces
    // (see the shape comment above `fixture()`). Before this round's fix, a test double (or
    // any code path) that happened to nest gcs=true under pm2_env.env could make the gate
    // pass even when the real loadEnv (i.e. the release's actual .env.local) set nothing —
    // masking exactly the "declared but not actually loaded" failure this gate exists to
    // catch. Prove the fix: this nested shape now has zero effect, so a no-op loadEnv still
    // fails closed.
    const { app, options } = fixture()
    app.pm2_env.env = { STORAGE_PRIMARY_RESEARCH: 'gcs' }
    options.loadEnv = vi.fn()
    expect(() => loadVmRuntimeEnvironment(options)).toThrow('NOT_GCS')
  })
  it('rejects a release switch before querying PM2 or loading credentials', () => {
    const {options} = fixture()
    options.realpath.mockReturnValue('/var/www/app/releases/other')
    expect(() => loadVmRuntimeEnvironment(options)).toThrow('RELEASE_CHANGED')
    expect(options.exec).not.toHaveBeenCalled()
    expect(options.loadEnv).not.toHaveBeenCalled()
  })
  it('rejects missing env files and non-GCS storage instead of falling back locally', () => {
    const missing = fixture()
    missing.options.exists.mockImplementation(p => !p.endsWith('.env.local'))
    expect(() => loadVmRuntimeEnvironment(missing.options)).toThrow('RUNTIME_ENV_MISSING')
    const wrong = fixture()
    wrong.options.loadEnv = vi.fn(({ env }) => { env.STORAGE_PRIMARY_RESEARCH = 'vercel' })
    expect(() => loadVmRuntimeEnvironment(wrong.options)).toThrow('NOT_GCS')
  })
  it('requires the active API owner and its declared environment path', () => {
    const stopped = fixture(); stopped.app.pm2_env.status = 'stopped'
    expect(() => loadVmRuntimeEnvironment(stopped.options)).toThrow('RUNTIME_MISMATCH')
    const missing = fixture(); delete missing.app.pm2_env.DEPLOY_ENV_DIR
    expect(() => loadVmRuntimeEnvironment(missing.options)).toThrow('unsafe remote path')
  })
})
