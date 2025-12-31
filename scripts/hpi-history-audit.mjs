#!/usr/bin/env node
// @ts-check
// #1118: offline, read-only reconstruction of native HPI archive objects. No realSources / store I/O.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { hashRecord, isCalendarDate } from '../api/_lib/jcs.js'
import { composeEnvelope } from '../api/_lib/hpi-runner/envelope.js'
import { REVISION_SCAN_DAYS, tradingDaysBetween } from '../api/_lib/hpi-runner/runner.js'
import {
  CALC_VERSION,
  POLICY_HASH,
  assertEnvelope,
} from '../api/_lib/holdings-price-index-record.js'
import {
  assertStoredPayload,
  headKey,
  observationKey,
  parseKey,
  pipelineKey,
  planKey,
} from '../api/_lib/holdings-price-index-store.js'
import {
  assertHoldingsEvidencePayload,
  assertHoldingsEvidenceSupersession,
} from '../api/_lib/holdings-evidence-store.js'
import {
  assertClosePricePayload,
  assertClosePriceSupersession,
  getClosePriceKey,
  getClosePriceSupersessionKey,
} from '../api/_lib/close-price-store.js'
import {
  certifyInstrumentIdentities,
  holdingsCodeUnion,
} from '../api/_lib/instrument-identity-certificates.js'
import { buildQuantityActionCertificate } from '../api/_lib/quantity-action-certificates.js'
import {
  assertHead as assertManifestHead,
  assertManifest,
  assertRawObject,
  getManifestHeadKey,
  getRawObjectKey,
  parseManifestVersionKey,
} from '../api/_lib/corporate-action-manifests-store.js'
import { isMainModule } from './lib/is-main-module.mjs'

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (message) => {
  throw new Error(`[hpi-history-audit] ${message}`)
}
const own = (map, key) => (Object.hasOwn(map, key) ? map[key] : null)
// Builder catches some archive seam errors into problems. Both generation paths must preserve that distinction.
const certificateFinding = (result) => {
  const problems = result?.problems ?? ['certificate missing']
  if (
    result?.seamErrors?.length ||
    problems.some((problem) => String(problem).includes('[hpi-history-audit]')) ||
    !result?.certificate
  )
    return { kind: 'certificate_unchecked', problems, seamErrors: result?.seamErrors ?? [] }
  return result.certificate.status === 'complete'
    ? null
    : { kind: 'certificate_incomplete', problems }
}
const dateLabel = (date) =>
  `${date}(${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${date}T00:00:00Z`).getUTCDay()]})`
const instant = (value) =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value

/** Validate the archive assertion, not the remote source's completeness or current health. */
export function assertArchive(archive) {
  if (!object(archive) || archive.schema !== 'hpi-history-archive-v1')
    fail('expected hpi-history-archive-v1')
  if (archive.inventoryComplete !== true) fail('a full-history inventory assertion is required')
  if (!instant(archive.capturedAt) || !isCalendarDate(archive.asOfDate))
    fail('invalid archive capture date')
  if (!object(archive.objects) || !Object.keys(archive.objects).length)
    fail('empty native object inventory')
  for (const key of Object.keys(archive.objects)) {
    if (
      !/^(holdings-evidence|holdings-price-index(?:-shadow)?|close-price|corporate-action-(?:raw|manifests))\//u.test(
        key
      ) ||
      key.includes('..') ||
      key.includes('\\') ||
      !key.endsWith('.json')
    )
      fail(`not a native archive key: ${key}`)
    if (key.startsWith('holdings-price-index') && !parseKey(key))
      fail(`not a native HPI key: ${key}`)
  }
  // Missing identity inputs are an incomplete audit, never fabricated identities or an empty universe.
  if (archive.securityMaster !== undefined) {
    if (
      !object(archive.securityMaster) ||
      !instant(archive.securityMaster.capturedAt) ||
      archive.securityMaster.capturedAt > archive.capturedAt
    )
      fail('invalid security master capture')
    for (const key of ['stockInfoRows', 'warrantRows', 'twseCatalogRows'])
      if (!Array.isArray(archive.securityMaster[key]))
        fail(`securityMaster.${key} must be an array`)
  }
  return archive
}

/** All capability methods below read the frozen archive. Builder publication requests resolve CURRENT pins (§2.4). */
export function archiveSources(archive) {
  const { objects } = archive
  const readSnapshot = (key, validate, date, field) => {
    const payload = own(objects, key)
    if (payload === null) return null
    validate(payload)
    if (payload[field] !== date) fail(`${key}: date binding mismatch`)
    return { payload, sourceKey: key, sourceRecordHash: hashRecord(payload) }
  }
  const readSupersession = (key, validate, date, field) => {
    const record = own(objects, key)
    if (record === null) return null
    validate(record)
    if (record[field] !== date) fail(`${key}: supersession date binding mismatch`)
    return { record, sourceKey: key }
  }
  const manifestHead = (locator, reject = fail) => {
    const head = own(objects, getManifestHeadKey(locator))
    if (head === null) return null
    assertManifestHead(head)
    const parsed = parseManifestVersionKey(head.manifestKey)
    if (
      !parsed ||
      ['source', 'market', 'code', 'periodStart', 'periodEnd'].some(
        (key) => parsed[key] !== locator[key]
      ) ||
      parsed.version !== head.version
    )
      reject('manifest head locator mismatch')
    const manifest = own(objects, head.manifestKey)
    if (manifest === null) reject('manifest head points to absent version')
    assertManifest(manifest)
    if (
      manifest.manifestVersion !== head.version ||
      ['source', 'market', 'code', 'periodStart', 'periodEnd'].some(
        (key) => manifest[key] !== locator[key]
      ) ||
      hashRecord(manifest) !== head.manifestHash
    )
      reject('manifest head hash or identity mismatch')
    return { head, manifest }
  }
  return {
    readEvidence: async (pid, date) => {
      const result = readSnapshot(
        `holdings-evidence/portfolios/${pid}/${date}.json`,
        assertHoldingsEvidencePayload,
        date,
        'economicDate'
      )
      if (result && result.payload.portfolioId !== pid) fail('evidence portfolio binding mismatch')
      return result
    },
    readEvidenceSupersession: async (pid, date) => {
      const result = readSupersession(
        `holdings-evidence/portfolios/${pid}/supersessions/${date}.json`,
        assertHoldingsEvidenceSupersession,
        date,
        'economicDate'
      )
      if (result && result.record.portfolioId !== pid)
        fail('supersession portfolio binding mismatch')
      return result
    },
    readClose: async (date) =>
      readSnapshot(getClosePriceKey(date), assertClosePricePayload, date, 'date'),
    readCloseSupersession: async (date) =>
      readSupersession(
        getClosePriceSupersessionKey(date),
        assertClosePriceSupersession,
        date,
        'marketDate'
      ),
    certifyIdentities: async ({ previousRows, currentRows }) => {
      if (!archive.securityMaster) fail('identity_capture_missing')
      return certifyInstrumentIdentities(
        holdingsCodeUnion(previousRows, currentRows),
        archive.securityMaster
      )
    },
    certificateFor: async (input) => {
      // Per-call side channel survives builders that catch a seam failure and discard its message.
      const seamErrors = []
      const fail = (message) => {
        seamErrors.push(`[hpi-history-audit] ${message}`)
        throw new Error(seamErrors.at(-1))
      }
      const validateSeam = (validate, value) => {
        try {
          validate(value)
        } catch (error) {
          fail(String(error?.message ?? error))
        }
      }
      const readManifestHead = (locator) => {
        try {
          return manifestHead(locator, fail)
        } catch (error) {
          if (!seamErrors.includes(String(error?.message ?? error)))
            fail(String(error?.message ?? error))
          throw error
        }
      }
      const result = await buildQuantityActionCertificate({
        ...input,
        // Exact request captures: no fallback fetch, cache, governor, or credential access.
        fetchImpl: async (url) => {
          const response = own(archive.httpResponses ?? {}, String(url))
          if (
            !object(response) ||
            typeof response.body !== 'string' ||
            !Number.isInteger(response.status)
          )
            fail('http_capture_missing')
          try {
            // Response validates HTTP status/body combinations; a capture replay error is an archive gap.
            return new Response(response.body === '' ? null : response.body, {
              status: response.status,
            })
          } catch (error) {
            fail(`http_capture_invalid: ${String(error?.message ?? error)}`)
          }
        },
        queryFinMindDatasetImpl: async (dataset, options) => {
          const key = JSON.stringify([dataset, options.code, options.startDate, options.endDate])
          const response = own(archive.finmindResponses ?? {}, key)
          if (!object(response) || !Array.isArray(response.data)) fail('finmind_capture_missing')
          return response
        },
        archiveRatioFor: async ({ code, family, effectiveDate }) => {
          const key = JSON.stringify([code, family, effectiveDate])
          if (!Object.hasOwn(archive.quantityRatios ?? {}, key)) fail('ratio_capture_missing')
          return archive.quantityRatios[key]
        },
        store: {
          // The orchestration seam asks to persist raw bytes; here it can ONLY prove that they already exist.
          putRawObject: async (raw) => {
            validateSeam(assertRawObject, raw)
            const stored = own(objects, getRawObjectKey(raw.sha256))
            if (stored === null) fail('raw_archive_missing')
            validateSeam(assertRawObject, stored)
            if (stored.body !== raw.body || stored.contentType !== raw.contentType)
              fail('raw_archive_mismatch')
          },
          readManifestHead: async (locator) => readManifestHead(locator),
          publishManifest: async (proposal) => {
            const current = readManifestHead(proposal)
            if (!current) fail('manifest_head_missing')
            // Do not allocate vN+1. Replay must reconstruct the current manifest bytes before using its pins.
            const reconstructed = { ...proposal, manifestVersion: current.head.version }
            if (hashRecord(reconstructed) !== current.head.manifestHash)
              fail('manifest_replay_mismatch')
            return {
              sourceKey: current.head.manifestKey,
              sourceRecordHash: current.head.manifestHash,
              version: current.head.version,
            }
          },
        },
      })
      return { ...result, seamErrors }
    },
  }
}

/** @param {any} archive @param {{mode?: 'canonical'|'shadow'}} [options] */
export async function auditHistory(archive, { mode = 'canonical' } = {}) {
  assertArchive(archive)
  if (!['canonical', 'shadow'].includes(mode)) fail('invalid mode')
  const keys = Object.keys(archive.objects).sort()
  const pids = [
    ...new Set(
      keys
        .map(
          (key) =>
            /^(?:holdings-evidence|holdings-price-index(?:-shadow)?)\/portfolios\/([^/]+)\//u.exec(
              key
            )?.[1]
        )
        .filter(Boolean)
    ),
  ].sort()
  if (!pids.length) fail('no portfolios in archive')
  const sources = archiveSources(archive)
  const portfolios = []
  for (const pid of pids) {
    const findings = []
    const information = []
    const add = (kind, date, detail) =>
      findings.push({ kind, date, dateLabel: date ? dateLabel(date) : null, detail })
    const recordCertificateFinding = (result, input, date, generation) => {
      const issue = certificateFinding(result)
      if (issue)
        add(issue.kind, date, {
          ...(generation ? { generation } : {}),
          code: input.code,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          problems: issue.problems,
          ...(issue.seamErrors?.length ? { seamErrors: issue.seamErrors } : {}),
        })
      return issue
    }
    const evidenceKeys = keys.filter((key) =>
      key.startsWith(`holdings-evidence/portfolios/${pid}/`)
    )
    const evidenceDates = new Set()
    for (const key of evidenceKeys) {
      const match = /\/(?:supersessions\/)?(\d{4}-\d{2}-\d{2})\.json$/u.exec(key)
      if (!match || !isCalendarDate(match[1])) fail(`invalid evidence key ${key}`)
      evidenceDates.add(match[1])
      if (match[1] > archive.asOfDate) fail('evidence is beyond archive asOfDate')
      if (key.includes('/supersessions/')) await sources.readEvidenceSupersession(pid, match[1])
      else await sources.readEvidence(pid, match[1])
    }
    const readHpi = (key) => {
      const payload = own(archive.objects, key)
      if (payload !== null) assertStoredPayload(payload, { key })
      return payload
    }
    const head = readHpi(headKey(mode, pid))
    const plan = head ? readHpi(planKey(mode, pid, head.planHash)) : null
    const end = head?.latestObservationDate ?? archive.asOfDate
    if (end > archive.asOfDate) fail('head is beyond archive asOfDate')
    const window =
      plan && head ? tradingDaysBetween(plan.pipelineStartDate, end).slice(-REVISION_SCAN_DAYS) : []
    const windowStart = window[0] ?? null
    for (const date of [...evidenceDates].sort()) {
      const supersession = await sources.readEvidenceSupersession(pid, date)
      if (supersession && windowStart && date < windowStart)
        add('outside_window_supersession', date, { sourceKey: supersession.sourceKey })
    }
    const dates = plan ? tradingDaysBetween(plan.pipelineStartDate, end) : []
    const expectedDates = new Set(dates)
    for (const key of keys) {
      const locator = parseKey(key)
      if (
        locator?.mode !== mode ||
        locator.pid !== pid ||
        locator.kind !== 'observation' ||
        locator.planHash !== head?.planHash
      )
        continue
      const stored = readHpi(key)
      if (!stored || !expectedDates.has(locator.economicDate))
        add('input_unchecked', locator.economicDate, {
          reason: 'current_observation_outside_head_range',
          sourceKey: key,
        })
    }
    if (plan && !dates.length)
      add('input_unchecked', null, { reason: 'generation_date_range_invalid' })
    if (!head || !plan) add('input_unchecked', null, { reason: 'current_head_or_plan_missing' })
    if (plan && (plan.calcVersion !== CALC_VERSION || plan.policyHash !== POLICY_HASH))
      add('input_unchecked', null, { reason: 'unsupported_generation' })
    let previous = null
    let checked = 0
    if (plan?.calcVersion === CALC_VERSION && plan.policyHash === POLICY_HASH)
      for (const date of dates) {
        const stored = readHpi(observationKey(mode, pid, head.planHash, date))
        if (!stored) {
          add('input_unchecked', date, { reason: 'observation_missing' })
          previous = null
          continue
        }
        // A missing predecessor cannot be silently converted into a seed envelope.
        if (date !== dates[0] && previous === null) {
          add('input_unchecked', date, { reason: 'predecessor_missing' })
          previous = stored
          continue
        }
        const certificateIssues = []
        try {
          const envelope = await composeEnvelope({
            pid,
            observationDate: date,
            predecessorRecord: previous,
            deps: {
              ...sources,
              certificateFor: async (input) => {
                try {
                  const result = await sources.certificateFor(input)
                  const issue = recordCertificateFinding(result, input, date, null)
                  if (issue) certificateIssues.push(issue)
                  return result
                } catch (error) {
                  add('certificate_unchecked', date, {
                    code: input.code,
                    periodStart: input.periodStart,
                    periodEnd: input.periodEnd,
                    reason: String(error?.message ?? error),
                  })
                  throw error
                }
              },
            },
            signal: new AbortController().signal,
          })
          // A proven certificate problem is a finding; archive/identity gaps are unchecked. Neither compares a partial hash.
          const identityIncomplete =
            envelope.instrumentIdentities.length !==
            holdingsCodeUnion(envelope.holdings.previous?.rows, envelope.holdings.current?.rows)
              .length
          if (identityIncomplete) add('input_unchecked', date, { reason: 'identity_incomplete' })
          if (!certificateIssues.length && !identityIncomplete) {
            assertEnvelope(envelope)
            const currentInputHash = hashRecord(envelope)
            checked++
            if (currentInputHash !== stored.inputHash)
              add('input_hash_mismatch', date, {
                storedInputHash: stored.inputHash,
                currentInputHash,
              })
          }
        } catch (error) {
          add('input_unchecked', date, { reason: String(error?.message ?? error) })
        }
        previous = stored
      }
    if (head && dates.length) {
      const latest = readHpi(observationKey(mode, pid, head.planHash, end))
      if (
        latest &&
        (latest.recordHash !== head.latestRecordHash || latest.kind !== head.latestRecordKind)
      )
        add('input_unchecked', end, { reason: 'head_observation_mismatch' })
    }
    // The inventory unit is a generation observation, not a date: retired and current generations may overlap.
    const historicalByDate = new Map()
    for (const key of keys) {
      const locator = parseKey(key)
      if (locator?.mode !== mode || locator.pid !== pid || locator.kind !== 'observation') continue
      if (locator.economicDate > archive.asOfDate)
        fail('historical observation beyond archive asOfDate')
      const group = historicalByDate.get(locator.economicDate) ?? []
      group.push({ key, locator })
      historicalByDate.set(locator.economicDate, group)
    }
    // Only the create-only pipeline record anchors history outside generation prefixes.
    const pipelineRecord = readHpi(pipelineKey(mode, pid))
    if (head && !pipelineRecord) add('input_unchecked', null, { reason: 'pipeline_missing' })
    for (const key of keys) {
      const locator = parseKey(key)
      if (locator?.mode !== mode || locator.pid !== pid || locator.kind !== 'plan') continue
      const p = readHpi(key)
      const predecessor = p.revisionOf?.oldPlanHash ?? p.supersedes?.oldPlanHash ?? null
      if (predecessor && !own(archive.objects, planKey(mode, pid, predecessor)))
        add('input_unchecked', null, {
          reason: 'dangling_lineage',
          generation: p.planHash,
          predecessor,
        })
    }
    const pipelineStart = pipelineRecord?.pipelineStartDate ?? null
    const pipelineDates = new Set(pipelineStart ? tradingDaysBetween(pipelineStart, end) : [])
    const certificateDates = [
      ...new Set([...evidenceDates, ...historicalByDate.keys(), ...pipelineDates]),
    ].sort()
    for (const date of certificateDates) {
      const historical = historicalByDate.get(date) ?? []
      if (!historical.length && !dates.includes(date)) {
        const evidence = await sources.readEvidence(pid, date)
        // The runner writes an observation on every pipeline trading date, including seed and rejected.
        // Link certificates cover H(t-1) ∪ H(t); empty or absent current holdings do not excuse a gap.
        if (pipelineDates.has(date))
          add('certificate_unchecked', date, {
            sourceKey: evidence?.sourceKey ?? null,
            reason: 'generation_observation_gap',
          })
        else if (evidence?.payload.rows.length) {
          if (!pipelineStart)
            add('certificate_unchecked', date, {
              sourceKey: evidence.sourceKey,
              reason: 'pipeline_start_unknown',
            })
          else
            information.push({
              kind: 'evidence_not_consumed',
              date,
              dateLabel: dateLabel(date),
              detail: {
                sourceKey: evidence.sourceKey,
                reason:
                  date < pipelineStart
                    ? 'before_pipeline'
                    : date > end
                      ? 'after_head'
                      : 'non_trading',
              },
            })
        }
        continue
      }
      for (const { key, locator } of historical) {
        if (locator.planHash === head?.planHash && expectedDates.has(date)) continue
        try {
          if (!readHpi(key)) fail('historical_observation_missing')
          const oldPlan = readHpi(planKey(mode, pid, locator.planHash))
          if (!oldPlan) fail('historical_plan_missing')
          if (oldPlan.calcVersion !== CALC_VERSION || oldPlan.policyHash !== POLICY_HASH)
            fail('unsupported_historical_generation')
          const oldDates = tradingDaysBetween(oldPlan.pipelineStartDate, date)
          if (oldDates.at(-1) !== date) fail('historical_observation_outside_plan_dates')
          const priorDate = oldDates.at(-2)
          const predecessor = priorDate
            ? readHpi(observationKey(mode, pid, locator.planHash, priorDate))
            : null
          if (priorDate && !predecessor) fail('historical_predecessor_missing')
          const historicalEnvelope = await composeEnvelope({
            pid,
            observationDate: date,
            predecessorRecord: predecessor,
            deps: {
              ...sources,
              certificateFor: async (input) => {
                const result = await sources.certificateFor(input)
                recordCertificateFinding(result, input, date, locator.planHash)
                return result
              },
            },
            signal: new AbortController().signal,
          })
          assertEnvelope(historicalEnvelope)
          if (
            historicalEnvelope.instrumentIdentities.length !==
            holdingsCodeUnion(
              historicalEnvelope.holdings.previous?.rows,
              historicalEnvelope.holdings.current?.rows
            ).length
          )
            add('certificate_unchecked', date, {
              generation: locator.planHash,
              reason: 'historical_identity_incomplete',
            })
        } catch (error) {
          add('certificate_unchecked', date, {
            generation: locator.planHash,
            periodEnd: date,
            reason: String(error?.message ?? error),
          })
        }
      }
    }
    portfolios.push({
      portfolioId: pid,
      generation: head?.planHash ?? null,
      evidenceDateCount: evidenceDates.size,
      observationCount: dates.length,
      checkedInputCount: checked,
      revisionWindowStart: windowStart,
      findings,
      information,
    })
  }
  const findings = portfolios.flatMap((p) => p.findings)
  const status = findings.some((f) => f.kind.endsWith('_unchecked'))
    ? 'incomplete'
    : findings.length
      ? 'findings'
      : 'clean'
  return {
    schema: 'hpi-history-audit-v1',
    scope: 'offline-archive-only',
    capturedAt: archive.capturedAt,
    identityCapturedAt: archive.securityMaster?.capturedAt ?? null,
    asOfDate: archive.asOfDate,
    asOfLabel: dateLabel(archive.asOfDate),
    mode,
    revisionScanDays: REVISION_SCAN_DAYS,
    status,
    portfolios,
  }
}

export function markdownReceipt(receipt) {
  const lines = [
    '# HPI 全歷史唯讀稽核',
    '',
    `狀態：${receipt.status}；來源：offline archive；截至 ${receipt.asOfLabel}。`,
    `封存時間：${receipt.capturedAt}；identity 封存時間：${receipt.identityCapturedAt ?? 'missing'}。`,
    `Archive SHA256：${receipt.archiveSha256 ?? '未提供（非 CLI 收據）'}。`,
    '',
    '不改 store、不觸發 revision；clean 只代表這份宣告完整的封存輸入，不證明正式資料或 live capture 完整。',
    '',
    '| Portfolio | Evidence dates | Observations | Checked hashes |',
    '|---|---:|---:|---:|',
  ]
  for (const p of receipt.portfolios) {
    lines.push(
      `| ${p.portfolioId} | ${p.evidenceDateCount} | ${p.observationCount} | ${p.checkedInputCount} |`
    )
  }
  for (const p of receipt.portfolios) {
    if (p.findings.length || p.information.length) lines.push('', `## ${p.portfolioId}`, '')
    for (const f of [...p.findings, ...p.information])
      lines.push(
        '',
        `- ${f.dateLabel ?? '無日期'}：${f.kind} — ${JSON.stringify(f.detail)}${f.kind === 'input_hash_mismatch' ? '；可能只是 provenance 漂移，也可能是真實輸入（含 close／evidence supersession）改變，需逐筆判讀。' : ''}`
      )
  }
  return `${lines.join('\n')}\n`
}

