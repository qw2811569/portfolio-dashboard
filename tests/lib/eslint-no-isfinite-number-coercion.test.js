// @ts-check
/**
 * isFinite-Number coercion-trap gate (2026-06-27 · canary R1). `codebase-rules/no-isfinite-number-coercion`
 * bans `Number.isFinite(Number(x)) ? Number(x) : fallback`, including a single-assignment `Number(x)`
 * local — Number(null/false/'') is a finite 0, so the ternary returns a fabricated 0 instead of the
 * fallback (the missing-as-zero class, isFinite variant).
 *
 * Runs the repo's REAL eslint.config.js (scoped to the migrated files) against in-memory fixtures, so a
 * later config edit can't silently drop the rule. The `&& Number(x) > 0` guard form must NOT be flagged.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-isfinite-number-coercion'
const STRICT_BOUNDARY_FILE = path.join(REPO_ROOT, 'src', 'lib', 'newsTimelineHelpers.js')
const GENERAL_SCOPE_FILE = path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js')
const GRANDFATHERED_GUARD_FILE = path.join(REPO_ROOT, 'src', 'hooks', 'useDailyAnalysisWorkflow.js')

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)

describe('canary gate · codebase-rules/no-isfinite-number-coercion', () => {
  // reportUtils.js is in the rule's `files` scope.
  it('blocks Number.isFinite(Number(x)) ? Number(x) : fallback in a scoped file', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export const a = (x) => (Number.isFinite(Number(x)) ? Number(x) : null)\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2) // error, not warn — CI teeth
  }, 20000)

  it('also catches a non-null fallback (fabricated 0 vs the intended default)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export const a = (y, i) => (Number.isFinite(Number(y.z)) ? Number(y.z) : i + 1)\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('catches the laundered single-assignment local form', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export function a(value) {\n  const number = Number(value)\n  return Number.isFinite(number) ? number : null\n}\n`,
    })
    expect(hits(result).length).toBe(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('catches the laundered local in an if-return form', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export function a(value, fallback) {\n  const number = Number(value)\n  if (Number.isFinite(number)) return number\n  return fallback\n}\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('strict boundary mutation · blocks an alias chain', async () => {
    const result = await lintSource({
      filePath: STRICT_BOUNDARY_FILE,
      source: `export function a(x) {\n  const n = Number(x)\n  const alias = n\n  return Number.isFinite(alias) ? alias : null\n}\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'rawNumberBoundary' })
  }, 20000)

  it('strict boundary mutation · blocks a boolean guard alias', async () => {
    const result = await lintSource({
      filePath: STRICT_BOUNDARY_FILE,
      source: `export function a(x) {\n  const n = Number(x)\n  const ok = Number.isFinite(n)\n  return ok ? n : null\n}\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'rawNumberBoundary' })
  }, 20000)

  it('strict boundary mutation · blocks a negated guard', async () => {
    const result = await lintSource({
      filePath: STRICT_BOUNDARY_FILE,
      source: `export function a(x) {\n  const n = Number(x)\n  if (!Number.isFinite(n)) return null\n  return n\n}\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'rawNumberBoundary' })
  }, 20000)

  it('strict boundary mutation · blocks every raw Number source after reassignment', async () => {
    const result = await lintSource({
      filePath: STRICT_BOUNDARY_FILE,
      source: `export function a(x) {\n  let n = Number(x)\n  n = Number(x)\n  return Number.isFinite(n) ? n : null\n}\n`,
    })
    expect(hits(result)).toHaveLength(2)
    expect(hits(result).every((message) => message.severity === 2)).toBe(true)
    expect(hits(result).every((message) => message.messageId === 'rawNumberBoundary')).toBe(true)
  }, 20000)

  it.each([
    [
      'alias chain',
      `export function a(x){ const n=Number(x); const alias=n; return Number.isFinite(alias)?alias:null }`,
    ],
    [
      'boolean guard alias',
      `export function a(x){ const n=Number(x); const ok=Number.isFinite(n); return ok?n:null }`,
    ],
    [
      'negated guard',
      `export function a(x){ const n=Number(x); if(!Number.isFinite(n)) return null; return n }`,
    ],
    [
      'reassignment',
      `export function a(x){ let n=Number(x); n=Number(x); return Number.isFinite(n)?n:null }`,
    ],
  ])(
    'general scope mutation · blocks %s',
    async (_label, source) => {
      const result = await lintSource({ filePath: GENERAL_SCOPE_FILE, source })
      expect(hits(result)).toHaveLength(1)
      expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'isFiniteCoercion' })
    },
    20000
  )

  it.each([
    [
      'callee alias',
      `export function a(value){ const coerce=Number; const n=coerce(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'globalThis member',
      `export function a(value){ const n=globalThis.Number(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'sequence callee',
      `export function a(value){ const n=(0,Number)(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'destructured global member',
      `export function a(value){ const { Number: coerce }=globalThis; const n=coerce(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'bound callee',
      `export function a(value){ const coerce=Number.bind(globalThis); const n=coerce(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'call form',
      `export function a(value){ const n=Number.call(globalThis,value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'apply form',
      `export function a(value){ const n=Number.apply(globalThis,[value]); return Number.isFinite(n)?n:null }`,
    ],
  ])(
    'strict boundary mutation · blocks global Number through %s',
    async (_label, source) => {
      const result = await lintSource({ filePath: STRICT_BOUNDARY_FILE, source })
      expect(hits(result)).toHaveLength(1)
      expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'rawNumberBoundary' })
    },
    20000
  )

  it.each([
    [
      'destructured global member',
      `export function a(value){ const { Number: coerce }=globalThis; const n=coerce(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'bound callee',
      `export function a(value){ const coerce=Number.bind(globalThis); const n=coerce(value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'call form',
      `export function a(value){ const n=Number.call(globalThis,value); return Number.isFinite(n)?n:null }`,
    ],
    [
      'apply form',
      `export function a(value){ const n=Number.apply(globalThis,[value]); return Number.isFinite(n)?n:null }`,
    ],
  ])(
    'general scope mutation · blocks global Number through %s',
    async (_label, source) => {
      const result = await lintSource({ filePath: GENERAL_SCOPE_FILE, source })
      expect(hits(result)).toHaveLength(1)
      expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'isFiniteCoercion' })
    },
    20000
  )

  it('general scope mutation · changing only the downstream target guard invalidates its finite-flow fingerprint', async () => {
    const original = readFileSync(GRANDFATHERED_GUARD_FILE, 'utf8')
    const before = await lintSource({ filePath: GRANDFATHERED_GUARD_FILE, source: original })
    expect(hits(before)).toHaveLength(0)
    // buildAggregateConsensusTargets was removed in PD-73; use a grandfathered positive guard
    // from config/finite-flow-ratchet-baseline.json (useDailyAnalysisWorkflow.js:804-807).
    const mutated = original.replace('hydrationTimeoutMs > 0', 'true')
    expect(mutated, 'mutation fixture must remove the positive-number guard').not.toBe(original)

    const result = await lintSource({ filePath: GRANDFATHERED_GUARD_FILE, source: mutated })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0]).toMatchObject({ severity: 2, messageId: 'isFiniteCoercion' })
  }, 20000)

  it('strict boundary does not treat a shadowed local Number function as the global coercer', async () => {
    const result = await lintSource({
      filePath: STRICT_BOUNDARY_FILE,
      source: `function Number(value){ return value }\nexport const a = (value) => Number(value)\n`,
    })
    expect(hits(result)).toHaveLength(0)
  }, 20000)

  it('does NOT trust a reassigned Number local as the original coercion result', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export function a(value) {\n  let number = Number(value)\n  number = readNormalizedValue()\n  return Number.isFinite(number) ? number : null\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('does NOT flag the safe `&& Number(x) > 0` guard form', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export const ok = (x) => Number.isFinite(Number(x)) && Number(x) > 0\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('allows the canonical toNullableNumber(x) ?? fallback', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `import { toNullableNumber } from './numericUtils.js'\nexport const a = (x) => toNullableNumber(x) ?? 0\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)

  it('catches a Math-WRAPPED truthy branch (the test is the trap, not the consequent shape) — R1', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export const a = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.round(Number(x))) : 5)\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('catches the if-return form `if (Number.isFinite(Number(x))) return ...` — R1', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export function a(x, fb) {\n  if (Number.isFinite(Number(x))) return Math.max(0, Number(x))\n  return fb\n}\n`,
    })
    expect(hits(result).length).toBe(1)
  }, 20000)

  it('does NOT flag a bare boolean assignment `const ok = Number.isFinite(Number(x))`', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'lib', 'reportUtils.js'),
      source: `export const a = (x) => {\n  const ok = Number.isFinite(Number(x))\n  return ok\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)
})
