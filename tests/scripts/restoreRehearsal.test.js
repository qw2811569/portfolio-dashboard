import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  deriveLaneCounts,
  validateManifestCompleteness,
} from '../../scripts/run-monthly-restore-rehearsal.mjs'

describe('run-monthly-restore-rehearsal manifest completeness validation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects a manifest with an explicit non-complete status', () => {
    expect(() =>
      validateManifestCompleteness({
        status: 'partial',
        files: [],
        expectedLaneCounts: {},
      })
    ).toThrow(/manifest status=partial/)
  })

  it('rejects a complete manifest when lane counts do not match manifest files', () => {
    expect(() =>
      validateManifestCompleteness({
        status: 'complete',
        files: [
          {
            pathname: 'snapshot/research/2026-04-24/research-index.json',
          },
        ],
        expectedLaneCounts: {
          'snapshot/research/2026-04-24/': 2,
        },
      })
    ).toThrow(/lane count mismatch for snapshot\/research\/2026-04-24\//)
  })

  it('warns and continues for pre-contract manifests missing completeness fields', () => {
    const logger = { warn: vi.fn() }

    expect(() =>
      validateManifestCompleteness(
        {
          files: [
            {
              pathname: 'snapshot/research/2026-04-24/research-index.json',
            },
          ],
        },
        { logger }
      )
    ).not.toThrow()

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('missing status field'))
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('missing expectedLaneCounts field')
    )
  })

  it('fails drill when manifest age > 7 days', () => {
    expect(() =>
      validateManifestCompleteness(
        {
          status: 'complete',
          generatedAt: '2026-05-01T00:00:00.000Z',
          files: [],
          expectedLaneCounts: {},
        },
        { now: new Date('2026-05-09T00:00:01.000Z') }
      )
    ).toThrow(/older than 7 days/)
  })

  it('derives lane counts from artifact parent prefixes', () => {
    expect(
      deriveLaneCounts([
        { pathname: 'snapshot/brain/2026-04-24/strategy-brain.json' },
        { pathname: 'snapshot/brain/2026-04-24/analysis-history-index.json' },
        { pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json' },
      ])
    ).toEqual({
      'snapshot/brain/2026-04-24/': 2,
      'snapshot/localStorage-checkpoint/': 1,
    })
  })

  it('accepts benchmark manifest lane entries with a null URL', () => {
    const manifest = {
      status: 'complete',
      generatedAt: '2026-04-24T00:00:00.000Z',
      files: [
        {
          pathname: 'snapshot/benchmark/2026-04-24.json',
          checksum: 'checksum',
          url: null,
        },
        {
          pathname: 'snapshot/localStorage-checkpoint/2026-04-24.json',
          checksum: 'checkpoint',
        },
      ],
      expectedLaneCounts: {
        'snapshot/benchmark/': 1,
        'snapshot/localStorage-checkpoint/': 1,
      },
    }

    expect(() =>
      validateManifestCompleteness(manifest, { now: new Date('2026-04-25T00:00:00.000Z') })
    ).not.toThrow()
    expect(deriveLaneCounts(manifest.files)).toEqual(manifest.expectedLaneCounts)
  })
})
