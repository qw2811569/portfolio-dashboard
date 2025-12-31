// @ts-check
import { realpathSync } from 'node:fs'
import path from 'node:path'

/** Resolve existing ancestors too, so a temp symlink cannot send writes into the repo. */
function destinationRealPath(value) {
  let ancestor = path.resolve(value)
  const suffix = []
  for (;;) {
    try {
      return path.join(realpathSync(ancestor), ...suffix.reverse())
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      const parent = path.dirname(ancestor)
      if (parent === ancestor) throw error
      suffix.push(path.basename(ancestor))
      ancestor = parent
    }
  }
}

/** Test callers must inject paths outside the repo before writes or best-effort catches.
 * @param {Record<string, string | undefined>} paths
 * @param {string} repoRoot
 */
export function assertPodcastTestOutputs(paths, repoRoot) {
  if (
    !(
      process.env.NODE_ENV === 'test' ||
      process.env.VITEST === 'true' ||
      process.env.VITEST_WORKER_ID
    )
  )
    return
  const realRoot = realpathSync(repoRoot)
  for (const [name, value] of Object.entries(paths)) {
    if (!value) throw new Error(`[podcast] test output requires explicit ${name}`)
    const relative = path.relative(realRoot, destinationRealPath(value))
    if (
      !relative ||
      (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
    ) {
      throw new Error(`[podcast] test output ${name} must be outside repo: ${value}`)
    }
  }
}
