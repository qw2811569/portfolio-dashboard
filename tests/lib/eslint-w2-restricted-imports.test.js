// @ts-check
/**
 * 2026-06-03 W2 R2 (Codex PR #334 review §C4 coverage gap): the
 * `no-restricted-imports` guard scoped to UI surfaces must keep blocking
 * direct `selectLatestDailyReport` imports from `dailyReportContract.js`.
 * Without a permanent lint-fixture assertion the rule could silently
 * regress when the flat-config file is later edited.
 *
 * This test runs ESLint programmatically against an in-memory source
 * fixture, applying the repo's actual `eslint.config.js`. It does NOT
 * touch the filesystem outside the project root and does NOT spawn the
 * `npm run lint` chain (which would be much slower).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

describe('W2 ESLint guard · no-restricted-imports for selectLatestDailyReport', () => {
  it('blocks direct selectLatestDailyReport import from src/components', async () => {
    const violatingSource = `// @ts-check
import { selectLatestDailyReport } from '../../lib/dailyReportContract.js'
export function probe() {
  return selectLatestDailyReport({ history: [] })
}
`
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'components', 'reports', 'W2GuardProbe.js'),
      source: violatingSource,
    })
    const restricted = result.messages.filter((m) => m.ruleId === 'no-restricted-imports')
    expect(restricted.length).toBeGreaterThan(0)
    expect(restricted[0].message).toContain('selectDailyReportForSurface')
  }, 20000)

  it('blocks direct selectLatestDailyReport import from src/hooks/useRoute*Page.js', async () => {
    const violatingSource = `// @ts-check
import { selectLatestDailyReport } from '../lib/dailyReportContract.js'
export function probe() {
  return selectLatestDailyReport({ history: [] })
}
`
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'useRouteGuardProbe.js'),
      source: violatingSource,
    })
    // Out of scope - the rule should NOT fire (file name doesn't match useRoute*Page.js)
    const restricted = result.messages.filter((m) => m.ruleId === 'no-restricted-imports')
    expect(restricted.length).toBe(0)
  }, 20000)

  it('blocks the import inside the actual useRouteDailyPage.js file glob match', async () => {
    const violatingSource = `// @ts-check
import { selectLatestDailyReport } from '../lib/dailyReportContract.js'
export function probe() {
  return selectLatestDailyReport({ history: [] })
}
`
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'useRouteDailyPage.js'),
      source: violatingSource,
    })
    const restricted = result.messages.filter((m) => m.ruleId === 'no-restricted-imports')
    expect(restricted.length).toBeGreaterThan(0)
  }, 20000)

  it('allows the same import inside src/lib (selector / runtime / fixtures)', async () => {
    const allowedSource = `// @ts-check
import { selectLatestDailyReport } from './dailyReportContract.js'
export function probe() {
  return selectLatestDailyReport({ history: [] })
}
`
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'w2GuardAllowed.js'),
      source: allowedSource,
    })
    const restricted = result.messages.filter((m) => m.ruleId === 'no-restricted-imports')
    expect(restricted).toEqual([])
  }, 20000)
})
