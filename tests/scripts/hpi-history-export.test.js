// @ts-check
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportHistoryArchive, run } from '../../scripts/hpi-history-export.mjs'
import { auditHistory } from '../../scripts/hpi-history-audit.mjs'
import { hashRecord } from '../../api/_lib/jcs.js'
import { headKey, observationKey } from '../../api/_lib/holdings-price-index-store.js'
import {
  buildRawObject,
  getManifestHeadKey,
  getManifestVersionKey,
  getRawObjectKey,
} from '../../api/_lib/corporate-action-manifests-store.js'
import {
  makeArchive,
  makeGenerationChain,
  makeUpgradeArchive,
} from './fixtures/hpi-history-archive.mjs'

// This suite supplies synthetic transport responses. The actual gate subprocess and receiver
// are exercised by npm run test:finmind-research-entries, including refused-entry 0 sends.
vi.mock('../../scripts/lib/finmind-research-cli.mjs', () => ({
  createResearchQuery:
    () =>
    async (dataset, options = {}) => {
      const { queryFinMindDataset } = await import('../../api/_lib/finmind-governor.js')
      return queryFinMindDataset(dataset, options)
    },
}))

const BUCKET = 'fake-private-bucket'
const START = Date.parse('2026-10-15T01:00:00.000Z')
const roots = []
const temporary = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-export-'))
  roots.push(dir)
  return dir
}
let sandbox = ''
beforeEach(() => {
  // Every local mirror root the five stores could promote into lives under the sandbox.
  sandbox = temporary()
  vi.stubEnv('GCS_BUCKET_PRIVATE', BUCKET)
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', path.join(sandbox, 'data'))
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', path.join(sandbox, 'evidence'))
  vi.stubEnv('CLOSE_PRICE_DATA_DIR', path.join(sandbox, 'close'))
  for (const prefix of [
    'HOLDINGS_EVIDENCE',
    'HOLDINGS_PRICE_INDEX',
    'HOLDINGS_PRICE_INDEX_SHADOW',
    'CLOSE_PRICE',
    'CORPORATE_ACTION_MANIFESTS',
  ])
    vi.stubEnv(`STORAGE_PRIMARY_${prefix}`, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

/** An in-memory GCS bucket: cursor pagination, generations, head; `ghosts` list but do not read. */
function fakeGcs(objects, { pageSize = 3 } = {}) {
  const store = new Map()
  let generation = 7000
  const put = (key, value) =>
    store.set(key, {
      bytes: Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)),
      generation: String(++generation),
    })
  for (const [key, value] of Object.entries(objects)) put(key, value)
  const calls = []
  const hooks = { afterRead: null }
  const ghosts = new Set()
  const duplicates = new Set()
  return {
    store,
    put,
    calls,
    hooks,
    ghosts,
    duplicates,
    gcsListPrefixImpl: async (bucket, prefix, { cursor } = {}) => {
      calls.push({ op: 'list', bucket, key: prefix })
      const keys = [...new Set([...store.keys(), ...ghosts])]
        .filter((k) => k.startsWith(prefix))
        .sort()
      const listed = keys.flatMap((key) => (duplicates.has(key) ? [key, key] : [key]))
      const start = cursor ? Number(cursor) : 0
      const end = start + pageSize
      return {
        items: listed.slice(start, end).map((key) => ({ key, pathname: key })),
        cursor: end < listed.length ? String(end) : null,
      }
    },
    gcsReadWithVersionImpl: async (bucket, key) => {
      calls.push({ op: 'read', bucket, key })
      const object = ghosts.has(key) ? null : store.get(key)
      const result = object
        ? { body: object.bytes, contentType: 'application/json', generation: object.generation }
        : null
      hooks.afterRead?.(key)
      return result
    },
    gcsHeadImpl: async (bucket, key) => {
      calls.push({ op: 'head', bucket, key })
      const object = ghosts.has(key) ? null : store.get(key)
      return object ? { etag: null, generation: object.generation, lastModified: null } : null
    },
  }
}
/** The loader's own deps, faked: FinMind twice, the TWSE catalog once. */
function masterDeps(securityMaster, { fail = null } = {}) {
  const calls = []
  return {
    calls,
    deps: {
      queryFinMindDatasetImpl: async (dataset) => {
        calls.push(dataset)
        if (fail) throw fail
        return {
          data: dataset === 'stockInfo' ? securityMaster.stockInfoRows : securityMaster.warrantRows,
        }
      },
      fetchListedStocksCatalogImpl: async () => {
        calls.push('twse catalog')
        return securityMaster.twseCatalogRows
      },
    },
  }
}
const clock = () => {
  let tick = 0
  return () => new Date(START + tick++ * 1000)
}
const depsFor = (gcs, securityMaster, extra = {}) => ({
  gcsListPrefixImpl: gcs.gcsListPrefixImpl,
  gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
  gcsHeadImpl: gcs.gcsHeadImpl,
  securityMasterDeps: masterDeps(securityMaster).deps,
  now: clock(),
  ...extra,
})
async function exportArchive(
  original,
  { pageSize = 3, configure = null, args = [], extra = {} } = {}
) {
  const gcs = fakeGcs(original.objects, { pageSize })
  configure?.(gcs)
  const out = path.join(sandbox, 'export')
  const lines = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk))
    return true
  })
  const code = await run(
    ['--output-dir', out, ...args],
    depsFor(gcs, original.securityMaster, extra)
  )
  vi.mocked(process.stdout.write).mockRestore()
  const file = path.join(out, 'archive.json')
  const bytes = readFileSync(file)
  return { code, gcs, out, file, bytes, archive: JSON.parse(bytes.toString('utf8')), lines }
}
async function exportFails(original, pattern, options = {}) {
  const gcs = fakeGcs(original.objects, { pageSize: options.pageSize ?? 3 })
  options.configure?.(gcs)
  const out = path.join(sandbox, 'export')
  await expect(
    run(
      ['--output-dir', out, ...(options.args ?? [])],
      depsFor(gcs, original.securityMaster, options.extra)
    )
  ).rejects.toThrow(pattern)
  // fail closed: no output directory, no archive
  expect(existsSync(out)).toBe(false)
  return gcs
}
const auditCli = (file, { mode = 'canonical' } = {}) => {
  const out = path.join(temporary(), 'receipt')
  const result = spawnSync(
    process.execPath,
    ['scripts/hpi-history-audit.mjs', '--archive', file, '--output-dir', out, '--mode', mode],
    { encoding: 'utf8' }
  )
  return { result, receipt: JSON.parse(readFileSync(path.join(out, 'receipt.json'), 'utf8')) }
}
const writeArchive = (archive) => {
  const file = path.join(temporary(), 'original.json')
  writeFileSync(file, JSON.stringify(archive))
  return file
}
// Only the capture time and the bytes differ between the exported and the producer archive.
const comparable = ({
  capturedAt,
  identityCapturedAt,
  archiveSha256,
  asOfDate,
  asOfLabel,
  ...rest
}) => rest
const ratioKey = (code, family, date) => JSON.stringify([code, family, date])
const snapshot = (root) => {
  const files = {}
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else
        files[path.relative(root, full)] = createHash('sha256')
          .update(readFileSync(full))
          .digest('hex')
    }
  }
  if (existsSync(root)) walk(root)
  return files
}
const finmindHead = (archive, period) =>
  Object.keys(archive.objects).find((key) => key.endsWith(`/tpex/5543/${period}/finmind/head.json`))
