// @ts-check
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as espree from 'espree'
import { describe, expect, it } from 'vitest'
import { FINMIND_DATASET_REGISTRY } from '../../src/lib/dataAdapters/finmindDatasetRegistry.js'
import {
  buildDailyHoldingDossierContext,
  buildFinMindChipContext,
} from '../../src/lib/dossierUtils.js'
import {
  DAILY_TIME_SERIES_PROMPT_DATASETS,
  filterDatedDailyRows,
  formatDailyAsOfTag,
  normalizeStrictDailyDateKey,
  resolveDatedDailySeries,
  resolvePromptExpectedTradingDay,
} from '../../src/lib/promptDailyAsOf.js'

const AS_OF_DATE_PATTERN = /截至\s+(?:\d{4}\/)?\d{1,2}\/\d{1,2}/
const TEST_CODE = '9001'
const TEST_NAME = '測試甲'

const SAMPLE_BY_DATASET = Object.freeze({
  institutional: {
    dated: [
      { date: '2026-12-18', foreign: 50_000, investment: 10_000, dealer: 5_000 },
      { date: '2026-12-17', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-12-16', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-12-15', foreign: 0, investment: 0, dealer: 0 },
      { date: '2026-12-14', foreign: 0, investment: 0, dealer: 0 },
    ],
    undated: [{ foreign: 50_000, investment: 10_000, dealer: 5_000 }],
    numericNeedle: '50',
  },
  valuation: {
    dated: [{ date: '2026-12-18', per: 17.5, pbr: 2.35, dividendYield: 3.1 }],
    undated: [{ per: 17.5, pbr: 2.35, dividendYield: 3.1 }],
    numericNeedle: '17.5',
  },
  margin: {
    dated: [
      { date: '2026-12-18', marginBalance: 1234 },
      { date: '2026-12-17', marginBalance: 1100 },
    ],
    undated: [{ marginBalance: 1234 }, { marginBalance: 1100 }],
    numericNeedle: '134',
  },
  shareholding: {
    dated: [
      { date: '2026-12-18', foreignShareRatio: 18.76 },
      { date: '2026-12-17', foreignShareRatio: 18.5 },
    ],
    undated: [{ foreignShareRatio: 18.76 }, { foreignShareRatio: 18.5 }],
    numericNeedle: '18.76',
  },
})

