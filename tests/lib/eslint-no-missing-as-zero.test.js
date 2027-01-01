// @ts-check
/**
 * ROOT-A gate (2026-06-21 deep root-cause fix) + PD-100 F1 widened gate:
 *   - `codebase-rules/no-missing-as-zero`: bans `Number(x)||0` / `parseFloat(x)||0` /
 *     `parseInt(x)||0` / `Number(x)??0` / `Number(x??0)`.
 *   - `codebase-rules/no-missing-financial-zero`: companion rule under a separate name
 *     (so legacy `eslint-disable-next-line codebase-rules/no-missing-as-zero` comments
 *     can never suppress newly written `?? 0` fallbacks) banning missing-as-zero defaults
 *     on financial fields across `src/` (.js, .jsx, .mjs) and `api/` (.js, .mjs).
 *
 * All tests run the repo's REAL `eslint.config.js` against in-memory or real-file fixtures
 * so the gates keep their teeth even if flat-config is later edited.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const RULE = 'codebase-rules/no-missing-as-zero'
const FINANCIAL_RULE = 'codebase-rules/no-missing-financial-zero'
const KNOWN_LIST_PATH = path.join(REPO_ROOT, 'config', 'missing-as-zero-known.json')

const ALLOWED_REASON_PREFIXES = [
  '會印錯',
  '沒印假數字，但也沒講缺什麼',
  '畫面已經會講',
  '只影響排序或長條',
  '沒有頁面在用',
  '加總的起始值',
  '真的就是 0',
  '第二批在修',
  '不確定',
]

const UI_QUOTE_RE = /〔([^｜〕]+)｜([^〕]+)〕/gu
const INTERNAL_DOC_RE = /report-F-\d|list-564|table-564|fix-\d/iu

async function lintSource({ filePath, source, overrideConfig }) {
  const eslint = new ESLint({
    cwd: REPO_ROOT,
    overrideConfigFile: path.join(REPO_ROOT, 'eslint.config.js'),
    ...(overrideConfig ? { overrideConfig } : {}),
  })
  const results = await eslint.lintText(source, { filePath })
  return results[0]
}

const hits = (result) => result.messages.filter((m) => m.ruleId === RULE)
const financialHits = (result) => result.messages.filter((m) => m.ruleId === FINANCIAL_RULE)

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

  it('allows the canonical toNullableNumber and non-zero / non-coercer / optional-call forms (origin/main parity)', async () => {
    const result = await lintSource({
      filePath: path.join(REPO_ROOT, 'src', 'components', 'gateProbe.js'),
      source: `import { toNullableNumber } from '../lib/numericUtils.js'\nexport function probe(x, y) {\n  const a = toNullableNumber(x)\n  const b = y || 0\n  const c = Number(x) || 1\n  const d = Number?.(x) || 0\n  return [a, b, c, d]\n}\n`,
    })
    expect(hits(result).length).toBe(0)
  }, 20000)
})

describe('PD-100 F1 · codebase-rules/no-missing-financial-zero', () => {
  const probeFile = (rel) => path.join(REPO_ROOT, ...rel.split('/'))

  it('M3 · legacy no-missing-as-zero disable comment does NOT suppress newly written ?? 0 (3 real report cases)', async () => {
    const cases = [
      {
        rel: 'api/cron/generate-daily-analysis.js',
        source: [
          'export function f(holding) {',
          '  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)',
          '  return holding.value ?? 0',
          '}',
        ].join('\n'),
      },
      {
        rel: 'src/hooks/usePortfolioDerivedData.js',
        source: [
          'export function f(item) {',
          '  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)',
          '  return { qty: item.qty ?? 0 }',
          '}',
        ].join('\n'),
      },
      {
        rel: 'src/lib/portfolioUtils.js',
        source: [
          'export function f(existing) {',
          '  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)',
          '  const currentQty = existing?.qty ?? 0',
          '  return currentQty',
          '}',
        ].join('\n'),
      },
    ]

    for (const c of cases) {
      const result = await lintSource({
        filePath: probeFile(c.rel),
        source: c.source,
        overrideConfig: [
          {
            files: ['src/*.{js,jsx,mjs}', 'src/**/*.{js,jsx,mjs}', 'api/**/*.{js,mjs}'],
            rules: { [FINANCIAL_RULE]: ['error', { knownEntries: [] }] },
          },
        ],
      })
      expect(financialHits(result), `expected financial error in ${c.rel}`).toHaveLength(1)
      expect(financialHits(result)[0].severity).toBe(2)
    }
  }, 20000)

  it('blocks member nullish fallback: row.pnl ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeMemberNullish.js'),
      source: `export const f = (row) => row.pnl ?? 0\n`,
    })
    expect(financialHits(result)).toHaveLength(1)
    expect(financialHits(result)[0].severity).toBe(2)
  }, 20000)

  it('blocks optional chaining logical-or fallback: row?.todayPnl || 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeOptionalOr.js'),
      source: `export const f = (row) => row?.todayPnl || 0\n`,
    })
    expect(financialHits(result)).toHaveLength(1)
    expect(financialHits(result)[0].severity).toBe(2)
  }, 20000)

  it("blocks computed string property fallback: row['price'] ?? 0", async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeComputed.js'),
      source: `export const f = (row) => row['price'] ?? 0\n`,
    })
    expect(financialHits(result)).toHaveLength(1)
  }, 20000)

  it('blocks parenthesized arithmetic fallbacks: (a.value ?? 0) + (b.value ?? 0)', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeArithmetic.js'),
      source: `export const f = (a, b) => (a.value ?? 0) + (b.value ?? 0)\n`,
    })
    expect(financialHits(result)).toHaveLength(2)
  }, 20000)

  it('blocks nested optional institutional flow fallback: x.net?.foreign ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeNestedOptional.js'),
      source: `export const f = (x) => x.net?.foreign ?? 0\n`,
    })
    expect(financialHits(result)).toHaveLength(1)
  }, 20000)

  it('blocks local financial variable fallback: pnl ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeLocalVar.js'),
      source: `export const f = (pnl) => pnl ?? 0\n`,
    })
    expect(financialHits(result)).toHaveLength(1)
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
    expect(financialHits(result)).toHaveLength(3)
  }, 20000)

  it("blocks typeof-number ternary fallback: typeof x === 'number' ? x : 0", async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeTypeof.js'),
      source: [
        "export const a = (x) => (typeof x === 'number' ? x : 0)",
        "export const b = (pnl) => (typeof pnl !== 'number' ? 0 : pnl)",
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(2)
  }, 20000)

  it('blocks Number.isFinite ternary fallback: Number.isFinite(x) ? x : 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeIsFinite.js'),
      source: [
        'export const a = (x) => (Number.isFinite(x) ? x : 0)',
        'export const b = (price) => (!Number.isFinite(price) ? 0 : price)',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(2)
  }, 20000)

  it('M1 · blocks nullish, comparison, and boolean-alias ternaries on financial fields', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeNullTernary.js'),
      source: [
        'export function f(entry, row, currentPrice, rawNetPnl, toNullableNumber) {',
        '  const a = entry.fee == null ? 0 : toNullableNumber(entry.fee)',
        '  const b = row.pnl === null || row.pnl === undefined ? 0 : row.pnl',
        '  const c = row.pnl != null ? row.pnl : 0',
        '  const d = currentPrice > 0 ? currentPrice : 0',
        '  const e = currentPrice <= 0 ? 0 : currentPrice',
        '  const hasNetPnl = rawNetPnl != null',
        '  const g = hasNetPnl ? rawNetPnl : 0',
        '  return [a, b, c, d, e, g]',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(6)
  }, 20000)

  it('M1 · blocks cross-file converters and same-file nullable helpers like positive(row.qty) ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeConverter.js'),
      source: [
        'function positive(value) {',
        '  const n = Number(value)',
        '  return n > 0 ? n : null',
        '}',
        'export function f(x, row, toNumber, toNullableNumber, parseFormattedNumber) {',
        '  const a = toNumber(x) ?? 0',
        '  const b = toNullableNumber(row.pnl) ?? 0',
        '  const c = parseFormattedNumber(row.price) || 0',
        '  const d = positive(row.qty) ?? 0',
        '  return a + b + c + d',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(4)
  }, 20000)

  it('M1 · blocks same-function local aliases of financial fields (const tmp = row.pnl; return tmp ?? 0)', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeAlias.js'),
      source: [
        'export function a(row) {',
        '  const tmp = row.pnl',
        '  return tmp ?? 0',
        '}',
        'export function b(row) {',
        '  const val = row.price',
        '  return val == null ? 0 : val',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(2)
  }, 20000)

  it('M1 · blocks institutional row.total ?? 0 while allowing non-institutional summary.total ?? 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeInstitutionalTotal.js'),
      source: [
        'export function instRow(row) {',
        '  return { foreign: row.foreign, dealer: row.dealer, total: row.total ?? 0 }',
        '}',
        'export function countSummary(summary) {',
        '  return { hits: summary.hits, total: summary.total ?? 0 }',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(1)
    expect(financialHits(result)[0].line).toBe(2)
  }, 20000)

  it('blocks inner fallback inside reduce while allowing the initial value 0', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeReduce.js'),
      source: [
        'export const bad = (rows) => rows.reduce((s, r) => s + (r.pnl || 0), 0)',
        'export const ok = (rows) => rows.reduce((s, r) => s + r.pnl, 0)',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(1)
    expect(financialHits(result)[0].line).toBe(1)
  }, 20000)

  it('m3 · blocks Chinese and extended English financial field names', async () => {
    const result = await lintSource({
      filePath: probeFile('api/_lib/f1ProbeFields.js'),
      source: [
        'export function f(row) {',
        "  const c1 = row['收盤價'] ?? 0",
        "  const c2 = row['三大法人買賣超股數'] || 0",
        "  const c3 = row['成交金額'] ?? 0",
        "  const c4 = row['報酬率'] ?? 0",
        "  const c5 = row['成交量'] ?? 0",
        "  const c6 = row['漲跌價差'] ?? 0",
        '  const { 市值 = 0 } = row',
        '  const e1 = row.changePct3d ?? 0',
        '  const e2 = row.pnlToday ?? 0',
        '  const e3 = row.priceAtResearch ?? 0',
        '  const e4 = row.marketCap ?? 0',
        '  return [c1, c2, c3, c4, c5, c6, 市值, e1, e2, e3, e4]',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(11)
  }, 20000)

  it('M1 + R2 Major 1 · blocks weight ternary after Math.max/Math.min accumulation (holdingsFilters.js:835 pattern)', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeMathMaxWeight.js'),
      source: [
        'export function computeWeights(rows) {',
        '  let totalValue = 0',
        '  for (const row of rows) {',
        '    if (row.value != null) totalValue += Math.max(0, row.value)',
        '  }',
        '  return rows.map((row) => {',
        '    const value = row.value',
        '    const weight = totalValue > 0 && value != null ? value / totalValue : 0',
        '    return weight',
        '  })',
        '}',
      ].join('\n'),
    })
    expect(financialHits(result)).toHaveLength(1)
    expect(financialHits(result)[0].line).toBe(8)
  }, 20000)

  it('R2 Major 2 · allows layout geometry assignments (width/height/left/top/x/y) while failing financial peer in same file', async () => {
    const result = await lintSource({
      filePath: probeFile('src/components/chips/f1ProbeLayoutGeometry.jsx'),
      source: [
        'export function renderBar(amt, max) {',
        '  const isMeasured = amt != null && Number.isFinite(amt)',
        '  const width = isMeasured ? Math.max(7, (Math.abs(amt) / max) * 80) : 0',
        '  const height = isMeasured ? Math.max(4, (Math.abs(amt) / max) * 40) : 0',
        '  const left = isMeasured ? amt : 0',
        '  const top = isMeasured ? amt : 0',
        '  const x = isMeasured ? amt : 0',
        '  const y = isMeasured ? amt : 0',
        '  // Paired positive control in the same file that MUST fail:',
        '  const displayAmt = isMeasured ? Math.max(7, (Math.abs(amt) / max) * 80) : 0',
        '  return { width, height, left, top, x, y, displayAmt }',
        '}',
      ].join('\n'),
    })
    const reported = financialHits(result)
    expect(reported).toHaveLength(1)
    expect(reported[0].line).toBe(10)
  }, 20000)

  it('m1 + R2 Minor 4 · covers src/stores, src/contexts, src root, src/**/*.mjs, api/**/*.js, and api/**/*.mjs without expanding unrelated api rules', async () => {
    const targets = [
      'src/stores/f1ScopeProbe.js',
      'src/contexts/f1ScopeProbe.js',
      'src/f1ScopeProbe.js',
      'src/lib/contracts/f1ScopeProbe.mjs',
      'api/f1ScopeProbe.js',
      'api/f1ScopeProbe.mjs',
    ]
    for (const rel of targets) {
      const result = await lintSource({
        filePath: probeFile(rel),
        source: `export const f = (row) => (row.pnl ?? 0) + (Number(row.x) || 0)\n`,
      })
      expect(financialHits(result), `expected financial error in ${rel}`).toHaveLength(1)
      expect(financialHits(result)[0].severity).toBe(2)
      expect(hits(result), `expected coercer error in ${rel}`).toHaveLength(1)
    }

    const apiMjsDatetime = await lintSource({
      filePath: probeFile('api/f1DatetimeScopeProbe.mjs'),
      source: `export const f = () => new Date().toLocaleString()\n`,
    })
    expect(
      apiMjsDatetime.messages.filter((m) => m.ruleId === 'codebase-rules/no-browser-local-datetime')
    ).toHaveLength(0)
  }, 20000)

  it('M2 + M4 · allows counts/time/indices/layout/date-parse/indicator-ternary/?? null while failing paired positive controls', async () => {
    const result = await lintSource({
      filePath: probeFile('src/lib/f1ProbeAllowedWithControls.js'),
      source: [
        'function toNumberOrZero(value) {',
        '  const numeric = Number(value)',
        '  return Number.isFinite(numeric) ? numeric : 0',
        '}',
        'function resolveBudgetUsed(budget) {',
        '  const raw = budget?.used ?? budget?.count',
        '  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0',
        '}',
        'export function parseTradeDateTuple(dateStr, toNullableNumber) {',
        '  const full = String(dateStr).match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})/)',
        '  return full ? [toNullableNumber(full[2]) ?? 0, toNullableNumber(full[3]) ?? 0] : [0, 0]',
        '}',
        'export function allowedAndControls(row, arr, map, rect, style, summary, snapshot, budget, toNullableNumber) {',
        '  const c1 = row.count ?? 0',
        '  const c2 = arr.length || 0',
        '  const c3 = map.size ?? 0',
        '  const c4 = summary.missingPriceCount ?? 0',
        '  const c5 = toNumberOrZero(snapshot.holdingsCount)',
        '  const c6 = resolveBudgetUsed(budget)',
        '  const expectedVal = toNullableNumber(summary?.expectedCount)',
        '  const c7 = expectedVal == null ? 0 : Math.max(0, expectedVal)',
        '  const { invalidQtyCount = 0, activeIndex = 0, durationMs = 0 } = summary',
        '  const t1 = row.timestamp || 0',
        '  const t2 = row.foreignStreakDays || 0',
        '  const t3 = toNullableNumber(summary.missingCostCount) ?? 0',
        '  const t4 = toNullableNumber(row.days) ?? 0',
        '  const i1 = row.index ?? 0',
        '  const i2 = row.batchIndex || 0',
        '  const l1 = rect.width || 0',
        '  const l2 = rect.height ?? 0',
        '  const l3 = style.margin ?? 0',
        '  const l4 = style.marginTop ?? 0',
        '  const l5 = style.fontWeight || 0',
        "  const tf = typeof summary.count === 'number' ? summary.count : 0",
        "  const tl = typeof rect.width === 'number' ? rect.width : 0",
        '  const nf = Number.isFinite(row.timestamp) ? row.timestamp : 0',
        '  const nc = Number.isFinite(summary.missingPriceCount) ? summary.missingPriceCount : 0',
        '  const indicator1 = Number.isFinite(row.price) ? 1 : 0',
        '  const indicator2 = row.pnl == null ? 0 : 1',
        '  const sum = arr.reduce((s, r) => s + r.pnl, 0)',
        '  const keepNull = [row.pnl ?? null, row?.todayPnl ?? null, toNullableNumber(row.price) ?? null]',
        '  // Paired positive controls that MUST fail:',
        '  const mustFail1 = row.margin ?? 0',
        '  const mustFail2 = Number.isFinite(row.price) ? row.price : 0',
        '  return [c1, c2, c3, c4, c5, c6, c7, invalidQtyCount, activeIndex, durationMs, t1, t2, t3, t4, i1, i2, l1, l2, l3, l4, l5, tf, tl, nf, nc, indicator1, indicator2, sum, keepNull, mustFail1, mustFail2]',
        '}',
      ].join('\n'),
    })
    const reported = financialHits(result)
    expect(reported).toHaveLength(2)
    expect(reported.map((m) => m.line)).toEqual([43, 44])
  }, 20000)
})

