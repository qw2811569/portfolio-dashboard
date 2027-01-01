import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  nextTradingDay as sharedNextTradingDay,
  previousTradingDay as sharedPreviousTradingDay,
  tradingDaysBetween as sharedTradingDaysBetween,
} from '../../../api/_lib/hpi-trading-days.js'
import {
  nextTradingDay as runnerNextTradingDay,
  previousTradingDay as runnerPreviousTradingDay,
  tradingDaysBetween as runnerTradingDaysBetween,
} from '../../../api/_lib/hpi-runner/runner.js'
import { RunnerBug } from '../../../api/_lib/hpi-runner/state-machine.js'
import {
  ReaderDataError,
  tradingDaysBetween as readerTradingDaysBetween,
} from '../../../api/_lib/holdings-price-index-reader.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function collectLocalImports(entryRelativePath) {
  const visited = new Set()
  const queue = [resolve(ROOT, entryRelativePath)]
  while (queue.length > 0) {
    const file = queue.pop()
    if (visited.has(file)) continue
    visited.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), match[1])
      if (!visited.has(target)) queue.push(target)
    }
  }
  return [...visited].map((file) => file.slice(ROOT.length + 1)).sort()
}

describe('api/_lib/hpi-trading-days (PD-105 D4)', () => {
  it('shared, runner, and reader return identical trading day sequences across weekends and holidays', () => {
    const cases = [
      ['2026-01-01', '2026-01-06'], // New Year holiday + weekend
      ['2026-08-03', '2026-09-04'], // multi-week range
      ['2026-10-09', '2026-10-12'], // National Day holiday + weekend
      ['2026-01-03', '2026-01-04'], // weekend only -> empty
      ['2026-01-06', '2026-01-05'], // reversed -> empty
    ]
    for (const [start, end] of cases) {
      const expected = sharedTradingDaysBetween(start, end)
      expect(runnerTradingDaysBetween(start, end)).toEqual(expected)
      expect(readerTradingDaysBetween(start, end)).toEqual(expected)
    }

    // Explicit weekday & holiday oracles (never derived from the code under test)
    expect(sharedNextTradingDay('2026-01-05')).toBe('2026-01-06')
    expect(runnerNextTradingDay('2026-01-05')).toBe('2026-01-06')
    expect(sharedNextTradingDay('2026-01-02')).toBe('2026-01-05')
    expect(runnerNextTradingDay('2026-01-02')).toBe('2026-01-05')
    expect(sharedPreviousTradingDay('2026-01-05')).toBe('2026-01-02')
    expect(runnerPreviousTradingDay('2026-01-05')).toBe('2026-01-02')
    expect(runnerTradingDaysBetween('2026-01-01', '2026-01-06')).toEqual([
      '2026-01-02',
      '2026-01-05',
      '2026-01-06',
    ])
    expect(readerTradingDaysBetween('2026-01-01', '2026-01-06')).toEqual([
      '2026-01-02',
      '2026-01-05',
      '2026-01-06',
    ])
  })

  it('preserves caller-specific bound error classes (RunnerBug vs ReaderDataError)', () => {
    const neverTrades = () => false
    expect(() => runnerTradingDaysBetween('2026-01-01', '2026-01-05', neverTrades)).toThrow(
      RunnerBug
    )
    expect(() => readerTradingDaysBetween('2026-01-01', '2026-01-05', neverTrades)).toThrow(
      ReaderDataError
    )
  })

  it('reader transitive import graph never loads api/_lib/hpi-runner/*', () => {
    const readerGraph = collectLocalImports('api/_lib/holdings-price-index-reader.js')
    expect(readerGraph).toContain('api/_lib/hpi-trading-days.js')
    expect(readerGraph.filter((file) => file.includes('hpi-runner'))).toEqual([])
  })
})
