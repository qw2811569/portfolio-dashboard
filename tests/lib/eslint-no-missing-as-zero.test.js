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
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

import noMissingAsZero from '../../eslint-rules/no-missing-as-zero.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-missing-as-zero'
const KNOWN_LIST_PATH = path.join(REPO_ROOT, 'config', 'missing-as-zero-known.json')

const ALLOWED_REASON_PREFIXES = [
  '會印錯',
  '畫面已經會講',
  '只影響排序或長條',
  '沒有頁面在用',
  '加總的起始值',
  '真的就是 0',
  '第二批在修',
  '不確定',
]

async function lintSource({ filePath, source }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

async function lintWithKnownEntries({ filePath, source, knownEntries }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.{js,jsx}'],
        languageOptions: {
          ecmaVersion: 'latest',
          sourceType: 'module',
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: {
          'codebase-rules': {
            rules: {
              'no-missing-as-zero': noMissingAsZero,
            },
          },
        },
        rules: {
          [RULE]: ['error', { knownEntries }],
        },
      },
    ],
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

describe('PD-100 F1 · widened financial missing-as-zero patterns', () => {
  const probeFile = (rel) => path.join(REPO_ROOT, ...rel.split('/'))

  it('blocks member nullish fallback: row.pnl ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeMemberNullish.js'),
      source: `export const f = (row) => row.pnl ?? 0\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('blocks optional chaining logical-or fallback: row?.todayPnl || 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeOptionalOr.js'),
      source: `export const f = (row) => row?.todayPnl || 0\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it("blocks computed string property fallback: row['price'] ?? 0", async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeComputed.js'),
      source: `export const f = (row) => row['price'] ?? 0\n`,
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0].severity).toBe(2)
  }, 20000)

  it('blocks parenthesized arithmetic fallbacks: (a.value ?? 0) + (b.value ?? 0)', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeArithmetic.js'),
      source: `export const f = (a, b) => (a.value ?? 0) + (b.value ?? 0)\n`,
    })
    expect(hits(result)).toHaveLength(2)
  }, 20000)

  it('blocks nested optional institutional flow fallback: x.net?.foreign ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeNestedOptional.js'),
      source: `export const f = (x) => x.net?.foreign ?? 0\n`,
    })
    expect(hits(result)).toHaveLength(1)
  }, 20000)

  it('blocks local financial variable fallback: pnl ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeLocalVar.js'),
      source: `export const f = (pnl) => pnl ?? 0\n`,
    })
    expect(hits(result)).toHaveLength(1)
  }, 20000)

  it('blocks destructuring zero defaults: { pnl = 0 } and renamed/param forms', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeDestructure.js'),
      source: [
        'export function f({ pnl = 0, price: current = 0 }, row) {',
        '  const { cost = 0 } = row',
        '  return pnl + current + cost',
        '}',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(3)
  }, 20000)

  it("blocks typeof-number ternary fallback: typeof x === 'number' ? x : 0", async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeTypeof.js'),
      source: [
        "export const a = (x) => (typeof x === 'number' ? x : 0)",
        "export const b = (pnl) => (typeof pnl !== 'number' ? 0 : pnl)",
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(2)
  }, 20000)

  it('blocks Number.isFinite ternary fallback: Number.isFinite(x) ? x : 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeIsFinite.js'),
      source: [
        'export const a = (x) => (Number.isFinite(x) ? x : 0)',
        'export const b = (price) => (!Number.isFinite(price) ? 0 : price)',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(2)
  }, 20000)

  it('blocks numeric converter helper fallback: toNumber(x) ?? 0 and canonical parsers', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeConverter.js'),
      source: [
        'export function f(x, row, toNumber, toNullableNumber, parseFormattedNumber) {',
        '  const a = toNumber(x) ?? 0',
        '  const b = toNullableNumber(row.pnl) ?? 0',
        '  const c = parseFormattedNumber(row.price) || 0',
        '  return a + b + c',
        '}',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(3)
  }, 20000)

  it('blocks inner fallback inside reduce while allowing the initial value 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeReduce.js'),
      source: [
        'export const bad = (rows) => rows.reduce((s, r) => s + (r.pnl || 0), 0)',
        'export const ok = (rows) => rows.reduce((s, r) => s + r.pnl, 0)',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0].line).toBe(1)
  }, 20000)

  it('blocks Chinese financial field names from TWSE/MOPS/broker schemas', async () => {
    const result = await lintSource({
      filePath: probeFile('api/_lib/f1ProbeChinese.js'),
      source: [
        'export function f(row) {',
        "  const a = row['收盤價'] ?? 0",
        "  const b = row['三大法人買賣超股數'] || 0",
        "  const c = row['成交金額'] ?? 0",
        "  const d = row['報酬率'] ?? 0",
        '  const { 市值 = 0 } = row',
        '  return a + b + c + d + 市值',
        '}',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(5)
  }, 20000)

  it('covers src/stores, src/contexts, src root files, and api/', async () => {
    const targets = [
      'src/stores/f1ScopeProbe.js',
      'src/contexts/f1ScopeProbe.js',
      'src/f1ScopeProbe.js',
      'api/f1ScopeProbe.js',
    ]
    for (const rel of targets) {
      const result = await lintSource({
        filePath: probeFile(rel),
        source: `export const f = (row) => row.pnl ?? 0\n`,
      })
      expect(hits(result), `expected error in ${rel}`).toHaveLength(1)
      expect(hits(result)[0].severity).toBe(2)
    }
  }, 20000)

  it('does NOT block counts, time, indices, layout geometry, reduce initial 0, or ?? null', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeAllowed.js'),
      source: [
        'export function allowed(row, arr, map, rect, style, summary, toNullableNumber) {',
        '  const c1 = row.count ?? 0',
        '  const c2 = arr.length || 0',
        '  const c3 = map.size ?? 0',
        '  const c4 = summary.missingPriceCount ?? 0',
        '  const { invalidQtyCount = 0, activeIndex = 0, durationMs = 0 } = summary',
        '  const t1 = row.timestamp || 0',
        '  const t2 = row.foreignStreakDays || 0',
        '  const t3 = toNullableNumber(summary.missingCostCount) ?? 0',
        '  const t4 = toNullableNumber(row.days) ?? 0',
        '  const i1 = row.index ?? 0',
        '  const i2 = row.batchIndex || 0',
        '  const l1 = rect.width || 0',
        '  const l2 = rect.height ?? 0',
        '  const l3 = style.marginTop ?? 0',
        '  const l4 = style.fontWeight || 0',
        "  const tf = typeof summary.count === 'number' ? summary.count : 0",
        "  const tl = typeof rect.width === 'number' ? rect.width : 0",
        '  const nf = Number.isFinite(row.timestamp) ? row.timestamp : 0',
        '  const nc = Number.isFinite(summary.missingPriceCount) ? summary.missingPriceCount : 0',
        '  const sum = arr.reduce((s, r) => s + r.pnl, 0)',
        '  const keepNull1 = row.pnl ?? null',
        '  const keepNull2 = row?.todayPnl ?? null',
        '  const keepNull3 = toNullableNumber(row.price) ?? null',
        '  return [c1, c2, c3, c4, invalidQtyCount, activeIndex, durationMs, t1, t2, t3, t4, i1, i2, l1, l2, l3, l4, tf, tl, nf, nc, sum, keepNull1, keepNull2, keepNull3]',
        '}',
      ].join('\n'),
    })
    expect(hits(result)).toHaveLength(0)
  }, 20000)
})