describe('PD-100 F1 · real eslint.config.js + config/missing-as-zero-known.json ratchet', () => {
  const realFileRel = 'src/lib/holdingsFilters.js'
  const realFileAbs = path.join(REPO_ROOT, ...realFileRel.split('/'))
  const realSource = readFileSync(realFileAbs, 'utf8')

  it('M4 · loads default config/missing-as-zero-known.json: passes as-is and fails when emptied', async () => {
    const asIs = await lintSource({ filePath: realFileAbs, source: realSource })
    expect(financialHits(asIs)).toHaveLength(0)

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'pd100-empty-known-'))
    try {
      const emptyPath = path.join(tmpDir, 'empty.json')
      writeFileSync(emptyPath, '[]')
      const withoutKnown = await lintSource({
        filePath: realFileAbs,
        source: realSource,
        overrideConfig: [
          {
            files: ['src/**/*.{js,jsx,mjs}'],
            rules: { [FINANCIAL_RULE]: ['error', { knownListPath: emptyPath }] },
          },
        ],
      })
      expect(financialHits(withoutKnown).length).toBeGreaterThan(0)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 20000)

  it('M4 · line-number shift above stays green while an extra violation in the same shifted file fails', async () => {
    const shifted = `${'\n'.repeat(12)}// inserted lines above\n${realSource}`
    const shiftedClean = await lintSource({ filePath: realFileAbs, source: shifted })
    expect(financialHits(shiftedClean)).toHaveLength(0)

    const shiftedPlusOne = `${shifted}\nexport const __pd100Probe = (row) => row.pnl ?? 0\n`
    const shiftedFail = await lintSource({ filePath: realFileAbs, source: shiftedPlusOne })
    expect(financialHits(shiftedFail)).toHaveLength(1)
    expect(financialHits(shiftedFail)[0].messageId).toBe('missingFinancialAsZero')
  }, 20000)

  it('M4 · real file fails when a known expression is duplicated (+1) or removed (-1 staleKnownEntry)', async () => {
    const knownEntries = JSON.parse(readFileSync(KNOWN_LIST_PATH, 'utf8')).filter(
      (e) => e.file === realFileRel
    )
    const targetEntry = knownEntries.find(
      (e) => e.expression === 'sectorWeights.get(sectorLabel) || 0'
    )
    expect(targetEntry).toBeDefined()
    const targetExpr = targetEntry.expression

    const duplicated = `${realSource}\nexport const __pd100Dup = (sectorWeights, sectorLabel) => ${targetExpr}\n`
    const dupResult = await lintSource({ filePath: realFileAbs, source: duplicated })
    expect(financialHits(dupResult)).toHaveLength(1)
    expect(financialHits(dupResult)[0].messageId).toBe('missingFinancialAsZero')

    const removed = realSource.replace(targetExpr, 'sectorWeights.get(sectorLabel) ?? null')
    expect(removed).not.toBe(realSource)
    const staleResult = await lintSource({ filePath: realFileAbs, source: removed })
    expect(financialHits(staleResult)).toHaveLength(1)
    expect(financialHits(staleResult)[0].messageId).toBe('staleKnownEntry')
  }, 20000)

  it('validates config/missing-as-zero-known.json schema, uniqueness, file existence, taxonomy, public-only refs, and verbatim UI quotes', () => {
    expect(existsSync(KNOWN_LIST_PATH)).toBe(true)
    const entries = JSON.parse(readFileSync(KNOWN_LIST_PATH, 'utf8'))
    expect(Array.isArray(entries)).toBe(true)
    const seen = new Set()
    const fileContentCache = new Map()
    const getFileText = (relPath) => {
      if (!fileContentCache.has(relPath)) {
        fileContentCache.set(relPath, readFileSync(path.join(REPO_ROOT, relPath), 'utf8'))
      }
      return fileContentCache.get(relPath)
    }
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
      expect(
        INTERNAL_DOC_RE.test(entry.reason),
        `internal non-repo doc ref in ${entry.file} :: ${entry.expression}: ${entry.reason}`
      ).toBe(false)
      if (entry.reason.startsWith('畫面已經會講')) {
        const quoteMatches = [...entry.reason.matchAll(UI_QUOTE_RE)]
        expect(
          quoteMatches.length,
          `missing 〔file｜quote〕 in 畫面已經會講 entry ${entry.file} :: ${entry.expression}`
        ).toBeGreaterThan(0)
        for (const [, quoteFile, quoteText] of quoteMatches) {
          expect(
            existsSync(path.join(REPO_ROOT, quoteFile)),
            `quote file missing: ${quoteFile} (for ${entry.file} :: ${entry.expression})`
          ).toBe(true)
          expect(
            getFileText(quoteFile).includes(quoteText),
            `quote text not found verbatim in ${quoteFile}: ${quoteText}`
          ).toBe(true)
        }
      }
      const key = `${entry.file}\0${entry.expression}`
      expect(seen.has(key), `duplicate known entry ${key}`).toBe(false)
      seen.add(key)
    }
  })
})