/** A synthetic current manifest for another code over the same period, with a different whole-market body. */
function addForeignManifest(objects, sourceHeadKey, code, rowsText) {
  const head = objects[sourceHeadKey]
  const manifest = objects[head.manifestKey]
  const raw = { ...buildRawObject(rowsText, { contentType: 'json' }) }
  const coverages = manifest.coverages.map((coverage) => {
    const filter = JSON.parse(coverage.filterRule)
    const changed = coverage.endpointOrDataset === 'TaiwanStockParValueChange'
    return {
      ...coverage,
      filterRule: JSON.stringify({ ...filter, code }),
      ...(changed ? { coverageObjectKey: getRawObjectKey(raw.sha256) } : {}),
    }
  })
  const foreign = { ...manifest, code, coverages }
  const versionKey = getManifestVersionKey(foreign, foreign.manifestVersion)
  objects[getRawObjectKey(raw.sha256)] = raw
  objects[versionKey] = foreign
  objects[getManifestHeadKey(foreign)] = {
    version: foreign.manifestVersion,
    manifestKey: versionKey,
    manifestHash: hashRecord(foreign),
  }
  return versionKey
}

const SCENARIOS = [
  {
    name: 'TPEx 5543 certificates',
    make: () => makeArchive({ certificate: true, prices: true }),
    ratios: {},
    clean: true,
  },
  {
    name: 'version upgrade (retired + current generation)',
    make: () => makeUpgradeArchive(),
    ratios: {},
  },
  {
    name: 'revisionOf generation chain',
    make: () =>
      makeGenerationChain([
        { dates: ['2024-12-25'] },
        { dates: ['2024-12-26'], link: 'revisionOf' },
      ]),
    ratios: {},
  },
  {
    name: 'TWSE listed 1773 (summary + detail)',
    make: () => makeArchive({ listing: '1773', prices: true }),
    ratios: {},
    clean: true,
  },
  {
    // The runner has no archiveRatioFor: the faithful replay answer is an explicit null, written by hand here.
    name: 'TWSE ETF 0050 (TWTCAU)',
    make: () => makeArchive({ listing: '0050', prices: true }),
    ratios: { [ratioKey('0050', 'split', '2025-06-18')]: null },
  },
  {
    name: 'TWSE par value 4763 (TWTB8U)',
    make: () => makeArchive({ listing: '4763', prices: true }),
    ratios: { [ratioKey('4763', 'parValueChange', '2025-06-30')]: null },
  },
]

