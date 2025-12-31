// Offline facts only. This module has no IO, publisher, clock, or runtime consumer.
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

export const CONTRACT_REVISION = '182d713a194a3d65c82d7288bb70c848a5bedbf7'
export const REVIEWED_CONTRACT_SHA256 =
  '5d138741b4987a19711dc4b951ed3360d7ac6bdfcba72dbc0f7a6faeaa9d9d56'
const ORIGINAL_MANIFEST_SHA256 = '653aca38176775ec28eed7dff30caeaf8dd98fbfc887a43116e4a9cd9aa87aaa'
export const RAW_INDEX_SHA = '6dfff336d04a8c112ed3c23ac41d1c0673b676a17f72e016efc8d582d49bd7b6'
const INDEX_JCS_SHA = 'ef158b645793c060b1bf8ec9742e85d80c39e67044e1af8460b985e6ecceb9b8'
const SAMPLES_JCS_SHA = '8889ad476e58b1afe965951982fe43c34bd0fae3506e4f0b88b5a376f37ff8c3'
export const RULES_VERSION = 'tw-refdata-offline/v1.1-step1'
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function gate(code, condition) {
  if (!condition) throw new Error(code)
}
const keys = (value, names) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join('\0') === [...names].sort().join('\0')
const syntax = (condition) => {
  if (!condition) throw new Error('JSON_SYNTAX')
}
const exactKeys = (value, names) => gate('SCHEMA_KEYS', keys(value, names))
const same = (a, b) => jcs(a) === jcs(b)

/** RFC8785: ECMAScript number/string serialization and UTF-16 key order. */
export function jcs(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    gate('JSON_VALUE', Number.isFinite(value))
    return JSON.stringify(value)
  }
  if (typeof value === 'string') {
    gate(
      'JSON_VALUE',
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)
    )
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`
  gate('JSON_VALUE', value && Object.getPrototypeOf(value) === Object.prototype)
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${jcs(k)}:${jcs(value[k])}`)
    .join(',')}}`
}

/** JSON.parse alone loses duplicate keys. Scan decoded keys before parsing. */
export function parseJson(text) {
  let at = 0
  const ws = () => {
    while (/\s/u.test(text[at] || '') && at < text.length) at += 1
  }
  function string() {
    const start = at++
    while (at < text.length) {
      const c = text[at++]
      if (c === '\\') at += 1
      else if (c === '"') return JSON.parse(text.slice(start, at))
    }
    throw new Error('JSON_SYNTAX')
  }
  function value() {
    ws()
    if (text[at] === '{') {
      at += 1
      ws()
      const seen = new Set()
      if (text[at] !== '}') {
        while (true) {
          syntax(text[at] === '"')
          const key = string()
          gate('JSON_DUPLICATE', !seen.has(key))
          seen.add(key)
          ws()
          syntax(text[at++] === ':')
          value()
          ws()
          if (text[at] !== ',') break
          at += 1
          ws()
        }
      }
      syntax(text[at++] === '}')
    } else if (text[at] === '[') {
      at += 1
      ws()
      if (text[at] !== ']') {
        while (true) {
          value()
          ws()
          if (text[at] !== ',') break
          at += 1
        }
      }
      syntax(text[at++] === ']')
    } else if (text[at] === '"') string()
    else {
      const token = text
        .slice(at)
        .match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u)
      syntax(Boolean(token))
      at += token[0].length
    }
  }
  value()
  ws()
  syntax(at === text.length)
  const parsed = JSON.parse(text)
  jcs(parsed)
  return parsed
}

export function dateLabel(key) {
  const d = new Date(`${key}T00:00:00Z`)
  gate(
    'DATE',
    /^\d{4}-\d{2}-\d{2}$/u.test(key) &&
      Number.isFinite(d.valueOf()) &&
      d.toISOString().slice(0, 10) === key
  )
  return `${key}(${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]})`
}
export function timestamp(value) {
  gate(
    'TIME',
    typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) &&
      Number.isFinite(Date.parse(value))
  )
  dateLabel(value.slice(0, 10))
  gate(
    'TIME',
    Number(value.slice(11, 13)) < 24 &&
      Number(value.slice(14, 16)) < 60 &&
      Number(value.slice(17, 19)) < 60
  )
  return Date.parse(value)
}
const civilNext = (key) => {
  dateLabel(key)
  const day = new Date(`${key}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() + 1)
  return day.toISOString().slice(0, 10)
}

// Independent source policy from the reviewed original receipts, not supplied by raw-index.
const POLICY = [
  [
    'twse-emergency-20261023.html',
    'https://eshop.twse.com.tw/zh/',
    'twse-eshop-notice',
    'archive-date-only',
  ],
  [
    'twse-newlisting-20261022.json',
    'https://www.twse.com.tw/rwd/zh/company/newlisting?response=json',
    'twse-exchange-api',
    'unknown',
  ],
  [
    'tpex-profile-20261024.json',
    'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O',
    'tpex-profile-api',
    'unknown',
  ],
  ['twt49u-2025-06.json', 'TWT49U', 'twse-exchange-api', 'archived-manifest-row'],
  [
    'twt49u-detail-1773-2025-06-13.json',
    'TWT49UDetail',
    'twse-exchange-api',
    'archived-manifest-row',
  ],
  ['twtauu-2024.json', 'TWTAUU', 'twse-exchange-api', 'archived-manifest-row'],
  [
    'twtavu-detail-2363-2024-07-29.json',
    'TWTAVUDetail',
    'twse-exchange-api',
    'archived-manifest-row',
  ],
]
const SOURCE_KEYS = [
  'path',
  'sha256',
  'bytes',
  'officialUrl',
  'archivedFrom',
  'locator',
  'bodySha256',
  'bodyBytes',
  'encoding',
  'requestParams',
  'acquiredAt',
  'declaredPublishedAt',
  'acquisitionEvidence',
  'evidenceClass',
  'compressionRecipe',
]
const REF_KEYS = ['path', 'sha256', 'officialUrl', 'locator', 'bodySha256']

/** Compare archived-manifest-row provenance to the ORIGINAL pinned MANIFEST bytes. */
export function verifyProvenance(source, originalManifest) {
  const policy = POLICY.find(([file]) => source.path === `raw/${file}.gz`)
  gate('PROVENANCE', Boolean(policy))
  const [file, url, evidenceClass, kind] = policy
  gate(
    'PROVENANCE',
    source.evidenceClass === evidenceClass &&
      source.acquisitionEvidence.kind === kind &&
      source.declaredPublishedAt === null
  )
  const parsedUrl = new URL(source.officialUrl)
  gate(
    'PROVENANCE',
    !parsedUrl.username &&
      !parsedUrl.password &&
      parsedUrl.protocol === 'https:' &&
      same(Object.fromEntries(parsedUrl.searchParams), source.requestParams)
  )
  if (kind === 'archived-manifest-row') {
    gate(
      'PROVENANCE_PIN',
      typeof originalManifest === 'string' && sha256(originalManifest) === ORIGINAL_MANIFEST_SHA256
    )
    exactKeys(source.acquisitionEvidence, ['kind', 'sourceRevision', 'path', 'row', 'precision'])
    gate(
      'PROVENANCE',
      source.acquisitionEvidence.sourceRevision === '3da9aa4974275320ad9882ed7465f38755be3240' &&
        source.acquisitionEvidence.path === 'tests/fixtures/corporate-actions/twse/MANIFEST.md' &&
        source.acquisitionEvidence.row === file &&
        source.acquisitionEvidence.precision === 'second'
    )
    const rows = originalManifest
      .split('\n')
      .filter((r) => r.split('|')[1]?.trim() === `\`${file}\``)
    gate('PROVENANCE', rows.length === 1)
    const cols = rows[0].split('|').map((c) => c.trim().replaceAll('`', ''))
    const recorded = cols[4]
      .replace(/\([A-Za-z]{3}\)/u, '')
      .replace(/([+-]\d{2})(\d{2})$/u, '$1:$2')
    const params = Object.fromEntries(
      [...cols[3].matchAll(/([A-Za-z0-9_]+)=([A-Za-z0-9]+)/gu)].map((m) => [m[1], m[2]])
    )
    gate(
      'PROVENANCE',
      cols[2] === source.officialUrl.split('?')[0] &&
        cols[2].endsWith(`/${url}`) &&
        Number(cols[5]) === 200 &&
        Number(cols[6]) === source.bodyBytes &&
        cols[7] === source.bodySha256 &&
        source.acquiredAt === recorded &&
        same(params, source.requestParams)
    )
    timestamp(source.acquiredAt)
  } else {
    gate(
      'PROVENANCE',
      source.officialUrl === url &&
        source.acquiredAt === null &&
        Boolean(source.acquisitionEvidence.reason)
    )
    if (kind === 'archive-date-only') {
      exactKeys(source.acquisitionEvidence, [
        'kind',
        'acquiredOn',
        'source',
        'reason',
        'acquiredOnLabel',
      ])
      gate(
        'PROVENANCE',
        source.acquisitionEvidence.acquiredOn === '2026-10-23' &&
          source.acquisitionEvidence.acquiredOnLabel === dateLabel('2026-10-23')
      )
    } else exactKeys(source.acquisitionEvidence, ['kind', 'reason'])
  }
}

export const officialCell = (doc, codeField, code, field) => {
  const rows = doc.data?.filter((r) => String(r[doc.fields?.indexOf(codeField)]).trim() === code)
  gate(
    'RAW_SCHEMA',
    ['ok', 'OK'].includes(doc.stat) &&
      doc.fields.includes(field) &&
      rows?.length === 1 &&
      rows[0].length === doc.fields.length
  )
  return String(rows[0][doc.fields.indexOf(field)])
}
const cell = officialCell
const rocDate = (raw) => {
  const m = raw.match(/^(\d{2,3})(?:年|[/.])(\d{2})(?:月|[/.])(\d{2})日?$/u)
  gate('RAW_SCHEMA', Boolean(m))
  const key = `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`
  dateLabel(key)
  return key
}
const ref = (source, locator) => ({ path: source.path, bodySha256: source.bodySha256, locator })
const val = (name, raw, unit, basis, evidenceRef) => {
  const missingReason =
    raw === ''
      ? 'official_empty_unspecified'
      : raw === '--'
        ? 'official_placeholder_unspecified'
        : null
  const value = missingReason ? null : raw
  return { name, value, unit, basis, evidenceRef, missingReason }
}

export function validateSampleEnvelope(samples) {
  exactKeys(samples, ['schema', 'mode', 'samples'])
  gate(
    'SAMPLE_SET',
    samples.schema === 'tw-refdata-step0-samples/v1' &&
      samples.mode === 'OFFLINE_ONLY_NOT_A_RELEASE' &&
      samples.samples.length === 6 &&
      new Set(samples.samples.map((s) => s.sampleId)).size === 6
  )
  return samples
}
export function validateRawRef(raw, source) {
  exactKeys(raw, REF_KEYS)
  gate('RAW_REF', Boolean(source) && REF_KEYS.every((k) => same(raw[k], source[k])))
  return raw
}

