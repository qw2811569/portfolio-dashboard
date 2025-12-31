// @ts-check
// NOTE: intentionally no `#!/usr/bin/env node` shebang — systemd invokes this via
// `/usr/bin/env node ...`, and a shebang combined with this file's top-level await
// trips vite/rolldown's SSR transform when the test imports the module.
/**
 * podcast-cron-bootstrap.mjs — crash-PROOF entry for jcv-podcast-snapshot.service.
 *
 * Why this exists (per 2026-06-05 decision §D4, R2 mutual-QA finding):
 *   podcast-cron.mjs's own `runCliMain()` catches RUNTIME crashes, but a module
 *   *LOAD* failure in podcast-cron.mjs or one of its static imports — a bad
 *   deploy (syntax error, missing dependency) — would throw during module
 *   evaluation, before any handler runs, leaving the live dashboard frozen on
 *   the previous (green) snapshot.
 *
 *   This bootstrap imports ONLY node builtins, then dynamic-imports the cron
 *   module inside a try. If that import (or the run) throws, it writes a minimal
 *   crash-health marker INLINE — deliberately duplicating a little logic so it
 *   has zero dependency on the possibly-broken module — so the dashboard's
 *   view-time logic flags red immediately.
 *
 * Per memory feedback_codex_forgets_tscheck_directive: @ts-check at top.
 */
import { writeFile, mkdir, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMainModule } from './lib/is-main-module.mjs'
import { resolveWorkspaceRoot } from './lib/workspace-root.mjs'
import { fileURLToPath } from 'node:url'

// State root, not code root — see scripts/lib/workspace-root.mjs.
const ROOT = resolveWorkspaceRoot(import.meta.url, 1)
const SERVER_HEALTH_PATH = path.join(ROOT, '.tmp/server-health/podcast-cron-latest.json')
const DEFAULT_VM_PUBLISH_DIR = '/var/www/podcast-dashboard'
const ASIA_TAIPEI_OFFSET_MIN = 8 * 60

function isTestEnv() {
  return Boolean(
    process.env.NODE_ENV === 'test' ||
      process.env.VITEST === 'true' ||
      process.env.VITEST_WORKER_ID ||
      process.env.CI === 'true' ||
      process.env.npm_lifecycle_event === 'test:run' ||
      process.env.npm_lifecycle_event === 'test'
  )
}

async function atomicWrite(dest, content) {
  await mkdir(path.dirname(dest), { recursive: true })
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, dest)
}

/**
 * Taipei (UTC+8, no DST) run_id YYYYMMDD-HHMM. Inlined to avoid importing the
 * possibly-broken cron module.
 * @param {Date} now
 */
export function resolveRunIdInline(now) {
  const pad2 = (/** @type {number} */ n) => String(n).padStart(2, '0')
  const tp = new Date(now.getTime() + ASIA_TAIPEI_OFFSET_MIN * 60_000)
  return `${tp.getUTCFullYear()}${pad2(tp.getUTCMonth() + 1)}${pad2(tp.getUTCDate())}-${pad2(tp.getUTCHours())}${pad2(tp.getUTCMinutes())}`
}

/**
 * Resolve the publish index.html path (mirrors podcast-cron.mjs's resolver):
 * env → vm-default (dir exists & not a test process). No "explicit" arg here —
 * the bootstrap only ever resolves from env/vm-default.
 * @param {{ env?: string, vmDefaultDir?: string, isTest?: boolean }} opts
 * @returns {string | null}
 */
export function resolveBootstrapPublishPath(opts = {}) {
  if (opts.env) return opts.env
  const dir = opts.vmDefaultDir || DEFAULT_VM_PUBLISH_DIR
  if (!opts.isTest && existsSync(dir)) return path.join(dir, 'index.html')
  return null
}

/**
 * Minimal, dependency-free crash-health marker for module-LOAD failures.
 * NEVER throws. Writes an instantly-stale BLOCK/crashed marker so the dashboard
 * turns red. Schema-valid (run_id / attempt_id patterns) but omits
 * next_expected_run (the scheduler lives in the broken module) — the dashboard
 * falls back to max_age*1.5 + the max_age:0 instant-stale signal.
 *
 * @param {Date} now
 * @param {unknown} error
 * @param {{ healthPath?: string, publishPath?: string | null, vmDefaultDir?: string }} [opts]
 * @returns {Promise<{ healthWritten: boolean, publishWritten: boolean }>}
 */
export async function writeLoadCrashHealth(now, error, opts = {}) {
  const result = { healthWritten: false, publishWritten: false }
  let json = null
  try {
    const runId = resolveRunIdInline(now)
    const message = error instanceof Error ? error.message : String(error)
    json = JSON.stringify(
      {
        run_id: runId,
        attempt_id: `${runId}-a00`,
        level: 'BLOCK',
        verdict: 'BLOCK',
        as_of: now.toISOString(),
        max_age_sec: 0,
        stale_after: now.toISOString(),
        next_expected_run: null,
        trustworthy_for_recording: false,
        cron_host_id: os.hostname() || 'unknown',
        crashed: true,
        last_error: `module-load: ${String(message)}`.slice(0, 500),
        last_5_runs: [],
      },
      null,
      2
    )
  } catch {
    return result
  }
  if (!json) return result

  try {
    const healthPath = opts.healthPath || process.env.PODCAST_BOOTSTRAP_HEALTH_PATH
    // Load the shared guard only for tests, inside this best-effort boundary.
    // A broken cron dependency must not disable the production crash fallback.
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.VITEST === 'true' ||
      process.env.VITEST_WORKER_ID
    ) {
      const { assertPodcastTestOutputs } = await import('./lib/podcast-test-outputs.mjs')
      assertPodcastTestOutputs({ healthPath }, ROOT)
    }
    await atomicWrite(healthPath || SERVER_HEALTH_PATH, json)
    result.healthWritten = true
  } catch {
    /* best-effort — must not mask the original crash */
  }

  const publishPath =
    opts.publishPath !== undefined
      ? opts.publishPath
      : resolveBootstrapPublishPath({
          env: process.env.PODCAST_DASHBOARD_PUBLISH_PATH,
          vmDefaultDir: opts.vmDefaultDir,
          isTest: isTestEnv(),
        })
  if (publishPath) {
    try {
      await atomicWrite(path.join(path.dirname(publishPath), 'health.json'), json)
      result.publishWritten = true
    } catch {
      /* best-effort */
    }
  }
  return result
}

if (isMainModule(import.meta.url)) {
  // Import target is overridable for tests (point it at a non-existent module to
  // simulate a bad deploy); defaults to the real cron module.
  const target = process.env.PODCAST_CRON_MODULE || './podcast-cron.mjs'
  let code = 1
  try {
    const mod = await import(target)
    code = await mod.runCliMain()
  } catch (error) {
    process.stderr.write(
      `[podcast-cron-bootstrap] module load/run failed: ${error instanceof Error ? error.stack : String(error)}\n`
    )
    try {
      await writeLoadCrashHealth(new Date(), error)
    } catch {
      /* swallow */
    }
    code = 1
  }
  process.exit(code)
}
