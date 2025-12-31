// @ts-check
import {
  isIdentifiableTargetFirm,
  parseTargetReportDay,
  qualifyTargetReport,
  targetFirmIdentity,
  targetReportSource,
} from './targetEligibility.js'
import { toNullableNumber } from './numericUtils.js'

export { targetFirmIdentity } from './targetEligibility.js'

/** A URL alone identifies a page, not an undated observation on a changing page. */
/** @param {any} row */
export function targetSourceFingerprint(row) {
  const source = String(
    row?.sourceUrl ||
      row?.source_url ||
      row?.url ||
      row?.reportUrl ||
      row?.provenance?.sourceUrl ||
      ''
  ).trim()
  const document = String(row?.sourceDocumentId || row?.provenance?.sourceDocumentId || '').trim()
  const contentHash = String(row?.documentHash || row?.contentHash || '').trim()
  const observation = String(
    row?.observationId || row?.observationFingerprint || row?.id || row?.hash || ''
  ).trim()
  const evidence = String(row?.evidence || row?.targetEvidence || row?.sourceQuote || '').trim()
  if (!source && !document && !contentHash) return null
  if (!parseTargetReportDay(row?.date) && !contentHash && !observation && !evidence) return null
  // Keep the complete components, rather than a lossy client-side hash.
  return parseTargetReportDay(row?.date)
    ? JSON.stringify([source, document, contentHash])
    : JSON.stringify([source, document, contentHash, observation, evidence])
}

/** @param {any} row @param {string} code */
export function targetExactIdentity(row, code = '') {
  const fingerprint = targetSourceFingerprint(row)
  if (!fingerprint) return null
  return JSON.stringify([
    String(row?.code || code || row?.provenance?.binding?.code || '').trim(),
    targetFirmIdentity(row?.firm),
    parseTargetReportDay(row?.date),
    toNullableNumber(row?.target),
    fingerprint,
    // A manual attestation adds evidence to an existing observation; never discard it
    // as a replay of an unqualified reference. IDs may vary across identical retries.
    row?.provenance
      ? [
          row.provenance.evidenceKind,
          row.provenance.ingestionChannel,
          row.provenance.attestedBy,
          Boolean(row.provenance.attestationId),
          row.provenance.binding?.code,
          targetFirmIdentity(row.provenance.binding?.firm),
          toNullableNumber(row.provenance.binding?.target),
          parseTargetReportDay(row.provenance.binding?.reportDate),
          row.provenance.binding?.source,
        ]
      : null,
  ])
}

