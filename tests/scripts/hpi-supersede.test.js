// @ts-check
/**
 * The two supersession lanes (HPI §2.1 / §2.2): dry-run by default, hash BOUND from
 * the sealed object (a hand-typed hash is refused), exact record, create-only, and
 * the store-side hash check refuses a stale binding.
 */
import { describe, expect, it, vi } from 'vitest'
import * as evidenceLane from '../../scripts/hpi-supersede-evidence.mjs'
import * as closeLane from '../../scripts/hpi-supersede-close.mjs'

const NOW = new Date('2026-09-10T01:00:00.000Z')
const HASH = 'c'.repeat(64)

describe('hpi-supersede-evidence', () => {
  const sealed = {
    sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
    sourceRecordHash: HASH,
    payload: { rows: [{ code: '2330', qty: '1' }] },
  }

  it('dry-run by default: prints the exact record with the read hash and writes nothing', async () => {
    const read = vi.fn(async () => sealed)
    const write = vi.fn()
    const lines = []
    const result = await evidenceLane.run(
      ['--portfolio', 'p1', '--date', '2026-09-09', '--reason', 'wrong import'],
      { read, write, now: () => NOW, env: { USER: 'kui' }, log: (l) => lines.push(l) }
    )
    expect(result.written).toBe(false)
    expect(result.record).toEqual({
      schemaVersion: 1,
      portfolioId: 'p1',
      economicDate: '2026-09-09',
      sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
      supersededSha256: HASH,
      reason: 'wrong import',
      createdBy: 'kui',
      createdAt: '2026-09-10T01:00:00.000Z',
    })
    expect(write).not.toHaveBeenCalled()
    expect(lines.join('\n')).toMatch(/dry-run/u)
  })

  it('--confirm writes the record through the store lane (create-only outcome reported)', async () => {
    const write = vi.fn(async (record) => ({
      outcome: 'written',
      sourceKey: record.sourceKey.replace('/2026', '/supersessions/2026'),
    }))
    const result = await evidenceLane.run(
      ['--portfolio', 'p1', '--date', '2026-09-09', '--reason', 'r', '--confirm'],
      { read: async () => sealed, write, now: () => NOW, env: {}, log: () => {} }
    )
    expect(result.written).toBe(true)
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ supersededSha256: HASH, createdBy: 'operator' })
    )
    const again = await evidenceLane.run(
      ['--portfolio', 'p1', '--date', '2026-09-09', '--reason', 'r', '--confirm'],
      {
        read: async () => sealed,
        write: async () => ({ outcome: 'exists', sourceKey: 'x' }),
        now: () => NOW,
        env: {},
        log: () => {},
      }
    )
    expect(again).toMatchObject({ written: false, outcome: 'exists' })
  })

  it('refuses a hand-typed hash, missing arguments and a day with no sealed evidence', async () => {
    expect(() =>
      evidenceLane.parseArgs([
        '--portfolio',
        'p1',
        '--date',
        '2026-09-09',
        '--reason',
        'r',
        '--hash',
        HASH,
      ])
    ).toThrow(/hand-typed hash is refused/u)
    expect(() => evidenceLane.parseArgs(['--portfolio', 'p1', '--date', '2026-09-09'])).toThrow(
      /required/u
    )
    await expect(
      evidenceLane.run(['--portfolio', 'p1', '--date', '2026-09-09', '--reason', 'r'], {
        read: async () => null,
        write: vi.fn(),
        log: () => {},
      })
    ).rejects.toThrow(/nothing to supersede/u)
  })
})

describe('hpi-supersede-close', () => {
  const sealed = {
    sourceKey: 'close-price/2026-09-09.json',
    sourceRecordHash: HASH,
    payload: { prices: { 2330: {} } },
  }

  it('dry-run prints the exact record bound to the sealed snapshot hash; --confirm writes it', async () => {
    const write = vi.fn(async () => ({
      outcome: 'written',
      sourceKey: 'close-price/supersessions/2026-09-09.json',
    }))
    const dry = await closeLane.run(['--date', '2026-09-09', '--reason', 'bad feed'], {
      read: async () => sealed,
      write,
      now: () => NOW,
      env: { LOGNAME: 'ops' },
      log: () => {},
    })
    expect(dry.written).toBe(false)
    expect(dry.record).toEqual({
      schemaVersion: 1,
      marketDate: '2026-09-09',
      sourceKey: 'close-price/2026-09-09.json',
      supersededSha256: HASH,
      reason: 'bad feed',
      createdBy: 'ops',
      createdAt: '2026-09-10T01:00:00.000Z',
    })
    expect(write).not.toHaveBeenCalled()
    const wet = await closeLane.run(['--date', '2026-09-09', '--reason', 'bad feed', '--confirm'], {
      read: async () => sealed,
      write,
      now: () => NOW,
      env: {},
      log: () => {},
    })
    expect(wet.written).toBe(true)
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ supersededSha256: HASH }))
  })

  it('refuses a hand-typed hash and a day with no sealed snapshot', async () => {
    expect(() =>
      closeLane.parseArgs(['--date', '2026-09-09', '--reason', 'r', '--superseded-sha256', HASH])
    ).toThrow(/hand-typed hash is refused/u)
    await expect(
      closeLane.run(['--date', '2026-09-09', '--reason', 'r'], {
        read: async () => null,
        write: vi.fn(),
        log: () => {},
      })
    ).rejects.toThrow(/nothing to supersede/u)
  })
})
