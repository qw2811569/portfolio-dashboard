// @ts-check
import { todayStorageDate } from './datetime.js'
import { getEventStockCodes } from './eventUtils.js'
import { nextStamp } from './portfolioListsMerge.js'

/**
 * Pure helper for Charter P5 #2 / SA §6.12 line 303:
 * "Events 驗證結果要更新 thesis pillar".
 *
 * Computes the next thesis state after an event review. Designed to be
 * applied inside ONE functional setState so stale-closure clobber
 * between pillar mutation + log append cannot occur (per Codex P5 #2
 * design discussion D4).
 *
 * Match order:
 *   1. Exact `event.relatedPillars[]` with both `stockId` AND `pillar.id`
 *      → mutate those specific pillars (deduped by thesisId+pillarId).
 *   2. Stock-only fallback (no exact pillar metadata) → derive codes via
 *      `getEventStockCodes()`, find ACTIVE theses matching those codes,
 *      mutate a pillar ONLY when exactly one active thesis × one pillar
 *      exists for that code. Otherwise log-only.
 *   3. Every matched active thesis gets exactly one log entry per
 *      `event.id` (dedupe on re-submit; sourceEventId is the key).
 *
 * Pillar status semantic (per Codex D1):
 *   - positive: log + `lastChecked` updated; trend → 'up'; status
 *     unchanged (positive review NEVER auto-resurrects watch/behind/broken).
 *   - negative: log + `lastChecked` updated; trend → 'down';
 *     `on_track` → `watch` ONLY (never jumps to behind/broken from a
 *     single event).
 *   - neutral / inconclusive: log + `lastChecked` only; no status flip.
 *
 * Per-stock impact derivation (per Codex R1 #3):
 *   prefer `snapshot.reviewedStockOutcomes[]` matched by code; fall
 *   back to aggregate `snapshot.wasCorrect` only when per-stock outcome
 *   is missing.
 */

const POSITIVE_OUTCOME_LABELS = new Set(['supported', 'up'])
const NEGATIVE_OUTCOME_LABELS = new Set(['contradicted', 'down', 'missed'])

const PILLAR_TREND = Object.freeze({ UP: 'up', STABLE: 'stable', DOWN: 'down' })
const PILLAR_STATUS = Object.freeze({
  ON_TRACK: 'on_track',
  WATCH: 'watch',
  BEHIND: 'behind',
  BROKEN: 'broken',
})

function normalizeCode(value) {
  return String(value || '').trim()
}

function isActiveThesis(thesis) {
  if (!thesis || typeof thesis !== 'object') return false
  const status = String(thesis.status || 'active').trim()
  return status === 'active'
}

function impactFromOutcomeLabel(outcomeLabel, wasCorrectFallback) {
  if (outcomeLabel) {
    const normalized = String(outcomeLabel).trim().toLowerCase()
    if (POSITIVE_OUTCOME_LABELS.has(normalized)) return 'positive'
    if (NEGATIVE_OUTCOME_LABELS.has(normalized)) return 'negative'
    return 'neutral'
  }
  if (wasCorrectFallback === true) return 'positive'
  if (wasCorrectFallback === false) return 'negative'
  return 'neutral'
}

function nextPillarStatus(currentStatus, impact) {
  // Codex D1: NEVER auto-resurrect or auto-degrade beyond one step.
  if (currentStatus === PILLAR_STATUS.BROKEN || currentStatus === PILLAR_STATUS.BEHIND) {
    return currentStatus
  }
  if (impact === 'negative' && currentStatus === PILLAR_STATUS.ON_TRACK) {
    return PILLAR_STATUS.WATCH
  }
  return currentStatus
}

function nextPillarTrend(currentTrend, impact) {
  if (impact === 'negative') return PILLAR_TREND.DOWN
  if (impact === 'positive') return PILLAR_TREND.UP
  return currentTrend || PILLAR_TREND.STABLE
}

/**
 * @typedef {{ status?: string, trend?: string, lastChecked?: string }} PillarProvenanceSnapshot
 *
 * @param {{
 *   event: any,
 *   snapshot: { savedNote?: string, wasCorrect?: boolean | null },
 *   reviewDate?: string,
 *   pillarId?: string | null,
 *   impact: 'positive' | 'negative' | 'neutral',
 *   previousState?: PillarProvenanceSnapshot | null,
 *   mutationState?: PillarProvenanceSnapshot | null,
 *   pillarMutations?: Array<{ pillarId: string, previousState: PillarProvenanceSnapshot, mutationState: PillarProvenanceSnapshot }> | null,
 * }} input
 */
