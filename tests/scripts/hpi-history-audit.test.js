// @ts-check
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { archiveSources, auditHistory, markdownReceipt } from '../../scripts/hpi-history-audit.mjs'
import { buildTwseEtfSplitUrl } from '../../api/_lib/adapters/twse-etf-split.js'
import { hashRecord } from '../../api/_lib/jcs.js'
import {
  headKey,
  observationKey,
  pipelineKey,
  planHashOf,
  planKey,
} from '../../api/_lib/holdings-price-index-store.js'
import {
  makeArchive,
  makeUpgradeArchive,
  makeGenerationChain,
  evidenceKey,
  supersessionKey,
} from './fixtures/hpi-history-archive.mjs'

const roots = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})
const temporary = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-audit-'))
  roots.push(dir)
  return dir
}
const cli = (args) =>
  spawnSync(process.execPath, ['scripts/hpi-history-audit.mjs', ...args], { encoding: 'utf8' })

const replacePlan = (archive, plan, changes, { keepRetired = true } = {}) => {
  const next = { ...plan, ...changes }
  next.planHash = planHashOf(next)
  archive.objects[planKey('canonical', 'golden', next.planHash)] = next
  for (const [key, value] of Object.entries(archive.objects)) {
    if (key.includes(`/generations/${plan.planHash}/observations/`)) {
      const date = value.payload.observationDate
      if (date >= next.pipelineStartDate)
        archive.objects[observationKey('canonical', 'golden', next.planHash, date)] = value
      if (!keepRetired) delete archive.objects[key]
    }
  }
  if (!keepRetired) delete archive.objects[planKey('canonical', 'golden', plan.planHash)]
  archive.objects[headKey('canonical', 'golden')].planHash = next.planHash
  return next
}
const supersede = (archive, date) => {
  archive.objects[supersessionKey('golden', date)] = {
    schemaVersion: 1,
    portfolioId: 'golden',
    economicDate: date,
    sourceKey: evidenceKey('golden', date),
    supersededSha256: hashRecord(archive.objects[evidenceKey('golden', date)]),
    reason: 'fixture correction',
    createdBy: 'fixture',
    createdAt: archive.capturedAt,
  }
}
const runArchive = (archive) => {
  const root = temporary()
  const input = path.join(root, 'native.json')
  const output = path.join(root, 'receipt')
  writeFileSync(input, JSON.stringify(archive))
  const result = cli(['--archive', input, '--output-dir', output])
  return { result, receipt: JSON.parse(readFileSync(path.join(output, 'receipt.json'), 'utf8')) }
}
const dropGeneration = (archive, planHash) => {
  for (const key of Object.keys(archive.objects))
    if (key.includes(`/generations/${planHash}/`)) delete archive.objects[key]
}

describe('PD-79 m3 offline audit keeps listing every certificate finding without input_unchecked', () => {
  it('repro from review-2: makeArchive with empty finmindResponses has zero input_unchecked', async () => {
    const { archive } = await makeArchive({ certificate: true })
    archive.finmindResponses = {}
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    const findings = receipt.portfolios.flatMap((p) => p.findings)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.kind === 'certificate_unchecked')).toBe(true)
    expect(findings.some((f) => f.kind === 'input_unchecked')).toBe(false)
  })

  it('same-day archive missing one source on each of two symbols lists both certificate_unchecked findings with zero input_unchecked', async () => {
    const { archive } = await makeArchive({
      certificate: true,
      extraStockInfoRows: [
        {
          stock_id: '9901',
          stock_name: 'fixture-2',
          type: 'tpex',
          industry_category: '建材營造',
          date: '2024-01-01',
        },
      ],
      rowsFor: () => [
        { code: '5543', qty: '1000' },
        { code: '9901', qty: '1000' },
      ],
    })
    // Baseline complete archive is clean.
    const baseline = await auditHistory(archive)
    expect(baseline.status).toBe('clean')

    // Drop one 2024-12-26 FinMind response for each symbol.
    const key5543 = Object.keys(archive.finmindResponses)
      .filter((k) => k.includes('"5543"') && k.includes('"dividend"'))
      .at(-1)
    const key9901 = Object.keys(archive.finmindResponses)
      .filter((k) => k.includes('"9901"') && k.includes('"dividend"'))
      .at(-1)
    expect(key5543).toBeTruthy()
    expect(key9901).toBeTruthy()
    delete archive.finmindResponses[key5543]
    delete archive.finmindResponses[key9901]

    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    const findings = receipt.portfolios.flatMap((p) => p.findings)
    const dayFindings = findings.filter((f) => f.date === '2024-12-26')
    expect(dayFindings.filter((f) => f.kind === 'certificate_unchecked').map((f) => f.detail.code)).toEqual(
      expect.arrayContaining(['5543', '9901'])
    )
    expect(findings.some((f) => f.kind === 'input_unchecked')).toBe(false)
  })
})

