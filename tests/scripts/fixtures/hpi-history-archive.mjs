// @ts-check
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { composeEnvelope } from '../../../api/_lib/hpi-runner/envelope.js'
import { tradingDaysBetween } from '../../../api/_lib/hpi-runner/runner.js'
import { build, CALC_VERSION, POLICY_HASH } from '../../../api/_lib/holdings-price-index-record.js'
import {
  headKey,
  observationKey,
  pipelineKey,
  planHashOf,
  planKey,
} from '../../../api/_lib/holdings-price-index-store.js'
import { hashRecord } from '../../../api/_lib/jcs.js'
import { getClosePriceKey } from '../../../api/_lib/close-price-store.js'
import {
  certifyInstrumentIdentities,
  holdingsCodeUnion,
} from '../../../api/_lib/instrument-identity-certificates.js'
import { buildQuantityActionCertificate } from '../../../api/_lib/quantity-action-certificates.js'
import {
  getManifestHeadKey,
  getManifestVersionKey,
  getRawObjectKey,
} from '../../../api/_lib/corporate-action-manifests-store.js'

const CAPTURE = '2026-10-12T00:00:00.000Z'
const FIX = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/corporate-actions'
)
const read = (rel) => readFileSync(path.join(FIX, rel), 'utf8')
const json = (rel) => JSON.parse(read(rel))
export const evidenceKey = (pid, date) => `holdings-evidence/portfolios/${pid}/${date}.json`
export const supersessionKey = (pid, date) =>
  `holdings-evidence/portfolios/${pid}/supersessions/${date}.json`
// Optional TWSE scenarios (#1118 export round trip); without `listing` the producer output is unchanged.
const LISTINGS = Object.freeze({
  1773: {
    dates: ['2025-06-12', '2025-06-13'],
    industry: '化學工業',
    catalog: true,
    dividend: 'finmind/TaiwanStockDividend-1773.json',
  },
  4763: { dates: ['2025-06-27', '2025-06-30'], industry: '化學工業', catalog: true },
  '0050': {
    dates: ['2025-06-17', '2025-06-18'],
    industry: 'ETF',
    catalog: false,
    split: 'finmind/TaiwanStockSplitPrice-0050.json',
  },
})