function buildLogEntry({
  event,
  snapshot,
  reviewDate,
  pillarId,
  impact,
  previousState = null,
  mutationState = null,
  pillarMutations = null,
}) {
  const entry = {
    date: reviewDate || todayStorageDate(),
    event: String(event?.title || '').slice(0, 200),
    impact,
    pillarId: pillarId || null,
    action: 'hold',
    note: String(snapshot?.savedNote || '').slice(0, 500),
    sourceType: 'eventReview',
    sourceEventId: String(event?.id || ''),
  }
  // R2 (hostile-UX): record single-pillar provenance.
  // R3 (Codex R2 sweep P1): record per-pillar provenance for multi-
  // pillar thesis-level logs so the reversal scan can restore each
  // pillar (the single-pillar fields can't carry array-shaped data).
  if (previousState) entry.previousState = previousState
  if (mutationState) entry.mutationState = mutationState
  if (Array.isArray(pillarMutations) && pillarMutations.length > 0) {
    entry.pillarMutations = pillarMutations
  }
  return entry
}

function dedupeReplaceLog(existingLog, newLog) {
  const safe = Array.isArray(existingLog) ? existingLog : []
  const eventId = newLog.sourceEventId
  if (!eventId) return [...safe, newLog]
  // Codex R1 #5: re-submit must not append duplicate entries forever.
  const filtered = safe.filter(
    (entry) =>
      !(entry?.sourceType === 'eventReview' && String(entry?.sourceEventId || '') === eventId)
  )
  return [...filtered, newLog]
}

/**
 * Build a per-stock impact map from snapshot outcomes + fallback.
 * R2 (hostile-UX R3): when an outcome row has a non-neutral label
 * but is missing a `code`, we cannot route the impact to a specific
 * thesis. The conservative move is to neutralize the aggregate
 * fallback so a malformed contradictory row cannot quietly flip
 * other pillars to positive via `wasCorrect`.
 */
function buildImpactByCode(snapshot) {
  const out = new Map()
  const outcomes = Array.isArray(snapshot?.reviewedStockOutcomes)
    ? snapshot.reviewedStockOutcomes
    : []
  let hasMalformedNonNeutralRow = false
  for (const outcome of outcomes) {
    const code = normalizeCode(outcome?.code)
    const impact = impactFromOutcomeLabel(outcome?.outcomeLabel, snapshot?.wasCorrect ?? null)
    if (!code) {
      if (impact === 'positive' || impact === 'negative') hasMalformedNonNeutralRow = true
      continue
    }
    out.set(code, impact)
  }
  return { byCode: out, hasMalformedNonNeutralRow }
}

/**
 * @param {{
 *   theses?: any[],
 *   event: any,
 *   snapshot?: { wasCorrect?: boolean | null, reviewedStockOutcomes?: any[], savedNote?: string },
 *   reviewDate?: string,
 * }} input
 * @returns {{
 *   nextTheses: any[],
 *   changes: { thesesUpdated: number, pillarsUpdated: number, logsAppended: number }
 * }}
 */