describe('Claude R4 retired-tail and lineage witnesses', () => {
  const d0 = '2024-12-25'
  const d1 = '2024-12-26'
  const d2 = '2024-12-27'
  const held = [{ code: '5543', qty: '1000' }]

  it.each(['sell-out', 'no-evidence'])(
    'R4 P1/P2 lost retired %s tail cannot hide a real certificate finding',
    async (shape) => {
      const { archive, plans, results } = await makeGenerationChain([
        {
          dates: [d0, d1],
          rowsFor: (date) => (date === d0 ? held : []),
          noEvidence: shape === 'no-evidence' ? [d1] : [],
          incomplete: true,
        },
        { dates: [d2], rowsFor: () => [] },
      ])
      expect(results[0].get(d1).certificate.status).toBe('incomplete')
      const tailKey = observationKey('canonical', 'golden', plans[0].planHash, d1)
      expect(archive.objects[tailKey].kind).toBe('rejected')
      if (shape === 'no-evidence') {
        expect(archive.objects[evidenceKey('golden', d1)]).toBeUndefined()
        expect(archive.objects[tailKey].payload.reason).toBe('holdings_missing')
      } else expect(archive.objects[evidenceKey('golden', d1)].rows).toEqual([])
      const baseline = runArchive(archive)
      expect(baseline.result.status, baseline.result.stderr).toBe(1)
      expect(baseline.receipt.status).toBe('findings')
      expect(baseline.receipt.portfolios[0].findings).toContainEqual(
        expect.objectContaining({
          kind: 'certificate_incomplete',
          date: d1,
          detail: expect.objectContaining({ generation: plans[0].planHash }),
        })
      )
      delete archive.objects[tailKey]
      const { result, receipt } = runArchive(archive)
      expect(result.status, result.stderr).toBe(2)
      expect(receipt.status).toBe('incomplete')
      expect(receipt.portfolios[0].findings).toContainEqual(
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: d1,
          detail: {
            sourceKey: shape === 'no-evidence' ? null : evidenceKey('golden', d1),
            reason: 'generation_observation_gap',
          },
        })
      )
      expect(receipt.portfolios[0].information).toEqual([])
    }
  )

  it('R4 B4 revisionOf must retain its predecessor even when current dates cover the loss', async () => {
    const { archive, plans } = await makeGenerationChain([
      { dates: [d0, d1] },
      { dates: [d0, d1], link: 'revisionOf' },
    ])
    expect((await auditHistory(archive)).status).toBe('clean')
    expect(plans[1].revisionOf.oldPlanHash).toBe(plans[0].planHash)
    dropGeneration(archive, plans[0].planHash)
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({
        kind: 'input_unchecked',
        detail: {
          reason: 'dangling_lineage',
          generation: plans[1].planHash,
          predecessor: plans[0].planHash,
        },
      }),
    ])
  })

  it('R4 B2b non-head plans must close lineage even with empty lost-day holdings', async () => {
    const { archive, plans } = await makeGenerationChain([
      { dates: [d0], rowsFor: () => [] },
      { dates: [d1] },
      { dates: [d2] },
    ])
    expect((await auditHistory(archive)).status).toBe('clean')
    expect(archive.objects[headKey('canonical', 'golden')].planHash).toBe(plans[2].planHash)
    dropGeneration(archive, plans[0].planHash)
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'input_unchecked',
        detail: {
          reason: 'dangling_lineage',
          generation: plans[1].planHash,
          predecessor: plans[0].planHash,
        },
      })
    )
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: d0,
        detail: expect.objectContaining({ reason: 'generation_observation_gap' }),
      })
    )
  })

  it('R4 B5 missing pipeline cannot label lost history before_pipeline using a surviving plan', async () => {
    const { archive, plan, dates } = await makeUpgradeArchive()
    dropGeneration(archive, plan.planHash)
    delete archive.objects[pipelineKey('canonical', 'golden')]
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: expect.objectContaining({ reason: 'pipeline_start_unknown' }),
      })
    )
    expect(receipt.portfolios[0].information).toEqual([])
  })
})

