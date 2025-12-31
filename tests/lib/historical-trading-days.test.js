// @ts-check
import { it, expect } from 'vitest'
import { isTradingDay, resolveLastTradingDayKey } from '../../src/lib/market.js'

// Independent known official dates: this suite can run against the exact pre-fix module.
it.each([
  ['2021-03-01', '2021-02-26'],
  ['2022-05-02', '2022-04-29'],
  ['2023-01-20', '2023-01-17'],
  ['2024-02-08', '2024-02-05'],
  ['2025-09-29', '2025-09-26'],
])('historical non-trading %s resolves to official previous session %s', (day, previous) => {
  expect(isTradingDay(day)).toBe(false)
  expect(resolveLastTradingDayKey(day)).toBe(previous)
})