describe('hpi-history-export round trip through the real audit CLI', () => {
  // Plain names (it.each quotes and truncates $name), so mutation receipts can cite each test exactly.
  for (const { name, make, ratios, clean } of SCENARIOS)
    it(name, async () => {
      const { archive: original } = await make()
      const expected = { ...original, quantityRatios: { ...original.quantityRatios, ...ratios } }
      const { code, archive, file } = await exportArchive(original)
      expect(code).toBe(0)
      // Soft: a diverging capture must still reach the receipt comparison (the end-to-end consequence).
      expect.soft(Object.keys(archive.objects)).toEqual(Object.keys(original.objects).sort())
      for (const key of Object.keys(original.objects))
        expect
          .soft(
            Object.hasOwn(archive.objects, key) ? hashRecord(archive.objects[key]) : 'absent',
            key
          )
          .toBe(hashRecord(original.objects[key]))
      // Captures re-derived from stored bytes equal what the producer's builder actually requested.
      expect.soft(archive.httpResponses).toEqual(original.httpResponses)
      expect.soft(archive.finmindResponses).toEqual(original.finmindResponses)
      expect.soft(archive.quantityRatios).toEqual(expected.quantityRatios)
      expect.soft(archive.exporter.captureConflicts).toEqual([])
      expect.soft(archive.exporter.excludedKeys).toEqual([])
      const { capturedAt, ...rows } = archive.securityMaster
      expect(rows).toEqual({
        stockInfoRows: original.securityMaster.stockInfoRows,
        warrantRows: original.securityMaster.warrantRows,
        twseCatalogRows: original.securityMaster.twseCatalogRows,
      })
      expect(capturedAt < archive.capturedAt).toBe(true)
      const mine = auditCli(file)
      const theirs = auditCli(writeArchive(expected))
      expect(comparable(mine.receipt)).toEqual(comparable(theirs.receipt))
      expect(mine.result.status).toBe(theirs.result.status)
      if (clean) {
        // non-vacuous: a real certificate replay over every observation, not an empty clean
        expect(mine.receipt.status).toBe('clean')
        expect(mine.result.status).toBe(0)
        const [portfolio] = mine.receipt.portfolios
        expect(portfolio.observationCount).toBeGreaterThan(0)
        expect(portfolio.checkedInputCount).toBe(portfolio.observationCount)
      }
    })
  it('TWSE listed captures carry the exact string summary URL and the detail URL (#1403 shape)', async () => {
    const { archive: original } = await makeArchive({ listing: '1773', prices: true })
    const { archive } = await exportArchive(original)
    expect(Object.keys(archive.httpResponses)).toEqual(
      expect.arrayContaining([
        'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=20250612&endDate=20250613&response=json',
        'https://www.twse.com.tw/rwd/zh/change/TWTB8U?startDate=20250612&endDate=20250613&response=json',
        'https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=1773&T1=20250613&response=json',
      ])
    )
    expect(Object.keys(archive.httpResponses).some((key) => key.includes('[object Object]'))).toBe(
      false
    )
  })
  it('the whole-market par-value FinMind capture uses code "" like the builder request', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const { archive } = await exportArchive(original)
    expect(archive.finmindResponses).toHaveProperty([
      JSON.stringify(['parValueChange', '', '2023-11-21', '2026-01-30']),
    ])
    expect(archive.finmindResponses).toHaveProperty([
      JSON.stringify(['dividend', '5543', '2023-11-21', '2026-01-30']),
    ])
  })
})