export async function makeArchive({
  certificate = false,
  prices = false,
  pid = 'golden',
  incompleteCertificate = false,
  dates: suppliedDates,
  rowsFor = null,
  noEvidence = [],
  listing = null,
  extraStockInfoRows = [],
} = {}) {
  const spec = listing ? LISTINGS[listing] : null
  const dates =
    suppliedDates ??
    (spec
      ? spec.dates
      : certificate
        ? ['2024-12-25', '2024-12-26']
        : tradingDaysBetween('2026-06-01', '2026-07-31'))
  const listingRows = (dataset, options) => {
    const file =
      dataset === 'dividend'
        ? spec.dividend
        : dataset === 'split'
          ? spec.split
          : dataset === 'parValueChange'
            ? 'finmind/TaiwanStockParValueChange-2024-2026.json'
            : null
    return file && !incompleteCertificate
      ? json(file).data.filter((r) => r.date >= options.startDate && r.date <= options.endDate)
      : []
  }
  const archive = {
    schema: 'hpi-history-archive-v1',
    inventoryComplete: true,
    capturedAt: CAPTURE,
    asOfDate: dates.at(-1),
    objects: {},
    securityMaster: {
      capturedAt: CAPTURE,
      stockInfoRows: spec
        ? [
            {
              stock_id: listing,
              stock_name: 'fixture',
              type: 'twse',
              industry_category: spec.industry,
              date: '2024-01-01',
            },
          ]
        : certificate
          ? [
              {
                stock_id: '5543',
                stock_name: 'fixture',
                type: 'tpex',
                industry_category: '建材營造',
                date: '2024-01-01',
              },
              ...extraStockInfoRows,
            ]
          : [],
      warrantRows: [],
      twseCatalogRows: spec?.catalog ? [{ code: listing }] : [],
    },
    httpResponses: {},
    finmindResponses: {},
    quantityRatios: {},
  }
  const plan = {
    planHash: '',
    portfolioId: pid,
    pipelineStartDate: dates[0],
    calcVersion: CALC_VERSION,
    policyHash: POLICY_HASH,
    revisionOf: null,
    supersedes: null,
    status: 'active',
    abandonReason: null,
    leaseOwner: `${dates[0]}-2026-10-12T000000000Z`,
    leaseExpiresAt: '2026-10-12T00:04:00.000Z',
    createdAt: CAPTURE,
    updatedAt: CAPTURE,
  }
  plan.planHash = planHashOf(plan)
  archive.objects[pipelineKey('canonical', pid)] = {
    pipelineStartDate: dates[0],
    createdAt: CAPTURE,
    createdByRunId: `${dates[0]}-2026-10-12T000000000Z`,
  }
  archive.objects[planKey('canonical', pid, plan.planHash)] = plan
  const results = new Map()
  const producerStore = {
    putRawObject: async (raw) => {
      archive.objects[getRawObjectKey(raw.sha256)] = raw
    },
    readManifestHead: async (locator) => {
      const head = archive.objects[getManifestHeadKey(locator)]
      return head ? { head } : null
    },
    publishManifest: async (manifest) => {
      const sourceKey = getManifestVersionKey(manifest, manifest.manifestVersion)
      const sourceRecordHash = hashRecord(manifest)
      archive.objects[sourceKey] = manifest
      archive.objects[getManifestHeadKey(manifest)] = {
        version: manifest.manifestVersion,
        manifestKey: sourceKey,
        manifestHash: sourceRecordHash,
      }
      return { sourceKey, sourceRecordHash, version: manifest.manifestVersion }
    },
  }
  let previous = null
  for (const date of dates) {
    const payload = {
      schemaVersion: 1,
      portfolioId: pid,
      economicDate: date,
      sealedAt: `${date}T14:00:00.000Z`,
      runId: 'fixture',
      sourceKind: 'brain',
      sourceSha256: '1'.repeat(64),
      rows: rowsFor
        ? rowsFor(date)
        : spec
          ? [{ code: listing, qty: '1000' }]
          : certificate
            ? [{ code: '5543', qty: '1000' }]
            : [],
    }
    const key = evidenceKey(pid, date)
    if (!noEvidence.includes(date)) archive.objects[key] = payload
    if (prices)
      archive.objects[getClosePriceKey(date)] = {
        date,
        asOf: `${date}T05:30:00.000Z`,
        basis: 'shioaji-raw',
        prices: spec
          ? { [listing]: { close: 100, ts: `${date}T05:30:00.000Z`, exchange: 'TSE' } }
          : { 5543: { close: 100, ts: `${date}T05:30:00.000Z`, exchange: 'OTC' } },
        meta: {
          source: 'fixture',
          sourceUniverse: 'holdings',
          collector: 'fixture',
          collectedAt: `${date}T05:30:00.000Z`,
          universeCount: 1,
          priceCount: 1,
          errorCount: 0,
          readOnly: { SHIOAJI_READONLY: '1', SHIOAJI_ALLOW_ORDER: '0' },
        },
      }
    const sources = {
      readEvidence: async (_pid, d) => {
        const p = archive.objects[evidenceKey(pid, d)]
        return p
          ? { payload: p, sourceKey: evidenceKey(pid, d), sourceRecordHash: hashRecord(p) }
          : null
      },
      readEvidenceSupersession: async () => null,
      readClose: async (d) => {
        const payload = archive.objects[getClosePriceKey(d)]
        return payload
          ? { payload, sourceKey: getClosePriceKey(d), sourceRecordHash: hashRecord(payload) }
          : null
      },
      readCloseSupersession: async () => null,
      certifyIdentities: async ({ previousRows, currentRows }) =>
        certifyInstrumentIdentities(
          holdingsCodeUnion(previousRows, currentRows),
          archive.securityMaster
        ),
      certificateFor: async (input) => {
        const fetchImpl = async (url) => {
          let body
          const end = input.periodEnd.replaceAll('-', '')
          const start = input.periodStart.replaceAll('-', '')
          if (String(url).includes('exDailyQ'))
            body = read('tpex/exdailyq-2024-12-26.json').replace(
              '20241226~20241226',
              `${start}~${end}`
            )
          else if (String(url).includes('revivt'))
            body = JSON.stringify({ ...json('tpex/revivt-2024.json'), date: `${start}~${end}` })
          else if (String(url).includes('pvChgRslt'))
            body = JSON.stringify({
              ...json('tpex/pvchgrslt-2020-2026.json'),
              date: `${start}~${end}`,
            })
          else if (String(url).includes('/exRight/TWT49UDetail?STK_NO=1773&T1=20250613&'))
            body = read('twse/twt49u-detail-1773-2025-06-13.json')
          else if (String(url).includes('/exRight/TWT49U?'))
            body = JSON.stringify({
              ...json('twse/twt49u-2025-06.json'),
              strDate: start,
              endDate: end,
            })
          else if (String(url).includes('/reducation/TWTAUU?'))
            body = JSON.stringify({
              ...json('twse/twtauu-2024.json'),
              strDate: start,
              endDate: end,
            })
          else if (String(url).includes('/change/TWTB8U?')) {
            const table = json('twse/twtb8u-2019-2026.json')
            body = JSON.stringify({
              ...table,
              params: { ...table.params, startDate: start, endDate: end },
            })
          } else if (String(url).includes('/split/TWTCAU?'))
            body = JSON.stringify({
              ...json('twse/twtcau-2025-05-06.json'),
              startDate: start,
              endDate: end,
            })
          else throw new Error('unprovided fixture route')
          archive.httpResponses[String(url)] = { body, status: 200 }
          return new Response(body)
        }
        const query = async (dataset, options) => {
          const response = {
            data: spec
              ? listingRows(dataset, options)
              : dataset === 'dividend' && !incompleteCertificate
                ? json('finmind/TaiwanStockDividend-5543.json').data.filter(
                    (r) => r.date >= options.startDate && r.date <= options.endDate
                  )
                : [],
          }
          archive.finmindResponses[
            JSON.stringify([dataset, options.code, options.startDate, options.endDate])
          ] = response
          return response
        }
        const result = await buildQuantityActionCertificate({
          ...input,
          fetchImpl,
          queryFinMindDatasetImpl: query,
          store: producerStore,
        })
        results.set(date, result)
        return result
      },
    }
    const envelope = await composeEnvelope({
      pid,
      observationDate: date,
      predecessorRecord: previous,
      deps: sources,
      signal: new AbortController().signal,
    })
    const record = build(envelope)
    archive.objects[observationKey('canonical', pid, plan.planHash, date)] = record
    previous = record
  }
  archive.objects[headKey('canonical', pid)] = {
    planHash: plan.planHash,
    latestObservationDate: dates.at(-1),
    latestRecordKind: previous.kind,
    latestRecordHash: previous.recordHash,
    seriesId: previous.kind === 'candidate' ? previous.payload.seriesId : null,
    seriesStartDate: previous.kind === 'candidate' ? dates[0] : null,
    previousSeriesCount: 0,
    stalePending: false,
    updatedAt: CAPTURE,
  }
  return { archive, dates, plan, results }
}