/** Preserve raw observations; annotate a projection instead of rewriting history. */
/** @param {any[]} rows @param {string} [code] */
export function dedupeTargetObservations(rows, code = '') {
  const seen = new Set()
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    const key = targetExactIdentity(row, code)
    if (!key) return true
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Every field must match the source the research extract compared with (api/research-extract.js).
 * @param {any} row @param {string} code @param {string} date */
function isOriginalSourceBound(row, code, date) {
  const { evidenceKind, binding } = row.provenance || {}
  const source = targetReportSource(row)
  return (
    evidenceKind === 'original-source-matched' &&
    binding?.code === code &&
    targetFirmIdentity(binding.firm) === targetFirmIdentity(row.firm) &&
    toNullableNumber(binding.target) === toNullableNumber(row.target) &&
    parseTargetReportDay(binding.reportDate) === date &&
    Boolean(source) &&
    binding.source === source
  )
}

/**
 * The day a row can prove as its report day; any other date is only a candidate.
 * Old automatic, manual and OCR writers stored the same three fields and all of them filled
 * a missing day in, and the OCR writer still checks only the date format, so the evidence on
 * the row decides and its origin is never guessed.
 * Contract: docs/decisions/2026-11-24-target-report-day-evidence.md
 * @param {any} row @param {string} [code]
 */
export function provenTargetReportDay(row, code = '') {
  const date = parseTargetReportDay(row?.date)
  if (!date) return null
  return isOriginalSourceBound(row, code, date) ||
    qualifyTargetReport(row, { code, today: date }).dateEvidenceKind === 'owner-attested'
    ? date
    : null
}

/** @param {any[]} rows @param {string} [code] */
export function findTargetConflicts(rows, code = '') {
  /** @type {Map<string, any[]>} */
  const groups = new Map()
  for (const row of rows) {
    const firm = targetFirmIdentity(row?.firm)
    const stock = String(row?.code || code || row?.provenance?.binding?.code || '').trim()
    const date = provenTargetReportDay(row, stock)
    const target = toNullableNumber(row?.target)
    if (!stock || !isIdentifiableTargetFirm(firm) || !date || target == null || target <= 0)
      continue
    const key = JSON.stringify([stock, firm, date])
    const group = groups.get(key) || []
    group.push(row)
    groups.set(key, group)
  }
  return [...groups.entries()]
    .filter(([, group]) => new Set(group.map((row) => toNullableNumber(row.target))).size > 1)
    .map(([key, observations]) => {
      const [stock, firm, date] = JSON.parse(key)
      return { key, code: stock, firm, date, resolved: false, observations }
    })
}

/** @param {any[]} previous @param {any[]} incoming */
export function mergeTargetConflictLedger(previous = [], incoming = []) {
  const result = [...previous]
  for (const item of incoming) {
    const index = result.findIndex((row) => row.key === item.key)
    if (index < 0)
      result.push({
        ...item,
        observations: mergeProjectedTargetReports([], item.observations || [], item.code),
      })
    else {
      const { resolvedReason, ...record } = result[index]
      const resolved = record.resolved === true && item.resolved === true
      result[index] = {
        ...record,
        resolved,
        ...(resolved && resolvedReason ? { resolvedReason } : {}),
        observations: mergeProjectedTargetReports(
          record.observations || [],
          item.observations || [],
          item.code
        ),
      }
    }
  }
  return result
}

/** Merge two projections of the same observations without multiplying unknown rows.
 * A missing fingerprint is never a storage dedupe key: retain the maximum count
 * from either view, including repeated identical observations within one view.
 * @param {any[]} base @param {any[]} incoming @param {string} code
 */
export function mergeProjectedTargetReports(base = [], incoming = [], code = '') {
  const stable = (value) =>
    Array.isArray(value)
      ? value.map(stable)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, stable(value[key])])
          )
        : value
  const key = (row) =>
    targetExactIdentity(row, code) ||
    JSON.stringify(
      stable({
        ...row,
        conflict: undefined,
        code: String(row?.code || code).trim(),
        firm: targetFirmIdentity(row?.firm),
        target: toNullableNumber(row?.target),
        date: parseTargetReportDay(row?.date) || String(row?.date || '').trim() || null,
      })
    )
  const result = [...base]
  const counts = new Map()
  for (const row of base) counts.set(key(row), (counts.get(key(row)) || 0) + 1)
  const incomingCounts = new Map()
  for (const row of incoming) {
    const identity = key(row)
    const count = (incomingCounts.get(identity) || 0) + 1
    incomingCounts.set(identity, count)
    if (count > (counts.get(identity) || 0)) result.push(row)
  }
  return dedupeTargetObservations(result, code)
}

/** @param {any} dossier @param {any} [entry] */
export function projectTargetConflicts(dossier, entry = null) {
  /** @type {any[]} */
  const reports = mergeProjectedTargetReports(
    Array.isArray(dossier?.targets) ? dossier.targets : [],
    Array.isArray(entry?.reports) ? entry.reports : [],
    dossier?.code
  )
  const ledger = mergeTargetConflictLedger(
    dossier?.targetConflicts || [],
    entry?.targetConflicts || []
  )
  const targetConflicts = mergeTargetConflictLedger(
    ledger,
    findTargetConflicts(reports, dossier?.code)
  )
  if (targetConflicts.length === 0)
    return entry?.reports?.length ? { ...dossier, targets: reports } : dossier
  const isolated = new Set(
    targetConflicts.filter((item) => item.resolved !== true).map((item) => item.firm)
  )
  return {
    ...dossier,
    targetConflicts,
    targets: reports.map((row) => {
      const firm = targetFirmIdentity(row?.firm)
      return { ...row, ...(isolated.has(firm) ? { conflict: true } : {}) }
    }),
  }
}