describe('HPI full-history read-only archive audit #1118', () => {
  it('scans all economic dates, not just the 30-date revision window', async () => {
    const { archive, dates } = await makeArchive()
    const before = JSON.stringify(archive)
    const receipt = await auditHistory(archive)
    expect(dates.length).toBeGreaterThan(30)
    expect(receipt.status).toBe('clean')
    expect(receipt.portfolios[0].checkedInputCount).toBe(dates.length)
    expect(JSON.stringify(archive)).toBe(before)
    expect(markdownReceipt(receipt)).toContain('2026-07-31(Fri)')
  })
  it('finds a supersession outside the economic-date window and also detects its old inputHash change', async () => {
    const { archive, dates } = await makeArchive()
    const date = dates[0]
    archive.objects[supersessionKey('golden', date)] = {
      schemaVersion: 1,
      portfolioId: 'golden',
      economicDate: date,
      sourceKey: evidenceKey('golden', date),
      supersededSha256: hashRecord(archive.objects[evidenceKey('golden', date)]),
      reason: 'fixture correction',
      createdBy: 'fixture',
      createdAt: archive.capturedAt,
    }
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('findings')
    expect(receipt.portfolios[0].findings.map((f) => [f.kind, f.date])).toContainEqual([
      'outside_window_supersession',
      date,
    ])
    expect(receipt.portfolios[0].findings.map((f) => [f.kind, f.date])).toContainEqual([
      'input_hash_mismatch',
      date,
    ])
  })
  it('reconstructs certificates from raw captures and existing current pins, with no new manifest versions', async () => {
    const { archive, results, dates } = await makeArchive({ certificate: true })
    expect(
      results.get(dates.at(-1)).status,
      JSON.stringify(results.get(dates.at(-1)).problems)
    ).toBe('complete')
    const before = JSON.stringify(archive)
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].findings).toEqual([])
    expect(receipt.status).toBe('clean')
    expect(JSON.stringify(archive)).toBe(before)
    const result = await archiveSources(archive).certificateFor({
      code: '5543',
      market: 'tpex',
      instrumentType: 'equity',
      periodStart: dates[1],
      periodEnd: dates[1],
    })
    expect(result.certificate.sources).toEqual(results.get(dates[1]).certificate.sources)
  })
  it('reports certificate coverage intervals without inventing a TTL expiry', async () => {
    const { archive, dates } = await makeArchive({ certificate: true })
    for (const key of Object.keys(archive.objects))
      if (key.startsWith('corporate-action-manifests/') && key.endsWith('/head.json'))
        delete archive.objects[key]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          detail: expect.objectContaining({ code: '5543', periodEnd: dates[0] }),
        }),
      ])
    )
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
  })
  it('flags input drift even when the computed rejection payload stays identical', async () => {
    const { archive, dates } = await makeArchive()
    archive.objects[evidenceKey('golden', dates[0])].sourceSha256 = '2'.repeat(64)
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({ kind: 'input_hash_mismatch', date: dates[0] }),
    ])
  })
  it('checks retired-generation certificates before the current generation start', async () => {
    const { archive, dates, plan } = await makeArchive({ certificate: true })
    const current = { ...plan, pipelineStartDate: dates[1] }
    current.planHash = planHashOf(current)
    archive.objects[planKey('canonical', 'golden', current.planHash)] = current
    archive.objects[observationKey('canonical', 'golden', current.planHash, dates[1])] =
      archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[1])]
    archive.objects[headKey('canonical', 'golden')].planHash = current.planHash
    for (const key of Object.keys(archive.objects))
      if (
        key.startsWith('corporate-action-manifests/') &&
        key.includes(`${dates[0]}_${dates[0]}`) &&
        key.endsWith('/head.json')
      )
        delete archive.objects[key]
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[0],
          detail: expect.objectContaining({ generation: plan.planHash }),
        }),
      ])
    )
  })
  it('checks every retired observation even when its date overlaps the current generation', async () => {
    const { archive, dates, plan, results } = await makeArchive({ certificate: true, prices: true })
    expect(results.get(dates[1]).status).toBe('complete')
    expect(
      archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[1])].payload.linked
    ).toBe(true)
    const current = { ...plan, pipelineStartDate: dates[1] }
    current.planHash = planHashOf(current)
    archive.objects[planKey('canonical', 'golden', current.planHash)] = current
    archive.objects[observationKey('canonical', 'golden', current.planHash, dates[1])] =
      archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[1])]
    archive.objects[headKey('canonical', 'golden')].planHash = current.planHash
    const receipt = await auditHistory(archive)
    // This current generation has a seed, but the retired generation's same date requires the prior-date interval.
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'certificate_unchecked', date: dates[1] }),
      ])
    )
    for (const key of Object.keys(archive.objects))
      if (
        key.startsWith('corporate-action-manifests/') &&
        key.includes(`${dates[0]}_${dates[1]}`) &&
        key.endsWith('/head.json')
      )
        delete archive.objects[key]
    const changed = await auditHistory(archive)
    expect(changed.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[1],
          detail: expect.objectContaining({
            generation: plan.planHash,
            periodStart: dates[0],
            periodEnd: dates[1],
          }),
        }),
      ])
    )
  })
  it('does not accept raw bytes that no longer match the archived content hash', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const key of Object.keys(archive.objects))
      if (key.startsWith('corporate-action-raw/'))
        archive.objects[key] = { ...archive.objects[key], body: archive.objects[key].body + ' ' }
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
  })
  it('a head with an unbound latest record cannot certify a clean archive', async () => {
    const { archive } = await makeArchive()
    archive.objects[headKey('canonical', 'golden')].latestRecordHash = '3'.repeat(64)
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ detail: { reason: 'head_observation_mismatch' } }),
      ])
    )
  })
  it.each(['before_pipeline', 'non_trading', 'after_head'])(
    'current inventory cannot silently drop %s observations',
    async (kind) => {
      const { archive, dates, plan } = await makeArchive()
      let date
      if (kind === 'after_head') {
        date = dates.at(-1)
        const previous =
          archive.objects[observationKey('canonical', 'golden', plan.planHash, dates.at(-2))]
        Object.assign(archive.objects[headKey('canonical', 'golden')], {
          latestObservationDate: dates.at(-2),
          latestRecordKind: previous.kind,
          latestRecordHash: previous.recordHash,
        })
      } else {
        date = kind === 'before_pipeline' ? '2026-05-29' : '2026-06-06'
        const record = structuredClone(
          archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
        )
        record.payload.observationDate = date
        record.recordHash = hashRecord({
          kind: record.kind,
          inputHash: record.inputHash,
          payload: record.payload,
        })
        archive.objects[observationKey('canonical', 'golden', plan.planHash, date)] = record
      }
      const receipt = await auditHistory(archive)
      expect(receipt.status).toBe('incomplete')
      expect(receipt.portfolios[0].findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'input_unchecked',
            date,
            detail: expect.objectContaining({ reason: 'current_observation_outside_head_range' }),
          }),
        ])
      )
    }
  )
  it('rejects unknown HPI inventory keys rather than ignoring them', async () => {
    const { archive, dates, plan } = await makeArchive()
    const key = observationKey('canonical', 'golden', plan.planHash, dates[0])
    archive.objects[key.replace('.json', '-extra.json')] = archive.objects[key]
    await expect(auditHistory(archive)).rejects.toThrow('not a native HPI key')
  })
  it('enumerates every portfolio rather than taking the first inventory entry', async () => {
    const first = await makeArchive()
    const second = await makeArchive({ pid: 'other' })
    Object.assign(first.archive.objects, second.archive.objects)
    const receipt = await auditHistory(first.archive)
    expect(receipt.portfolios.map((p) => p.portfolioId)).toEqual(['golden', 'other'])
    expect(receipt.portfolios.map((p) => p.checkedInputCount)).toEqual([
      first.dates.length,
      second.dates.length,
    ])
  })
  it('supports the shadow namespace without silently reading canonical records', async () => {
    const { archive, dates } = await makeArchive()
    archive.objects = Object.fromEntries(
      Object.entries(archive.objects).map(([key, value]) => [
        key.replace('holdings-price-index/', 'holdings-price-index-shadow/'),
        value,
      ])
    )
    const receipt = await auditHistory(archive, { mode: 'shadow' })
    expect(receipt.status).toBe('clean')
    expect(receipt.portfolios[0].checkedInputCount).toBe(dates.length)
    expect((await auditHistory(archive)).status).toBe('incomplete')
  })
  it('missing identity captures are incomplete rather than an empty-universe clean result', async () => {
    const { archive } = await makeArchive()
    delete archive.securityMaster
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
  })
  it('cannot invent a seed after a missing current-generation observation', async () => {
    const { archive, plan, dates } = await makeArchive()
    delete archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings.map((f) => f.detail.reason)).toContain(
      'predecessor_missing'
    )
  })
  it('rejects an unbound manifest head instead of accepting arbitrary pins', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const key of Object.keys(archive.objects))
      if (key.endsWith('/head.json')) archive.objects[key].manifestHash = '0'.repeat(64)
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
  })
  it.each([null, true, [], {}, { schema: 'hpi-history-archive-v1', inventoryComplete: false }])(
    'rejects malformed or unasserted archive %j',
    async (value) => {
      await expect(auditHistory(value)).rejects.toThrow('[hpi-history-audit]')
    }
  )
  it('CLI emits JSON and md outside the input, preserves source bytes, and refuses rerun overwrite', async () => {
    const { archive } = await makeArchive()
    const root = temporary()
    const input = path.join(root, 'native.json')
    const output = path.join(root, 'receipt')
    const original = JSON.stringify(archive)
    writeFileSync(input, original)
    const run = cli(['--archive', input, '--output-dir', output])
    expect(run.status, run.stderr).toBe(0)
    expect(readFileSync(input, 'utf8')).toBe(original)
    expect(readdirSync(root).sort()).toEqual(['native.json', 'receipt'])
    expect(JSON.parse(readFileSync(path.join(output, 'receipt.json'), 'utf8')).status).toBe('clean')
    expect(readFileSync(path.join(output, 'receipt.md'), 'utf8')).toContain('offline archive')
    expect(readFileSync(path.join(output, 'receipt.md'), 'utf8')).toContain(
      createHash('sha256').update(original).digest('hex')
    )
    expect(cli(['--archive', input, '--output-dir', output]).status).toBe(2)
    expect(readFileSync(input, 'utf8')).toBe(original)
  })
  it('CLI incomplete exit 2 still leaves an honest receipt; no credentials or network required', async () => {
    const { archive } = await makeArchive()
    delete archive.securityMaster
    const root = temporary()
    const input = path.join(root, 'native.json')
    writeFileSync(input, JSON.stringify(archive))
    const output = path.join(root, 'receipt')
    expect(cli(['--archive', input, '--output-dir', output]).status).toBe(2)
    expect(JSON.parse(readFileSync(path.join(output, 'receipt.json'), 'utf8')).status).toBe(
      'incomplete'
    )
  })
  it('CLI findings exit 1 preserves the archive and records the old mismatch date', async () => {
    const { archive, dates } = await makeArchive()
    archive.objects[evidenceKey('golden', dates[0])].sourceSha256 = '2'.repeat(64)
    const root = temporary()
    const input = path.join(root, 'native.json')
    const original = JSON.stringify(archive)
    writeFileSync(input, original)
    const output = path.join(root, 'receipt')
    expect(cli(['--archive', input, '--output-dir', output]).status).toBe(1)
    expect(readFileSync(input, 'utf8')).toBe(original)
    expect(
      JSON.parse(readFileSync(path.join(output, 'receipt.json'), 'utf8')).portfolios[0].findings[0]
        .date
    ).toBe(dates[0])
  })
  it('binds UTF-8 BOM archive bytes and refuses malformed UTF-8 instead of silently replacing bytes', async () => {
    const { archive } = await makeArchive()
    const root = temporary()
    const input = path.join(root, 'native.json')
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify(archive)),
    ])
    writeFileSync(input, bytes)
    const output = path.join(root, 'receipt')
    expect(cli(['--archive', input, '--output-dir', output]).status).toBe(0)
    const expected = createHash('sha256').update(bytes).digest('hex')
    expect(JSON.parse(readFileSync(path.join(output, 'receipt.json'), 'utf8')).archiveSha256).toBe(
      expected
    )
    expect(readFileSync(path.join(output, 'receipt.md'), 'utf8')).toContain(expected)
    const malformed = Buffer.concat([
      Buffer.from(JSON.stringify(archive).slice(0, -1) + ', "unused":"'),
      Buffer.from([0x80]),
      Buffer.from('"}'),
    ])
    writeFileSync(input, malformed)
    expect(
      cli(['--archive', input, '--output-dir', path.join(root, 'malformed-receipt')]).status
    ).toBe(2)
  })
  it('retired-only missing captures are unchecked exit 2, never true certificate findings', async () => {
    const { archive, plan, dates } = await makeArchive({ certificate: true })
    replacePlan(archive, plan, { pipelineStartDate: dates[1] })
    for (const key of Object.keys(archive.objects))
      if (
        key.startsWith('corporate-action-manifests/') &&
        key.includes(`${dates[0]}_${dates[0]}`) &&
        key.endsWith('/head.json')
      )
        delete archive.objects[key]
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[0],
          detail: expect.objectContaining({ generation: plan.planHash }),
        }),
      ])
    )
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'input_unchecked')).toBe(false)
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
      false
    )
  })
  it('complete captures proving a real certificate problem are findings exit 1 in the current generation', async () => {
    const { archive, results, dates } = await makeArchive({
      certificate: true,
      prices: true,
      incompleteCertificate: true,
    })
    expect(results.get(dates[1]).status).toBe('incomplete')
    expect(results.get(dates[1]).problems.some((p) => p.includes('[hpi-history-audit]'))).toBe(
      false
    )
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(1)
    expect(receipt.status).toBe('findings')
    expect(receipt.portfolios[0].findings.map((f) => f.kind)).toEqual(['certificate_incomplete'])
    expect(receipt.portfolios[0].checkedInputCount).toBe(1)
  })
  it('current swallowed missing FinMind captures are explicitly certificate_unchecked', async () => {
    const { archive } = await makeArchive({ certificate: true })
    archive.finmindResponses = {}
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_unchecked')).toBe(
      true
    )
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
      false
    )
  })
  it('missing ratio capture is distinct from an explicit archived null result', async () => {
    const { archive } = await makeArchive()
    const payload = JSON.parse(
      readFileSync('tests/fixtures/corporate-actions/twse/twtcau-2025-05-06.json', 'utf8')
    )
    const request = { startDate: '2025-06-17', endDate: '2025-06-18' }
    archive.httpResponses[buildTwseEtfSplitUrl('TWTCAU', request)] = {
      status: 200,
      body: JSON.stringify({ ...payload, startDate: '20250617', endDate: '20250618' }),
    }
    const input = {
      code: '0050',
      market: 'twse',
      instrumentType: 'etf',
      periodStart: request.startDate,
      periodEnd: request.endDate,
    }
    await expect(archiveSources(archive).certificateFor(input)).rejects.toThrow(
      'ratio_capture_missing'
    )
    archive.quantityRatios[JSON.stringify(['0050', 'split', '2025-06-18'])] = null
    // Explicit null gets past the ratio seam; this deliberately minimal archive then lacks raw bytes.
    await expect(archiveSources(archive).certificateFor(input)).rejects.toThrow(
      'raw_archive_missing'
    )
  })
  it('the 30th economic date is inside and the 31st is outside the revision window', async () => {
    const { archive, dates } = await makeArchive()
    supersede(archive, dates.at(-30))
    supersede(archive, dates.at(-31))
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].revisionWindowStart).toBe(dates.at(-30))
    expect(
      receipt.portfolios[0].findings
        .filter((f) => f.kind === 'outside_window_supersession')
        .map((f) => f.date)
    ).toEqual([dates.at(-31)])
  })
  it('upgrade window starts at the current generation, not its earliest evidence', async () => {
    const { archive, dates, plan } = await makeArchive()
    replacePlan(archive, plan, { pipelineStartDate: '2026-07-27' })
    supersede(archive, '2026-07-20')
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].revisionWindowStart).toBe('2026-07-27')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'outside_window_supersession', date: '2026-07-20' }),
      ])
    )
    expect(dates.at(-1)).toBe('2026-07-31')
  })
  it.each(['before_pipeline', 'after_head', 'non_trading'])(
    'unconsumed %s evidence is information and keeps a complete audit clean',
    async (kind) => {
      const { archive, dates, plan } = await makeArchive()
      const date =
        kind === 'before_pipeline'
          ? '2026-05-29'
          : kind === 'non_trading'
            ? '2026-06-06'
            : dates.at(-1)
      if (kind !== 'after_head')
        archive.objects[evidenceKey('golden', date)] = {
          ...archive.objects[evidenceKey('golden', dates[0])],
          economicDate: date,
          rows: [{ code: '5543', qty: '1000' }],
        }
      else {
        delete archive.objects[observationKey('canonical', 'golden', plan.planHash, date)]
        const previous =
          archive.objects[observationKey('canonical', 'golden', plan.planHash, dates.at(-2))]
        Object.assign(archive.objects[headKey('canonical', 'golden')], {
          latestObservationDate: dates.at(-2),
          latestRecordKind: previous.kind,
          latestRecordHash: previous.recordHash,
        })
        archive.objects[evidenceKey('golden', date)].rows = [{ code: '5543', qty: '1000' }]
      }
      const { result, receipt } = runArchive(archive)
      expect(result.status, result.stderr).toBe(0)
      expect(receipt.status).toBe('clean')
      expect(receipt.portfolios[0].findings).toEqual([])
      expect(receipt.portfolios[0].information).toContainEqual(
        expect.objectContaining({
          kind: 'evidence_not_consumed',
          date,
          detail: expect.objectContaining({ reason: kind }),
        })
      )
      expect(markdownReceipt(receipt)).toContain('evidence_not_consumed')
    }
  )
  it('a retired generation cannot silently seed after a missing predecessor', async () => {
    const { archive, plan, dates } = await makeArchive({ certificate: true })
    replacePlan(archive, plan, { pipelineStartDate: dates[1] })
    delete archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[1],
          detail: expect.objectContaining({
            reason: '[hpi-history-audit] historical_predecessor_missing',
          }),
        }),
      ])
    )
  })
  it('a retired observation outside its plan dates is unchecked, never a seed', async () => {
    const { archive, plan, dates } = await makeArchive()
    const oldPlan = { ...plan, pipelineStartDate: dates[2] }
    oldPlan.planHash = planHashOf(oldPlan)
    archive.objects[planKey('canonical', 'golden', oldPlan.planHash)] = oldPlan
    archive.objects[observationKey('canonical', 'golden', oldPlan.planHash, dates[0])] =
      archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[0],
          detail: expect.objectContaining({
            reason: '[hpi-history-audit] historical_observation_outside_plan_dates',
          }),
        }),
      ])
    )
  })
  it('snapshot date and evidence portfolio must bind to the inventory locator', async () => {
    const { archive, dates } = await makeArchive()
    const payload = archive.objects[evidenceKey('golden', dates[0])]
    payload.economicDate = dates[1]
    await expect(auditHistory(archive)).rejects.toThrow('date binding mismatch')
    payload.economicDate = dates[0]
    payload.portfolioId = 'other'
    await expect(auditHistory(archive)).rejects.toThrow('evidence portfolio binding mismatch')
  })
  it('identity capture later than the archive is invalid', async () => {
    const { archive } = await makeArchive()
    archive.securityMaster.capturedAt = '2026-10-12T00:00:01.000Z'
    await expect(auditHistory(archive)).rejects.toThrow('invalid security master capture')
  })
  it('manifest head version must bind to the immutable key version before replay', async () => {
    const { archive, dates } = await makeArchive({ certificate: true })
    for (const [key, head] of Object.entries(archive.objects))
      if (key.startsWith('corporate-action-manifests/') && key.endsWith('/head.json'))
        head.version++
    await expect(
      archiveSources(archive).certificateFor({
        code: '5543',
        market: 'tpex',
        instrumentType: 'equity',
        periodStart: dates[0],
        periodEnd: dates[0],
      })
    ).rejects.toThrow('manifest head locator mismatch')
  })
  it('unsupported generations are unchecked and never compared using the current CALC_VERSION', async () => {
    const { archive, plan } = await makeArchive()
    replacePlan(archive, plan, { calcVersion: 'hpi-unsupported-v999' }, { keepRetired: false })
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({
        kind: 'input_unchecked',
        detail: { reason: 'unsupported_generation' },
      }),
    ])
  })
  it('CLI requires explicit output-dir before reading the archive', () => {
    const result = cli(['--archive', path.join(temporary(), 'absent.json')])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--output-dir')
    expect(result.stderr).not.toContain('ENOENT')
  })
  it('every Markdown hash mismatch states its possible provenance drift', async () => {
    const { archive, dates } = await makeArchive()
    for (const date of dates.slice(0, 2))
      archive.objects[evidenceKey('golden', date)].sourceSha256 = '2'.repeat(64)
    const lines = markdownReceipt(await auditHistory(archive))
      .split('\n')
      .filter((line) => line.includes('input_hash_mismatch'))
    expect(lines.length).toBe(2)
    expect(lines.every((line) => line.includes('可能只是 provenance'))).toBe(true)
  })
  it.each([0, 199, 600, 204])(
    'invalid HTTP capture status %s is unchecked exit 2, never a real coverage finding',
    async (status) => {
      const { archive } = await makeArchive({ certificate: true })
      for (const response of Object.values(archive.httpResponses)) response.status = status
      const { result, receipt } = runArchive(archive)
      expect(result.status, result.stderr).toBe(2)
      expect(receipt.status).toBe('incomplete')
      expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_unchecked')).toBe(
        true
      )
      expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
        false
      )
      expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    }
  )
  it('a valid empty HTTP 204 capture is replayed as no-body, not an invalid archive gap', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const response of Object.values(archive.httpResponses)) {
      response.status = 204
      response.body = ''
    }
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(1)
    expect(receipt.status).toBe('findings')
    expect(receipt.portfolios[0].findings.every((f) => f.kind === 'certificate_incomplete')).toBe(
      true
    )
    expect(
      receipt.portfolios[0].findings
        .flatMap((f) => f.detail.problems)
        .some((p) => p.includes('http_capture_invalid'))
    ).toBe(false)
  })
})

