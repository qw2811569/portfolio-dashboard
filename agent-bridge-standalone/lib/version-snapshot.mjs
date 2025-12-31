// @ts-check
/**
 * Pure helpers for building an agent-bridge version snapshot.
 *
 * Why: Codex audit item #3 found that bigstock live dashboard, jcv-dev
 * live dashboard, and the repo all differ (HERO vs OPS vs 6 ops cards).
 * `CLAUDE.md` §Session 開頭先讀 still lists `project-status.json` as a canonical first-
 * read even though `.updated` is 17+ days behind reality. Without a way
 * to ask each VM "what code are you actually running?", we keep debating
 * against stale assumptions.
 *
 * `/api/version` returns enough to spot drift at a glance:
 *   - gitSha          → which commit is checked out
 *   - serverMtime     → when server.mjs was last touched on disk
 *   - dashboardSha    → first-N-chars sha256 of dashboard/index.html
 *   - dashboardMtime  → mtime of dashboard/index.html
 *   - workspaceRoot   → where the process thinks the repo is
 *   - nodeVersion     → runtime version
 *   - processStartedAt → ISO timestamp; combined with restarts in
 *                       pm2-stats this exposes restart-storm patterns
 *
 * Pure functions only — no top-level side effects, no live network /
 * filesystem reads outside the helpers passed in. See server.mjs for
 * the live route that wires this up.
 */
import { readFileSync, statSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

/**
 * Resolve a ref name (e.g. `refs/heads/main`) against `.git/packed-refs`.
 * Skips comments, annotated-tag peel lines (`^...`), and blank lines.
 * Returns the matching SHA (first 12 chars) or 'unknown'.
 *
 * @param {string} gitDir   absolute `.git` dir path
 * @param {string} refName  e.g. `refs/heads/main`
 * @returns {string}
 */
export function readPackedRef(gitDir, refName) {
  try {
    const packedPath = path.join(gitDir, 'packed-refs')
    if (!existsSync(packedPath)) return 'unknown'
    const content = readFileSync(packedPath, 'utf8')
    for (const line of content.split('\n')) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue
      const space = line.indexOf(' ')
      if (space === -1) continue
      const sha = line.slice(0, space).trim()
      const name = line.slice(space + 1).trim()
      if (name === refName) return sha.slice(0, 12)
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Read git HEAD ref → resolved commit SHA. Returns 'unknown' on failure
 * (e.g. the standalone agent-bridge checkout has a detached/broken HEAD).
 * Avoids spawning `git` — pure fs reads.
 *
 * Codex R1 (audit #3 PR #295 review) caught that pruned/packed checkouts
 * have no loose ref file and the SHA only lives in `.git/packed-refs`.
 * Fallback chain now: loose ref file → packed-refs → 'unknown'.
 *
 * @param {string} repoRoot
 * @returns {string}
 */
export function readGitSha(repoRoot) {
  try {
    const gitDir = path.join(repoRoot, '.git')
    const headPath = path.join(gitDir, 'HEAD')
    if (!existsSync(headPath)) return 'unknown'
    const head = readFileSync(headPath, 'utf8').trim()
    if (head.startsWith('ref:')) {
      const refName = head.slice(4).trim()
      const refPath = path.join(gitDir, refName)
      if (existsSync(refPath)) {
        return readFileSync(refPath, 'utf8').trim().slice(0, 12)
      }
      // Fallback to packed-refs (Codex R1 fix)
      return readPackedRef(gitDir, refName)
    }
    return head.slice(0, 12)
  } catch {
    return 'unknown'
  }
}

/**
 * Hash a file's contents as sha256 (first 12 chars, sufficient for drift
 * detection). Returns 'missing' if the file does not exist, 'error' on
 * read failure.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function hashFile(filePath) {
  try {
    if (!existsSync(filePath)) return 'missing'
    const content = readFileSync(filePath)
    return createHash('sha256').update(content).digest('hex').slice(0, 12)
  } catch {
    return 'error'
  }
}

/**
 * @param {string} filePath
 * @returns {string|null} ISO timestamp or null on failure
 */
export function readMtimeIso(filePath) {
  try {
    if (!existsSync(filePath)) return null
    return statSync(filePath).mtime.toISOString()
  } catch {
    return null
  }
}

/**
 * Build the version snapshot object that `/api/version` returns.
 *
 * @param {object} opts
 * @param {string} opts.repoRoot
 * @param {string} opts.serverFile         absolute path to server.mjs
 * @param {string} opts.dashboardFile      absolute path to dashboard/index.html
 * @param {Date}   opts.processStartedAt
 * @param {string} [opts.nodeVersion]
 */
export function buildVersionSnapshot({
  repoRoot,
  serverFile,
  dashboardFile,
  processStartedAt,
  nodeVersion = process.version,
}) {
  return {
    gitSha: readGitSha(repoRoot),
    serverMtime: readMtimeIso(serverFile),
    dashboardSha: hashFile(dashboardFile),
    dashboardMtime: readMtimeIso(dashboardFile),
    workspaceRoot: repoRoot,
    nodeVersion,
    processStartedAt: processStartedAt.toISOString(),
    snapshotAt: new Date().toISOString(),
  }
}
