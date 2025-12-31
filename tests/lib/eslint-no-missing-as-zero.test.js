// @ts-check
/**
 * ROOT-A gate (2026-06-21 deep root-cause fix). `codebase-rules/no-missing-as-zero`
 * bans the `Number(x)||0` / `parseFloat(x)||0` / `Number(x)??0` family that, across
 * six deep-scan rounds, kept minting fake zeros from missing data (portfolio→$0,
 * suspended→flat, missing margin→fabricated −100%, AI prompt fabrication).
 *
 * This test runs the repo's real `eslint.config.js` against in-memory fixtures so
 * the gate keeps its teeth even if the flat-config is later edited — without it,
 * a future config refactor could silently drop the rule and the whole class would
 * quietly come back (exactly the recurrence pattern this fix exists to stop).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-missing-as-zero'

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('ROOT-A gate · codebase-rules/no-missing-as-zero', () => {
  it('blocks Number(x)||0 in src/lib (the dominant boundary)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe.js'),
      source: `export function probe(x) {\n  return Number(x) || 0\n}\n`,
    })
    expect(hits(result).length).toBeGreaterThan(0)
    expect(hits(result)[0].severity).toBe(2) // error, not warn — CI teeth
  }, 20000)

  it('blocks parseFloat(x)||0, parseInt(x)||0, and Number(x)??0', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'hooks', 'gateProbe.js'),
      source: `export function probe(x) {\n  const a = parseFloat(x) || 0\n  const b = parseInt(x) || 0\n  const c = Number(x) ?? 0\n  return [a, b, c]\n}\n`,
    })
    expect(hits(result).length).toBe(3)
  }, 20000)

  it('covers api/ — the directory where the original finmind-cross-source bug lived', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'api', '_lib', 'chips', 'gateProbe.js'),
      source: `export function probe(x) {\n  return Number(x) || 0\n}\n`,
    })
    expect(hits(result).length).toBeGreaterThan(0)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('catches nested-chain + member + inside-coercer forms (Codex #592 AST gaps)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'gateProbe2.js'),
      source: `export function probe(a, x) {\n  const f = a || Number(x) || 0\n  const g = Number.parseFloat(x) || 0\n  const h = Number(x ?? 0)\n  return [f, g, h]\n}\n`,
    })
    expect(hits(result).length).toBe(3)
  }, 20000)

  it('allows the canonical toNullableNumber and non-zero / non-coercer fallbacks', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'components', 'gateProbe.js'),
      source: `import { toNullableNumber } from '../lib/numericUtils.js'\nexport function probe(x, y) {\n  const a = toNullableNumber(x)\n  const b = y || 0\n  const c = Number(x) || 1\n  return [a, b, c]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)
})
