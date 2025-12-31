// @ts-check
import { afterEach, describe, expect, it, vi } from 'vitest'
import { archiveSources, auditHistory } from '../../scripts/hpi-history-audit.mjs'
import { makeArchive, makeUpgradeArchive } from './fixtures/hpi-history-archive.mjs'
import { buildRawObject, getRawObjectKey } from '../../api/_lib/corporate-action-manifests-store.js'

const behavior = vi.hoisted(() => ({ seam: null, periodEnd: null }))
vi.mock('../../api/_lib/quantity-action-certificates.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    buildQuantityActionCertificate: async (input) => {
      if (!behavior.seam || (behavior.periodEnd && input.periodEnd !== behavior.periodEnd))
        return actual.buildQuantityActionCertificate(input)
      // Deliberately drops the error and even returns a superficially complete certificate.
      try {
        if (behavior.seam === 'http' || behavior.seam === 'http-invalid')
          await input.fetchImpl('https://fixture.invalid/detail')
        if (behavior.seam === 'finmind')
          await input.queryFinMindDatasetImpl('missing', { code: input.code })
        if (behavior.seam === 'ratio')
          await input.archiveRatioFor({
            code: input.code,
            family: 'split',
            effectiveDate: input.periodEnd,
          })
        if (behavior.seam === 'raw' || behavior.seam === 'raw-corrupt')
          await input.store.putRawObject(
            buildRawObject('fixture absent bytes', { contentType: 'json' })
          )
        if (behavior.seam === 'manifest')
          await input.store.readManifestHead({
            source: 'official',
            market: 'tpex',
            code: input.code,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
          })
        if (behavior.seam === 'publish')
          await input.store.publishManifest({
            source: 'official',
            market: 'tpex',
            code: input.code,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
          })
      } catch {
        /* intentionally swallowed: witness for builder catch { return null } */
      }
      // Retired witness returns the real certificate after swallowing the optional seam error.
      if (behavior.periodEnd) return actual.buildQuantityActionCertificate(input)
      return {
        certificate: {
          domain: 'quantity-actions',
          code: input.code,
          market: input.market,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          status: behavior.seam === 'problem' ? 'incomplete' : 'complete',
          sources: [],
        },
        events: [],
        problems:
          behavior.seam === 'problem' ? ['detail: [hpi-history-audit] legacy archive failure'] : [],
        status: 'complete',
      }
    },
  }
})
afterEach(() => {
  behavior.seam = null
  behavior.periodEnd = null
})

describe('B per-call archive seam side channel', () => {
  it('builder problem text still marks an unchecked error without side-channel failures', async () => {
    const { archive } = await makeArchive({ certificate: true })
    behavior.seam = 'problem'
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        detail: expect.objectContaining({
          problems: ['detail: [hpi-history-audit] legacy archive failure'],
        }),
      })
    )
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
      false
    )
  })
  it.each([
    ['http', 'http_capture_missing'],
    ['http-invalid', 'http_capture_invalid:'],
    ['finmind', 'finmind_capture_missing'],
    ['ratio', 'ratio_capture_missing'],
    ['raw', 'raw_archive_missing'],
    ['raw-corrupt', 'raw object contentType must be json | html'],
    ['manifest', 'manifest head hash or identity mismatch'],
    ['publish', 'manifest_head_missing'],
  ])('B swallowed %s errors remain unchecked without problem text', async (seam, reason) => {
    const { archive, dates } = await makeArchive({ certificate: true })
    if (seam === 'http-invalid')
      archive.httpResponses['https://fixture.invalid/detail'] = { status: 0, body: '{}' }
    if (seam === 'raw-corrupt') {
      const raw = buildRawObject('fixture absent bytes', { contentType: 'json' })
      archive.objects[getRawObjectKey(raw.sha256)] = { ...raw, contentType: 'invalid' }
    }
    if (seam === 'manifest')
      for (const [key, head] of Object.entries(archive.objects))
        if (key.startsWith('corporate-action-manifests/') && key.endsWith('/head.json'))
          head.manifestHash = '0'.repeat(64)
    if (seam === 'publish')
      for (const key of Object.keys(archive.objects))
        if (key.startsWith('corporate-action-manifests/') && key.endsWith('/head.json'))
          delete archive.objects[key]
    behavior.seam = seam
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: expect.objectContaining({
          problems: [],
          seamErrors: [expect.stringContaining(reason)],
        }),
      })
    )
    const sources = archiveSources(archive)
    const input = {
      code: '5543',
      market: 'tpex',
      instrumentType: 'equity',
      periodStart: dates[0],
      periodEnd: dates[0],
    }
    const failed = await sources.certificateFor(input)
    expect(failed.seamErrors).toEqual([expect.stringContaining(reason)])
    behavior.seam = null
    // Independent call: earlier side-channel failures must not leak into a later clean result.
    const clean = await sources.certificateFor({
      ...input,
      code: '9999',
      instrumentType: 'warrant',
    })
    expect(clean.seamErrors).toEqual([])
    expect(failed.seamErrors).toEqual([expect.stringContaining(reason)])
  })
  it('R3-02 retired swallowed seam remains unchecked with a real complete certificate', async () => {
    const { archive, dates, plan } = await makeUpgradeArchive()
    behavior.seam = 'http'
    behavior.periodEnd = dates[0]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(1)
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: expect.objectContaining({
          generation: plan.planHash,
          problems: [],
          seamErrors: ['[hpi-history-audit] http_capture_missing'],
        }),
      }),
    ])
  })
})
