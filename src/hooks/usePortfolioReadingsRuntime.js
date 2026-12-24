// @ts-check
import { useMemo, useState, useSyncExternalStore } from 'react'
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import { isInvalidQtyLike } from '../lib/holdingDisplayMetrics.js'
import { parseFormattedNumber } from '../lib/numericUtils.js'
import { loadPortfolioSnapshotReadings } from '../lib/portfolioReadings.js'
import {
  getPortfolioFallback,
  sanitizePortfolioField,
  clonePortfolioNotes,
} from '../lib/portfolioUtils.js'

export const PORTFOLIO_READING_FIELDS = [
  'holdings',
  'tradeLog',
  'analysisHistory',
  'newsEvents',
  'researchHistory',
  'portfolioNotes',
]

// These failed cloud attempts leave the local book untouched. They can retain
// an existing local read confirmation, but can never restore a revoked one.
export const PORTFOLIO_CLOUD_FAILURE_REASONS = Object.freeze(['bootstrap-cloud', 'adopt-cloud'])

/** QP integration seam. Pass only QP's named priceEvidence / priceRead outputs.
 * Never infer an actual price fetch from refreshing, marketPriceSync or task refs.
 * @param {{priceEvidence?: object|null, priceRead?: object|null}} [producer]
 */
export function composePortfolioReadingsTransport(readings, producer = {}) {
  return {
    ...readings,
    priceEvidence: producer.priceEvidence ?? null,
    priceRead: producer.priceRead ?? null,
  }
}

export function projectReadingStatus(record) {
  const status = record?.latestAttempt?.status
  if (status === 'loading') return { status: 'loading', message: '' }
  if (status === 'failed') return { status: 'error', message: '資料讀取失敗，請稍後重試。' }
  return { status: record?.selected?.status === 'confirmed' ? 'success' : 'idle', message: '' }
}

export function selectEffectiveHoldings(record) {
  if (record?.selected?.status !== 'confirmed') return []
  return record.selected.value.filter((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    if (isInvalidQtyLike(row) || typeof row.qty === 'boolean') return false
    const qty = parseFormattedNumber(row.qty)
    return qty != null && qty > 0
  })
}

function validStructure(field, value) {
  if (field === 'portfolioNotes')
    return (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      ['riskProfile', 'preferences', 'customNotes'].every(
        (key) => !(key in value) || typeof value[key] === 'string'
      )
    )
  return (
    Array.isArray(value) &&
    value.every((row) => row && typeof row === 'object' && !Array.isArray(row))
  )
}

function isTaggedSeed(value) {
  return (
    value.__seedFallback === true ||
    (Array.isArray(value) && value.some((row) => row.__seedFallback === true))
  )
}

function validValue(field, value) {
  return validStructure(field, value) && !isTaggedSeed(value)
}

/** Explicit completed event outcome. A successful transport with a wrong root is a failure.
 * sourceVersion is an equality identity only, never compared with local revisions.
 */
export function createPortfolioEventOutcome(
  portfolioId,
  field,
  value,
  source,
  sourceVersion = null
) {
  const supported = PORTFOLIO_READING_FIELDS.includes(field)
  const seedFallback = supported && validStructure(field, value) && isTaggedSeed(value)
  const confirmed = supported && validValue(field, value)
  return {
    portfolioId,
    field,
    status: confirmed ? 'confirmed' : 'failed',
    value: confirmed || seedFallback ? value : undefined,
    source,
    sourceVersion,
    authority: confirmed && source === 'live-edit' ? 'local' : 'unknown',
    freshness: 'unknown',
    cohort: 'unknown',
    attempts: [],
    errorCode: confirmed ? null : seedFallback ? 'seed-fallback' : 'invalid-field-value',
    fallbackReason: null,
  }
}

