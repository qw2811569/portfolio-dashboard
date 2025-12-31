// @ts-check
/**
 * The registry fail-closed rule through the collector's REAL dependency (Codex R4 on
 * #1125: the strict option had been added to one `loadActivePortfolioIds` while the
 * collector imported a same-named loader from tracked-stocks.js that always fell back
 * to the owner). No loader stub here: the collector calls the loader it imports, the
 * loader calls the blob list it imports, and that list throws.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../api/_lib/vercel-blob-store.js', () => ({
  blobList: vi.fn(async () => {
    throw new Error('network down')
  }),
  blobPut: vi.fn(async () => undefined),
}))
vi.mock('../../../api/_lib/blob-tokens.js', () => ({
  getPrivateBlobToken: () => 'test-token',
}))

import { collectClosePrices } from '../../../api/cron/collect-close.js'
import { blobList } from '../../../api/_lib/vercel-blob-store.js'

const NOW = new Date('2026-09-09T14:05:00.000Z')

describe('collectClosePrices · registry outage through the real loader dependency', () => {
  it('the imported loader is the strict one: a registry list failure fails the run closed with zero seal / price / write', async () => {
    const sealEvidenceImpl = vi.fn()
    const runCollector = vi.fn()
    const writeSnapshotCreateOnly = vi.fn()
    await expect(
      collectClosePrices({
        trackedResult: {
          source: 'unit-test',
          records: [
            { portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }] },
          ],
        },
        runCollector,
        writeSnapshotCreateOnly,
        pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
        now: NOW,
        origin: 'http://127.0.0.1:3000',
        loadPortfolioHoldingsImpl: vi.fn(async () => []),
        sealEvidenceImpl,
        readEvidenceImpl: vi.fn(async () => null),
        logger: { info() {}, warn() {}, error() {} },
      })
    ).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        activePortfolioIds: null,
        activePortfolioIdsError: expect.stringContaining('registry unreadable: network down'),
      },
    })
    expect(blobList).toHaveBeenCalled()
    expect(sealEvidenceImpl).not.toHaveBeenCalled()
    expect(runCollector).not.toHaveBeenCalled()
    expect(writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('Codex R6: a malformed list response through the real loader is unreadable too, not an absent registry', async () => {
    // @ts-expect-error — vi.fn mock
    blobList.mockImplementationOnce(async () => ({ wat: [] }))
    const sealEvidenceImpl = vi.fn()
    const writeSnapshotCreateOnly = vi.fn()
    await expect(
      collectClosePrices({
        trackedResult: {
          source: 'unit-test',
          records: [
            { portfolioId: 'me', trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }] },
          ],
        },
        runCollector: vi.fn(),
        writeSnapshotCreateOnly,
        pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
        now: NOW,
        origin: 'http://127.0.0.1:3000',
        loadPortfolioHoldingsImpl: vi.fn(async () => []),
        sealEvidenceImpl,
        readEvidenceImpl: vi.fn(async () => null),
        logger: { info() {}, warn() {}, error() {} },
      })
    ).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { activePortfolioIdsError: expect.stringContaining('malformed list response') },
    })
    expect(sealEvidenceImpl).not.toHaveBeenCalled()
    expect(writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })
})
