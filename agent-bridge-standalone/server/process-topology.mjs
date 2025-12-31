// @ts-check
import cluster from 'node:cluster'

/**
 * #907 — the bearer / PIN limiters in `server/state.mjs` keep their state in process memory.
 * That is a correct limiter only while exactly one bridge process serves the port: with N
 * workers the effective tolerance becomes `maxAttempts × N` and each worker's lockout is
 * invisible to the others. Instead of degrading silently, refuse to start when the process
 * topology says "not single":
 *
 * - a Node cluster worker (PM2 `exec_mode: 'cluster'`) — refused as a mechanism, not a
 *   count: a PM2 cluster *reload* starts the replacement worker before removing the old one,
 *   so even `instances: 1` briefly runs two limiters, and `pm2 scale` can raise the count at
 *   runtime with no redeploy (Codex R1 on #1114);
 * - a PM2 fork instance other than the first (`instances > 1` in fork mode spawns
 *   `NODE_APP_INSTANCE` 0..N-1, each with its own limiter).
 *
 * Detection boundary (README § Auth limiter threat model): only the DEFAULT instance
 * variable is read. A PM2 app that renames it (`instance_var`) is not observable here;
 * the tracked deploy contract (tests/deploy/pm2-agent-bridge-topology.test.mjs) pins that
 * shape away. A second bridge under ANOTHER supervisor is neither observable here nor
 * prevented by that config — a residual limitation, documented, not guarded.
 * "Restart resets the lock" — operator restart or PM2 autorestart after a crash alike — is
 * accepted and written into the README; it is not observable from inside the process.
 */

export const MULTI_WORKER_ERROR_CODE = 'BRIDGE_MULTI_WORKER_UNSUPPORTED'

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ isWorker?: boolean } | null | undefined} clusterModule
 */
export function readProcessTopology(env, clusterModule) {
  const rawNodeAppInstance =
    typeof env.NODE_APP_INSTANCE === 'string' ? env.NODE_APP_INSTANCE.trim() : ''
  const nodeAppInstance = /^\d+$/u.test(rawNodeAppInstance)
    ? Number.parseInt(rawNodeAppInstance, 10)
    : null
  return {
    isClusterWorker: clusterModule?.isWorker === true,
    nodeAppInstance,
    rawNodeAppInstance,
  }
}

/**
 * Pure verdict so tests can drive the whole matrix without a cluster or PM2.
 *
 * @param {{ isClusterWorker: boolean, nodeAppInstance: number | null, rawNodeAppInstance: string }} topology
 * @returns {{ ok: true } | { ok: false, code: string, reason: string }}
 */
export function assessSingleProcessTopology(topology) {
  if (topology.isClusterWorker) {
    return {
      ok: false,
      code: MULTI_WORKER_ERROR_CODE,
      reason:
        'running as a cluster worker (exec_mode cluster); the in-memory auth limiter is per-worker',
    }
  }
  if (topology.rawNodeAppInstance !== '' && topology.nodeAppInstance === null) {
    return {
      ok: false,
      code: MULTI_WORKER_ERROR_CODE,
      reason: `NODE_APP_INSTANCE=${JSON.stringify(topology.rawNodeAppInstance)} is not a non-negative integer; cannot prove a single instance`,
    }
  }
  if (topology.nodeAppInstance !== null && topology.nodeAppInstance >= 1) {
    return {
      ok: false,
      code: MULTI_WORKER_ERROR_CODE,
      reason: `NODE_APP_INSTANCE=${topology.nodeAppInstance}: a second bridge instance would keep its own auth limiter`,
    }
  }
  return { ok: true }
}

/**
 * Startup gate. "Supported", not "single": it proves the process is not in one of the two
 * multi-worker topologies it can observe; it cannot prove a global singleton (see the
 * detection boundary above). Throws a typed error so `startServer()` rejects and the
 * main-module top-level await exits non-zero — PM2 shows the instance errored instead of
 * a bridge that looks healthy while enforcing `maxAttempts × N`.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ isWorker?: boolean } | null} [clusterModule]
 */
export function assertSupportedProcessTopology(env = process.env, clusterModule = cluster) {
  const verdict = assessSingleProcessTopology(readProcessTopology(env, clusterModule))
  if (verdict.ok) return verdict
  const error = new Error(`[agent-bridge] refusing to start (#907): ${verdict.reason}`)
  // @ts-ignore — typed code for callers / log scrapers
  error.code = verdict.code
  throw error
}