export function computeThesisEventReviewPatch({ theses = [], event, snapshot = {}, reviewDate }) {
  const safeTheses = Array.isArray(theses) ? theses : []
  if (!event || safeTheses.length === 0) {
    return { nextTheses: safeTheses, changes: emptyChanges() }
  }
  const eventId = String(event?.id || '').trim()
  if (!eventId) {
    return { nextTheses: safeTheses, changes: emptyChanges() }
  }

  const { byCode: impactByCode, hasMalformedNonNeutralRow } = buildImpactByCode(snapshot)
  // R2 (hostile-UX R3): malformed non-neutral outcome row → fall back
  // to neutral aggregate so the bad row cannot quietly flip pillars.
  const aggregateImpact = hasMalformedNonNeutralRow
    ? 'neutral'
    : impactFromOutcomeLabel(null, snapshot?.wasCorrect ?? null)
  const stamp = reviewDate || todayStorageDate()

  // Step 1: gather exact pillar targets from event.relatedPillars[].
  // Map<thesisId, Map<pillarId, impact>>
  const exactTargets = new Map()
  const relatedPillars = Array.isArray(event?.relatedPillars) ? event.relatedPillars : []
  for (const row of relatedPillars) {
    const stockId = normalizeCode(row?.stockId)
    const pillarId = normalizeCode(row?.pillar?.id)
    if (!stockId || !pillarId) continue
    // Find ACTIVE theses for this stock (Codex R1 #7: inactive skipped).
    const matchingThesisIds = safeTheses
      .filter(isActiveThesis)
      .filter((t) => normalizeCode(t.stockId) === stockId)
      .map((t) => t.id)
      .filter(Boolean)
    if (matchingThesisIds.length === 0) continue
    const impact = impactByCode.get(stockId) || aggregateImpact
    for (const thesisId of matchingThesisIds) {
      let pillarMap = exactTargets.get(thesisId)
      if (!pillarMap) {
        pillarMap = new Map()
        exactTargets.set(thesisId, pillarMap)
      }
      // R1 #6: dedupe — last-write-wins on impact (positive can override
      // a prior neutral if both rows reference the same pillar).
      pillarMap.set(pillarId, impact)
    }
  }

  // Step 2: stock-only fallback for codes with no exact pillar match.
  // Find target theses to log, plus narrow pillar mutation when
  // exactly one active thesis × one pillar exists for the code.
  const stockOnlyImpactsByThesis = new Map()
  const stockOnlyPillarTargets = new Map() // thesisId -> pillarId (single)
  const codesAlreadyExactlyTargeted = new Set()
  for (const [thesisId] of exactTargets) {
    const t = safeTheses.find((row) => row.id === thesisId)
    if (t?.stockId) codesAlreadyExactlyTargeted.add(normalizeCode(t.stockId))
  }
  const eventCodes = getEventStockCodes(event)
  for (const rawCode of eventCodes) {
    const code = normalizeCode(rawCode)
    if (!code || codesAlreadyExactlyTargeted.has(code)) continue
    const matches = safeTheses
      .filter(isActiveThesis)
      .filter((t) => normalizeCode(t.stockId) === code)
    if (matches.length === 0) continue
    const impact = impactByCode.get(code) || aggregateImpact
    for (const t of matches) {
      stockOnlyImpactsByThesis.set(t.id, impact)
    }
    // Narrow pillar mutation: 1 thesis × 1 pillar only.
    if (matches.length === 1) {
      const t = matches[0]
      const pillars = Array.isArray(t.pillars) ? t.pillars : []
      if (pillars.length === 1 && pillars[0]?.id) {
        stockOnlyPillarTargets.set(t.id, normalizeCode(pillars[0].id))
      }
    }
  }

  // R2 (hostile-UX): build reversal map by scanning all theses for
  // prior eventReview logs with this sourceEventId. Each prior
  // (thesis, pillar) gets restored to its recorded previousState
  // BEFORE new mutations apply — BUT only when the current pillar
  // state still matches the recorded mutationState (preserves manual
  // user edits between submissions).
  const reversalsByThesis = new Map()
  const thesesWithPriorLog = new Set()
  const addReversal = (thesisId, pillarId, previousState, mutationState) => {
    if (!thesisId || !pillarId || !previousState) return
    let map = reversalsByThesis.get(thesisId)
    if (!map) {
      map = new Map()
      reversalsByThesis.set(thesisId, map)
    }
    map.set(pillarId, { previousState, mutationState: mutationState || null })
  }
  for (const thesis of safeTheses) {
    if (!thesis?.id) continue
    const logs = Array.isArray(thesis.updateLog) ? thesis.updateLog : []
    for (const log of logs) {
      if (log?.sourceType !== 'eventReview') continue
      if (String(log?.sourceEventId || '') !== eventId) continue
      thesesWithPriorLog.add(thesis.id)
      // Single-pillar provenance (R2 shape).
      const singlePillarId = normalizeCode(log?.pillarId)
      if (singlePillarId && log.previousState) {
        addReversal(thesis.id, singlePillarId, log.previousState, log.mutationState)
      }
      // R3: multi-pillar provenance (thesis-level log).
      const multi = Array.isArray(log?.pillarMutations) ? log.pillarMutations : []
      for (const entry of multi) {
        const pid = normalizeCode(entry?.pillarId)
        if (!pid) continue
        addReversal(thesis.id, pid, entry?.previousState, entry?.mutationState)
      }
    }
  }

  // Step 3: produce the new theses array.
  const changes = emptyChanges()
  const exactThesisIds = new Set(exactTargets.keys())
  const stockOnlyThesisIds = new Set(stockOnlyImpactsByThesis.keys())
  const allTargetThesisIds = new Set([...exactThesisIds, ...stockOnlyThesisIds])
  const allTouchedThesisIds = new Set([...allTargetThesisIds, ...thesesWithPriorLog])
  if (allTouchedThesisIds.size === 0) {
    return { nextTheses: safeTheses, changes }
  }

  const nextTheses = safeTheses.map((thesis) => {
    if (!thesis || typeof thesis !== 'object' || !thesis.id) return thesis
    if (!allTouchedThesisIds.has(thesis.id)) return thesis

    const isCurrentTarget = allTargetThesisIds.has(thesis.id)
    const reversals = reversalsByThesis.get(thesis.id) || new Map()
    let pillarChanges = 0
    let workingPillars = Array.isArray(thesis.pillars) ? thesis.pillars : []

    // Phase 1: reverse prior mutations (only when current pillar still
    // matches the recorded mutationState — user manual edits preserved).
    if (reversals.size > 0) {
      workingPillars = workingPillars.map((pillar) => {
        if (!pillar?.id) return pillar
        const reversal = reversals.get(normalizeCode(pillar.id))
        if (!reversal) return pillar
        const muta = reversal.mutationState
        if (muta) {
          const stillMatches =
            (muta.status == null || pillar.status === muta.status) &&
            (muta.trend == null || pillar.trend === muta.trend) &&
            (muta.lastChecked == null || pillar.lastChecked === muta.lastChecked)
          if (!stillMatches) return pillar
        }
        const prev = reversal.previousState
        pillarChanges += 1
        return {
          ...pillar,
          status: prev.status ?? pillar.status,
          trend: prev.trend ?? pillar.trend,
          lastChecked: prev.lastChecked ?? pillar.lastChecked,
        }
      })
    }

    // Phase 2: apply current targets. Capture pre-mutation state for
    // provenance so the next re-submit can reverse cleanly.
    const pillarTargets = exactTargets.get(thesis.id)
    const stockOnlyPillarId = stockOnlyPillarTargets.get(thesis.id)
    const exactMutationByPillarId = new Map()
    const exactPreviousByPillarId = new Map()
    let stockOnlyProvenance = null

    if (pillarTargets && pillarTargets.size > 0) {
      workingPillars = workingPillars.map((pillar) => {
        if (!pillar?.id || !pillarTargets.has(pillar.id)) return pillar
        const impact = pillarTargets.get(pillar.id)
        const newStatus = nextPillarStatus(pillar.status, impact)
        const newTrend = nextPillarTrend(pillar.trend, impact)
        const prevSnap = {
          status: pillar.status,
          trend: pillar.trend,
          lastChecked: pillar.lastChecked,
        }
        const noop =
          newStatus === pillar.status && newTrend === pillar.trend && pillar.lastChecked === stamp
        if (noop) {
          exactPreviousByPillarId.set(pillar.id, prevSnap)
          exactMutationByPillarId.set(pillar.id, prevSnap)
          return pillar
        }
        pillarChanges += 1
        exactPreviousByPillarId.set(pillar.id, prevSnap)
        exactMutationByPillarId.set(pillar.id, {
          status: newStatus,
          trend: newTrend,
          lastChecked: stamp,
        })
        return { ...pillar, status: newStatus, trend: newTrend, lastChecked: stamp }
      })
    } else if (stockOnlyPillarId) {
      workingPillars = workingPillars.map((pillar) => {
        if (normalizeCode(pillar?.id) !== stockOnlyPillarId) return pillar
        const impact = stockOnlyImpactsByThesis.get(thesis.id) || 'neutral'
        const newStatus = nextPillarStatus(pillar.status, impact)
        const newTrend = nextPillarTrend(pillar.trend, impact)
        const prevSnap = {
          status: pillar.status,
          trend: pillar.trend,
          lastChecked: pillar.lastChecked,
        }
        const noop =
          newStatus === pillar.status && newTrend === pillar.trend && pillar.lastChecked === stamp
        if (noop) {
          stockOnlyProvenance = { previousState: prevSnap, mutationState: prevSnap }
          return pillar
        }
        pillarChanges += 1
        stockOnlyProvenance = {
          previousState: prevSnap,
          mutationState: { status: newStatus, trend: newTrend, lastChecked: stamp },
        }
        return { ...pillar, status: newStatus, trend: newTrend, lastChecked: stamp }
      })
    }

    // Phase 3: rebuild updateLog. Remove ALL prior eventReview entries
    // with this sourceEventId; then append a new log iff this thesis
    // is a current target.
    const originalLog = Array.isArray(thesis.updateLog) ? thesis.updateLog : []
    const filteredLog = originalLog.filter(
      (entry) =>
        !(entry?.sourceType === 'eventReview' && String(entry?.sourceEventId || '') === eventId)
    )
    let nextUpdateLog = filteredLog
    if (isCurrentTarget) {
      let logPillarId = null
      let previousState = null
      let mutationState = null
      let pillarMutationsForLog = null
      let impactForLog = aggregateImpact
      if (pillarTargets && pillarTargets.size === 1) {
        const onlyPillarId = firstMapKey(pillarTargets)
        // Codex P2: only log pillarId when that pillar actually exists
        // on the thesis (deleted/renamed pillar → thesis-level log).
        const pillarExists = workingPillars.some((p) => p?.id === onlyPillarId)
        if (pillarExists) {
          logPillarId = onlyPillarId
          previousState = exactPreviousByPillarId.get(onlyPillarId) || null
          mutationState = exactMutationByPillarId.get(onlyPillarId) || null
        }
        impactForLog = pillarTargets.get(onlyPillarId) || aggregateImpact
      } else if (pillarTargets && pillarTargets.size > 1) {
        // Multiple exact pillars — log stays thesis-level. Impact uses
        // negative-wins-for-safety merge.
        let hasNegative = false
        let hasPositive = false
        for (const imp of pillarTargets.values()) {
          if (imp === 'negative') hasNegative = true
          if (imp === 'positive') hasPositive = true
        }
        impactForLog = hasNegative ? 'negative' : hasPositive ? 'positive' : 'neutral'
        // R3 (Codex R2 sweep P1): carry per-pillar provenance so the
        // next re-submit can reverse each mutated pillar individually
        // (single `pillarId` field cannot hold an array).
        const collected = []
        for (const pid of pillarTargets.keys()) {
          const exists = workingPillars.some((p) => p?.id === pid)
          if (!exists) continue
          const prev = exactPreviousByPillarId.get(pid)
          const muta = exactMutationByPillarId.get(pid)
          if (!prev || !muta) continue
          collected.push({ pillarId: pid, previousState: prev, mutationState: muta })
        }
        if (collected.length > 0) pillarMutationsForLog = collected
      } else if (stockOnlyPillarId) {
        const pillarExists = workingPillars.some((p) => normalizeCode(p?.id) === stockOnlyPillarId)
        if (pillarExists) {
          logPillarId = stockOnlyPillarId
          previousState = stockOnlyProvenance?.previousState || null
          mutationState = stockOnlyProvenance?.mutationState || null
        }
        impactForLog = stockOnlyImpactsByThesis.get(thesis.id) || aggregateImpact
      } else {
        impactForLog = stockOnlyImpactsByThesis.get(thesis.id) || aggregateImpact
      }
      const newLog = buildLogEntry({
        event,
        snapshot,
        reviewDate: stamp,
        pillarId: logPillarId,
        impact: impactForLog,
        previousState,
        mutationState,
        pillarMutations: pillarMutationsForLog,
      })
      nextUpdateLog = [...filteredLog, newLog]
      changes.logsAppended += 1
    }

    const pillarsChanged = workingPillars !== thesis.pillars
    const logChanged = nextUpdateLog.length !== originalLog.length || nextUpdateLog !== originalLog
    if (!pillarsChanged && !logChanged) return thesis

    changes.thesesUpdated += 1
    changes.pillarsUpdated += pillarChanges
    return {
      ...thesis,
      pillars: workingPillars,
      updateLog: nextUpdateLog,
      updatedAt: nextStamp(Date.now(), thesis?.updatedAt),
    }
  })

  return { nextTheses, changes }
}

function emptyChanges() {
  return { thesesUpdated: 0, pillarsUpdated: 0, logsAppended: 0 }
}

function firstMapValue(map) {
  for (const value of map.values()) return value
  return null
}

function firstMapKey(map) {
  for (const key of map.keys()) return key
  return null
}
