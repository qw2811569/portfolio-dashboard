// @ts-check
import cluster from 'node:cluster'
import {
  assessSingleProcessTopology,
  readProcessTopology,
} from '../agent-bridge-standalone/server/process-topology.mjs'
import { CONFIG_EXIT_CODE } from './vercel-api-server-runtime.mjs'

/**
 * #1125 — the tracked-stocks shadow-write drain (`api/_lib/tracked-stocks-store.js`) keeps
 * its per-key slot in process memory, so its "shadow converges on the newest primary"
 * guarantee holds only while exactly ONE jcv-api process writes a key. Two API processes
 * can leave the shadow one revision behind with NO divergence metric (a conflict retry that
 * succeeds writes none — Codex R26). Same verdict logic as the bridge's #907 guard, the
 * same two observable topologies, jcv-api's own vocabulary:
 *
 * - a Node cluster worker (PM2 `exec_mode: 'cluster'`, any instance count — a cluster
 *   reload briefly runs two workers even at `instances: 1`);
 * - a default-named PM2 fork instance other than the first (`NODE_APP_INSTANCE >= 1`).
 *
 * Detection boundary: only the DEFAULT instance variable is read; the deploy config pins
 * that shape (tests/deploy/pm2-jcv-api-topology.test.mjs). A second writer under another
 * supervisor or on another VM is not observable here — that needs shared-store per-key
 * fencing, which this PR does not claim (decision §2.2).
 */

export const API_MULTI_PROCESS_ERROR_CODE = 'JCV_API_MULTI_PROCESS_UNSUPPORTED'

/**
 * Pure verdict for the API server: same matrix as the bridge, jcv-api wording.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ isWorker?: boolean } | null} [clusterModule]
 * @returns {{ ok: true } | { ok: false, code: string, reason: string, exitCode: number }}
 */
export function evaluateApiProcessTopology(env = process.env, clusterModule = cluster) {
  const verdict = assessSingleProcessTopology(readProcessTopology(env, clusterModule))
  if (verdict.ok) return verdict
  return {
    ok: false,
    code: API_MULTI_PROCESS_ERROR_CODE,
    reason: verdict.reason.replace(
      /the in-memory auth limiter is per-worker|a second bridge instance would keep its own auth limiter/u,
      'the tracked-stocks shadow drain is per-process'
    ),
    exitCode: CONFIG_EXIT_CODE,
  }
}

/**
 * Startup gate, shaped like `assertExpectedRepoDir`: log one decisive line and exit with
 * the config code BEFORE any route is bootstrapped or a port is bound — PM2 shows the
 * instance errored instead of a second silent writer.
 * @param {{ env?: NodeJS.ProcessEnv, clusterModule?: { isWorker?: boolean } | null, exit?: (code: number) => never, logError?: (line: string) => void }} [options]
 */
export function assertSingleApiProcess(options = {}) {
  const {
    env = process.env,
    clusterModule = cluster,
    exit = (code) => process.exit(code),
    logError = (line) => console.error(line),
  } = options
  const verdict = evaluateApiProcessTopology(env, clusterModule)
  if (verdict.ok) return verdict
  logError(`[vercel-api] refusing to boot (#1125 ${verdict.code}): ${verdict.reason}`)
  return exit(verdict.exitCode)
}