describe('hpi-history-export reads without writing', () => {
  it('only lists, reads and heads the bucket; the local mirrors and the sandbox stay byte-identical', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    // A pre-existing mirror file proves that nothing is overwritten either.
    const seeded = path.join(sandbox, 'close', '2024-12-25.json')
    mkdirSync(path.dirname(seeded), { recursive: true })
    writeFileSync(seeded, 'sentinel')
    const before = snapshot(sandbox)
    const { gcs, out, lines } = await exportArchive(original)
    expect(new Set(gcs.calls.map((call) => call.op))).toEqual(new Set(['list', 'read', 'head']))
    expect(gcs.calls.every((call) => call.bucket === BUCKET)).toBe(true)
    const after = snapshot(sandbox)
    const archiveFile = path.relative(sandbox, path.join(out, 'archive.json'))
    expect(after).toEqual({ ...before, [archiveFile]: after[archiveFile] })
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), archiveFile].sort())
    expect(statSync(out).mode & 0o777).toBe(0o700)
    expect(statSync(path.join(out, 'archive.json')).mode & 0o777).toBe(0o600)
    // one summary line, no payload (objects hold private holdings)
    expect(lines).toHaveLength(1)
    const summary = JSON.parse(lines[0])
    expect(summary).toMatchObject({
      status: 'exported',
      securityMaster: 'captured',
      excludedKeyCount: 0,
    })
    expect(lines[0]).not.toContain('"qty"')
    expect(lines[0]).not.toContain('"rows"')
    expect(summary.archiveSha256).toBe(
      createHash('sha256')
        .update(readFileSync(path.join(out, 'archive.json')))
        .digest('hex')
    )
  })
  it('follows every list page (page size 1) and keeps the full key set', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const { archive, gcs } = await exportArchive(original, { pageSize: 1 })
    expect(Object.keys(archive.objects)).toEqual(Object.keys(original.objects).sort())
    const evidence = Object.keys(original.objects).filter((key) =>
      key.startsWith('holdings-evidence/')
    )
    expect(evidence.length).toBeGreaterThan(1)
    // two full listings (inventory + consistency) of one page per key
    expect(
      gcs.calls.filter((call) => call.op === 'list' && call.key === 'holdings-evidence/')
    ).toHaveLength(2 * evidence.length)
  })
})