const FORBIDDEN_UNDATED_DAILY_PATTERNS = [
  /finmind\??\.institutional\??\.?\s*\[/,
  /finmind\??\.institutional\??\.slice\s*\(/,
  /finmind\??\.valuation\??\.?\s*\[/,
  /finmind\??\.valuation\??\.slice\s*\(/,
  /finmind\??\.margin\??\.?\s*\[/,
  /finmind\??\.margin\??\.slice\s*\(/,
  /finmind\??\.shareholding\??\.?\s*\[/,
  /finmind\??\.shareholding\??\.slice\s*\(/,
]

function extractFunctionBody(source, fnName) {
  const ast = espree.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    range: true,
  })
  for (const node of ast.body) {
    const fnNode =
      node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node
    if (fnNode.type === 'FunctionDeclaration' && fnNode.id?.name === fnName) {
      return source.slice(fnNode.body.range[0], fnNode.body.range[1])
    }
  }
  throw new Error(`Function declaration not found: ${fnName}`)
}

describe('promptDailyAsOf helper contract', () => {
  it('strictly accepts only valid daily date strings', () => {
    expect(normalizeStrictDailyDateKey('2026-12-18')).toBe('2026-12-18')
    expect(normalizeStrictDailyDateKey('2026/12/18')).toBe('2026-12-18')
    expect(normalizeStrictDailyDateKey('20261218')).toBe('2026-12-18')

    for (const bad of [
      undefined,
      null,
      '',
      true,
      false,
      20261218,
      ['2026-12-18'],
      new Date('2026-12-18'),
      '2026-02-31',
      '2026-12',
    ]) {
      expect(normalizeStrictDailyDateKey(bad)).toBeNull()
    }
  })

  it('preserves row order while dropping undated and non-object rows', () => {
    const rows = [
      null,
      { value: 1 },
      { date: '2026-12-17', value: 2 },
      { date: '2026-02-31', value: 3 },
      { date: '2026-12-18', value: 4 },
      'bad',
    ]
    expect(filterDatedDailyRows(rows)).toEqual([
      { date: '2026-12-17', value: 2 },
      { date: '2026-12-18', value: 4 },
    ])
  })

  it('resolves expected trading day across weekend and pre-close/post-close timestamps', () => {
    expect(resolvePromptExpectedTradingDay({ referenceDate: '2026-12-18' })).toBe('2026-12-18')
    expect(resolvePromptExpectedTradingDay({ referenceDate: '2026/12/23' })).toBe('2026-12-23')
    expect(resolvePromptExpectedTradingDay({ referenceDate: '2026-12-20' })).toBe('2026-12-18')
    expect(resolvePromptExpectedTradingDay({ now: new Date('2026-12-21T04:39:00+08:00') })).toBe(
      '2026-12-18'
    )
    expect(resolvePromptExpectedTradingDay({ now: new Date('2026-12-21T21:30:00+08:00') })).toBe(
      '2026-12-21'
    )
  })

  it('formats fresh, stale, and cross-year as-of tags consistently', () => {
    expect(formatDailyAsOfTag('2026-12-18', { referenceDate: '2026-12-18' })).toEqual({
      dateKey: '2026-12-18',
      displayDate: '12/18',
      isStale: false,
      text: '截至 12/18',
    })
    expect(formatDailyAsOfTag('2026-11-26', { referenceDate: '2026-12-18' })).toEqual({
      dateKey: '2026-11-26',
      displayDate: '11/26',
      isStale: true,
      text: '截至 11/26，非最新',
    })
    expect(formatDailyAsOfTag('2025-12-18', { referenceDate: '2026-12-18' })).toEqual({
      dateKey: '2025-12-18',
      displayDate: '2025/12/18',
      isStale: true,
      text: '截至 2025/12/18，非最新',
    })
  })

  it('picks max date in window when dateSelection="max"', () => {
    const resolved = resolveDatedDailySeries(
      [
        { date: '2026-12-17', val: 1 },
        { date: '2026-12-18', val: 2 },
        { date: '2026-12-16', val: 3 },
      ],
      { referenceDate: '2026-12-18', dateSelection: 'max', windowSize: 5 }
    )
    expect(resolved?.asOf.dateKey).toBe('2026-12-18')
    expect(resolved?.asOf.isStale).toBe(false)
  })
})

describe('PD-58 anti-regression guard for daily prompt datasets', () => {
  it('registry daily-trading dossier datasets match DAILY_TIME_SERIES_PROMPT_DATASETS exactly', () => {
    const registryDailyDatasets = Object.values(FINMIND_DATASET_REGISTRY)
      .filter((entry) => entry.cadence === 'daily-trading' && entry.includeInDossier !== false)
      .map((entry) => entry.key)
      .sort()
    expect(registryDailyDatasets).toEqual([...DAILY_TIME_SERIES_PROMPT_DATASETS].sort())
  })

  it.each(DAILY_TIME_SERIES_PROMPT_DATASETS)(
    'daily dataset "%s" always carries 截至 date when dated and suppresses numbers when undated',
    (datasetKey) => {
      const sample = SAMPLE_BY_DATASET[datasetKey]
      const makeDossier = (rows) => ({
        code: TEST_CODE,
        name: TEST_NAME,
        position: { qty: 1, cost: 100, price: 110, value: 110, pnl: 10, pct: 10 },
        finmind: { [datasetKey]: rows },
      })

      const compactDated = buildDailyHoldingDossierContext(
        makeDossier(sample.dated),
        {},
        {
          compact: true,
          referenceDate: '2026-12-18',
        }
      )
      const verboseDated = buildDailyHoldingDossierContext(
        makeDossier(sample.dated),
        {},
        {
          compact: false,
          referenceDate: '2026-12-18',
        }
      )
      const chipDated = buildFinMindChipContext(
        { [datasetKey]: sample.dated },
        { referenceDate: '2026-12-18' }
      )
      expect(compactDated).toMatch(AS_OF_DATE_PATTERN)
      expect(verboseDated).toMatch(AS_OF_DATE_PATTERN)
      expect(chipDated).toMatch(AS_OF_DATE_PATTERN)

      const compactUndated = buildDailyHoldingDossierContext(
        makeDossier(sample.undated),
        {},
        {
          compact: true,
          referenceDate: '2026-12-18',
        }
      )
      const chipUndated = buildFinMindChipContext(
        { [datasetKey]: sample.undated },
        { referenceDate: '2026-12-18' }
      )
      const finmindLine =
        compactUndated.split('\n').find((line) => line.startsWith('finmind=')) || ''
      expect(finmindLine).toBe('finmind=無')
      expect(finmindLine).not.toContain(sample.numericNeedle)
      expect(chipUndated).toBe('')
    }
  )

  it('every individual daily segment in compact and verbose outputs carries 截至 date', () => {
    const finmind = Object.fromEntries(
      DAILY_TIME_SERIES_PROMPT_DATASETS.map((key) => [key, SAMPLE_BY_DATASET[key].dated])
    )
    const dossier = {
      code: TEST_CODE,
      name: TEST_NAME,
      position: { qty: 1, cost: 100, price: 110, value: 110, pnl: 10, pct: 10 },
      finmind,
    }
    const compact = buildDailyHoldingDossierContext(
      dossier,
      {},
      {
        compact: true,
        referenceDate: '2026-12-18',
      }
    )
    const finmindLine = compact.split('\n').find((line) => line.startsWith('finmind=')) || ''
    const segments = finmindLine.replace(/^finmind=/, '').split(' | ')
    expect(segments.length).toBe(DAILY_TIME_SERIES_PROMPT_DATASETS.length)
    for (const seg of segments) {
      expect(seg).toMatch(AS_OF_DATE_PATTERN)
    }

    const chipLines = buildFinMindChipContext(finmind, { referenceDate: '2026-12-18' })
      .split('\n')
      .slice(1)
    expect(chipLines.length).toBe(DAILY_TIME_SERIES_PROMPT_DATASETS.length)
    for (const line of chipLines) {
      expect(line).toMatch(AS_OF_DATE_PATTERN)
    }
  })

  it('blocks direct undated reads of daily FinMind arrays inside prompt builders', () => {
    const dossierUtilsSource = readFileSync(
      path.resolve(process.cwd(), 'src/lib/dossierUtils.js'),
      'utf8'
    )
    const stockSignalsSource = readFileSync(
      path.resolve(process.cwd(), 'src/lib/stockSignalsBatch.js'),
      'utf8'
    )
    const dailyAnalysisSource = readFileSync(
      path.resolve(process.cwd(), 'src/lib/dailyAnalysisRuntime.js'),
      'utf8'
    )
    const seriesBuilders = [
      extractFunctionBody(dossierUtilsSource, 'buildCompactFinMindSummary'),
      extractFunctionBody(dossierUtilsSource, 'buildFinMindChipContext'),
      extractFunctionBody(stockSignalsSource, 'buildBatchTargetContextLines'),
      extractFunctionBody(dailyAnalysisSource, 'buildTaiwanMarketSignals'),
    ]
    const rowHelpers = [
      extractFunctionBody(dossierUtilsSource, 'buildCompactValuationParts'),
      extractFunctionBody(dailyAnalysisSource, 'buildFinancialEvidenceForStock'),
    ]
    for (const body of seriesBuilders) {
      expect(body).toContain('resolveDatedDailySeries(')
      for (const pattern of FORBIDDEN_UNDATED_DAILY_PATTERNS) {
        expect(body).not.toMatch(pattern)
      }
    }
    for (const body of rowHelpers) {
      expect(body).toContain('filterDatedDailyRows(')
      for (const pattern of FORBIDDEN_UNDATED_DAILY_PATTERNS) {
        expect(body).not.toMatch(pattern)
      }
    }
  })

  it('catches optional-chaining undated daily FinMind reads such as finmind?.valuation?.[0]', () => {
    const regressions = [
      'const latest = dossier?.finmind?.valuation?.[0]',
      'const recent = finmind?.institutional?.slice(0, 5)',
      'const margin = finmind?.margin?.[0]',
      'const ratio = dossier?.finmind?.shareholding?.slice(0, 2)',
    ]
    for (const snippet of regressions) {
      expect(FORBIDDEN_UNDATED_DAILY_PATTERNS.some((pattern) => pattern.test(snippet))).toBe(true)
    }

    const safeCalls = [
      'const dated = filterDatedDailyRows(dossier?.finmind?.valuation)',
      'const series = resolveDatedDailySeries(finmind?.institutional, opts)',
    ]
    for (const snippet of safeCalls) {
      expect(FORBIDDEN_UNDATED_DAILY_PATTERNS.some((pattern) => pattern.test(snippet))).toBe(false)
    }
  })
})
