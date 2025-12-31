import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { useCallback } from 'react'
import {
  OWNER_PORTFOLIO_ID,
  PORTFOLIO_ALIAS_TO_SUFFIX,
  STATUS_MESSAGE_TIMEOUT_MS,
} from '../constants.js'
import { APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import {
  attachEvidenceRefsToBrainAudit,
  ensureBrainAuditCoverage,
  enforceTaiwanHardGatesOnBrainAudit,
  mergeBrainWithAuditLifecycle,
  normalizeStrategyBrain,
  appendBrainValidationCases,
} from '../lib/brainRuntime.js'
import {
  buildEventReviewDossiers,
  buildResearchHoldingDossierContext,
} from '../lib/dossierUtils.js'
import {
  applyReviewedEventToCollection,
  buildEventReviewBrainRequestBody,
  buildReviewedEventSnapshot,
  createReviewRecordedAt,
  parseEventReviewBrainResponse,
  shouldIntegrateEventReview,
} from '../lib/eventReviewRuntime.js'
import {
  buildEventReviewEvidenceRefs,
  buildEventStockOutcomes,
  createDefaultReviewForm,
  normalizeEventRecord,
  normalizeNewsEvents,
} from '../lib/eventUtils.js'
import {
  formatPortfolioNotesContext,
  loadPortfolioData,
  savePortfolioData,
} from '../lib/portfolioUtils.js'

async function defaultRunReviewBrainRequest(body) {
  const response = await fetch(API_ENDPOINTS.ANALYZE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(data?.detail || data?.error || `事件驗證整合失敗 (${response.status})`)
  }
  return data
}

/**
 * @typedef {{
 *   newsEvents?: any[],
 *   defaultNewsEvents?: any[],
 *   reviewForm?: Record<string, any>,
 *   setNewsEvents?: (eventsOrUpdater: any[] | ((prev: any[]) => any[])) => void,
 *   setReviewingEvent?: (event: any) => void,
 *   setReviewForm?: (form: any) => void,
 *   flashSaved?: (message: string, timeout?: number) => void,
 *   activePortfolioId?: string,
 *   portfolios?: any[],
 *   strategyBrain?: any,
 *   portfolioNotes?: Record<string, any>,
 *   dossierByCode?: Map<string, any>,
 *   setStrategyBrain?: (brain: any) => void,
 *   setBrainValidation?: (validation: any) => void,
 *   toSlashDate?: (date?: Date) => string,
 *   runReviewBrainRequest?: (body: any) => Promise<any>,
 * }} UseEventReviewWorkflowOptions
 *
 * @param {UseEventReviewWorkflowOptions} options
 */
export function useEventReviewWorkflow({
  newsEvents = [],
  defaultNewsEvents = [],
  reviewForm = {},
  setNewsEvents = () => {},
  setReviewingEvent = () => {},
  setReviewForm = () => {},
  flashSaved = () => {},
  activePortfolioId = OWNER_PORTFOLIO_ID,
  portfolios = [],
  strategyBrain = null,
  portfolioNotes = {},
  dossierByCode = new Map(),
  setStrategyBrain = () => {},
  setBrainValidation = () => {},
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
  runReviewBrainRequest = defaultRunReviewBrainRequest,
  // Charter P5 #2 / SA §6.12: atomic event-review thesis writer.
  // Optional so existing tests / consumers without thesis store still work.
  applyEventReviewToTheses = null,
  importPause = null,
}) {
  const appendCoachLessonToOwnerBrain = useCallback(
    async ({ event, note, lesson, canLand = () => true }) => {
      if (!event || activePortfolioId === OWNER_PORTFOLIO_ID) return

      const sourcePortfolio = portfolios.find((item) => item.id === activePortfolioId)
      const text = String(lesson || note || '').trim()
      if (!text) return

      const ownerBrain = normalizeStrategyBrain(
        await loadPortfolioData(OWNER_PORTFOLIO_ID, PORTFOLIO_ALIAS_TO_SUFFIX.strategyBrain, null),
        { allowEmpty: true }
      )
      const sourceLabel = sourcePortfolio?.name || activePortfolioId
      const coachLesson = {
        date: toSlashDate(),
        text,
        source: `${sourceLabel}-${event.title}`,
        sourcePortfolioId: activePortfolioId,
        sourceEventId: event.id,
      }
      const existing = (ownerBrain.coachLessons || []).filter(
        (item) =>
          !(
            item.sourcePortfolioId === coachLesson.sourcePortfolioId &&
            item.sourceEventId === coachLesson.sourceEventId
          )
      )
      const nextOwnerBrain = {
        ...ownerBrain,
        coachLessons: [...existing, coachLesson].slice(-100),
      }
      // The owner brain was read after an await; the submit's import epoch still decides.
      if (!canLand()) return

      await savePortfolioData(
        OWNER_PORTFOLIO_ID,
        PORTFOLIO_ALIAS_TO_SUFFIX.strategyBrain,
        nextOwnerBrain
      )
    },
    [activePortfolioId, portfolios, toSlashDate]
  )

  const submitReview = useCallback(
    async (eventId) => {
      const sourceEvents = newsEvents || defaultNewsEvents
      const event = sourceEvents.find((item) => item.id === eventId)
      if (!event) return false
      // #1387: the brain update merges into the brain captured now; a backup import that
      // pauses after this click voids it (the event edit below is the user's own sync edit).
      const importEpoch = importPause ? importPause.captureEpoch() : null
      const canLand = () => !importPause || importPause.isEpochCurrent(importEpoch)

      const submittedForm = { ...reviewForm }
      const reviewDate = toSlashDate()
      const reviewRecordedAt = createReviewRecordedAt(reviewDate)
      const snapshot = buildReviewedEventSnapshot({
        event,
        reviewForm: submittedForm,
        reviewDate,
        dossierByCode,
        normalizeEventRecord,
        buildEventStockOutcomes,
        buildEventReviewDossiers,
        buildResearchHoldingDossierContext,
        buildEventReviewEvidenceRefs,
      })

      setNewsEvents((prev) =>
        applyReviewedEventToCollection({
          events: prev || defaultNewsEvents,
          eventId,
          reviewForm: submittedForm,
          reviewDate,
          reviewedStockOutcomes: snapshot.reviewedStockOutcomes,
          normalizeNewsEvents,
        })
      )
      setReviewingEvent(null)
      setReviewForm(createDefaultReviewForm())

      // P5 #2 (SA §6.12 line 303 · Codex P5 #2 design D3): record event
      // review evidence on matching theses BEFORE the shouldIntegrate
      // gate. Thesis evidence must persist even when there is no lesson
      // text and even if the AI brain validation later fails. Isolated
      // try/catch — thesis write failure is logged and does not block
      // the existing review completion path.
      if (typeof applyEventReviewToTheses === 'function') {
        // R2 (Codex P2 empty-actual): if `actual` is empty/missing, do not
        // degrade pillars without real evidence. Sanitize to null so thesis
        // review treats the outcome as neutral.
        const actualText = String(submittedForm?.actual || '').trim()
        const sanitizedWasCorrect = actualText ? snapshot.wasCorrect : null
        // eslint-disable-next-line codebase-rules/no-component-trycatch -- ticket=p5-event-thesis reason=isolated-thesis-write-failure
        try {
          await applyEventReviewToTheses({
            event,
            snapshot: {
              wasCorrect: sanitizedWasCorrect,
              reviewedStockOutcomes: snapshot.reviewedStockOutcomes,
              savedNote: snapshot.savedNote,
            },
            reviewDate,
          })
        } catch (error) {
          captureClientDiagnostic(
            'event-review-thesis-failed',
            new Error('event-review-thesis-failed'),
            { errorName: error?.name ?? 'unknown' }
          )
        }
      }

      const shouldIntegrate = shouldIntegrateEventReview(
        snapshot.savedLessons,
        snapshot.savedNote,
        event
      )
      if (!shouldIntegrate) {
        flashSaved(APP_TOAST_MESSAGES.reviewSaved, STATUS_MESSAGE_TIMEOUT_MS.SHORT)
        return true
      }

      flashSaved(APP_TOAST_MESSAGES.reviewSavedIntegrating, STATUS_MESSAGE_TIMEOUT_MS.NOTICE)

      appendCoachLessonToOwnerBrain({
        event,
        note: snapshot.savedNote,
        lesson: snapshot.savedLessons,
        canLand,
      }).catch((error) => {
        captureClientDiagnostic(
          'event-review-lessons-failed',
          new Error('event-review-lessons-failed'),
          { errorName: error?.name ?? 'unknown' }
        )
      })

      // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
      try {
        const currentBrain = normalizeStrategyBrain(strategyBrain, { allowEmpty: true })
        const notesContext = formatPortfolioNotesContext(portfolioNotes)
        const brainData = await runReviewBrainRequest(
          buildEventReviewBrainRequestBody({
            event,
            notesContext,
            reviewDossierContext: snapshot.reviewDossierContext,
            actual: submittedForm.actual,
            savedNote: snapshot.savedNote,
            wasCorrect: snapshot.wasCorrect,
            reviewedEvent: snapshot.reviewedEvent,
            reviewDate,
            savedLessons: snapshot.savedLessons,
            currentBrain,
          })
        )
        if (!canLand()) {
          flashSaved(
            APP_TOAST_MESSAGES.eventReviewImportSuperseded,
            STATUS_MESSAGE_TIMEOUT_MS.EXTENDED
          )
          return true
        }
        const { rawBrain, feedback } = parseEventReviewBrainResponse(brainData)
        let reviewBrainAudit = ensureBrainAuditCoverage(rawBrain, currentBrain, {
          dossiers: snapshot.reviewDossiers,
        })
        reviewBrainAudit = attachEvidenceRefsToBrainAudit(
          reviewBrainAudit,
          snapshot.reviewEvidenceRefs,
          {
            defaultLastValidatedAt: snapshot.reviewedEvent?.exitDate || reviewDate,
          }
        )
        reviewBrainAudit = enforceTaiwanHardGatesOnBrainAudit(reviewBrainAudit, currentBrain, {
          dossiers: snapshot.reviewDossiers,
          defaultLastValidatedAt: snapshot.reviewedEvent?.exitDate || reviewDate,
        })
        const newBrain = mergeBrainWithAuditLifecycle(rawBrain, currentBrain, reviewBrainAudit)
        setStrategyBrain(newBrain)
        if (snapshot.reviewDossiers.length > 0) {
          setBrainValidation((prev) =>
            appendBrainValidationCases(prev, {
              portfolioId: activePortfolioId,
              sourceType: 'eventReview',
              sourceRefId: String(eventId),
              dossiers: snapshot.reviewDossiers,
              brain: newBrain,
              brainAudit: reviewBrainAudit,
              capturedAt: reviewRecordedAt,
              reviewEvent: snapshot.reviewedEvent,
            })
          )
        }
        flashSaved(
          APP_TOAST_MESSAGES.reviewBrainUpdated(feedback),
          STATUS_MESSAGE_TIMEOUT_MS.EXTENDED
        )
      } catch (error) {
        captureClientDiagnostic(
          'event-review-brain-failed',
          new Error('event-review-brain-failed'),
          { errorName: error?.name ?? 'unknown' }
        )
        flashSaved(APP_TOAST_MESSAGES.reviewSaved, STATUS_MESSAGE_TIMEOUT_MS.SHORT)
      }

      return true
    },
    [
      activePortfolioId,
      appendCoachLessonToOwnerBrain,
      applyEventReviewToTheses,
      defaultNewsEvents,
      dossierByCode,
      flashSaved,
      importPause,
      newsEvents,
      portfolioNotes,
      reviewForm,
      runReviewBrainRequest,
      setBrainValidation,
      setNewsEvents,
      setReviewForm,
      setReviewingEvent,
      setStrategyBrain,
      strategyBrain,
      toSlashDate,
    ]
  )

  return { submitReview }
}