function failedLegacyValue(pid, field, outcome) {
  if (outcome.errorCode === 'seed-fallback' && outcome.value !== undefined) return outcome.value
  const plain = outcome.attempts?.find((attempt) => attempt.source === 'plaintext')
  const encrypted = outcome.attempts?.find((attempt) => attempt.source === 'encrypted')
  const absent = new Set(['missing', 'storage-read-failed', 'unsupported-storage'])
  const undecoded = new Set([
    'missing',
    'storage-read-failed',
    'unsupported-storage',
    'invalid-json',
    'invalid-envelope',
    'unsupported-crypto',
    'decrypt-failed',
  ])
  if (
    (!plain || absent.has(plain.errorCode)) &&
    (!encrypted || undecoded.has(encrypted.errorCode))
  ) {
    return getPortfolioFallback(pid, PORTFOLIO_ALIAS_TO_SUFFIX[field], { tagSeedFallback: true })
  }
  return field === 'portfolioNotes' ? clonePortfolioNotes() : []
}

/** The sole request/revision owner. Field tokens share a portfolio revision but
 * cannot supersede unrelated fields. Navigation epochs reject A→B→A late replies.
 * No legacy status/value is an input to selected. Each accepted event is explicit.
 */
export function createPortfolioReadingsOwner({
  readSnapshot = loadPortfolioSnapshotReadings,
} = {}) {
  let requestSequence = 0
  let activePortfolioId = null
  let navigationEpoch = 0
  const portfolios = {}
  const pendingEdits = new Map()
  let snapshot = { activePortfolioId, byPortfolio: {} }
  const listeners = new Set()
  const emit = () => {
    snapshot = {
      activePortfolioId,
      byPortfolio: Object.fromEntries(
        Object.entries(portfolios).map(([pid, portfolio]) => [
          pid,
          { ...portfolio, fields: { ...portfolio.fields }, legacy: { ...portfolio.legacy } },
        ])
      ),
    }
    listeners.forEach((listener) => listener())
  }
  const getPortfolio = (pid) => {
    if (typeof pid !== 'string' || !pid.trim()) throw new Error('invalid-portfolio-id')
    if (!portfolios[pid])
      portfolios[pid] = {
        portfolioId: pid,
        revision: 0,
        dataVersion: 0,
        fields: {},
        legacy: {},
        cohort: 'unknown',
        effectiveHoldings: [],
      }
    return portfolios[pid]
  }
  const activate = (pid) => {
    getPortfolio(pid)
    for (const portfolio of Object.values(portfolios)) {
      for (const [field, record] of Object.entries(portfolio.fields)) {
        if (record.latestAttempt?.foreground && record.latestAttempt.status === 'loading') {
          portfolio.fields[field] = {
            ...record,
            latestAttempt: {
              ...record.latestAttempt,
              status: 'failed',
              errorCode: 'superseded-by-navigation',
            },
          }
        }
      }
    }
    navigationEpoch += 1
    activePortfolioId = pid
  }
  const begin = (
    pid,
    fields = PORTFOLIO_READING_FIELDS,
    { foreground = false, activatePortfolio = foreground, reason = 'read', notify = true } = {}
  ) => {
    if (activatePortfolio) activate(pid)
    const portfolio = getPortfolio(pid)
    const token = {
      portfolioId: pid,
      requestId: ++requestSequence,
      baseRevision: portfolio.revision,
      navigationEpoch,
      foreground,
      fields: [...fields],
      reason,
      blockedByEdit: Boolean(pendingEdits.get(pid)?.size) && !reason.startsWith('live-edit'),
    }
    for (const field of fields) {
      portfolio.fields[field] = {
        ...portfolio.fields[field],
        portfolioId: pid,
        requestId: token.requestId,
        baseRevision: token.baseRevision,
        dataVersion: portfolio.dataVersion,
        latestAttempt: {
          ...token,
          field,
          status: token.blockedByEdit ? 'failed' : 'loading',
          ...(token.blockedByEdit ? { errorCode: 'pending-live-edit' } : {}),
        },
      }
    }
    if (notify) emit()
    return token
  }
  const isCurrent = (token, field) => {
    const portfolio = portfolios[token?.portfolioId]
    return Boolean(
      portfolio &&
      !token.blockedByEdit &&
      portfolio.revision === token.baseRevision &&
      (!token.foreground ||
        (activePortfolioId === token.portfolioId && navigationEpoch === token.navigationEpoch)) &&
      portfolio.fields[field]?.requestId === token.requestId
    )
  }
  const isSnapshotCurrent = (token, dataVersion) => {
    const portfolio = portfolios[token?.portfolioId]
    return Boolean(
      portfolio &&
      !token.blockedByEdit &&
      portfolio.revision === token.baseRevision &&
      (!token.foreground ||
        (activePortfolioId === token.portfolioId && navigationEpoch === token.navigationEpoch)) &&
      (dataVersion === undefined || portfolio.dataVersion === dataVersion)
    )
  }
  const settle = (token, outcomes, { select = true, projectionKind = null } = {}) => {
    const portfolio = portfolios[token.portfolioId]
    if (!portfolio) return false
    const fields = token.fields.filter(
      (field) =>
        isCurrent(token, field) && portfolio.fields[field].latestAttempt?.status === 'loading'
    )
    if (!fields.length) return false
    for (const field of fields) {
      const outcome = outcomes[field]
      if (!outcome || outcome.portfolioId !== token.portfolioId || outcome.field !== field)
        return false
    }
    portfolio.dataVersion += 1
    for (const field of fields) {
      const outcome = outcomes[field]
      const previous = portfolio.fields[field]
      const selected =
        select && outcome.status === 'confirmed'
          ? {
              ...outcome,
              requestId: token.requestId,
              baseRevision: token.baseRevision,
              confirmedAt: Date.now(),
              dataVersion: portfolio.dataVersion,
            }
          : previous.selected
      // Cloud synchronization can fail without invalidating a confirmed book.
      // A local read failure revokes that confirmation; a no-op backfill must
      // not restore it merely because an older selection is still retained.
      const selectionReadConfirmed = Boolean(
        selected?.status === 'confirmed' &&
        ((select && outcome.status === 'confirmed') ||
          (previous.selectionReadConfirmed &&
            (outcome.status === 'confirmed' ||
              PORTFOLIO_CLOUD_FAILURE_REASONS.includes(token.reason))))
      )
      portfolio.fields[field] = {
        ...previous,
        dataVersion: portfolio.dataVersion,
        selected,
        selectionReadConfirmed,
        projectionKind:
          projectionKind ||
          (selected?.status === 'confirmed' &&
          (outcome.status === 'confirmed' ||
            (!outcome.attempts?.length &&
              outcome.value === undefined &&
              ['confirmed', 'edited'].includes(previous.projectionKind)))
            ? 'confirmed'
            : 'failed-projection'),
        latestAttempt: {
          ...outcome,
          ...token,
          field,
          status: outcome.status,
          // Endorse the selected book, independently of cloud agreement/status.
          selectedRequestId: selectionReadConfirmed ? selected?.requestId : null,
          selectedDataVersion: selectionReadConfirmed ? selected?.dataVersion : null,
        },
      }
      portfolio.legacy[field] = sanitizePortfolioField(
        PORTFOLIO_ALIAS_TO_SUFFIX[field],
        selected?.status === 'confirmed' &&
          !(
            select &&
            outcome.attempts?.length &&
            outcome.errorCode === 'seed-fallback' &&
            outcome.value !== undefined
          )
          ? selected.value
          : (!select || !outcome.attempts?.length) &&
              !(select && outcome.errorCode === 'seed-fallback' && outcome.value !== undefined) &&
              field in portfolio.legacy
            ? portfolio.legacy[field]
            : failedLegacyValue(token.portfolioId, field, outcome)
      )
    }
    const sources = new Set(
      Object.values(portfolio.fields)
        .map((record) => record.selected?.source)
        .filter(Boolean)
    )
    portfolio.cohort = sources.size > 1 ? 'mixed' : 'unknown'
    portfolio.effectiveHoldings = selectEffectiveHoldings(portfolio.fields.holdings)
    portfolios[token.portfolioId] = {
      ...portfolio,
      fields: { ...portfolio.fields },
      legacy: { ...portfolio.legacy },
    }
    emit()
    return true
  }
  const fail = (token, errorCode = 'read-failed') =>
    settle(
      token,
      Object.fromEntries(
        token.fields.map((field) => [
          field,
          {
            portfolioId: token.portfolioId,
            field,
            status: 'failed',
            errorCode,
            source: null,
            authority: 'unknown',
            freshness: 'unknown',
            cohort: 'unknown',
          },
        ])
      )
    )
  const load = async (pid, options = {}) => {
    const token = begin(pid, PORTFOLIO_READING_FIELDS, options)
    // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=R2 reason=settle rejected read attempts
    try {
      const outcomes = await readSnapshot(pid)
      if (!settle(token, outcomes.fields)) return null
      return getPortfolio(pid)
    } catch (error) {
      fail(token, error?.message || 'read-failed')
      throw error
    }
  }
  const reserveEdit = (pid, field) => {
    const portfolio = getPortfolio(pid)
    portfolio.revision += 1
    // An edit invalidates all reads captured before it; settle loading so a
    // discarded request cannot strand unrelated fields in loading forever.
    for (const key of Object.keys(portfolio.fields)) {
      if (portfolio.fields[key].latestAttempt?.status === 'loading')
        portfolio.fields[key] = {
          ...portfolio.fields[key],
          latestAttempt: {
            ...portfolio.fields[key].latestAttempt,
            status: 'failed',
            errorCode: 'superseded-by-edit',
          },
        }
    }
    const token = begin(pid, [field], { reason: 'live-edit', notify: false })
    if (!pendingEdits.has(pid)) pendingEdits.set(pid, new Map())
    pendingEdits.get(pid).set(field, token)
    return token
  }
  const finishEdit = (reservation, value) => {
    const pid = reservation.portfolioId
    const field = reservation.fields[0]
    if (pendingEdits.get(pid)?.get(field)?.requestId !== reservation.requestId) return false
    pendingEdits.get(pid).delete(field)
    const portfolio = getPortfolio(pid)
    if (!validValue(field, value))
      portfolio.fields[field] = { ...portfolio.fields[field], selected: undefined }
    const token = begin(pid, [field], { reason: 'live-edit-commit', notify: false })
    const accepted = settle(token, {
      [field]: createPortfolioEventOutcome(
        pid,
        field,
        value,
        'live-edit',
        `local:${portfolio.revision}`
      ),
    })
    if (accepted) {
      const current = getPortfolio(pid)
      current.fields[field] = { ...current.fields[field], projectionKind: 'edited' }
      current.legacy[field] = sanitizePortfolioField(PORTFOLIO_ALIAS_TO_SUFFIX[field], value)
      emit()
    }
    return accepted
  }

  const edit = (pid, field, value) => finishEdit(reserveEdit(pid, field), value)

  const acceptEvent = (token, field, value, source = 'cloud', version = null, options = {}) =>
    settle(
      token,
      { [field]: createPortfolioEventOutcome(token.portfolioId, field, value, source, version) },
      options
    )
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getPortfolio,
    begin,
    isCurrent,
    isSnapshotCurrent,
    settle,
    fail,
    load,
    edit,
    reserveEdit,
    finishEdit,
    publish: emit,
    acceptEvent,
    canPersist: (pid, field) =>
      ['confirmed', 'edited'].includes(getPortfolio(pid).fields[field]?.projectionKind),
    readSnapshot,
  }
}