describe('hpi-history-export fails closed', () => {
  it('a listed object whose read is a 404', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    await exportFails(original, /listed but the read found nothing/, {
      configure: (gcs) => gcs.ghosts.add('close-price/2024-12-26.json'),
    })
  })
  it('a stored JSON null payload (the audit would read it as a missing object)', async () => {
    const {
      archive: original,
      plan,
      dates,
    } = await makeArchive({ certificate: true, prices: true })
    const key = observationKey('canonical', 'golden', plan.planHash, dates[1])
    await exportFails(original, /stored payload is JSON null/, {
      configure: (gcs) => gcs.put(key, null),
    })
    // The disguise being prevented: in an archive, null looks like an absent observation, not corruption.
    const disguised = await auditHistory({
      ...original,
      objects: { ...original.objects, [key]: null },
    })
    expect(disguised.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'input_unchecked',
          detail: { reason: 'observation_missing' },
        }),
      ])
    )
  })
  it.each([
    ['not strict UTF-8', Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]), /not strict UTF-8/],
    ['a byte-order mark before JSON', Buffer.from(`﻿{"a":1}`, 'utf8'), /not JSON/],
    ['not JSON', Buffer.from('{"a":', 'utf8'), /not JSON/],
    ['a JSON array', Buffer.from('[1]', 'utf8'), /not a JSON object/],
  ])('a body that is %s', async (_label, bytes, pattern) => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    await exportFails(original, pattern, {
      configure: (gcs) => gcs.put('close-price/2024-12-26.json', bytes),
    })
  })
  it('a key listed twice across pages', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    await exportFails(original, /listed twice/, {
      pageSize: 1,
      configure: (gcs) => gcs.duplicates.add('close-price/2024-12-25.json'),
    })
  })
  it('heads/current.json rewritten after it was read', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const head = headKey('canonical', 'golden')
    await exportFails(original, /generation changed during export/, {
      configure: (gcs) => {
        gcs.hooks.afterRead = (key) => {
          if (key !== head) return
          gcs.hooks.afterRead = null
          gcs.put(head, { ...original.objects[head], updatedAt: '2026-10-15T01:00:30.000Z' })
        }
      },
    })
  })
  it('an observation written while the export runs', async () => {
    const {
      archive: original,
      plan,
      dates,
    } = await makeArchive({ certificate: true, prices: true })
    const existing = observationKey('canonical', 'golden', plan.planHash, dates[1])
    await exportFails(original, /inventory changed during export/, {
      configure: (gcs) => {
        gcs.hooks.afterRead = () => {
          gcs.hooks.afterRead = null
          gcs.put(
            observationKey('canonical', 'golden', plan.planHash, '2024-12-27'),
            original.objects[existing]
          )
        }
      },
    })
  })
  it('a key dated after the archive asOfDate', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    await exportFails(original, /dated beyond 2026-10-15/, {
      configure: (gcs) =>
        gcs.put('holdings-evidence/portfolios/golden/2026-10-16.json', {
          economicDate: '2026-10-16',
        }),
    })
  })
  it.each([
    [
      'transient (503)',
      Object.assign(new Error('upstream unavailable'), { status: 503 }),
      /security master unavailable/,
    ],
    ['permanent', new Error('schema drift'), /security master: TaiwanStockInfo/],
  ])('a %s security master failure, before any bucket read', async (_label, error, pattern) => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const gcs = await exportFails(original, pattern, {
      extra: { securityMasterDeps: masterDeps(original.securityMaster, { fail: error }).deps },
    })
    expect(gcs.calls).toEqual([])
  })
  it('an empty bucket listing (a wrong bucket name lists empty too)', async () => {
    await exportFails(
      { objects: {}, securityMaster: (await makeArchive()).archive.securityMaster },
      /required native area is empty/
    )
  })
  it.each([
    ['holdings-evidence/', 'holdings-evidence/'],
    ['close-price/', 'close-price/'],
    ['holdings-price-index/', 'holdings-price-index'],
  ])('a required area %s that lists empty', async (prefix, dropped) => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const objects = Object.fromEntries(
      Object.entries(original.objects).filter(([key]) => !key.startsWith(dropped))
    )
    await exportFails(
      { ...original, objects },
      new RegExp(`required native area is empty \\([^)]*${prefix}`)
    )
  })
})

