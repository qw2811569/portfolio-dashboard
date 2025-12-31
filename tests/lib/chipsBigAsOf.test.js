// @ts-check
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { resolveChipsFiniteBigAsOf } from '../../src/lib/chipsBigAsOf.js'

const week = '2026-09-18' // 2026-09-18(Fri), synthetic
const prior = '2026-09-11' // 2026-09-11(Fri), synthetic
const row = (big, date) => ({ big, asOf: { big: date } })
describe('#1437 finite-big date and coverage', () => {
  for (const big of [
    null,
    undefined,
    NaN,
    Infinity,
    -Infinity,
    '1.2',
    true,
    [1.2],
    {},
    new Date('2026-09-18T00:00:00Z'),
  ]) {
    for (const date of [week, null]) {
      it(`invalid big ${String(big)} / date ${date} never dates or counts`, () => {
        expect(resolveChipsFiniteBigAsOf([row(big, date)])).toEqual({
          date: null,
          coverage: { dated: 0, undated: 0, weeks: [] },
        })
      })
    }
  }
  for (const big of [0, 1.2, -1.2]) {
    it(`finite ${big} dates its own week, missing date stays undated`, () => {
      expect(resolveChipsFiniteBigAsOf([row(big, week)])).toEqual({
        date: week,
        coverage: { dated: 1, undated: 0, weeks: [week] },
      })
      expect(resolveChipsFiniteBigAsOf([row(big, null)])).toEqual({
        date: null,
        coverage: { dated: 0, undated: 1, weeks: [] },
      })
    })
  }
  it('mixed finite weeks have no single date; an invalid dated row cannot split a real week', () => {
    expect(resolveChipsFiniteBigAsOf([row(0, week), row(1, prior)])).toEqual({
      date: null,
      coverage: { dated: 2, undated: 0, weeks: [prior, week] },
    })
    expect(resolveChipsFiniteBigAsOf([row(0, week), row(null, prior)])).toEqual({
      date: week,
      coverage: { dated: 1, undated: 0, weeks: [week] },
    })
  })
})