/** No trusted time is invented; observations are knowledge-time, not event-time. */
export function replayFacts({ index, samples, stored, bodies, originalManifest, annual }) {
  exactKeys(index, ['scope', 'sources', 'sha256Definition'])
  exactKeys(samples, ['schema', 'mode', 'samples'])
  validateSampleEnvelope(samples)
  gate(
    'RAW_SET',
    index.sources.length === 7 &&
      new Set(index.sources.map((s) => s.path)).size === 7 &&
      same(Object.keys(stored).sort(), POLICY.map(([p]) => `raw/${p}.gz`).sort()) &&
      same(Object.keys(bodies).sort(), Object.keys(stored).sort())
  )
  const docs = {}
  const byPath = new Map()
  for (const source of index.sources) {
    exactKeys(source, SOURCE_KEYS)
    gate(
      'RAW_SET',
      /^raw\/[a-z0-9.-]+\.gz$/u.test(source.path) && Object.hasOwn(stored, source.path)
    )
    gate(
      'STORED_INTEGRITY',
      source.encoding === 'gzip' &&
        stored[source.path].length === source.bytes &&
        sha256(stored[source.path]) === source.sha256
    )
    gate(
      'BODY_INTEGRITY',
      bodies[source.path].length === source.bodyBytes &&
        sha256(bodies[source.path]) === source.bodySha256
    )
    verifyProvenance(source, originalManifest)
    byPath.set(source.path, source)
    docs[source.path] = source.path.endsWith('.html.gz')
      ? bodies[source.path].toString('utf8')
      : parseJson(bodies[source.path].toString('utf8'))
  }
  // A reviewed pin supplements, but never substitutes for, original-receipt validation.
  gate('PROVENANCE_PIN', sha256(jcs(index)) === INDEX_JCS_SHA)
  for (const sample of samples.samples) {
    const sampleKeys = [
      'sampleId',
      'eventFamily',
      'date',
      'code',
      'scope',
      'proposedSecurityId',
      'rawRefs',
      'expected',
    ]
    if (!['emergency-closure', 'missing-ex-right-reference'].includes(sample.sampleId))
      sampleKeys.push('comparisonExceptions')
    exactKeys(sample, sampleKeys)
    gate('DATE', sample.date === dateLabel(sample.date.slice(0, 10)))
    for (const raw of sample.rawRefs) {
      validateRawRef(raw, byPath.get(raw.path))
    }
  }
  gate('SAMPLE_ORACLE', sha256(jcs(samples)) === SAMPLES_JCS_SHA)
  gate(
    'ANNUAL',
    annual.years.length >= 6 &&
      annual.years.every((y, i) => y === 2021 + i) &&
      annual.sources.length === annual.years.length * 2 &&
      annual.records.every((r) => r.refs.length === 2 && r.date === dateLabel(r.date).slice(0, 10))
  )
  const doc = (name) => docs[`raw/${name}.gz`]
  const src = (name) => byPath.get(`raw/${name}.gz`)
  const closure = doc('twse-emergency-20261023.html')
  gate(
    'RAW_SCHEMA',
    closure.includes('115.10.23颱風假休市公告') && closure.includes('臺灣證券交易所')
  )
  const listing = doc('twse-newlisting-20261022.json')
  gate(
    'RAW_SCHEMA',
    listing.total === listing.data.length &&
      rocDate(cell(listing, '公司代號', '8908', '股票上市買賣日期')) === '2026-10-16' &&
      cell(listing, '公司代號', '8908', '備註') === '櫃轉市'
  )
  const profile = doc('tpex-profile-20261024.json').filter(
    (r) => r.SecuritiesCompanyCode === '2249'
  )
  gate('RAW_SCHEMA', profile.length === 1 && profile[0].DateOfListing === '20261022')
  const dividend = doc('twt49u-2025-06.json')
  const dd = doc('twt49u-detail-1773-2025-06-13.json')
  const reduction = doc('twtauu-2024.json')
  const rd = doc('twtavu-detail-2363-2024-07-29.json')
  gate(
    'RAW_SCHEMA',
    dividend.strDate === '20250601' &&
      dividend.endDate === '20250630' &&
      rocDate(cell(dividend, '股票代號', '1773', '資料日期')) === '2025-06-13' &&
      cell(dividend, '股票代號', '1773', '權/息') === '權息' &&
      reduction.strDate === '20240101' &&
      reduction.endDate === '20251231' &&
      rocDate(cell(reduction, '股票代號', '2363', '恢復買賣日期')) === '2024-07-29'
  )
  const dividendRef = ref(src('twt49u-2025-06.json'), 'code=1773; field=除權息參考價')
  const reductionRef = ref(src('twtauu-2024.json'), 'code=2363; field=恢復買賣參考價')
  const observations = index.sources.map((s) => ({
    observationId: `sha256:${s.bodySha256}`,
    exactUrl: s.officialUrl,
    requestParams: s.requestParams,
    acquiredAt: s.acquiredAt,
    declaredPublishedAt: s.declaredPublishedAt,
    bodySha256: s.bodySha256,
    bodyBytes: s.bodyBytes,
    storedSha256: s.sha256,
    storedBytes: s.bytes,
    encoding: s.encoding,
    locator: s.locator,
    sourceOwner: 'P1-offline-archive',
    evidenceClass: s.evidenceClass,
    acquisitionEvidence: s.acquisitionEvidence,
  }))
  const sampleFacts = [
    {
      sampleId: 'emergency-closure',
      sessionDate: '2026-10-23',
      dateLabel: dateLabel('2026-10-23'),
      markets: { TWSE: 'confirmed_closed', TPEx: 'unknown' },
      deadlineAdmission: 'pending-for-deadline',
      evidenceRefs: [ref(src('twse-emergency-20261023.html'), 'h3:115.10.23颱風假休市公告')],
    },
    {
      sampleId: 'transfer-8908',
      proposedSecurityId: 'sample:8908',
      kind: 'market_transfer',
      effectiveDate: '2026-10-16',
      dateLabel: dateLabel('2026-10-16'),
      fromMarket: 'TPEx',
      toMarket: 'TWSE',
      name: cell(listing, '公司代號', '8908', '公司簡稱'),
      status: 'announced',
      statusAsOf: null,
      reason: 'identity_registry_and_C2_time_pending',
      evidenceRefs: [ref(src('twse-newlisting-20261022.json'), 'code=8908')],
    },
    {
      sampleId: 'listing-2249',
      proposedSecurityId: 'sample:2249',
      kind: 'listing',
      effectiveDate: '2026-10-22',
      dateLabel: dateLabel('2026-10-22'),
      fromMarket: 'unknown',
      toMarket: 'TPEx',
      name: profile[0].CompanyName,
      status: 'pending',
      statusAsOf: null,
      reason: 'current_profile_not_event_or_predecessor_evidence',
      evidenceRefs: [ref(src('tpex-profile-20261024.json'), 'SecuritiesCompanyCode=2249')],
    },
    {
      sampleId: 'rights-dividend-1773',
      proposedSecurityId: 'sample:1773',
      effectiveDate: '2025-06-13',
      dateLabel: dateLabel('2025-06-13'),
      kinds: ['cash_dividend', 'stock_dividend'],
      status: 'announced',
      statusAsOf: null,
      values: [
        val(
          'cash_dividend',
          cell(dd, '股票代號', '1773', '(每股配發現金股利)除息').replace(' 元／股', ''),
          'TWD/share',
          'cash per original common share',
          ref(src('twt49u-detail-1773-2025-06-13.json'), 'data[0]; field=(每股配發現金股利)除息')
        ),
        val(
          'stock_dividend',
          cell(dd, '股票代號', '1773', 'A. 按普通股股東持股比例每千股無償配股').replace(' 股', ''),
          'shares/1000_original_shares',
          'quantity; not price factor or total return',
          ref(
            src('twt49u-detail-1773-2025-06-13.json'),
            'data[0]; field=A. 按普通股股東持股比例每千股無償配股'
          )
        ),
        val(
          'ex_right',
          cell(dd, '股票代號', '1773', '(增資配股) 除權'),
          'official_field',
          'blank does not override stock dividend',
          ref(src('twt49u-detail-1773-2025-06-13.json'), 'data[0]; field=(增資配股) 除權')
        ),
      ],
      evidenceRefs: [dividendRef],
    },
    {
      sampleId: 'reduction-2363',
      proposedSecurityId: 'sample:2363',
      kind: 'capital_reduction',
      effectiveDate: '2024-07-29',
      resumeDate: '2024-07-29',
      haltFrom: rocDate(cell(rd, '股票代號：', '2363', '停止買賣日期：')),
      dateLabel: dateLabel('2024-07-29'),
      status: 'announced',
      statusAsOf: null,
      values: [
        val(
          'replacement_shares',
          cell(rd, '股票代號：', '2363', '每壹仟股換發新股票：').replace(' 股', ''),
          'shares/1000_original_shares',
          'quantity; not price factor',
          ref(src('twtavu-detail-2363-2024-07-29.json'), 'data[0]; field=每壹仟股換發新股票：')
        ),
        val(
          'cash_refund',
          cell(rd, '股票代號：', '2363', '每股退還股款：').replace(' 元/股', ''),
          'TWD/original_share',
          'cash refund; not cash dividend',
          ref(src('twtavu-detail-2363-2024-07-29.json'), 'data[0]; field=每股退還股款：')
        ),
      ],
      evidenceRefs: [reductionRef],
    },
    {
      sampleId: 'missing-ex-right-reference',
      proposedSecurityId: 'sample:2363',
      eventProjectionOf: 'reduction-2363',
      dateLabel: dateLabel('2024-07-29'),
      value: val(
        'ex_right_reference',
        cell(reduction, '股票代號', '2363', '除權參考價'),
        'TWD/share',
        'official placeholder, not zero',
        ref(src('twtauu-2024.json'), 'code=2363; field=除權參考價')
      ),
    },
  ]
  const comparisons = samples.samples
    .filter((s) => s.comparisonExceptions)
    .map((s) => ({
      sampleId: s.sampleId,
      proposedSecurityId: s.proposedSecurityId,
      ...s.comparisonExceptions,
    }))
  // Independent raw-field oracle, never pick the first non-null auxiliary price.
  const oracle = [
    null,
    null,
    cell(dividend, '股票代號', '1773', '除權息參考價'),
    cell(reduction, '股票代號', '2363', '恢復買賣參考價'),
  ]
  validateComparisonOracle(comparisons, oracle)
  const coverage = ['TWSE', 'TPEx'].flatMap((market) =>
    [
      'sessions',
      'securities',
      'listingEvents',
      'corporateActions',
      'comparisonExceptions',
      'cash_capital_increase',
    ].map((eventFamily) => ({
      market,
      instrumentType: 'common_stock',
      eventFamily,
      from: '2025-01-01',
      through: '2026-12-31',
      status: 'unknown',
      completenessEvidence: null,
      evidenceRefs: [],
      reason: 'bounded_examples_not_complete_source_or_deadline_coverage',
    }))
  )
  return {
    annualSchedule: {
      ...annual,
      records: annual.records.map((r) => ({ ...r, dateLabel: dateLabel(r.date) })),
    },
    observations,
    sampleFacts,
    comparisons,
    coverage,
  }
}

export function validateComparisonOracle(comparisons, oracle) {
  gate(
    'COMPARISON_ORACLE',
    comparisons.length === oracle.length &&
      comparisons.every(
        (c, i) => c.values.find((v) => v.name === c.comparisonBasis)?.value === oracle[i]
      )
  )
  return comparisons
}