/** Pure whole-batch reducer: rejection writes only the independent evidence ledger. */
/** @param {any} state @param {any[]} batch @param {{markNew?: boolean, observedDossiersByCode?: any}} [options] */
export function reduceTargetReportBatch(
  state,
  batch,
  { markNew = true, observedDossiersByCode = {} } = {}
) {
  const current = state || {}
  if (
    !Array.isArray(batch) ||
    batch.some((row) => {
      const target = toNullableNumber(row?.target)
      return (
        !String(row?.code || '').trim() ||
        !targetFirmIdentity(row?.firm) ||
        target == null ||
        target <= 0 ||
        (row?.date != null && row.date !== '' && !parseTargetReportDay(row.date))
      )
    })
  )
    return { nextState: current, status: 'invalid', committedCount: 0, conflicts: [] }
  /** @type {Map<string, any[]>} */
  const byCode = new Map()
  for (const row of batch) {
    const code = String(row.code).trim()
    const entries = byCode.get(code) || []
    // Never drop provenance or use collection time as a report day.
    entries.push({
      ...JSON.parse(JSON.stringify(row)),
      code,
      firm: String(row.firm).trim(),
      target: toNullableNumber(row.target),
      date: parseTargetReportDay(row.date),
    })
    byCode.set(code, entries)
  }
  const conflicts = []
  for (const [code, incoming] of byCode) {
    const existing = current[code]?.reports || []
    const records = mergeTargetConflictLedger(
      current[code]?.targetConflicts,
      observedDossiersByCode[code]?.targetConflicts
    )
    const ledger = records.filter((item) => item.resolved !== true)
    // A lifted record no longer swallows a resubmission, but a report it holds that proves its
    // own day is still compared with a different value for that day.
    const lifted = records
      .filter((item) => item.resolved === true && item.resolvedReason === 'automatic-report-date')
      .flatMap((item) => item.observations || [])
    // Stored reports, ledger and enrichment are overlapping views. Only novel
    // submissions below add observations; projecting a view must not add evidence.
    const known = mergeProjectedTargetReports(
      existing,
      ledger.flatMap((item) => item.observations || []),
      code
    )
    const identities = new Set(known.map((row) => targetExactIdentity(row, code)).filter(Boolean))
    const novel = incoming.filter((row) => {
      const key = targetExactIdentity(row, code)
      return !key || !identities.has(key)
    })
    byCode.set(code, novel)
    // Known conflicts stay isolated on reads, but replay cannot poison a new transaction.
    conflicts.push(
      ...findTargetConflicts(
        [
          ...mergeProjectedTargetReports(known, observedDossiersByCode[code]?.targets || [], code),
          ...lifted,
          ...novel,
        ],
        code
      ).filter((item) => item.observations.some((row) => novel.includes(row)))
    )
  }
  if (conflicts.length) {
    const conflicting = new Set(conflicts.flatMap((item) => item.observations))
    const deferred = [...byCode.entries()].flatMap(([code, incoming]) =>
      dedupeTargetObservations(incoming, code).filter((row) => !conflicting.has(row))
    )
    const nextState = { ...current }
    for (const code of new Set(conflicts.map((item) => item.code))) {
      nextState[code] = {
        ...current[code],
        targetConflicts: mergeTargetConflictLedger(
          mergeTargetConflictLedger(
            current[code]?.targetConflicts,
            observedDossiersByCode[code]?.targetConflicts
          ),
          conflicts.filter((item) => item.code === code)
        ),
      }
    }
    return {
      nextState,
      status: 'conflict',
      committedCount: 0,
      conflicts,
      deferredCount: deferred.length,
      deferredIncludesSameFirm: deferred.some(
        (row) =>
          !isIdentifiableTargetFirm(targetFirmIdentity(row.firm)) ||
          conflicts.some((item) => item.firm === targetFirmIdentity(row.firm))
      ),
    }
  }
  let committedCount = 0
  let projectionLedgerChanged = false
  const nextState = { ...current }
  for (const [code, incoming] of byCode) {
    const existing = current[code] || {}
    const reports = [...(existing.reports || [])]
    const identities = new Set(reports.map((row) => targetExactIdentity(row, code)).filter(Boolean))
    let added = 0
    for (const row of incoming) {
      const key = targetExactIdentity(row, code)
      if (key && identities.has(key)) continue
      reports.push(row)
      if (key) identities.add(key)
      added += 1
    }
    committedCount += added
    const targetConflicts = mergeTargetConflictLedger(
      existing.targetConflicts,
      observedDossiersByCode[code]?.targetConflicts
    )
    const ledgerChanged =
      JSON.stringify(targetConflicts) !== JSON.stringify(existing.targetConflicts || [])
    projectionLedgerChanged ||= ledgerChanged
    if (added || ledgerChanged)
      nextState[code] = {
        ...existing,
        reports,
        ...(targetConflicts.length ? { targetConflicts } : {}),
        isNew: markNew || Boolean(existing.isNew),
      }
  }
  return {
    nextState: committedCount || projectionLedgerChanged ? nextState : current,
    status: committedCount ? 'saved' : 'unchanged',
    committedCount,
    conflicts: [],
  }
}