describe('PD-100 F1 · config/missing-as-zero-known.json allowlist ratchet', () => {
  const fileRel = 'src/lib/f1KnownRatchetProbe.js'
  const fileAbs = path.join(REPO_ROOT, 'src', 'lib', 'f1KnownRatchetProbe.js')

  it('allows matching known count and ignores line number shifts above', async () => {
    const knownEntries = [
      {
        file: fileRel,
        expression: 'row.pnl ?? 0',
        count: 1,
        reason: '只影響排序或長條：測試用',
      },
    ]
    const shiftedSource = `${'\n'.repeat(12)}// inserted comment\nexport const f = (row) => row.pnl ?? 0\n`
    const result = await lintWithKnownEntries({
      filePath: fileAbs,
      source: shiftedSource,
      knownEntries,
    })
    expect(hits(result)).toHaveLength(0)
  }, 20000)

  it('blocks when occurrences exceed known count in the same file', async () => {
    const knownEntries = [
      {
        file: fileRel,
        expression: 'row.pnl ?? 0',
        count: 1,
        reason: '只影響排序或長條：測試用',
      },
    ]
    const source = [
      'export const a = (row) => row.pnl ?? 0',
      'export const b = (row) => row.pnl ?? 0',
    ].join('\n')
    const result = await lintWithKnownEntries({ filePath: fileAbs, source, knownEntries })
    expect(hits(result)).toHaveLength(1)
    expect(hits(result)[0].line).toBe(2)
  }, 20000)

  it('blocks stale known entries when the expression is removed or count drops', async () => {
    const knownEntries = [
      {
        file: fileRel,
        expression: 'row.pnl ?? 0',
        count: 2,
        reason: '只影響排序或長條：測試用',
      },
    ]
    const gone = await lintWithKnownEntries({
      filePath: fileAbs,
      source: 'export const f = (row) => row.pnl ?? null\n',
      knownEntries,
    })
    expect(hits(gone)).toHaveLength(1)
    expect(hits(gone)[0].messageId).toBe('staleKnownEntry')

    const dropped = await lintWithKnownEntries({
      filePath: fileAbs,
      source: 'export const f = (row) => row.pnl ?? 0\n',
      knownEntries,
    })
    expect(hits(dropped)).toHaveLength(1)
    expect(hits(dropped)[0].messageId).toBe('staleKnownEntry')
  }, 20000)

  it('validates config/missing-as-zero-known.json schema, uniqueness, file existence, and reason taxonomy', () => {
    expect(existsSync(KNOWN_LIST_PATH)).toBe(true)
    const entries = JSON.parse(readFileSync(KNOWN_LIST_PATH, 'utf8'))
    expect(Array.isArray(entries)).toBe(true)
    const seen = new Set()
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['count', 'expression', 'file', 'reason'])
      expect(typeof entry.file).toBe('string')
      expect(existsSync(path.join(REPO_ROOT, entry.file)), `missing file ${entry.file}`).toBe(true)
      expect(typeof entry.expression).toBe('string')
      expect(entry.expression.length).toBeGreaterThan(0)
      expect(Number.isInteger(entry.count) && entry.count >= 1).toBe(true)
      expect(typeof entry.reason).toBe('string')
      expect(
        ALLOWED_REASON_PREFIXES.some((prefix) => entry.reason.startsWith(prefix)),
        `invalid reason prefix for ${entry.file} :: ${entry.expression}: ${entry.reason}`
      ).toBe(true)
      const key = `${entry.file}\0${entry.expression}`
      expect(seen.has(key), `duplicate known entry ${key}`).toBe(false)
      seen.add(key)
    }
  })
})