export function verifyCandidateRaw(observations, stored) {
  gate(
    'CANDIDATE_RAW',
    Object.keys(stored).length === observations.length &&
      observations.every((o) =>
        Object.values(stored).some(
          (b) => b.length === o.storedBytes && sha256(b) === o.storedSha256
        )
      )
  )
  return stored
}
export function buildCandidate(facts, inputHashes, producerRevision, stored) {
  verifyCandidateRaw(facts.observations, stored)
  const parts = {
    'annual-schedule': facts.annualSchedule,
    observations: facts.observations,
    'sample-facts': facts.sampleFacts,
    comparisons: facts.comparisons,
    coverage: facts.coverage,
  }
  const files = Object.fromEntries(
    Object.entries(parts).map(([kind, data]) => [`shards/${kind}.json`, Buffer.from(jcs(data))])
  )
  const descriptors = Object.entries(files)
    .map(([path, bytes]) => ({
      kind: path.slice(7, -5),
      path,
      sha256: sha256(bytes),
      bytes: bytes.length,
    }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en'))
  const rawRefs = facts.observations
    .map((o) => {
      const path = `raw/${o.bodySha256}.body.gz`
      files[path] = Object.values(stored).find((b) => sha256(b) === o.storedSha256)
      return {
        path,
        bodySha256: o.bodySha256,
        bodyBytes: o.bodyBytes,
        storedSha256: o.storedSha256,
        storedBytes: o.storedBytes,
        encoding: o.encoding,
      }
    })
    .sort((a, b) => a.path.localeCompare(b.path, 'en'))
  const candidate = {
    schema: 'tw-refdata-offline-candidate/v1',
    mode: 'OFFLINE_DIAGNOSTIC_NOT_A_RELEASE',
    contractRevision: CONTRACT_REVISION,
    contractRawIndexSha: RAW_INDEX_SHA,
    rulesVersion: RULES_VERSION,
    producerRevision,
    inputHashes,
    rawRefs,
    shards: descriptors,
    publisherApproved: false,
    releaseManifest: null,
    blocked: [
      'N1_OFFICIAL_QUOTE_AVAILABILITY_NOT_MEASURED_NETWORK_FORBIDDEN',
      'C3_TPEX_TEMPORARY_CLOSURE_SOURCE_UNKNOWN',
      'EXACT_ACQUISITION_TIMES_MISSING',
      'P3_RETRY_WINDOW_UNSIGNED',
      'P3_P4_SHADOW_SEPARATE_WORK_ORDERS',
    ],
    expiryPlan: {
      status: 'pending',
      p4Minimum:
        'target 23:10 Asia/Taipei; Friday through Saturday 10:30; next approved session 08:30 also required',
      reason:
        'P4 retry window signed; P3 longest retry and current approved next-session coverage not supplied',
    },
    sampleDiffs: facts.sampleFacts.map((f) => ({
      sampleId: f.sampleId,
      disposition: 'pending',
      reason: 'offline_fact_projection_only; consumer_owner_must_record_own_acceptance',
    })),
  }
  files['candidate.json'] = Buffer.from(jcs(candidate))
  files['receipt.json'] = Buffer.from(
    jcs({
      mode: candidate.mode,
      candidateSha256: sha256(files['candidate.json']),
      inputHashes,
      outputFiles: Object.entries(files)
        .map(([path, bytes]) => ({ path, sha256: sha256(bytes), bytes: bytes.length }))
        .sort((a, b) => a.path.localeCompare(b.path, 'en')),
      networkCalls: 0,
      releaseProduced: false,
    })
  )
  return files
}

const HEX = /^[a-f0-9]{64}$/u
const MARKETS = ['TWSE', 'TPEx']
const isEvidenceRef = (r) =>
  keys(r, ['path', 'bodySha256', 'locator']) &&
  /^raw\/[a-zA-Z0-9.-]+$/u.test(r.path) &&
  HEX.test(r.bodySha256) &&
  typeof r.locator === 'string' &&
  r.locator.length > 0
const hasEvidence = (refs) => Array.isArray(refs) && refs.length > 0 && refs.every(isEvidenceRef)
const OBSERVATION_KEYS = [
  'observationId',
  'exactUrl',
  'requestParams',
  'acquiredAt',
  'declaredPublishedAt',
  'bodySha256',
  'bodyBytes',
  'locator',
  'sourceOwner',
  'evidenceClass',
  'acquisitionEvidence',
]
const RECEIPT_KEYS = ['exactUrl', 'requestParams', 'httpStatus', 'bodySha256', 'acquiredAt']
function collectorEvidence(evidence, at, bodySha) {
  if (!keys(evidence, ['kind', 'receipt']) || evidence.kind !== 'collector-receipt') return false
  const r = evidence.receipt
  return (
    keys(r, RECEIPT_KEYS) &&
    r.httpStatus === 200 &&
    r.bodySha256 === bodySha &&
    r.acquiredAt === at &&
    typeof r.exactUrl === 'string' &&
    r.exactUrl.startsWith('https://') &&
    keys(r.requestParams, Object.keys(r.requestParams || {}))
  )
}
/** Verify the entire registry, including overlaps outside the requested date. */
export function resolveIdentity(assignments, market, code, date) {
  dateLabel(date)
  for (let i = 0; i < assignments.length; i += 1) {
    const a = assignments[i]
    dateLabel(a.validFrom)
    if (a.validTo !== null) dateLabel(a.validTo)
    gate(
      'IDENTITY',
      MARKETS.includes(a.market) &&
        a.instrumentType === 'common_stock' &&
        typeof a.securityId === 'string' &&
        a.securityId.startsWith('twsec:') &&
        (a.validTo === null || a.validFrom < a.validTo)
    )
    for (const b of assignments.slice(i + 1)) {
      gate(
        'IDENTITY',
        a.market !== b.market ||
          a.code !== b.code ||
          (a.validTo !== null && a.validTo <= b.validFrom) ||
          (b.validTo !== null && b.validTo <= a.validFrom)
      )
    }
  }
  const matches = assignments.filter(
    (a) =>
      a.market === market &&
      a.code === code &&
      a.validFrom <= date &&
      (a.validTo === null || date < a.validTo)
  )
  gate('IDENTITY', MARKETS.includes(market) && matches.length === 1)
  return matches[0].securityId
}
export function validateValue(value) {
  exactKeys(value, ['name', 'value', 'unit', 'basis', 'evidenceRef', 'missingReason'])
  const number =
    typeof value.value === 'string'
      ? /^-?\d+(?:\.\d+)?$/u.test(value.value)
      : keys(value.value, ['numerator', 'denominator']) &&
        Number.isSafeInteger(value.value.numerator) &&
        Number.isSafeInteger(value.value.denominator) &&
        value.value.denominator > 0
  gate(
    'MISSING_VALUE',
    Boolean(value.name && value.unit && value.basis) &&
      (value.value === null
        ? [
            'source_not_acquired',
            'official_empty_unspecified',
            'official_placeholder_unspecified',
            'not_applicable_documented',
          ].includes(value.missingReason) &&
          (value.missingReason === 'source_not_acquired'
            ? value.evidenceRef === null
            : isEvidenceRef(value.evidenceRef))
        : number && value.missingReason === null && isEvidenceRef(value.evidenceRef))
  )
  return value
}
export function comparisonValue(comparison, date, approvedRules) {
  for (const v of comparison.values) validateValue(v)
  const values = comparison.values.filter((v) => v.name === comparison.comparisonBasis)
  gate(
    'COMPARISON_BASIS',
    [
      'underwriting_price',
      'pre_transfer_close',
      'capital_reduction_resume_reference',
      'par_change_resume_reference',
      'ex_right_dividend_reference',
    ].includes(comparison.comparisonBasis) &&
      values.length === 1 &&
      values[0].value !== null &&
      values[0].unit === 'TWD/share'
  )
  dateLabel(date)
  dateLabel(comparison.sessionFrom)
  dateLabel(comparison.sessionTo)
  gate(
    'RULE_WINDOW',
    comparison.status === 'effective' &&
      Array.isArray(approvedRules) &&
      approvedRules.includes(comparison.ruleVersion) &&
      typeof comparison.ruleVersion === 'string' &&
      comparison.ruleVersion.length > 0 &&
      comparison.sessionFrom <= date &&
      date <= comparison.sessionTo &&
      ['limited', 'unlimited'].includes(comparison.limitState)
  )
  return values[0]
}
const C2_KINDS = [
  'listing',
  'market_transfer',
  'cash_dividend',
  'stock_dividend',
  'capital_reduction',
  'split',
  'reverse_split',
  'par_change',
]
/** One raw-evidence rule shared by complete admission and C2 connected evidence. */
function validateRawObservation(r, trust, originalManifest) {
  const optional = ['storedSha256', 'storedBytes', 'encoding'].filter((k) => Object.hasOwn(r, k))
  exactKeys(r, [...OBSERVATION_KEYS, ...optional])
  const u = new URL(r.exactUrl)
  gate(
    'RAW_ADMISSION',
    typeof r.observationId === 'string' &&
      r.observationId.length > 0 &&
      HEX.test(r.bodySha256) &&
      Number.isSafeInteger(r.bodyBytes) &&
      r.bodyBytes > 0 &&
      r.locator.length > 0 &&
      r.sourceOwner.length > 0 &&
      r.evidenceClass.length > 0 &&
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      same(Object.fromEntries(u.searchParams), r.requestParams) &&
      (optional.length === 0 ||
        (optional.length === 3 &&
          HEX.test(r.storedSha256) &&
          Number.isSafeInteger(r.storedBytes) &&
          r.storedBytes > 0 &&
          r.encoding === 'gzip'))
  )
  const acquisition = r.acquisitionEvidence
  if (acquisition.kind === 'archived-manifest-row')
    verifyProvenance(
      { ...r, path: `raw/${acquisition.row}.gz`, officialUrl: r.exactUrl },
      originalManifest
    )
  else
    gate(
      'RAW_ADMISSION',
      collectorEvidence(acquisition, r.acquiredAt, r.bodySha256) &&
        same(acquisition.receipt.requestParams, r.requestParams) &&
        acquisition.receipt.exactUrl === r.exactUrl &&
        Array.isArray(trust.collectorReceipts) &&
        trust.collectorReceipts.includes(sha256(jcs(acquisition.receipt)))
    )
}
function acquisitionMatches(observation, evidence, context) {
  const raw = context.rawRefs.find((r) => r.observationId === observation.observationId)
  return Boolean(raw && same(raw.acquisitionEvidence, evidence))
}
function inputAcquisitionEvidence(evidence, at, bodySha) {
  return (
    collectorEvidence(evidence, at, bodySha) ||
    (keys(evidence, ['kind', 'sourceRevision', 'path', 'row', 'precision']) &&
      evidence.kind === 'archived-manifest-row')
  )
}
export function applyC2(event, quote, deadline, context) {
  validateFactContext(context)
  dateLabel(event.effectiveDate)
  dateLabel(quote.sessionDate)
  validateC2Fields(event, quote)
  validateDeadlines([quote.acquiredAt, event.acquiredAt], deadline)
  const family = ['listing', 'market_transfer'].includes(event.kind)
    ? 'listingEvents'
    : 'corporateActions'
  const announced = c2Record(event)
  const effective = {
    ...announced,
    status: 'effective',
    statusAsOf: deadline,
    evidenceRefs: [...announced.evidenceRefs, quote.evidenceRef],
  }
  let rowChecksPassed = false
  try {
    const connectedRefs = [
      ...effective.evidenceRefs,
      ...(effective.values || []).map((v) => v.evidenceRef).filter(Boolean),
    ]
    const connectedRaw = context.rawRefs.filter((r) =>
      connectedRefs.some((ref) => ref.bodySha256 === r.bodySha256)
    )
    for (const r of connectedRaw) validateRawObservation(r, context.trust, context.originalManifest)
    const observedThrough = connectedRaw
      .map((o) => o.acquiredAt)
      .reduce((a, b) => (timestamp(a) > timestamp(b) ? a : b))
    validateObservationTimes(connectedRaw, observedThrough, deadline)
    validateShardSchema(family, [announced, effective], context.factIndex.observations)
    validateRowFacts(family, [announced, effective], context, {
      createdAt: deadline,
      observedThrough,
      deadline,
    })
    rowChecksPassed = true
  } catch {
    /* The public helper reports its own stable rejection reason. */
  }
  gate(
    'C2_FACT',
    rowChecksPassed &&
      quoteProved(
        event,
        event.market,
        event.effectiveDate,
        [quote.evidenceRef],
        context,
        deadline
      ) &&
      sourceFactsFor([quote.evidenceRef], context).some(
        (p) =>
          p.acquiredAt === quote.acquiredAt &&
          acquisitionMatches(p, quote.acquisitionEvidence, context)
      ) &&
      sourceFactsFor(event.evidenceRefs, context).some(
        (p) =>
          p.acquiredAt === event.acquiredAt &&
          acquisitionMatches(p, event.acquisitionEvidence, context) &&
          p.records.some(
            (f) =>
              matchesRowFact(f, family, announced) &&
              f.market === event.market &&
              f.record.status === 'announced'
          )
      )
  )
  return { ...event, ...effective }
}
export const P4_RETRY_WINDOW = Object.freeze({
  consumer: 'P4',
  contractRevision: CONTRACT_REVISION,
  weekdayEnd: '23:10',
  fridaySaturdayEnd: '10:30',
})
function scheduledOpen(date, annual) {
  if (!annual?.years?.includes(Number(date.slice(0, 4)))) return false
  const row = annual.records.find((r) => r.date === date)
  return row ? row.status === 'open' : ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())
}
export function expiryFloor(targetDate, nextSession, signedRetryWindow, annual) {
  dateLabel(targetDate)
  dateLabel(nextSession)
  gate(
    'TTL_PLAN',
    same(signedRetryWindow, P4_RETRY_WINDOW) &&
      annual?.sources?.length === annual?.years?.length * 2 &&
      scheduledOpen(targetDate, annual) &&
      nextSession > targetDate &&
      annual.years.includes(Number(nextSession.slice(0, 4)))
  )
  let expected = civilNext(targetDate)
  while (expected < nextSession && !scheduledOpen(expected, annual)) expected = civilNext(expected)
  gate('TTL_PLAN', expected === nextSession && scheduledOpen(nextSession, annual))
  const retryEnd = (date) =>
    new Date(`${date}T00:00:00Z`).getUTCDay() === 5
      ? `${civilNext(date)}T10:30:00+08:00`
      : `${date}T23:10:00+08:00`
  return timestamp(retryEnd(nextSession)) > timestamp(retryEnd(targetDate))
    ? retryEnd(nextSession)
    : retryEnd(targetDate)
}
export function lastCompleteSession(days, { targetDate, phase, today, closedAfter }) {
  dateLabel(targetDate)
  gate(
    'WALKBACK_TARGET',
    days.length > 0 &&
      today.date === targetDate &&
      ['preclose', 'postclose'].includes(phase) &&
      ['TWSE', 'TPEx'].every(
        (m) => today[m] && today[m].coverage === 'complete' && today[m].state !== 'unknown'
      )
  )
  const excludeToday =
    phase === 'preclose' && MARKETS.every((m) => today[m].state === 'scheduled_open')
  gate(
    'WALKBACK_TARGET',
    (phase !== 'postclose' ||
      timestamp(closedAfter) >= timestamp(`${targetDate}T13:30:00+08:00`)) &&
      (excludeToday ? civilNext(days[0].date) === targetDate : days[0].date === targetDate)
  )
  for (let i = 0; i < days.length; i += 1) {
    dateLabel(days[i].date)
    gate('WALKBACK_ORDER', i === 0 || civilNext(days[i].date) === days[i - 1].date)
  }
  for (const day of days) {
    gate(
      'SESSION_COVERAGE',
      MARKETS.every(
        (m) =>
          day[m]?.coverage === 'complete' &&
          ['confirmed_open', 'confirmed_closed', 'settlement_only'].includes(day[m].state)
      )
    )
    if (MARKETS.every((m) => day[m].state === 'confirmed_open') && day.snapshotComplete)
      return day.date
  }
  return null
}
const COVERAGE_KEYS = [
  'market',
  'instrumentType',
  'eventFamily',
  'from',
  'through',
  'status',
  'completenessEvidence',
  'evidenceRefs',
  'reason',
]
const SHARD_KEYS = {
  sessions: [
    'market',
    'sessionDate',
    'dateLabel',
    'state',
    'reason',
    'evidenceRefs',
    'coverageRef',
  ],
  securities: ['securityId', 'issuerId', 'codeAssignments', 'names', 'externalIds', 'evidenceRefs'],
  listingEvents: [
    'eventId',
    'securityId',
    'kind',
    'announcedAt',
    'effectiveDate',
    'validTo',
    'fromMarket',
    'toMarket',
    'evidenceRefs',
    'status',
    'statusAsOf',
  ],
  corporateActions: [
    'eventId',
    'securityId',
    'kind',
    'exDate',
    'haltFrom',
    'resumeDate',
    'effectiveDate',
    'announcedAt',
    'values',
    'evidenceRefs',
    'status',
    'statusAsOf',
  ],
  comparisonExceptions: [
    'eventId',
    'securityId',
    'market',
    'instrumentType',
    'sessionFrom',
    'sessionTo',
    'comparisonBasis',
    'values',
    'limitState',
    'ruleVersion',
    'evidenceRefs',
    'status',
    'statusAsOf',
  ],
}
function boundRefs(refs, observations) {
  return (
    hasEvidence(refs) && refs.every((r) => observations.some((o) => o.bodySha256 === r.bodySha256))
  )
}
function shardRowsValid(kind, rows, observations) {
  if (!Object.hasOwn(SHARD_KEYS, kind) || !Array.isArray(rows)) return false
  return rows.every((r) => {
    if (!keys(r, SHARD_KEYS[kind]) || !boundRefs(r.evidenceRefs, observations)) return false
    if (kind === 'sessions')
      return (
        MARKETS.includes(r.market) &&
        r.dateLabel === dateLabel(r.sessionDate) &&
        [
          'scheduled_open',
          'confirmed_open',
          'confirmed_closed',
          'settlement_only',
          'unknown',
        ].includes(r.state) &&
        typeof r.coverageRef === 'string'
      )
    if (typeof r.securityId !== 'string' || !r.securityId.startsWith('twsec:')) return false
    if (kind === 'securities') {
      if (
        !Array.isArray(r.codeAssignments) ||
        !Array.isArray(r.names) ||
        !Array.isArray(r.externalIds) ||
        typeof r.issuerId !== 'string'
      )
        return false
      for (const a of r.codeAssignments) {
        if (!keys(a, ['code', 'market', 'instrumentType', 'validFrom', 'validTo'])) return false
        resolveIdentity(
          r.codeAssignments.map((a) => ({ ...a, securityId: r.securityId })),
          a.market,
          a.code,
          a.validFrom
        )
      }
      return (
        r.names.every(
          (n) =>
            keys(n, ['name', 'validFrom', 'validTo']) &&
            typeof n.name === 'string' &&
            dateLabel(n.validFrom) &&
            (n.validTo === null || (dateLabel(n.validTo) && n.validTo > n.validFrom))
        ) &&
        r.externalIds.every(
          (e) =>
            keys(e, ['type', 'value', 'evidenceRef']) && boundRefs([e.evidenceRef], observations)
        )
      )
    }
    if (!['announced', 'effective', 'cancelled', 'superseded', 'pending'].includes(r.status))
      return false
    timestamp(r.statusAsOf)
    if (kind === 'listingEvents')
      return (
        ['listing', 'market_transfer', 'delisting', 'rename', 'suspension', 'resumption'].includes(
          r.kind
        ) &&
        dateLabel(r.effectiveDate) &&
        (r.validTo === null || (dateLabel(r.validTo) && r.validTo > r.effectiveDate)) &&
        timestamp(r.announcedAt) <= timestamp(r.statusAsOf) &&
        ['TWSE', 'TPEx', 'ESB', 'unknown'].includes(r.fromMarket) &&
        ['TWSE', 'TPEx', 'ESB', 'unknown'].includes(r.toMarket) &&
        (r.kind !== 'market_transfer' ||
          (MARKETS.includes(r.fromMarket) &&
            MARKETS.includes(r.toMarket) &&
            r.fromMarket !== r.toMarket)) &&
        (r.kind !== 'listing' || ['ESB', 'unknown'].includes(r.fromMarket))
      )
    if (kind === 'corporateActions') {
      if (
        ![
          'cash_dividend',
          'stock_dividend',
          'capital_reduction',
          'split',
          'reverse_split',
          'par_change',
          'cash_capital_increase',
        ].includes(r.kind) ||
        !Array.isArray(r.values) ||
        timestamp(r.announcedAt) > timestamp(r.statusAsOf)
      )
        return false
      for (const name of ['exDate', 'haltFrom', 'resumeDate', 'effectiveDate'])
        if (r[name] !== null) dateLabel(r[name])
      if (r.haltFrom && r.resumeDate && r.haltFrom >= r.resumeDate) return false
      return r.values.every(
        (v) =>
          validateValue(v) && (v.evidenceRef === null || boundRefs([v.evidenceRef], observations))
      )
    }
    if (
      !MARKETS.includes(r.market) ||
      r.instrumentType !== 'common_stock' ||
      !Array.isArray(r.values)
    )
      return false
    if (
      ![
        'underwriting_price',
        'pre_transfer_close',
        'capital_reduction_resume_reference',
        'par_change_resume_reference',
        'ex_right_dividend_reference',
      ].includes(r.comparisonBasis)
    )
      return false
    if (
      r.status === 'effective' &&
      !(typeof r.ruleVersion === 'string' && r.ruleVersion.length > 0)
    )
      return false
    dateLabel(r.sessionFrom)
    dateLabel(r.sessionTo)
    return (
      r.sessionFrom <= r.sessionTo &&
      r.values.every(
        (v) =>
          validateValue(v) && (v.evidenceRef === null || boundRefs([v.evidenceRef], observations))
      ) &&
      r.values.filter((v) => v.name === r.comparisonBasis).length === 1 &&
      (r.status !== 'effective' ||
        (['limited', 'unlimited'].includes(r.limitState) &&
          r.values.find((v) => v.name === r.comparisonBasis).value !== null))
    )
  })
}
/** External reviewed trust and collector pins are inputs, never manufactured here. */
export function validateAdmission({
  manifest,
  manifestSha,
  shards,
  rawBodies,
  trust,
  work,
  now,
  annual,
  originalManifest,
  factIndex,
  rawIndexBytes,
  rawStored = {},
}) {
  validateReleaseHeader(manifest)
  gate(
    'TRUST',
    trust.approved === true &&
      trust.publishers.includes(manifest.publisherId) &&
      trust.rules.includes(manifest.rulesVersion) &&
      !trust.revokedPublishers.includes(manifest.publisherId) &&
      !trust.badReleases.includes(manifest.releaseId) &&
      trust.manifests.includes(manifestSha)
  )
  validateManifestPin(manifest, manifestSha, work, trust)
  for (const r of manifest.rawRefs) validateRawObservation(r, trust, originalManifest)
  gate(
    'RAW_ADMISSION',
    manifest.rawRefs.length > 0 &&
      new Set(manifest.rawRefs.map((r) => r.observationId)).size === manifest.rawRefs.length &&
      same(
        Object.keys(rawBodies).sort(),
        [...new Set(manifest.rawRefs.map((r) => r.bodySha256))].sort()
      ) &&
      manifest.rawRefs.every(
        (r) =>
          rawBodies[r.bodySha256]?.length === r.bodyBytes &&
          sha256(rawBodies[r.bodySha256]) === r.bodySha256 &&
          trust.observations.includes(sha256(jcs(r)))
      )
  )
  const storedRefs = manifest.rawRefs.filter((r) => Object.hasOwn(r, 'storedSha256'))
  gate(
    'RAW_ADMISSION',
    same(
      Object.keys(rawStored).sort(),
      [...new Set(storedRefs.map((r) => r.storedSha256))].sort()
    ) &&
      storedRefs.every((r) => {
        try {
          const b = rawStored[r.storedSha256]
          return (
            b?.length === r.storedBytes &&
            sha256(b) === r.storedSha256 &&
            sha256(gunzipSync(b)) === r.bodySha256
          )
        } catch {
          return false
        }
      })
  )
  const rawIndex = parseJson(rawIndexBytes.toString('utf8'))
  gate(
    'RAW_INDEX_PIN',
    sha256(rawIndexBytes) === trust.rawIndexSha && same(rawIndex.sources, manifest.rawRefs)
  )
  const context = { factIndex, trust, rawRefs: manifest.rawRefs, rawBodies }
  validateFactContext(context)
  validateObservationTimes(manifest.rawRefs, manifest.observedThrough, work.deadline)
  gate(
    'SHARD_SET',
    manifest.shards.length > 0 &&
      new Set(manifest.shards.map((s) => s.path)).size === manifest.shards.length &&
      new Set(manifest.shards.map((s) => s.kind)).size === manifest.shards.length &&
      same(Object.keys(shards).sort(), manifest.shards.map((s) => s.path).sort())
  )
  const allRows = {}
  for (const s of manifest.shards) {
    exactKeys(s, ['kind', 'path', 'sha256', 'bytes'])
    gate(
      'SHARD_INTEGRITY',
      /^shards\/[a-zA-Z0-9.-]+\.json$/u.test(s.path) &&
        shards[s.path].length === s.bytes &&
        sha256(shards[s.path]) === s.sha256
    )

    const rows = parseJson(shards[s.path].toString('utf8'))
    validateShardSchema(s.kind, rows, manifest.rawRefs)
    gate('SHARD_CANONICAL', shards[s.path].equals(Buffer.from(jcs(rows))))
    validateRowSet(s.kind, rows)
    validateRowFacts(s.kind, rows, context, {
      createdAt: manifest.createdAt,
      observedThrough: manifest.observedThrough,
      deadline: work.deadline,
      annual,
    })
    allRows[s.kind] = rows
  }
  validateCoverage(manifest.coverage, work.requiredScopes, allRows, context, annual)
  gate('TTL_PLAN', work.consumer === signedConsumer(work.signedRetryWindow))
  gate('ANNUAL_PIN', trust.annualSha === sha256(jcs(annual)))
  const floor = expiryFloor(work.targetDate, work.nextSession, work.signedRetryWindow, annual)
  const targetRetryEnd =
    new Date(`${work.targetDate}T00:00:00Z`).getUTCDay() === 5
      ? `${civilNext(work.targetDate)}T10:30:00+08:00`
      : `${work.targetDate}T23:10:00+08:00`
  gate(
    'WORK_WINDOW',
    timestamp(manifest.publishedAt) <= timestamp(work.startedAt) &&
      timestamp(work.startedAt) <= timestamp(now) &&
      timestamp(work.startedAt) <= timestamp(work.deadline) &&
      timestamp(now) <= timestamp(work.retryUntil) &&
      timestamp(work.deadline) <= timestamp(work.retryUntil) &&
      timestamp(work.retryUntil) <= timestamp(targetRetryEnd) &&
      timestamp(work.startedAt) >= timestamp(`${work.targetDate}T00:00:00+08:00`) &&
      timestamp(manifest.validFrom) >= timestamp(manifest.createdAt)
  )
  validateLifetime(manifest, now, floor)
  gate(
    'P4_HINTS',
    work.consumer !== 'P4' ||
      (work.lineageVerified === true &&
        work.casVerified === true &&
        work.openingVerified === true &&
        work.calendarVerified === true &&
        work.baselineVerified === true &&
        work.criticalVerified === true &&
        work.importedAtDoesNotReplaceFetchedAt === true &&
        work.officialCollectorIndependent === true &&
        work.finmindCalls === 0 &&
        work.currentFullRequired === false)
  )
  return {
    offlinePolicyChecksPassed: true,
    productionAdmissionGranted: false,
    pendingExternal: [
      'P3/P4 owner local admission; P4 CAS/opening/lineage receipts not verified by P1',
    ],
    manifestSha,
    releaseId: manifest.releaseId,
  }
}
const signedConsumer = (window) => (same(window, P4_RETRY_WINDOW) ? 'P4' : null)

/** Reviewed normalization packet is external to the manifest and pinned by the owner.
 * No policy packet is approved by this module; absent packets stop validation.
 * Records bind normalized semantics to original bodies without inventing a generic
 * official API parser. Current archived examples lack complete policy/coverage.
 */
export function validateFactContext(context = {}) {
  const { factIndex, trust, rawRefs, rawBodies } = context || {}
  gate(
    'FACT_CONTEXT',
    trust?.approved === true &&
      keys(factIndex, ['schema', 'observations', 'coverage']) &&
      sha256(jcs(factIndex)) === trust.factIndexSha &&
      factIndex.schema === 'tw-refdata-reviewed-facts/v1' &&
      Array.isArray(factIndex.coverage) &&
      factIndex.coverage.every(
        (c) =>
          keys(c, [...COVERAGE_KEYS, 'totalEvidenceRef']) &&
          (c.status === 'complete'
            ? isEvidenceRef(c.totalEvidenceRef)
            : c.totalEvidenceRef === null)
      ) &&
      factIndex.observations.length === rawRefs.length &&
      new Set(rawRefs.map((r) => r.observationId)).size === rawRefs.length &&
      new Set(factIndex.observations.map((o) => o.observationId)).size === rawRefs.length &&
      rawRefs.every((r) => {
        const p = factIndex.observations.find((p) => p.observationId === r.observationId)
        return (
          p &&
          keys(p, [
            'observationId',
            'bodySha256',
            'exactUrl',
            'acquiredAt',
            'markets',
            'eventFamilies',
            'records',
            'quotes',
          ]) &&
          p.bodySha256 === r.bodySha256 &&
          p.exactUrl === r.exactUrl &&
          p.acquiredAt === r.acquiredAt &&
          p.markets.length > 0 &&
          p.markets.every((m) => MARKETS.includes(m) && officialMarket(p.exactUrl) === m) &&
          p.eventFamilies.every((f) => Object.hasOwn(SHARD_KEYS, f) || f === 'quotes') &&
          Array.isArray(p.records) &&
          p.records.every(
            (f) =>
              keys(f, ['family', 'market', 'record']) &&
              p.eventFamilies.includes(f.family) &&
              p.markets.includes(f.market)
          ) &&
          Array.isArray(p.quotes) &&
          p.quotes.every(
            (q) =>
              keys(q, ['securityId', 'market', 'sessionDate']) &&
              p.eventFamilies.includes('quotes') &&
              p.markets.includes(q.market) &&
              dateLabel(q.sessionDate)
          ) &&
          rawBodies[r.bodySha256]?.length === r.bodyBytes &&
          sha256(rawBodies[r.bodySha256]) === r.bodySha256 &&
          trust.observations.includes(sha256(jcs(r)))
        )
      })
  )
  return context
}
const coreRecord = (row) =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([k]) =>
        !['status', 'statusAsOf', 'evidenceRefs', 'coverageRef', 'reason', 'dateLabel'].includes(k)
    )
  )