/** Synchronous authority shared by hydration, personal edits and report transactions. */
/** @param {any} [initialState] @param {string|null} [initialPortfolioId] */
export function createTargetReportStore(initialState = null, initialPortfolioId = null) {
  let state = initialState
  let portfolioId = initialPortfolioId
  const sessionId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)
  let sequence = 0
  let revision = 0
  const listeners = new Set()
  const getState = () => state
  /** @param {any} update */
  const setState = (update) => {
    const next = typeof update === 'function' ? update(state) : update
    if (Object.is(next, state)) return
    state = next
    revision += 1
    for (const listener of listeners) listener()
  }
  return {
    getState,
    setState,
    getRevision: () => revision,
    getIdentity: () => ({ pid: portfolioId, revision }),
    /** @param {string|null} pid @param {any} snapshot */
    hydrate: (pid, snapshot) => {
      portfolioId = pid
      setState(snapshot)
    },
    /** @param {() => void} listener */
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** @param {any[]} batch @param {{markNew?: boolean, portfolioId?: string|null, observedDossiersByCode?: any}} [options] */
    commitBatch: (batch, options = {}) => {
      const transactionId = `target-${sessionId}-${++sequence}`
      const requestedPortfolioId = options.portfolioId ?? portfolioId
      const result =
        requestedPortfolioId !== portfolioId
          ? { nextState: state, status: 'stale-portfolio', committedCount: 0, conflicts: [] }
          : reduceTargetReportBatch(state, batch, options)
      if (
        !['invalid', 'stale-portfolio'].includes(result.status) &&
        Array.isArray(batch) &&
        batch.length
      ) {
        result.nextState = { ...result.nextState }
        for (const code of new Set(batch.map((row) => String(row.code).trim()))) {
          result.nextState[code] = { ...result.nextState[code], targetTransactionId: transactionId }
        }
      }
      setState(result.nextState)
      return {
        ...result,
        transactionId,
        portfolioId: requestedPortfolioId,
        requestedCount: Array.isArray(batch) ? batch.length : 0,
        persistedCount: 0,
        persistenceStatus: 'pending',
        cloudStatus: 'not-requested',
      }
    },
  }
}

/** @param {any} result */
export function targetTransactionMessage(result) {
  if (result?.status === 'conflict') {
    const codes = [...new Set((result.conflicts || []).map((item) => item.code))].join('、')
    const deferredKind = result.deferredIncludesSameFirm ? '其他新報告' : '其他券商的新報告'
    const rejected =
      result.deferredCount > 0
        ? `（同批另有 ${result.deferredCount} 筆${deferredKind}也未寫入，之後刷新再取得時才會寫入，也可手動新增）`
        : ''
    return `${codes ? `${codes}：` : ''}同日報告數值衝突，待釐清；這次沒有寫入任何目標${rejected}${
      result.conflictPersistenceStatus === 'failed' ? '；衝突紀錄保存未完成，請重試' : ''
    }`
  }
  if (result?.status === 'stale-portfolio') return '組合已切換，目標未提交'
  if (result?.status === 'invalid') return '目標資料無效，未提交'
  if (result?.persistenceStatus === 'failed') return '保存未完成，請重試'
  if (result?.persistenceStatus !== 'saved') return '已提交，保存待確認'
  return result.status === 'unchanged' ? '資料相同，未新增' : '已保存為參考，報告日期或來源尚未核對'
}

/** Event revision survives batched A -> B -> A edits without reading refs in render. */
export function createTargetFormEditSession() {
  let revision = 0
  let request = 0
  let mounted = false
  return {
    edit: () => {
      revision += 1
    },
    getRevision: () => revision,
    nextRequest: () => ++request,
    getRequest: () => request,
    mount: () => {
      mounted = true
    },
    unmount: () => {
      mounted = false
      request += 1
    },
    isMounted: () => mounted,
  }
}
