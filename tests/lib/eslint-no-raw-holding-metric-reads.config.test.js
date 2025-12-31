// @ts-check
/**
 * ROOT (missing-price boundary) gate. `codebase-rules/no-raw-holding-metric-reads` forces
 * display/aggregation/prompt/export code through getHoldingDisplayMetric / aggregateHoldingMetrics
 * instead of reading raw holding.pnl/.pct/.marketValue or calling the metric getters (which
 * re-fabricate -cost / -100% for an unpriced holding).
 *
 * This runs the repo's REAL eslint.config.js against in-memory fixtures so the gate keeps its
 * teeth even if the flat-config is later edited — without it, a config refactor could silently
 * drop the rule and the -100% wipeout class would quietly come back.
 *
 * The rule is enforced 'error' on the surviving, fully read-eliminated aggregation path
 * (usePortfolioDerivedData.js); the scope expands per themed backlog PR.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-raw-holding-metric-reads'

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('ROOT gate · codebase-rules/no-raw-holding-metric-reads', () => {
  it('blocks a raw getter call in the enforced aggregation path (error, not warn)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'usePortfolioDerivedData.js'),
      source: `export function probe(holding) {\n  return getHoldingUnrealizedPnl(holding)\n}\n`,
    })
    expect(hits(result).length).toBeGreaterThan(0)
    expect(hits(result)[0].severity).toBe(2) // CI teeth — npm run lint exits 0 on warnings
  }, 20000)

  it('blocks raw .pnl / destructure in the enforced path', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'usePortfolioDerivedData.js'),
      source: `export function probe(holdings) {\n  const a = holdings.map((h) => h.pnl)\n  const { pct } = holdings[0]\n  return [a, pct]\n}\n`,
    })
    expect(hits(result).length).toBe(2)
  }, 20000)

  it('allows the canonical resolver path', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'usePortfolioDerivedData.js'),
      source: `import { getHoldingDisplayMetric } from '../lib/holdingDisplayMetrics.js'\nexport function probe(holding) {\n  const m = getHoldingDisplayMetric(holding)\n  return m.pnl\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)
})