function sourceFactsFor(refs, context) {
  const hashes = refs.map((r) => r.bodySha256)
  return context.factIndex.observations.filter((o) => hashes.includes(o.bodySha256))
}
function quoteProved(row, market, date, refs, context, deadline) {
  return refs.some((ref) =>
    sourceFactsFor([ref], context).some(
      (p) =>
        p.markets.includes(market) &&
        p.quotes.some(
          (q) => q.market === market && q.securityId === row.securityId && q.sessionDate === date
        ) &&
        timestamp(p.acquiredAt) >= timestamp(`${date}T00:00:00+08:00`) &&
        timestamp(p.acquiredAt) <= timestamp(deadline)
    )
  )
}
export function validateRowSet(kind, rows) {
  const ids = rows.map((r) =>
    kind === 'sessions'
      ? `${r.market}:${r.sessionDate}`
      : kind === 'securities'
        ? r.securityId
        : r.eventId
  )
  gate('ROW_SET', new Set(ids).size === ids.length && same(ids, [...ids].sort()))
  if (kind === 'securities') {
    const registry = rows.flatMap((r) =>
      r.codeAssignments.map((a) => ({ ...a, securityId: r.securityId }))
    )
    for (const a of registry) resolveIdentity(registry, a.market, a.code, a.validFrom)
  }
  return rows
}
export function validateRowFacts(
  kind,
  rows,
  context,
  { createdAt, observedThrough, deadline, annual }
) {
  for (const row of rows) {
    const sources = sourceFactsFor(row.evidenceRefs, context)
    const known = sources.flatMap((p) => p.records).filter((f) => matchesRowFact(f, kind, row))
    const market =
      kind === 'sessions' || kind === 'comparisonExceptions'
        ? row.market
        : kind === 'listingEvents'
          ? row.kind === 'delisting'
            ? row.fromMarket
            : row.toMarket
          : known[0]?.market
    const date =
      row.effectiveDate || row.exDate || row.resumeDate || row.sessionFrom || row.sessionDate
    let valid =
      known.some((f) => f.market === market) &&
      sources.some((p) => p.markets.includes(market) && p.eventFamilies.includes(kind))
    if (kind === 'sessions')
      valid = valid && annual.years.includes(Number(row.sessionDate.slice(0, 4)))
    if (row.status) valid = valid && statusPermitted(kind, row, context)
    if (row.announcedAt) valid = valid && timestamp(row.announcedAt) <= timestamp(observedThrough)
    if (row.statusAsOf) valid = valid && timestamp(row.statusAsOf) <= timestamp(createdAt)
    const c2Kind = kind === 'comparisonExceptions' || C2_KINDS.includes(row.kind)
    if (row.status === 'effective')
      valid =
        valid &&
        Boolean(date) &&
        timestamp(row.statusAsOf) >= timestamp(`${date}T00:00:00+08:00`) &&
        (c2Kind
          ? quoteProved(row, market, date, row.evidenceRefs, context, deadline)
          : known.some((f) => f.market === market && f.record.status === 'effective'))
    if (kind === 'comparisonExceptions' && row.status === 'effective')
      valid = valid && context.trust.rules.includes(row.ruleVersion)
    gate('ROW_FACT', valid)
  }
  return rows
}