// Upgrade-shaped replay fixture: retired G0=[d0], current G1=[d1] starts with a producer-built seed.
// Both plans use the supported version to exercise retired replay; native upgrades change versions.
export async function makeUpgradeArchive() {
  const retired = await makeArchive({ certificate: true, prices: true, dates: ['2024-12-25'] })
  const current = await makeArchive({ certificate: true, prices: true, dates: ['2024-12-26'] })
  const successor = {
    ...current.plan,
    supersedes: { oldPlanHash: retired.plan.planHash, previousSeriesCount: 1 },
  }
  successor.planHash = planHashOf(successor)
  for (const [key, value] of Object.entries(current.archive.objects)) {
    if (!key.includes(`/generations/${current.plan.planHash}/`)) continue
    delete current.archive.objects[key]
    if (key.endsWith('/plan.json'))
      current.archive.objects[planKey('canonical', 'golden', successor.planHash)] = successor
    else
      current.archive.objects[
        observationKey('canonical', 'golden', successor.planHash, value.payload.observationDate)
      ] = value
  }
  current.archive.objects[headKey('canonical', 'golden')].planHash = successor.planHash
  // pipeline.json is create-only and survives the version upgrade unchanged.
  delete current.archive.objects[pipelineKey('canonical', 'golden')]
  for (const field of ['objects', 'httpResponses', 'finmindResponses', 'quantityRatios'])
    Object.assign(retired.archive[field], current.archive[field])
  retired.archive.asOfDate = current.archive.asOfDate
  return { ...retired, dates: ['2024-12-25', '2024-12-26'], currentPlan: successor }
}

// Producer-built same-version generations for retired-tail and lineage witnesses.
export async function makeGenerationChain(gens) {
  const built = []
  for (const g of gens)
    built.push(
      await makeArchive({
        certificate: true,
        prices: true,
        dates: g.dates,
        rowsFor: g.rowsFor ?? null,
        noEvidence: g.noEvidence ?? [],
        incompleteCertificate: g.incomplete ?? false,
      })
    )
  const plans = []
  let previousHash = null
  for (let i = 0; i < built.length; i++) {
    const b = built[i]
    let plan = b.plan
    if (i > 0) {
      const g = gens[i]
      const next =
        g.link === 'revisionOf'
          ? {
              ...plan,
              revisionOf: {
                oldPlanHash: previousHash,
                rootObservationDate: g.dates[0],
                scanDigest: 'a'.repeat(64),
                attempt: 1,
              },
            }
          : {
              ...plan,
              supersedes: { oldPlanHash: previousHash, previousSeriesCount: i },
            }
      next.planHash = planHashOf(next)
      for (const [key, value] of Object.entries(b.archive.objects)) {
        if (!key.includes(`/generations/${plan.planHash}/`)) continue
        delete b.archive.objects[key]
        if (key.endsWith('/plan.json'))
          b.archive.objects[planKey('canonical', 'golden', next.planHash)] = next
        else
          b.archive.objects[
            observationKey('canonical', 'golden', next.planHash, value.payload.observationDate)
          ] = value
      }
      b.archive.objects[headKey('canonical', 'golden')].planHash = next.planHash
      delete b.archive.objects[pipelineKey('canonical', 'golden')]
      plan = next
    }
    plans.push(plan)
    previousHash = plan.planHash
  }
  const base = built[0]
  for (let i = 1; i < built.length; i++)
    for (const field of ['objects', 'httpResponses', 'finmindResponses', 'quantityRatios'])
      Object.assign(base.archive[field], built[i].archive[field])
  base.archive.asOfDate = built.at(-1).archive.asOfDate
  return { archive: base.archive, plans, results: built.map((b) => b.results) }
}