describe('hpi-history-export captures and inventory edges', () => {
  it('an orphan manifest version (head still at v1) is exported but never replayed', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const headKeyOf = finmindHead(original, '2024-12-25_2024-12-26')
    const head = original.objects[headKeyOf]
    const v1 = original.objects[head.manifestKey]
    const raw = {
      ...buildRawObject('[{"stock_id":"9999","date":"2025-01-01"}]', { contentType: 'json' }),
    }
    const v2 = {
      ...v1,
      manifestVersion: 2,
      coverages: v1.coverages.map((coverage) =>
        coverage.endpointOrDataset === 'TaiwanStockParValueChange'
          ? { ...coverage, coverageObjectKey: getRawObjectKey(raw.sha256) }
          : coverage
      ),
    }
    const withOrphan = {
      ...original,
      objects: {
        ...original.objects,
        [getRawObjectKey(raw.sha256)]: raw,
        [getManifestVersionKey(v2, 2)]: v2,
      },
    }
    const { archive, file } = await exportArchive(withOrphan)
    expect(archive.objects).toHaveProperty([getManifestVersionKey(v2, 2)])
    expect(archive.finmindResponses).toEqual(original.finmindResponses)
    const mine = auditCli(file)
    expect(mine.receipt.status).toBe('clean')
    expect(comparable(mine.receipt)).toEqual(comparable(auditCli(writeArchive(withOrphan)).receipt))
  })
  it('a capture key reached with two different bodies is withheld and reported, never chosen', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const objects = { ...original.objects }
    const sourceHead = finmindHead(original, '2024-12-25_2024-12-26')
    const foreignKey = addForeignManifest(
      objects,
      sourceHead,
      '5544',
      '[{"stock_id":"9999","date":"2025-01-01"}]'
    )
    const conflictKey = JSON.stringify(['parValueChange', '', '2023-11-21', '2026-01-30'])
    expect(original.finmindResponses).toHaveProperty([conflictKey])
    const { code, archive, file } = await exportArchive({ ...original, objects })
    expect(code).toBe(0)
    expect(archive.exporter.captureConflicts).toEqual([
      {
        kind: 'finmind',
        key: conflictKey,
        variantCount: 2,
        manifestKeys: [original.objects[sourceHead].manifestKey, foreignKey].sort(),
      },
    ])
    expect(archive.finmindResponses).not.toHaveProperty([conflictKey])
    // the other captures of the same manifests survive
    expect(archive.finmindResponses).toHaveProperty([
      JSON.stringify(['dividend', '5543', '2023-11-21', '2026-01-30']),
    ])
    const { receipt } = auditCli(file)
    expect(receipt.status).toBe('incomplete')
    expect(receipt.portfolios[0].findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'certificate_unchecked',
          date: '2024-12-26',
          detail: expect.objectContaining({
            seamErrors: expect.arrayContaining(['[hpi-history-audit] finmind_capture_missing']),
          }),
        }),
      ])
    )
  })
  it('keys outside the native grammar are excluded and reported with exit 1', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const strays = [
      'close-price/latest.json',
      'corporate-action-manifests/tpex/5543/not-a-period/finmind/head.json',
      'holdings-evidence/portfolios/golden/notes.json',
    ]
    const { code, archive, lines } = await exportArchive(original, {
      configure: (gcs) => strays.forEach((key) => gcs.put(key, { stray: true })),
    })
    expect(code).toBe(1)
    expect(archive.exporter.excludedKeys).toEqual(strays)
    for (const key of strays) expect(archive.objects).not.toHaveProperty([key])
    expect(Object.keys(archive.objects)).toEqual(Object.keys(original.objects).sort())
    expect(JSON.parse(lines[0])).toMatchObject({
      status: 'exported_with_excluded_keys',
      excludedKeyCount: 3,
    })
  })
  it('--no-security-master exports the stores only and says the audit will be incomplete', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const master = masterDeps(original.securityMaster)
    const { archive, file, lines } = await exportArchive(original, {
      args: ['--no-security-master'],
      extra: { securityMasterDeps: master.deps },
    })
    expect(master.calls).toEqual([])
    expect(archive).not.toHaveProperty('securityMaster')
    expect(archive.exporter.securityMaster).toBe('omitted')
    expect(JSON.parse(lines[0]).note).toMatch(/identity_capture_missing/)
    const { result, receipt } = auditCli(file)
    expect(result.status).toBe(2)
    expect(receipt.identityCapturedAt).toBe(null)
    expect(receipt.status).toBe('incomplete')
  })
  it('the security master costs two FinMind requests and one TWSE catalog request', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const master = masterDeps(original.securityMaster)
    const gcs = fakeGcs(original.objects)
    const archive = await exportHistoryArchive({
      deps: { ...depsFor(gcs, original.securityMaster), securityMasterDeps: master.deps },
    })
    expect(master.calls.sort()).toEqual(['stockInfo', 'stockInfoWithWarrant', 'twse catalog'])
    expect(archive.exporter.generations['close-price/2024-12-26.json']).toBe(
      gcs.store.get('close-price/2024-12-26.json').generation
    )
  })
})