export function verifyContractBytes(actual, reviewed) {
  gate(
    'CONTRACT_PIN',
    sha256(actual) === REVIEWED_CONTRACT_SHA256 && sha256(actual) === sha256(reviewed)
  )
  return true
}
export function verifySourceState(status) {
  gate('DIRTY_SOURCE', status.trim() === '')
  return true
}

export function validateDeadlines(acquisitions, deadline) {
  gate(
    'DEADLINE',
    acquisitions.every((t) => timestamp(t) <= timestamp(deadline))
  )
  return true
}
export function validateShardSchema(kind, rows, observations) {
  gate('SHARD_SCHEMA', shardRowsValid(kind, rows, observations))
  return rows
}

export function validateLifetime(manifest, now, floor) {
  gate(
    'TTL',
    timestamp(manifest.validFrom) <= timestamp(now) &&
      timestamp(now) < timestamp(manifest.expiresAt) &&
      timestamp(manifest.createdAt) <= timestamp(manifest.publishedAt) &&
      timestamp(manifest.observedThrough) <= timestamp(manifest.createdAt) &&
      timestamp(manifest.publishedAt) <= timestamp(now) &&
      timestamp(manifest.expiresAt) >= timestamp(floor)
  )
  return true
}

export function validateReleaseHeader(manifest) {
  exactKeys(manifest, [
    'schemaVersion',
    'rulesVersion',
    'releaseId',
    'producerRevision',
    'publisherId',
    'createdAt',
    'observedThrough',
    'validFrom',
    'expiresAt',
    'supersedes',
    'publishedAt',
    'shards',
    'rawRefs',
    'coverage',
  ])
  gate(
    'SUPERSEDES',
    manifest.supersedes === null ||
      (typeof manifest.supersedes === 'string' &&
        manifest.supersedes.length > 0 &&
        manifest.supersedes !== manifest.releaseId)
  )
  gate(
    'RELEASE',
    manifest.schemaVersion === 'tw-refdata/v1' &&
      manifest.publishedAt !== null &&
      typeof manifest.releaseId === 'string' &&
      !manifest.releaseId.startsWith('offline:') &&
      /^[a-f0-9]{40}$/u.test(manifest.producerRevision)
  )
  return true
}

export function validateObservationTimes(rawRefs, observedThrough, deadline) {
  gate(
    'OBSERVATION_TIME',
    rawRefs.every(
      (r) =>
        r.acquiredAt !== null &&
        timestamp(r.acquiredAt) <= timestamp(deadline) &&
        (r.declaredPublishedAt === null ||
          timestamp(r.declaredPublishedAt) <= timestamp(r.acquiredAt))
    ) && timestamp(observedThrough) === Math.max(...rawRefs.map((r) => timestamp(r.acquiredAt)))
  )
  return true
}

