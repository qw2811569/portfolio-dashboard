// @ts-check
// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { makeArchive } from './fixtures/hpi-history-archive.mjs'
import { buildJournalReceipt } from '../../api/_lib/hpi-runner/receipt.js'

const historicalTarget = '2026-06-02'

function switchToCorrectedCalendar() {
  vi.resetModules()
  vi.doMock('../../src/lib/twse-holidays.js', async (importOriginal) => {
    const actual = await importOriginal()
    const { holidays: TAIWAN_MARKET_HOLIDAYS, ...api } = actual.buildMarketCalendar({
      records: actual.MARKET_CALENDAR_RECORDS,
      closures: ['TWSE', 'TPEx'].map((market) => ({
        date: historicalTarget,
        market,
        refs: ['test-notice'],
      })),
    })
    return { ...actual, ...api, TAIWAN_MARKET_HOLIDAYS }
  })
}

afterEach(() => {
  vi.doUnmock('../../src/lib/twse-holidays.js')
  vi.resetModules()
})

it('④ rejects an old journal receipt targeting a day now proven closed', async () => {
  const receipt = buildJournalReceipt({
    runId: '2026-06-02-2026-09-11T000000000Z',
    mode: 'shadow',
    targetDate: historicalTarget,
    stage: 'scope',
    outcome: 'ok',
  })
  switchToCorrectedCalendar()
  const { assertJournalReceipt } = await import('../../api/_lib/hpi-runner/receipt.js')
  expect(() => assertJournalReceipt(receipt)).toThrow(
    `targetDate ${historicalTarget} is not a trading day`
  )
})

it('⑤ audit names an old observation outside corrected plan dates', async () => {
  const { archive } = await makeArchive({ dates: ['2026-06-01', historicalTarget, '2026-06-03'] })
  const original = await import('../../scripts/hpi-history-audit.mjs')
  const before = await original.auditHistory(archive)
  expect(before.portfolios[0].findings).not.toContainEqual(
    expect.objectContaining({
      detail: expect.objectContaining({
        reason: '[hpi-history-audit] historical_observation_outside_plan_dates',
      }),
    })
  )
  switchToCorrectedCalendar()
  const { auditHistory } = await import('../../scripts/hpi-history-audit.mjs')
  const corrected = await auditHistory(archive)
  expect(corrected.portfolios[0].findings).toContainEqual(
    expect.objectContaining({
      kind: 'certificate_unchecked',
      date: historicalTarget,
      detail: expect.objectContaining({
        reason: '[hpi-history-audit] historical_observation_outside_plan_dates',
      }),
    })
  )
})