export function usePortfolioReadingsRuntime() {
  const [owner] = useState(() => createPortfolioReadingsOwner())
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot)
  return useMemo(() => {
    const active = snapshot.byPortfolio[snapshot.activePortfolioId]
    return {
      owner,
      activePortfolioId: snapshot.activePortfolioId,
      byPortfolio: snapshot.byPortfolio,
      fields: active?.fields || {},
      effectiveHoldings: active?.effectiveHoldings || [],
      dataVersion: active?.dataVersion ?? null,
      cohort: active?.cohort || 'unknown',
    }
  }, [owner, snapshot])
}

/** One-way compatibility projection for both overview callers. Loading/missing
 * may show the historical legacy fallback, but never mint a selected record. */
export function projectPortfolioOverviewSnapshot(byPortfolio, portfolioId) {
  const portfolio = byPortfolio?.[portfolioId]
  const legacy = portfolio?.legacy || {}
  const value = (field) =>
    portfolio?.fields[field]?.selected?.value ??
    legacy[field] ??
    getPortfolioFallback(portfolioId, PORTFOLIO_ALIAS_TO_SUFFIX[field], { tagSeedFallback: true })
  return {
    holdings: value('holdings'),
    newsEvents: value('newsEvents'),
    notes: value('portfolioNotes'),
  }
}