export function validateC2Fields(event, quote) {
  gate(
    'C2',
    C2_KINDS.includes(event.kind) &&
      event.status === 'announced' &&
      event.announcementVerified === true &&
      MARKETS.includes(event.market) &&
      event.securityId === quote.securityId &&
      event.market === quote.market &&
      event.effectiveDate === quote.sessionDate &&
      quote.official === true &&
      quote.rowPresent === true &&
      hasEvidence(event.evidenceRefs) &&
      isEvidenceRef(quote.evidenceRef) &&
      inputAcquisitionEvidence(
        quote.acquisitionEvidence,
        quote.acquiredAt,
        quote.evidenceRef.bodySha256
      ) &&
      inputAcquisitionEvidence(
        event.acquisitionEvidence,
        event.acquiredAt,
        event.evidenceRefs[0].bodySha256
      )
  )
  return true
}

export function validateManifestPin(manifest, manifestSha, work, trust) {
  gate(
    'MANIFEST_PIN',
    sha256(jcs(manifest)) === manifestSha &&
      work.manifestSha === manifestSha &&
      work.releaseId === manifest.releaseId &&
      work.rulesVersion === manifest.rulesVersion &&
      work.rawIndexSha === trust.rawIndexSha
  )
  return true
}

export function validateCoverage(coverage, requiredScopes, allRows, context, annual) {
  const coverageScopes = coverage.map((c) =>
    [c.market, c.instrumentType, c.eventFamily, c.from, c.through].join(':')
  )
  const complete = (c) => {
    const e = c.completenessEvidence
    if (
      !keys(e, ['total', 'uniqueRows', 'pages', 'expectedPages']) ||
      !Number.isSafeInteger(e.total) ||
      e.total < 0 ||
      e.total !== e.uniqueRows ||
      !Number.isSafeInteger(e.pages) ||
      e.pages < 1 ||
      e.pages !== e.expectedPages ||
      !boundRefs(c.evidenceRefs, context.factIndex.observations)
    )
      return false
    const certs = context.factIndex.coverage.filter(
      (p) =>
        p.market === c.market &&
        p.instrumentType === c.instrumentType &&
        p.eventFamily === c.eventFamily &&
        p.status === 'complete' &&
        p.from <= c.from &&
        p.through >= c.through
    )
    if (certs.length !== 1) return false
    const cert = certs[0]
    if (
      !cert.completenessEvidence ||
      !Number.isSafeInteger(cert.completenessEvidence.total) ||
      cert.completenessEvidence.total < 0 ||
      cert.completenessEvidence.total !== cert.completenessEvidence.uniqueRows ||
      cert.completenessEvidence.pages !== cert.completenessEvidence.expectedPages
    )
      return false
    const family = c.eventFamily === 'cash_capital_increase' ? 'corporateActions' : c.eventFamily
    const sources = context.factIndex.observations.filter(
      (p) =>
        p.markets.includes(c.market) &&
        p.eventFamilies.includes(c.eventFamily) &&
        (cert.evidenceRefs.some((ref) => ref.bodySha256 === p.bodySha256) ||
          p.records.some(
            (f) =>
              f.family === family &&
              f.market === c.market &&
              recordWithin(f.record, family, cert.from, cert.through)
          ))
    )
    if (!sources.length) return false
    const sourceThrough = sources
      .map((p) => taipeiDate(p.acquiredAt))
      .sort()
      .at(-1)
    if (c.through > sourceThrough) return false
    if (!sources.every((p) => c.evidenceRefs.some((ref) => ref.bodySha256 === p.bodySha256)))
      return false
    if (
      !boundRefs([cert.totalEvidenceRef], sources) ||
      !boundRefs(cert.evidenceRefs, context.rawRefs || context.factIndex.observations) ||
      !readDeclaredTotal(cert.totalEvidenceRef, context.rawBodies, cert.completenessEvidence.total)
    )
      return false
    if (
      !sources.length ||
      sources.some((p) => !p.markets.includes(c.market) || !p.eventFamilies.includes(c.eventFamily))
    )
      return false
    if (!Object.hasOwn(allRows, family)) return false
    const count = allRows[family].filter(
      (row) =>
        sources.some((p) =>
          p.records.some(
            (f) =>
              f.family === family &&
              f.market === c.market &&
              same(coreRecord(f.record), coreRecord(row))
          )
        ) &&
        (family === 'securities' ||
          ((row.sessionDate ||
            row.effectiveDate ||
            row.exDate ||
            row.resumeDate ||
            row.sessionFrom) >= c.from &&
            (row.sessionDate ||
              row.effectiveDate ||
              row.exDate ||
              row.resumeDate ||
              row.sessionFrom) <= c.through))
    ).length
    const expected = new Set(
      sources
        .flatMap((p) => p.records)
        .filter(
          (f) =>
            f.family === family &&
            f.market === c.market &&
            (family === 'securities' ||
              ((f.record.sessionDate ||
                f.record.effectiveDate ||
                f.record.exDate ||
                f.record.resumeDate ||
                f.record.sessionFrom) >= c.from &&
                (f.record.sessionDate ||
                  f.record.effectiveDate ||
                  f.record.exDate ||
                  f.record.resumeDate ||
                  f.record.sessionFrom) <= c.through))
        )
        .map((f) => jcs(coreRecord(f.record)))
    ).size
    const pages = new Set(sources.map((p) => p.exactUrl)).size
    return (
      e.total === count &&
      count === expected &&
      e.pages === pages &&
      e.pages === cert.completenessEvidence.pages &&
      cert.completenessEvidence.total ===
        new Set(
          sources
            .flatMap((p) => p.records)
            .filter(
              (f) =>
                f.family === family &&
                f.market === c.market &&
                (family === 'securities' ||
                  ((f.record.sessionDate ||
                    f.record.effectiveDate ||
                    f.record.exDate ||
                    f.record.resumeDate ||
                    f.record.sessionFrom) >= cert.from &&
                    (f.record.sessionDate ||
                      f.record.effectiveDate ||
                      f.record.exDate ||
                      f.record.resumeDate ||
                      f.record.sessionFrom) <= cert.through))
            )
            .map((f) => jcs(coreRecord(f.record)))
        ).size
    )
  }
  gate(
    'RELEASE_COVERAGE',
    new Set(coverageScopes).size === coverageScopes.length &&
      coverage.every(
        (c) =>
          keys(c, COVERAGE_KEYS) &&
          MARKETS.includes(c.market) &&
          c.instrumentType === 'common_stock' &&
          (Object.hasOwn(SHARD_KEYS, c.eventFamily) || c.eventFamily === 'cash_capital_increase') &&
          dateLabel(c.from) &&
          dateLabel(c.through) &&
          c.from <= c.through &&
          ['complete', 'not_published', 'source_error', 'conflict', 'unknown'].includes(c.status) &&
          (c.status !== 'complete' ||
            (annual.years.includes(Number(c.from.slice(0, 4))) &&
              annual.years.includes(Number(c.through.slice(0, 4))) &&
              complete(c)))
      ) &&
      requiredScopes.length > 0 &&
      requiredScopes.every((scope) => {
        dateLabel(scope.from)
        dateLabel(scope.through)
        const matches = coverage.filter(
          (c) =>
            c.market === scope.market &&
            c.instrumentType === scope.instrumentType &&
            c.eventFamily === scope.eventFamily &&
            c.from <= scope.through &&
            c.through >= scope.from
        )
        return (
          matches.length === 1 &&
          matches[0].status === 'complete' &&
          matches[0].from <= scope.from &&
          matches[0].through >= scope.through
        )
      })
  )
  return true
}

function officialMarket(url) {
  const host = new URL(url).hostname
  return host === 'twse.com.tw' || host.endsWith('.twse.com.tw')
    ? 'TWSE'
    : host === 'tpex.org.tw' || host.endsWith('.tpex.org.tw')
      ? 'TPEx'
      : null
}

function taipeiDate(time) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(time))
}
function statusPermitted(kind, row, context) {
  const all = context.factIndex.observations
    .flatMap((p) => p.records)
    .filter((f) => f.family === kind && f.record.eventId === row.eventId)
  if (!all.length || all.some((f) => f.record.securityId !== row.securityId)) return false
  const closed = all.filter((f) => ['cancelled', 'superseded'].includes(f.record.status))
  if (closed.length) return closed.every((f) => f.record.status === row.status)
  if (row.status === 'effective' && row.kind === 'listing' && row.fromMarket === 'unknown')
    return false
  return all.some(
    (f) =>
      matchesRowFact(f, kind, row) &&
      (f.record.status === row.status ||
        (f.record.status === 'announced' && row.status === 'effective'))
  )
}
function readDeclaredTotal(ref, bodies, expected) {
  try {
    if (!isEvidenceRef(ref) || !ref.locator.startsWith('/')) return false
    let value = parseJson(bodies[ref.bodySha256].toString('utf8'))
    if (
      value &&
      typeof value === 'object' &&
      Object.hasOwn(value, 'stat') &&
      !['ok', 'OK'].includes(value.stat)
    )
      return false
    for (const segment of ref.locator.slice(1).split('/')) {
      const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
      if (
        !value ||
        typeof value !== 'object' ||
        !Object.getOwnPropertyDescriptor(value, key)?.enumerable
      )
        return false
      value = value[key]
    }
    return Number.isSafeInteger(value) && value === expected
  } catch {
    return false
  }
}

function recordWithin(row, family, from, through) {
  if (family === 'securities')
    return row.codeAssignments.some(
      (a) => a.validFrom <= through && (a.validTo === null || a.validTo > from)
    )
  const start =
    row.sessionDate || row.effectiveDate || row.exDate || row.resumeDate || row.sessionFrom
  const end = row.sessionTo || start
  return start <= through && end >= from
}

function c2Record(event) {
  const { market, announcementVerified, acquiredAt, acquisitionEvidence, ...record } = event
  void market
  void announcementVerified
  void acquiredAt
  void acquisitionEvidence
  return record
}
function matchesRowFact(f, kind, row) {
  return f.family === kind && same(coreRecord(f.record), coreRecord(row))
}

// Step 2 is a separate diagnostic sidecar.
function step2Gate(code, condition) {
  if (!condition) throw new Error(code)
}
// This pin binds the complete reviewed
// G1 archive (including negative attempts), not a collector/release trust root.
export const STEP2_RULES_VERSION = 'tw-refdata-offline/v2-diagnostic'
export const STEP2_BUNDLE_SHA256 =
  '70bba22e43889901dc548d41104c185bd44cb42071d560e246e996f7bc21f031'