// Codex R1 F1: the default security-master wiring (no `securityMasterDeps`). The governor, recordSilentDrop, the
// log append, the hybrid writer and the TWSE catalog adapter are all real; only the network (`fetch`), the log
// store read and the GCS CAS transport under the hybrid writer are fakes. A failed query reaching the
// silent-drop store shows up as a store read/write, a CAS write and a promoted mirror file under the sandbox.
describe('hpi-history-export security master with synthetic transport writes no store', () => {
  const FINMIND_DATASETS = ['TaiwanStockInfo', 'TaiwanStockInfoWithWarrant']
  const TWSE_CATALOG_PATH = '/v1/opendata/t187ap03_L'
  const CATALOG_ROW = {
    公司代號: '1773',
    公司名稱: 'fixture',
    公司簡稱: 'fixture',
    出表日期: '1150101',
    產業別: '01',
    上市日期: '19900101',
  }
  const unavailable = () =>
    new Response('{"message":"synthetic upstream failure"}', { status: 503 })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  /** @param {{ finmind: 'ok' | 'unavailable' | 'contract', twse: 'ok' | 'unavailable' }} sources */
  async function defaultMasterExport(original, { finmind, twse }) {
    const { silentDropStore } = await import('../../api/_lib/silentDropLog.js')
    vi.stubEnv('STORAGE_PRIMARY_SILENT_DROP_LOG', 'gcs')
    vi.stubEnv('STORAGE_SHADOW_WRITE_SILENT_DROP_LOG', 'false')
    const storeReads = vi.spyOn(silentDropStore, 'readWithVersion').mockResolvedValue(null)
    const casWrites = vi.fn(async () => ({ generation: '9991' }))
    const write = silentDropStore.writeIfVersion.bind(silentDropStore)
    const storeWrites = vi
      .spyOn(silentDropStore, 'writeIfVersion')
      .mockImplementation((key, payload, version, options) =>
        write(key, payload, version, { ...options, gcsWriteIfGenerationImpl: casWrites })
      )
    const requests = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input))
        if (url.hostname !== 'api.finmindtrade.com') {
          requests.push(url.pathname)
          return twse === 'unavailable' ? unavailable() : Response.json([CATALOG_ROW])
        }
        const dataset = url.searchParams.get('dataset')
        requests.push(dataset)
        if (finmind === 'unavailable') return unavailable()
        const rows =
          dataset === 'TaiwanStockInfo'
            ? original.securityMaster.stockInfoRows
            : original.securityMaster.warrantRows
        // `data` that is not an array: a contract failure (permanent), not "no rows"
        return Response.json({
          status: 200,
          msg: 'success',
          data: finmind === 'contract' ? {} : rows,
        })
      })
    )
    const stdout = []
    const stderr = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => stdout.push(String(chunk)) > 0)
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => stderr.push(String(chunk)) > 0)
    const gcs = fakeGcs(original.objects)
    const { securityMasterDeps, ...deps } = depsFor(gcs, original.securityMaster)
    const out = path.join(sandbox, 'export')
    const before = snapshot(sandbox)
    const outcome = await run(['--output-dir', out], deps).then(
      (code) => ({ code, error: null }),
      (error) => ({ code: null, error })
    )
    vi.mocked(process.stdout.write).mockRestore()
    vi.mocked(process.stderr.write).mockRestore()
    return {
      outcome,
      out,
      before,
      after: snapshot(sandbox),
      gcs,
      requests,
      stdout,
      stderr,
      storeReads,
      storeWrites,
      casWrites,
    }
  }
  const expectNoStoreTouched = (result) => {
    // the default path really ran: each FinMind dataset once, the TWSE catalog at least once (it retries)
    expect(result.requests.filter((request) => !request.startsWith('/')).sort()).toEqual(
      FINMIND_DATASETS
    )
    expect(result.requests).toContain(TWSE_CATALOG_PATH)
    // soft: a regression reports the read, the write and the CAS write together
    expect.soft(result.storeReads).not.toHaveBeenCalled()
    expect.soft(result.storeWrites).not.toHaveBeenCalled()
    expect.soft(result.casWrites).not.toHaveBeenCalled()
  }
  const finmindFailed = (reason) =>
    FINMIND_DATASETS.map(
      (dataset) =>
        `[hpi-history-export] FinMind ${dataset} failed (${reason}); not recorded in the silent-drop log\n`
    )

  it('success: archive only, no store read or write', async () => {
    const { archive: original } = await makeArchive({ certificate: true, prices: true })
    const result = await defaultMasterExport(original, { finmind: 'ok', twse: 'ok' })
    expect(result.outcome).toEqual({ code: 0, error: null })
    expectNoStoreTouched(result)
    const archiveFile = path.relative(sandbox, path.join(result.out, 'archive.json'))
    expect(Object.keys(result.after).sort()).toEqual(
      [...Object.keys(result.before), archiveFile].sort()
    )
    const archive = JSON.parse(readFileSync(path.join(result.out, 'archive.json'), 'utf8'))
    expect(archive.exporter.securityMaster).toBe('captured')
    expect(archive.securityMaster.stockInfoRows).toEqual(original.securityMaster.stockInfoRows)
    expect(archive.securityMaster.twseCatalogRows.map((row) => row.code)).toEqual(['1773'])
    expect(result.stdout).toHaveLength(1)
    expect(result.stderr).toEqual([])
  })
  it.each([
    [
      'FinMind 503',
      { finmind: 'unavailable', twse: 'ok' },
      /security master unavailable/,
      finmindFailed('upstream_error'),
    ],
    [
      'a non-array FinMind payload (permanent)',
      { finmind: 'contract', twse: 'ok' },
      /security master: TaiwanStockInfo: upstream_schema_error/,
      finmindFailed('upstream_schema_error'),
    ],
    ['TWSE catalog 503', { finmind: 'ok', twse: 'unavailable' }, /security master unavailable/, []],
  ])(
    '%s: no archive, no store read or write, stderr names each failed FinMind query',
    async (_label, sources, thrown, stderr) => {
      const { archive: original } = await makeArchive({ certificate: true, prices: true })
      const result = await defaultMasterExport(
        original,
        /** @type {{ finmind: 'ok' | 'unavailable' | 'contract', twse: 'ok' | 'unavailable' }} */ (
          sources
        )
      )
      expect(result.outcome.code).toBe(null)
      expect(String(result.outcome.error?.message)).toMatch(thrown)
      expectNoStoreTouched(result)
      expect.soft(result.after).toEqual(result.before)
      expect(existsSync(result.out)).toBe(false)
      expect(result.gcs.calls).toEqual([])
      expect(result.stdout).toEqual([])
      expect([...result.stderr].sort()).toEqual(stderr)
    }
  )
})

