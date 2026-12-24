// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'

import { parseRetentionDays } from '../../api/_lib/retention-days.js'
import {
  DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS,
  DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS,
  resolveHoldingsBackupRetentionDays,
  resolvePersistentStateBackupRetentionDays,
} from '../../api/_lib/brain-store.js'
import {
  DAILY_SNAPSHOT_COLD_RETENTION_DAYS,
  DAILY_SNAPSHOT_HOT_RETENTION_DAYS,
  resolveDailySnapshotColdRetentionDays,
  resolveDailySnapshotHotRetentionDays,
} from '../../api/_lib/daily-snapshot.js'

const ENV_KEYS = [
  'HOLDINGS_BACKUP_RETENTION_DAYS',
  'PERSISTENT_STATE_BACKUP_RETENTION_DAYS',
  'DAILY_SNAPSHOT_COLD_RETENTION_DAYS',
  'DAILY_SNAPSHOT_HOT_RETENTION_DAYS',
]

afterEach(() => {
  for (const key of ENV_KEYS) {
    delete process.env[key]
  }
})

describe('parseRetentionDays', () => {
  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['non-numeric', 'abc'],
    ['negative string', '-1'],
    ['negative number', -5],
    ['undefined', undefined],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['boolean true', true],
    ['boolean false', false],
  ])('falls back to default for %s', (_label, raw) => {
    expect(parseRetentionDays(raw, 3650)).toBe(3650)
    expect(parseRetentionDays(raw, 90, { allowZero: false })).toBe(90)
  })

  it.each([
    ['string zero', '0'],
    ['padded zero', ' 0 '],
    ['numeric zero', 0],
  ])(
    'preserves explicit zero for %s when allowZero is true and falls back when false',
    (_label, raw) => {
      expect(parseRetentionDays(raw, 3650)).toBe(0)
      expect(parseRetentionDays(raw, 90, { allowZero: false })).toBe(90)
    }
  )

  it.each([
    ['90', 90],
    [' 30 ', 30],
    [3650, 3650],
  ])('parses valid positive value %j', (raw, expected) => {
    expect(parseRetentionDays(raw, 123)).toBe(expected)
  })

  it('truncates positive floats when integer is true', () => {
    expect(parseRetentionDays('12.9', 90, { integer: true })).toBe(12)
  })

  it('protects every retention env resolver against blank, whitespace, invalid, and negative inputs', () => {
    const cases = ['', '   ', 'abc', '-10']
    for (const raw of cases) {
      process.env.HOLDINGS_BACKUP_RETENTION_DAYS = raw
      process.env.PERSISTENT_STATE_BACKUP_RETENTION_DAYS = raw
      process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS = raw
      process.env.DAILY_SNAPSHOT_HOT_RETENTION_DAYS = raw

      expect(resolveHoldingsBackupRetentionDays()).toBe(DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS)
      expect(resolvePersistentStateBackupRetentionDays()).toBe(
        DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS
      )
      expect(resolveDailySnapshotColdRetentionDays()).toBe(DAILY_SNAPSHOT_COLD_RETENTION_DAYS)
      expect(resolveDailySnapshotHotRetentionDays()).toBe(DAILY_SNAPSHOT_HOT_RETENTION_DAYS)
    }

    process.env.HOLDINGS_BACKUP_RETENTION_DAYS = '0'
    process.env.PERSISTENT_STATE_BACKUP_RETENTION_DAYS = '0'
    process.env.DAILY_SNAPSHOT_COLD_RETENTION_DAYS = '0'
    process.env.DAILY_SNAPSHOT_HOT_RETENTION_DAYS = '0'

    expect(resolveHoldingsBackupRetentionDays()).toBe(0)
    expect(resolvePersistentStateBackupRetentionDays()).toBe(0)
    expect(resolveDailySnapshotColdRetentionDays()).toBe(0)
    expect(resolveDailySnapshotHotRetentionDays()).toBe(0)
  })
})