export function verifyStep2Bundle(index, files, { synthetic = false } = {}) {
  step2Gate('STEP2_INDEX', index?.schema === 'tw-refdata-offline-evidence-bundle/v2')
  // Synthetic opt-in is library-only and must also be sealed into the index.
  step2Gate(
    'STEP2_REVIEW_PIN',
    synthetic === true ? index.synthetic === true : sha256(jcs(index)) === STEP2_BUNDLE_SHA256
  )
  step2Gate('STEP2_FILE_SET', same(Object.keys(index.files).sort(), Object.keys(files).sort()))
  for (const [path, pin] of Object.entries(index.files)) {
    step2Gate('STEP2_PATH', safeEvidencePath(path))
    step2Gate('STEP2_BYTES', files[path].length === pin.bytes && sha256(files[path]) === pin.sha256)
  }
}
export function safeEvidencePath(path) {
  return (
    typeof path === 'string' &&
    /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/u.test(path) &&
    !path.split('/').some((part) => part === '.' || part === '..' || part.startsWith('.env'))
  )
}
function step2Clock(receipt, policy) {
  try {
    return (
      receipt.timeTrust === 'qualified_local_clock_observation_only' &&
      receipt.acquiredAt === receipt.bodyReceivedAt &&
      timestamp(receipt.requestStartedAt) <= timestamp(receipt.acquiredAt) &&
      [receipt.clockBefore, receipt.clockAfter].every(
        (c) =>
          c?.ok === true &&
          c.synchronized === 'yes' &&
          c.authority === 'chronyd/metadata.google.internal' &&
          c.referenceId === 'A9FEA9FE' &&
          c.leap === 'Normal' &&
          Number.isFinite(c.offsetSeconds) &&
          Math.abs(c.offsetSeconds) <= policy.maxAbsOffsetSeconds &&
          Number.isFinite(c.rootUncertaintySeconds) &&
          c.rootUncertaintySeconds >= 0 &&
          c.rootUncertaintySeconds <= policy.maxRootUncertaintySeconds &&
          Number.isFinite(c.referenceAgeSeconds) &&
          c.referenceAgeSeconds >= 0 &&
          c.referenceAgeSeconds <= policy.maxReferenceAgeSeconds
      ) &&
      timestamp(receipt.clockBefore.observedAt) <= timestamp(receipt.requestStartedAt) &&
      timestamp(receipt.clockAfter.observedAt) >= timestamp(receipt.acquiredAt) &&
      Number.isFinite(receipt.wallVsMonotonicDriftMs) &&
      Math.abs(receipt.wallVsMonotonicDriftMs) <= policy.maxWallVsMonotonicDriftMs
    )
  } catch {
    return false
  }
}
export function replayStep2Archive({ index, files, parseAnnual, synthetic = false }) {
  verifyStep2Bundle(index, files, { synthetic })
  const json = (p) => parseJson(files[p].toString('utf8'))
  const policyPath = 'artifacts/docs/specs/shared-refdata-v1/source-policy-step2.json'
  const policy = json(policyPath)
  const state = json('run/state.json')
  const terminal = json('run/n1-terminated.json')
  const observations = []
  for (const path of Object.keys(files)
    .filter((p) => p.endsWith('.receipt.json'))
    .sort()) {
    const r = json(path)
    const rawPath = `run/${r.raw}`
    const body = files[rawPath]
    step2Gate('STEP2_RECEIPT', r.policySha256 === sha256(files[policyPath]))
    step2Gate('STEP2_RECEIPT', body && r.encoding === 'identity' && r.bodyBytes === body.length)
    step2Gate('STEP2_RECEIPT', r.storedBytes === body.length && r.bodySha256 === sha256(body))
    step2Gate('STEP2_RECEIPT', r.storedSha256 === sha256(body))
    const clockQualified = step2Clock(r, policy.clock)
    const source = policy.sources.find((s) => s.id === r.sourceId)
    step2Gate('STEP2_SOURCE', source?.market === r.market && source.url === r.exactUrl)
    const observation = {
      sourceId: r.sourceId,
      market: r.market,
      rawRef: { path: rawPath, ...index.files[rawPath] },
      receiptRef: { path, ...index.files[path] },
      policyRef: { path: policyPath, ...index.files[policyPath] },
      acquiredAt: r.acquiredAt,
      timeTrust: clockQualified ? 'qualified_local_clock_observation_only' : 'unknown',
      timeReason: clockQualified ? null : 'CLOCK_UNQUALIFIED',
      collectorRevisionVerified: r.collectorRevisionVerified,
      coverage: 'unknown',
      events: 'unknown',
      releaseTrust: 'not_granted',
      status: r.status,
      reason: r.reason,
    }
    if (['S1', 'S1-TWSE'].includes(r.sourceId)) {
      observation.annual = {
        year: 2026,
        rows: parseAnnual(r.market === 'TWSE' ? 'twse' : 'tpex-html', body.toString('utf8'), 2026),
        purpose: 'annual_schedule_only_not_session_finality',
      }
    } else if (r.sourceId === 'S4') {
      observation.purpose = 'current_membership_only_not_event_history'
    } else if (r.sourceId === 'S2-TWSE-observation') {
      observation.cannotSatisfy = ['S2-TWSE', 'S7-TWSE', 'C3']
    } else if (['S5', 'S5-TWSE'].includes(r.sourceId)) {
      const rows = parseJson(body.toString('utf8'))
      step2Gate('STEP2_QUOTE_SCHEMA', Array.isArray(rows) && rows.length > 0)
      const dates = new Map()
      for (const row of rows) {
        step2Gate('STEP2_QUOTE_DATE', typeof row.Date === 'string' && /^\d{7}$/u.test(row.Date))
        const date = `${Number(row.Date.slice(0, 3)) + 1911}-${row.Date.slice(3, 5)}-${row.Date.slice(5)}`
        dateLabel(date)
        dates.set(date, (dates.get(date) || 0) + 1)
      }
      const sameDateRows = dates.get(r.expectedDate) || 0
      step2Gate('STEP2_N1_ORACLE', sameDateRows === 0 && r.reason === 'WRONG_DATE')
      observation.targetDate = dateLabel(r.expectedDate)
      observation.observedDates = [...dates].map(([date, rowCount]) => ({
        date: dateLabel(date),
        rowCount,
      }))
      observation.sameDateRows = sameDateRows
      observation.qualifiedRows = 0
      observation.sourceConclusion = terminal.sourceConclusions[r.sourceId]
    }
    observations.push(observation)
  }
  const skips = Object.keys(files)
    .filter((p) => p.endsWith('.skip.json'))
    .map(json)
  step2Gate(
    'STEP2_RUN',
    observations.length === state.totalRequests && terminal.totalRequests === state.totalRequests
  )
  step2Gate(
    'STEP2_RUN',
    skips.length === 26 && Object.keys(state.attempts).length === observations.length + skips.length
  )
  step2Gate('STEP2_RUN', observations.reduce((n, r) => n + r.rawRef.bytes, 0) === state.totalBytes)
  step2Gate(
    'STEP2_RUN',
    skips.every(
      (s) => s.observedAt === null && s.status === 'skipped' && s.reason === 'SOURCE_STOPPED'
    )
  )
  return {
    schema: 'tw-refdata-offline-diagnostic/v2',
    ...(synthetic === true ? { synthetic: true } : {}),
    rulesVersion: STEP2_RULES_VERSION,
    status: 'OFFLINE_DIAGNOSTIC_NOT_A_RELEASE',
    overall2A: '2A_BLOCKED_NO_NETWORK',
    publisherApproved: false,
    releaseManifest: null,
    C3: 'pending',
    N1: {
      status: 'pending_b4_stop',
      requests: state.totalRequests,
      observations: observations.length,
      skipped: skips.length,
      skipIsObservation: false,
      sourceConclusions: terminal.sourceConclusions,
    },
    unknownSources: policy.sources.filter((s) => s.status === 'unknown').map((s) => s.id),
    observations,
    originalStateRef: { path: 'run/state.json', ...index.files['run/state.json'] },
    originalTerminalRef: {
      path: 'run/n1-terminated.json',
      ...index.files['run/n1-terminated.json'],
    },
    blocker:
      'Observed WRONG_DATE in both markets; B4 stopped subsequent requests. C3, complete session evidence and consumer certificates remain pending.',
  }
}