export async function run(argv) {
  const args = { archive: '', output: '', mode: 'canonical' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--archive') args.archive = argv[++i] ?? ''
    else if (arg === '--output-dir') args.output = argv[++i] ?? ''
    else if (arg === '--mode') args.mode = argv[++i] ?? ''
    else fail(`unknown argument ${arg}`)
  }
  if (
    !args.archive ||
    !args.output ||
    !args.archive.endsWith('.json') ||
    !['canonical', 'shadow'].includes(args.mode)
  )
    fail('--archive, --output-dir and a valid --mode required')
  const input = realpathSync(args.archive)
  const rawBytes = readFileSync(input)
  const bytes = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes)
  const receipt = await auditHistory(JSON.parse(bytes), {
    mode: /** @type {'canonical'|'shadow'} */ (args.mode),
  })
  const output = path.resolve(args.output)
  mkdirSync(output, { recursive: true })
  const physicalOutput = realpathSync(output)
  if (['receipt.json', 'receipt.md'].some((name) => path.join(physicalOutput, name) === input))
    fail('receipt would overwrite input archive')
  // Exclusive creation prevents overwriting existing files, symlinks, or prior receipts. Use a new output dir per run.
  const finalReceipt = {
    ...receipt,
    archiveSha256: createHash('sha256').update(rawBytes).digest('hex'),
  }
  writeFileSync(path.join(output, 'receipt.json'), `${JSON.stringify(finalReceipt, null, 2)}\n`, {
    flag: 'wx',
  })
  writeFileSync(path.join(output, 'receipt.md'), markdownReceipt(finalReceipt), { flag: 'wx' })
  process.stdout.write(
    `${JSON.stringify({ status: receipt.status, output: physicalOutput, archiveSha256: finalReceipt.archiveSha256 })}\n`
  )
  return receipt.status === 'incomplete' ? 2 : receipt.status === 'findings' ? 1 : 0
}

if (isMainModule(import.meta.url))
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 2
    }
  )