describe('hpi-history-export CLI (no network paths)', () => {
  const cli = (args, env = {}) =>
    spawnSync(process.execPath, ['scripts/hpi-history-export.mjs', ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })
  it('refuses to run without GCS_BUCKET_PRIVATE and writes nothing', () => {
    const out = path.join(temporary(), 'export')
    const result = cli(['--output-dir', out], { GCS_BUCKET_PRIVATE: '' })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('GCS_BUCKET_PRIVATE is required')
    expect(result.stdout).toBe('')
    expect(existsSync(out)).toBe(false)
  })
  it('refuses an existing output directory and leaves its archive.json untouched', () => {
    const out = path.join(temporary(), 'export')
    mkdirSync(out)
    writeFileSync(path.join(out, 'archive.json'), 'previous export')
    const result = cli(['--output-dir', out], { GCS_BUCKET_PRIVATE: BUCKET })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('--output-dir must not exist yet')
    expect(readFileSync(path.join(out, 'archive.json'), 'utf8')).toBe('previous export')
  })
  it('rejects an unknown argument', () => {
    const result = cli(['--output-dir', path.join(temporary(), 'x'), '--mode', 'shadow'])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('unknown argument --mode')
  })
})

describe('tripwire: explicit null ratios are faithful only while the runner passes no archiveRatioFor', () => {
  it('createRealSources().certificateFor hands the builder no archiveRatioFor', async () => {
    const inputs = []
    vi.resetModules()
    vi.doMock('../../api/_lib/quantity-action-certificates.js', async (importOriginal) => ({
      .../** @type {object} */ (await importOriginal()),
      buildQuantityActionCertificate: async (input) => {
        inputs.push(input)
        return null
      },
    }))
    try {
      const { createRealSources } = await import('../../api/_lib/hpi-runner/sources.js')
      await createRealSources().certificateFor(
        {
          code: '0050',
          market: 'twse',
          instrumentType: 'etf',
          periodStart: '2025-06-17',
          periodEnd: '2025-06-18',
        },
        { signal: new AbortController().signal }
      )
    } finally {
      vi.doUnmock('../../api/_lib/quantity-action-certificates.js')
      vi.resetModules()
    }
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({ code: '0050', instrumentType: 'etf' })
    // When this turns red, export the real archive ratios instead of explicit nulls.
    expect(Object.hasOwn(inputs[0], 'archiveRatioFor')).toBe(false)
  })
})