describe('Claude R2 A and D data witnesses', () => {
  it('A2 whole retired generation loss preserves the pipeline lower bound and reports lineage', async () => {
    const { archive, plan, currentPlan, dates } = await makeUpgradeArchive()
    expect(archive.objects[pipelineKey('canonical', 'golden')].pipelineStartDate).toBe(dates[0])
    expect(currentPlan.supersedes.oldPlanHash).toBe(plan.planHash)
    for (const key of Object.keys(archive.objects))
      if (key.includes(`/generations/${plan.planHash}/`)) delete archive.objects[key]
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'input_unchecked',
          detail: {
            reason: 'dangling_lineage',
            generation: currentPlan.planHash,
            predecessor: plan.planHash,
          },
        }),
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: dates[0],
          detail: expect.objectContaining({ reason: 'generation_observation_gap' }),
        }),
      ])
    )
    expect(receipt.portfolios[0].information).toEqual([])
  })
  it('A2 head without pipeline.json is unchecked even with complete generation objects', async () => {
    const { archive } = await makeArchive({ certificate: true })
    delete archive.objects[pipelineKey('canonical', 'golden')]
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({ kind: 'input_unchecked', detail: { reason: 'pipeline_missing' } }),
    ])
  })
  it('A2 dangling lineage is unchecked even without evidence in the lost generation', async () => {
    const { archive, plan, currentPlan, dates } = await makeUpgradeArchive()
    for (const key of Object.keys(archive.objects))
      if (key.includes(`/generations/${plan.planHash}/`)) delete archive.objects[key]
    delete archive.objects[evidenceKey('golden', dates[0])]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual([
      expect.objectContaining({
        kind: 'input_unchecked',
        detail: {
          reason: 'dangling_lineage',
          generation: currentPlan.planHash,
          predecessor: plan.planHash,
        },
      }),
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: { sourceKey: null, reason: 'generation_observation_gap' },
      }),
    ])
  })
  it('R2-T0 upgrade seed remains clean; R2-T1 lost earliest retired tail is incomplete', async () => {
    const { archive, plan, dates } = await makeUpgradeArchive()
    const baseline = await auditHistory(archive)
    expect(baseline.status).toBe('clean')
    expect(baseline.portfolios[0].checkedInputCount).toBe(1)
    delete archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    const { result, receipt } = runArchive(archive)
    expect(result.status, result.stderr).toBe(2)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: expect.objectContaining({ reason: 'generation_observation_gap' }),
      })
    )
    expect(receipt.portfolios[0].information).toEqual([])
  })
  it('A no plans cannot infer a lower bound from surviving observations', async () => {
    const { archive, dates } = await makeUpgradeArchive()
    for (const key of Object.keys(archive.objects))
      if (
        key.endsWith('/plan.json') ||
        key.endsWith('/pipeline.json') ||
        key.includes('/observations/')
      )
        delete archive.objects[key]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        date: dates[0],
        detail: expect.objectContaining({ reason: 'pipeline_start_unknown' }),
      })
    )
    expect(receipt.portfolios[0].information).toEqual([])
  })
  it('A2 no plans with retained pipeline still reports the in-range observation gap', async () => {
    const { archive, dates } = await makeUpgradeArchive()
    for (const key of Object.keys(archive.objects))
      if (key.endsWith('/plan.json') || key.includes('/observations/')) delete archive.objects[key]
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        date: dates[0],
        detail: expect.objectContaining({ reason: 'generation_observation_gap' }),
      })
    )
    expect(receipt.portfolios[0].information).toEqual([])
  })
  it('D02 current expected gaps are never simultaneously called unconsumed information', async () => {
    const { archive, dates, plan } = await makeArchive({ certificate: true })
    delete archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        date: dates[0],
        detail: { reason: 'observation_missing' },
      })
    )
    expect(
      receipt.portfolios[0].findings.some((f) => f.detail.reason === 'generation_observation_gap')
    ).toBe(false)
    expect(receipt.portfolios[0].information).toEqual([])
  })
  it('D03 current identity rows cannot disappear into clean with zero checked hashes', async () => {
    const { archive, dates } = await makeArchive({ certificate: true })
    archive.securityMaster.stockInfoRows = []
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        date: dates[0],
        detail: { reason: 'identity_incomplete' },
      })
    )
  })
  it('D04 retired identity rows must have their own unchecked witness', async () => {
    const { archive, dates, plan } = await makeUpgradeArchive()
    archive.securityMaster.stockInfoRows = []
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'certificate_unchecked',
        date: dates[0],
        detail: { generation: plan.planHash, reason: 'historical_identity_incomplete' },
      })
    )
  })
  it('D08 head beyond archive asOfDate is invalid even with no later observations or evidence', async () => {
    const { archive, dates } = await makeArchive()
    archive.objects[headKey('canonical', 'golden')].latestObservationDate = '2026-08-03'
    expect(archive.asOfDate).toBe(dates.at(-1))
    await expect(auditHistory(archive)).rejects.toThrow('head is beyond archive asOfDate')
  })
  it('D09 evidence beyond archive asOfDate is invalid even without an observation', async () => {
    const { archive, dates } = await makeArchive()
    archive.objects[evidenceKey('golden', '2026-08-03')] = {
      ...archive.objects[evidenceKey('golden', dates[0])],
      economicDate: '2026-08-03',
      sealedAt: '2026-08-03T14:00:00.000Z',
    }
    await expect(auditHistory(archive)).rejects.toThrow('evidence is beyond archive asOfDate')
  })
  it('D10 retired observation beyond archive asOfDate is invalid independently of head and evidence', async () => {
    const { archive, dates, plan } = await makeArchive()
    const retired = { ...plan, pipelineStartDate: '2026-07-01' }
    retired.planHash = planHashOf(retired)
    archive.objects[planKey('canonical', 'golden', retired.planHash)] = retired
    const record = structuredClone(
      archive.objects[observationKey('canonical', 'golden', plan.planHash, dates[0])]
    )
    record.payload.observationDate = '2026-08-03'
    record.recordHash = hashRecord({
      kind: record.kind,
      inputHash: record.inputHash,
      payload: record.payload,
    })
    archive.objects[observationKey('canonical', 'golden', retired.planHash, '2026-08-03')] = record
    await expect(auditHistory(archive)).rejects.toThrow(
      'historical observation beyond archive asOfDate'
    )
  })
  it.each(['status', 'body'])(
    'D11/D12 missing HTTP %s is an archive gap rather than a real coverage finding',
    async (field) => {
      const { archive } = await makeArchive({ certificate: true })
      for (const capture of Object.values(archive.httpResponses)) delete capture[field]
      const receipt = await auditHistory(archive)
      expect(receipt.status).toBe('incomplete')
      expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
        false
      )
      expect(
        receipt.portfolios[0].findings.flatMap((f) =>
          [...(f.detail.seamErrors ?? []), f.detail.reason].filter(Boolean)
        )
      ).toContain('[hpi-history-audit] http_capture_missing')
    }
  )
  it('D13 FinMind capture data must be an array, never a zero-row response', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const capture of Object.values(archive.finmindResponses)) capture.data = {}
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings.some((f) => f.kind === 'certificate_incomplete')).toBe(
      false
    )
    expect(
      receipt.portfolios[0].findings.flatMap((f) =>
        [...(f.detail.seamErrors ?? []), f.detail.reason].filter(Boolean)
      )
    ).toContain('[hpi-history-audit] finmind_capture_missing')
  })
  it('D14 body SHA cannot establish raw contentType equality', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const [key, raw] of Object.entries(archive.objects))
      if (key.startsWith('corporate-action-raw/'))
        archive.objects[key] = { ...raw, contentType: raw.contentType === 'json' ? 'html' : 'json' }
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(
      receipt.portfolios[0].findings.flatMap((f) =>
        [...(f.detail.seamErrors ?? []), f.detail.reason].filter(Boolean)
      )
    ).toContain('[hpi-history-audit] raw_archive_mismatch')
  })
  it('D15 self-consistent stored manifests must also match replayed proposal bytes', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const [key, head] of Object.entries(archive.objects)) {
      if (!key.startsWith('corporate-action-manifests/') || !key.endsWith('/head.json')) continue
      const manifest = archive.objects[head.manifestKey]
      manifest.coverages[0].schemaFingerprint = '9'.repeat(64)
      head.manifestHash = hashRecord(manifest)
    }
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(
      receipt.portfolios[0].findings.flatMap((f) =>
        [...(f.detail.seamErrors ?? []), f.detail.reason].filter(Boolean)
      )
    ).toContain('[hpi-history-audit] manifest_replay_mismatch')
  })
  it('D16 immutable manifest hash binds to head before using any pins', async () => {
    const { archive } = await makeArchive({ certificate: true })
    for (const [key, head] of Object.entries(archive.objects))
      if (key.startsWith('corporate-action-manifests/') && key.endsWith('/head.json'))
        archive.objects[head.manifestKey].coverages[0].filterRule += ': altered archived metadata'
    const receipt = await auditHistory(archive)
    expect(receipt.status).toBe('incomplete')
    expect(
      receipt.portfolios[0].findings.flatMap((f) =>
        [...(f.detail.seamErrors ?? []), f.detail.reason].filter(Boolean)
      )
    ).toContain('[hpi-history-audit] manifest head hash or identity mismatch')
  })
  it('D17 empty reversed generation range cannot certify clean checked zero', async () => {
    const { archive, dates, plan } = await makeArchive()
    replacePlan(archive, plan, { pipelineStartDate: '2026-08-03' }, { keepRetired: false })
    const receipt = await auditHistory(archive)
    expect(receipt.portfolios[0].checkedInputCount).toBe(0)
    expect(receipt.portfolios[0].findings).toContainEqual(
      expect.objectContaining({
        kind: 'input_unchecked',
        date: null,
        detail: { reason: 'generation_date_range_invalid' },
      })
    )
    expect(receipt.asOfDate).toBe(dates.at(-1))
  })
})