// Normalized statements require an OUT-OF-BAND parser and verifier approval.
// No real S2/S6/S7 parser is approved by this change. The only built-in statement
// parser is explicitly synthetic; an archive, receipt or input cannot approve it.
const COMPLETED_SOURCE = {
  TWSE: {
    annual: 'S1-TWSE',
    trading: 'S5-TWSE',
    historical: 'S6-TWSE',
    announcements: 'S2-TWSE',
    finality: 'S7-TWSE',
  },
  TPEx: {
    annual: 'S1',
    trading: 'S5',
    historical: 'S6-TPEx',
    announcements: 'S2',
    finality: 'S7-TPEx',
  },
}
function completedStatement(ref, role, market, date, work, trust) {
  step2Gate('EVIDENCE_UNKNOWN', ref && safeEvidencePath(ref.path))
  if (role === 'annual' && trust.archive) {
    verifyStep2Bundle(trust.archive.index, trust.archive.files, { synthetic: trust.synthetic })
    const sourceId = COMPLETED_SOURCE[market].annual
    const key = `run/capture-${sourceId}`
    step2Gate('SOURCE_MARKET', ref.path === `${key}.body`)
    const body = trust.archive.files[ref.path]
    step2Gate('RECEIPT_BODY', sha256(body) === ref.bodySha256)
    const receipt = parseJson(trust.archive.files[`${key}.receipt.json`].toString('utf8'))
    const policy = parseJson(
      trust.archive.files[
        'artifacts/docs/specs/shared-refdata-v1/source-policy-step2.json'
      ].toString('utf8')
    )
    step2Gate('CLOCK_UNQUALIFIED', step2Clock(receipt, policy.clock))
    step2Gate(
      'DEADLINE',
      timestamp(receipt.acquiredAt) <=
        Math.min(timestamp(work.dataDeadline), timestamp(work.jobStartedAt))
    )
    step2Gate('COVERAGE_UNKNOWN', date >= '2026-01-01' && date <= '2026-12-31')
    const rows = trust.parseAnnual(
      market === 'TWSE' ? 'twse' : 'tpex-html',
      body.toString('utf8'),
      2026
    )
    const days = Object.fromEntries(
      rows.map((r) => [
        r.date,
        r.status === 'open'
          ? 'scheduled_open'
          : r.status === 'settlement-only'
            ? 'settlement_only'
            : r.status,
      ])
    )
    if (!days[date] && ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()))
      days[date] = 'scheduled_open'
    return { doc: { days }, receipt, ref }
  }
  const item = trust.documents?.[ref.path]
  step2Gate('EVIDENCE_UNKNOWN', item && sha256(item.body) === ref.bodySha256)
  step2Gate(
    'PARSER_UNAPPROVED',
    trust.synthetic === true && trust.parserRevision === 'synthetic-statement/v2'
  )
  const doc = parseJson(item.body.toString('utf8'))
  step2Gate(
    'STATEMENT_SCHEMA',
    doc.schema === 'tw-refdata-synthetic-statement/v2' && doc.synthetic === true
  )
  step2Gate('STATEMENT_PIN', trust.statementPins?.[ref.path] === sha256(item.body))
  step2Gate(
    'SOURCE_MARKET',
    doc.market === market && doc.role === role && doc.sourceId === COMPLETED_SOURCE[market][role]
  )
  const policy = trust.sourcePolicies?.[doc.sourceId]
  step2Gate('SOURCE_POLICY', policy?.market === market && policy.roles.includes(role))
  step2Gate('RECEIPT_PIN', trust.receiptPins?.[ref.path] === sha256(jcs(item.receipt)))
  step2Gate('CLOCK_UNQUALIFIED', step2Clock(item.receipt, trust.clockPolicy))
  step2Gate(
    'RECEIPT_BODY',
    item.receipt.bodySha256 === sha256(item.body) && item.receipt.bodyBytes === item.body.length
  )
  step2Gate(
    'DEADLINE',
    timestamp(item.receipt.acquiredAt) <=
      Math.min(timestamp(work.dataDeadline), timestamp(work.jobStartedAt))
  )
  step2Gate(
    'CONTENT_DATE',
    role === 'annual' ? doc.from <= date && doc.through >= date : doc.date === date
  )
  if (role === 'annual') {
    dateLabel(doc.from)
    dateLabel(doc.through)
    step2Gate('ANNUAL_RULE', doc.weekendRule === 'saturday_sunday_closed' && doc.complete === true)
  }
  return { doc, receipt: item.receipt, ref }
}
function contentTime(statement) {
  const { doc, receipt } = statement
  // HTTP freshness only restricts an independently proven generation time.
  step2Gate('CONTENT_VERSION_UNKNOWN', doc.version && doc.generatedAt)
  let at = Math.min(timestamp(doc.generatedAt), timestamp(receipt.requestStartedAt))
  if (receipt.headers?.date != null) {
    const date = Date.parse(receipt.headers.date)
    step2Gate(
      'CACHE_DATE',
      typeof receipt.headers.date === 'string' &&
        Number.isFinite(date) &&
        new Date(date).toUTCString() === receipt.headers.date &&
        date <= timestamp(receipt.acquiredAt)
    )
  }
  if (receipt.headers?.age != null) {
    const age = receipt.headers.age
    step2Gate(
      'CACHE_AGE',
      typeof age === 'string' && /^\d+$/u.test(age) && Number.isFinite(Number(age))
    )
    const date = Date.parse(receipt.headers.date)
    step2Gate('CACHE_DATE', Number.isFinite(date) && date <= timestamp(receipt.acquiredAt))
    at = Math.min(at, date - Number(age) * 1000)
  }
  step2Gate('CONTENT_FUTURE', timestamp(doc.generatedAt) <= timestamp(receipt.acquiredAt))
  return at
}
function completedMarket(row, market, work, trust) {
  const refs = row[market] || {}
  try {
    const annual = completedStatement(refs.annualRef, 'annual', market, row.date, work, trust).doc
    const entry = annual.days?.[row.date]
    const weekend = [0, 6].includes(new Date(`${row.date}T00:00:00Z`).getUTCDay())
    if (entry === 'closed' || entry === 'settlement_only' || (entry == null && weekend))
      return {
        coverage: 'complete',
        state: entry === 'settlement_only' ? entry : 'confirmed_closed',
        refs,
      }
    step2Gate('ANNUAL_UNKNOWN', entry === 'scheduled_open')
    if (work.phase === 'preclose' && row.date === work.targetDate) {
      step2Gate(
        'PRECLOSE_TIME',
        timestamp(work.jobStartedAt) < timestamp(`${row.date}T13:30:00+08:00`)
      )
      const a = completedStatement(
        refs.announcementRef,
        'announcements',
        market,
        row.date,
        work,
        trust
      )
      const policy = trust.sourcePolicies[a.doc.sourceId]
      step2Gate(
        'PRECLOSE_ANNOUNCEMENTS',
        policy.entryUniverse?.length > 0 &&
          same(a.doc.entries, policy.entryUniverse) &&
          a.doc.complete === true &&
          a.doc.revisionsComplete === true &&
          a.doc.fullDayHalt === false &&
          a.doc.partialHalt === false &&
          a.doc.parts?.length > 0 &&
          same(a.doc.parts.map((p) => p.entry).sort(), [...policy.entryUniverse].sort())
      )
      for (const part of [{ ref: refs.announcementRef }, ...a.doc.parts]) {
        const detail = completedStatement(part.ref, 'announcements', market, row.date, work, trust)
        step2Gate(
          'PRECLOSE_ANNOUNCEMENTS',
          detail.doc.version === a.doc.version &&
            detail.doc.revisionsComplete === true &&
            detail.doc.fullDayHalt === false &&
            detail.doc.partialHalt === false
        )
        contentTime(detail)
      }
      return { coverage: 'complete', state: 'scheduled_open', refs }
    }
    const final = completedStatement(refs.finalityRef, 'finality', market, row.date, work, trust)
    if (refs.closureRef) {
      const closure = completedStatement(
        refs.closureRef,
        'announcements',
        market,
        row.date,
        work,
        trust
      )
      const c = closure.doc
      const p = trust.sourcePolicies[c.sourceId]
      step2Gate(
        'EMERGENCY_CLOSURE',
        c.fullDayHalt === true &&
          c.fullSession === true &&
          c.partialHalt === false &&
          c.complete === true &&
          c.revisionsComplete === true &&
          same(c.entries, p.entryUniverse) &&
          c.parts?.length > 0 &&
          same(c.parts.map((part) => part.entry).sort(), [...p.entryUniverse].sort())
      )
      step2Gate(
        'SESSION_FINALITY',
        final.doc.scope === 'session_events' &&
          final.doc.terminal === true &&
          final.doc.fullDayHalt === true &&
          final.doc.partialHalt === false &&
          final.doc.version === c.version
      )
      step2Gate(
        'T_FINAL',
        timestamp(final.doc.tFinal) >= timestamp(`${row.date}T13:30:00+08:00`) &&
          contentTime(final) >= timestamp(final.doc.tFinal)
      )
      for (const part of [{ ref: refs.closureRef }, ...c.parts]) {
        const detail = completedStatement(part.ref, 'announcements', market, row.date, work, trust)
        step2Gate(
          'EMERGENCY_CLOSURE',
          detail.doc.version === c.version &&
            detail.doc.fullDayHalt === true &&
            detail.doc.fullSession === true &&
            detail.doc.partialHalt === false &&
            detail.doc.revisionsComplete === true &&
            contentTime(detail) >= timestamp(final.doc.tFinal)
        )
      }
      return { coverage: 'complete', state: 'confirmed_closed', refs }
    }
    step2Gate(
      'SESSION_FINALITY',
      final.doc.scope === 'session_events' &&
        final.doc.terminal === true &&
        final.doc.fullDayHalt === false &&
        final.doc.partialHalt === false
    )
    step2Gate('T_FINAL', timestamp(final.doc.tFinal) >= timestamp(`${row.date}T13:30:00+08:00`))
    step2Gate('T_FINAL', timestamp(final.doc.tFinal) <= contentTime(final))
    const announcements = completedStatement(
      refs.announcementRef,
      'announcements',
      market,
      row.date,
      work,
      trust
    )
    const a = announcements.doc
    const p = trust.sourcePolicies[a.sourceId]
    step2Gate(
      'ANNOUNCEMENT_UNIVERSE',
      p.entryUniverse?.length > 0 && same(a.entries, p.entryUniverse)
    )
    step2Gate(
      'ANNOUNCEMENT_CLOSURE',
      a.complete === true &&
        a.revisionsComplete === true &&
        a.fullDayHalt === false &&
        a.partialHalt === false &&
        a.version === final.doc.version
    )
    step2Gate(
      'ANNOUNCEMENT_PARTS',
      a.parts?.length > 0 &&
        same(a.parts.map((part) => part.entry).sort(), [...p.entryUniverse].sort())
    )
    for (const part of [{ ref: refs.announcementRef }, ...a.parts]) {
      const s = completedStatement(part.ref, 'announcements', market, row.date, work, trust)
      step2Gate(
        'ANNOUNCEMENT_VERSION',
        s.doc.version === a.version &&
          s.doc.revisionsComplete === true &&
          s.doc.fullDayHalt === false &&
          s.doc.partialHalt === false
      )
      step2Gate('CONTENT_BEFORE_FINAL', contentTime(s) >= timestamp(final.doc.tFinal))
    }
    const role = row.date === work.targetDate ? 'trading' : 'historical'
    const quote = completedStatement(refs.tradingRef, role, market, row.date, work, trust).doc
    step2Gate('QUOTE_ROWS', quote.rows?.length > 0)
    const seen = new Set()
    for (const q of quote.rows) {
      step2Gate('QUOTE_DATE', q.date === row.date && q.market === market)
      step2Gate(
        'QUOTE_VALUE',
        typeof q.close === 'string' &&
          /^\d+(?:\.\d+)?$/u.test(q.close) &&
          Number.isFinite(Number(q.close)) &&
          Number(q.close) > 0
      )
      step2Gate(
        'QUOTE_IDENTITY',
        typeof q.code === 'string' && q.code.length > 0 && q.code.trim() === q.code
      )
      step2Gate('QUOTE_DUPLICATE', !seen.has(q.code))
      seen.add(q.code)
    }
    return { coverage: 'complete', state: 'confirmed_open', refs }
  } catch (error) {
    return { coverage: 'unknown', state: 'unknown', refs, reason: error.message }
  }
}
export function completedCertificate(row, work, trust) {
  const ref = row.certificateRef
  if (!ref) return { state: 'unknown', reason: 'CERTIFICATE_ABSENT' }
  try {
    const item = trust.documents?.[ref.path]
    step2Gate(
      'CERTIFICATE_PIN',
      item &&
        sha256(item.body) === ref.bodySha256 &&
        trust.statementPins?.[ref.path] === ref.bodySha256
    )
    const c = parseJson(item.body.toString('utf8'))
    step2Gate(
      'CERTIFICATE_VERIFIER',
      trust.synthetic === true &&
        c.synthetic === true &&
        c.consumer === 'P1' &&
        trust.verifierPins?.includes(c.verifierRevision)
    )
    step2Gate(
      'CERTIFICATE_BINDING',
      c.date === row.date &&
        c.payloadSha256 === row.payloadSha256 &&
        HEX.test(c.payloadSha256) &&
        c.payloadSchema === trust.productSchema &&
        same(c.requiredFields, trust.requiredFields) &&
        same(c.universe, trust.universe)
    )
    step2Gate(
      'CERTIFICATE_TIME',
      timestamp(c.verifiedAt) <=
        Math.min(timestamp(work.jobStartedAt), timestamp(work.dataDeadline))
    )
    step2Gate('CERTIFICATE_STATE', ['complete', 'missing', 'invalid', 'unknown'].includes(c.state))
    step2Gate(
      'CERTIFICATE_REASON',
      c.state === 'complete' || (typeof c.reason === 'string' && c.reason.length > 0)
    )
    return { state: c.state, reason: c.reason || null, ref }
  } catch (error) {
    return { state: 'invalid', reason: error.message, ref }
  }
}
export function selectCompletedEvidence(work, trust = {}) {
  dateLabel(work.targetDate)
  dateLabel(work.lowerBound)
  step2Gate('KNOWLEDGE_AXIS', ['H', 'N'].includes(work.axis))
  step2Gate('SELECTION_PHASE', ['preclose', 'postclose'].includes(work.phase))
  timestamp(work.jobStartedAt)
  timestamp(work.dataDeadline)
  timestamp(work.retryUntil)
  step2Gate(
    'SELECTION_WINDOW',
    work.lowerBound <= work.targetDate && timestamp(work.retryUntil) >= timestamp(work.jobStartedAt)
  )
  step2Gate(
    'SELECTION_PINS',
    same(work.pins, trust.pins) &&
      Object.values(work.pins).length >= 5 &&
      Object.values(work.pins).every((p) => HEX.test(p))
  )
  const result = {
    schema: 'tw-refdata-selection-evidence/v2',
    rulesVersion: STEP2_RULES_VERSION,
    synthetic: trust.synthetic === true,
    work,
    trace: [],
    selected: null,
    status: 'blocked',
    reason: null,
    P3: { status: 'pending_consumer_certificate', selected: null },
    P4: { status: 'pending_consumer_certificate', selected: null },
  }
  const stop = (status, reason) =>
    Object.assign(result, {
      status,
      reason: trust.synthetic === true && trust.archive ? 'SYNTHETIC_CONDITIONAL_ONLY' : reason,
    })
  if (
    !work.days?.length ||
    work.days[0].date !== work.targetDate ||
    !same(work.today, work.days[0])
  )
    return stop('blocked', 'TODAY_REFS_MISMATCH')
  for (let i = 0; i < work.days.length; i += 1) {
    const row = work.days[i]
    dateLabel(row.date)
    if (row.date < work.lowerBound || (i > 0 && civilNext(row.date) !== work.days[i - 1].date))
      return stop('blocked', 'TRACE_ORDER')
    const entry = {
      date: dateLabel(row.date),
      TWSE: completedMarket(row, 'TWSE', work, trust),
      TPEx: completedMarket(row, 'TPEx', work, trust),
    }
    result.trace.push(entry)
    if (MARKETS.some((m) => entry[m].state === 'unknown')) return stop('blocked', 'MARKET_UNKNOWN')
    if (
      i === 0 &&
      work.phase === 'preclose' &&
      MARKETS.every((m) => entry[m].state === 'scheduled_open')
    )
      continue
    if (MARKETS.some((m) => entry[m].state === 'scheduled_open'))
      return stop('blocked', 'SESSION_NOT_CONFIRMED')
    if (MARKETS.every((m) => entry[m].state === 'confirmed_open')) {
      entry.certificate = completedCertificate(row, work, trust)
      if (entry.certificate.state === 'unknown') return stop('blocked', 'CERTIFICATE_UNKNOWN')
      if (entry.certificate.state === 'invalid') return stop('blocked', 'CERTIFICATE_INVALID')
      if (entry.certificate.state === 'complete')
        return Object.assign(result, {
          selected: row.date,
          status: 'selected',
          reason: trust.synthetic ? 'SYNTHETIC_CONDITIONAL_ONLY' : null,
        })
      // Only an explicit, validated missing certificate permits walking back.
    } else if (
      !MARKETS.every((m) => ['confirmed_closed', 'settlement_only'].includes(entry[m].state))
    ) {
      return stop('blocked', 'MIXED_MARKET_STATE')
    }
  }
  return stop(
    work.days.at(-1).date === work.lowerBound ? 'no_complete_session' : 'trace_exhausted',
    'NO_SELECTION'
  )
}
