import { z } from 'zod'

const TrimmedString = z.string().trim()
const NonEmptyString = z.string().trim().min(1)
const NullableString = z.union([z.string().trim(), z.null()]).optional()
const NumericLike = z.union([z.number(), z.string()]).pipe(z.coerce.number())
const FORMATTED_NUMERIC_RE = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/
function parseFormattedContractNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = value
    .trim()
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0C/g, ',')
    .replace(/\uFF0E/g, '.')
    .replace(/\uFF0B/g, '+')
    .replace(/\uFF0D/g, '-')
  if (!normalized || !FORMATTED_NUMERIC_RE.test(normalized)) return null
  const parsed = Number.parseFloat(normalized.replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : null
}
const NullableNumericLike = z.unknown().transform(parseFormattedContractNumber)
const PreserveInvalidNumericLike = z.unknown().transform((value) => {
  if (value === undefined) return undefined
  if (value === null) return null
  const parsed = parseFormattedContractNumber(value)
  if (parsed != null) return parsed
  return typeof value === 'string' ? value : null
})
const KnownEventTypeSchema = z.enum([
  'earnings',
  'ex-dividend',
  'shareholding-meeting',
  'strategic',
  'informational',
  'macro',
  'market',
  'technical',
  'other',
])
const ArrayOf = (schema) =>
  z
    .union([z.array(schema), z.null(), z.undefined()])
    .transform((value) => (Array.isArray(value) ? value : []))

export function projectHoldingPositionForModel(position) {
  if (!position || typeof position !== 'object' || Array.isArray(position)) return position
  // Recovery candidates are persistence evidence: the full holdings row may replicate to the
  // app-managed cloud holdings store/backups. They are not verified cost basis and must never
  // enter a model-bound dossier where the number could anchor an AI conclusion.
  const modelPosition = { ...position }
  delete modelPosition.replayedCostCandidate
  delete modelPosition.costRecoveryEvidence
  return modelPosition
}

export function projectHoldingDossierForModel(dossier) {
  if (!dossier || typeof dossier !== 'object' || Array.isArray(dossier)) return {}
  return {
    ...dossier,
    ...(Object.hasOwn(dossier, 'position')
      ? { position: projectHoldingPositionForModel(dossier.position) }
      : {}),
  }
}

export const ThesisPillarSchema = z
  .object({
    id: NullableString,
    name: NullableString,
    text: NullableString,
    evidence: ArrayOf(z.unknown()).optional(),
    status: NullableString,
    trend: NullableString,
    lastChecked: NullableString,
  })
  .passthrough()

export const ThesisRiskSchema = z
  .object({
    id: NullableString,
    trigger: NullableString,
    mitigation: NullableString,
    watchedAt: NullableString,
    text: NullableString,
    triggered: z.boolean().optional(),
  })
  .passthrough()

const ThesisUpdateLogSchema = z
  .object({
    date: NullableString,
    event: NullableString,
    pillarImpact: z.unknown().optional(),
    action: NullableString,
  })
  .passthrough()

export const ThesisScorecardSchema = z
  .object({
    statement: NullableString,
    reason: NullableString,
    direction: NullableString,
    conviction: z.union([z.number(), z.string()]).optional(),
    pillars: ArrayOf(ThesisPillarSchema),
    risks: ArrayOf(ThesisRiskSchema),
    updateLog: ArrayOf(ThesisUpdateLogSchema),
    targetPrice: NullableNumericLike.optional(),
    stopLoss: NullableNumericLike.optional(),
    stopLossPercent: NullableNumericLike.optional(),
    invalidation: NullableString,
    expectation: NullableString,
    status: NullableString,
  })
  .passthrough()

const CatalystPillarImpactSchema = z
  .object({
    pillar: NullableString,
    direction: NullableString,
  })
  .passthrough()

export const CatalystEventSchema = z
  .object({
    id: z.union([NonEmptyString, NumericLike]).transform((value) => String(value).trim()),
    ticker: NullableString,
    code: NullableString,
    date: NullableString,
    title: NonEmptyString,
    recordType: z.union([z.enum(['event', 'news']), z.null()]).optional(),
    eventType: z.union([KnownEventTypeSchema, z.string().trim(), z.null()]).optional(),
    eventSubType: NullableString,
    eventTypeLabel: NullableString,
    needsThesisReview: z.boolean().optional(),
    catalystType: NullableString,
    impact: NullableString,
    relatedThesisIds: ArrayOf(TrimmedString),
    pillarImpact: ArrayOf(CatalystPillarImpactSchema),
    source: NullableString,
    confidence: z.union([NumericLike, z.string(), z.null()]).optional(),
    reviewWindow: z.unknown().optional(),
    reviewResult: z.unknown().optional(),
  })
  .passthrough()

const HoldingPositionSchema = z
  .object({
    code: NullableString,
    name: NullableString,
    qty: PreserveInvalidNumericLike.optional(),
    cost: PreserveInvalidNumericLike.optional(),
    price: NullableNumericLike.optional(),
    pnl: NullableNumericLike.optional(),
    pct: NullableNumericLike.optional(),
    value: NullableNumericLike.optional(),
    type: NullableString,
    note: NullableString,
  })
  .passthrough()
  .transform(projectHoldingPositionForModel)

export const TargetReportSchema = z
  .object({
    firm: NullableString,
    target: NullableNumericLike.optional(),
    date: NullableString,
    stance: NullableString,
    source_url: NullableString,
    sourceUrl: NullableString,
    sourceDocumentId: NullableString,
    documentHash: NullableString,
    observationId: NullableString,
    evidence: NullableString,
  })
  .passthrough()

export const FundamentalsEntrySchema = z
  .object({
    code: NullableString,
    revenueMonth: NullableString,
    revenueYoY: NullableNumericLike.optional(),
    revenueMoM: NullableNumericLike.optional(),
    quarter: NullableString,
    eps: NullableNumericLike.optional(),
    grossMargin: NullableNumericLike.optional(),
    roe: NullableNumericLike.optional(),
    source: NullableString,
    updatedAt: NullableString,
    note: NullableString,
  })
  .passthrough()

const FreshnessSchema = z
  .object({
    targets: NullableString,
    fundamentals: NullableString,
    events: NullableString,
    research: NullableString,
    fetchedAt: z.record(z.string(), z.unknown()).optional(),
    staleness: NullableString,
    fallback: NullableString,
  })
  .passthrough()

export const HoldingDossierSchema = z
  .object({
    code: NonEmptyString,
    name: NonEmptyString,
    position: z.union([HoldingPositionSchema, z.null()]).default(null),
    thesis: z.union([ThesisScorecardSchema, z.null()]).default(null),
    targets: ArrayOf(TargetReportSchema),
    targetConflicts: z
      .array(
        z
          .object({
            key: NonEmptyString,
            code: NonEmptyString,
            firm: NonEmptyString,
            date: NullableString,
            resolved: z.boolean(),
            observations: ArrayOf(TargetReportSchema),
          })
          .passthrough()
      )
      .optional(),
    fundamentals: z.union([FundamentalsEntrySchema, z.null()]).default(null),
    analystReports: ArrayOf(z.unknown()),
    events: ArrayOf(CatalystEventSchema),
    research: ArrayOf(z.unknown()),
    brainContext: z.union([z.string(), z.null()]).default(null),
    freshness: z.union([FreshnessSchema, z.null()]).default(null),
    validationSignals: z.unknown().optional(),
    stockMeta: z.unknown().optional(),
    finmind: z.unknown().optional(),
  })
  .passthrough()

export const OperatingContextSchema = z
  .object({
    currentSessionMode: NullableString,
    refreshBacklog: z
      .union([
        z
          .object({
            tickers: z.array(TrimmedString).default([]),
            reason: NullableString,
            staleMin: z.union([NumericLike, z.null()]).optional(),
          })
          .passthrough(),
        z.null(),
        z.undefined(),
      ])
      .transform((value) => (Array.isArray(value) ? value : [])),
    activeEvents: z
      .object({
        count: z.union([NumericLike, z.null()]).optional(),
        needsReview: z.union([NumericLike, z.null()]).optional(),
        upcoming3Days: z.union([NumericLike, z.null()]).optional(),
      })
      .passthrough()
      .default({}),
    latestInsight: z
      .object({
        source: NullableString,
        title: NullableString,
        linkToTab: NullableString,
        at: NullableString,
      })
      .passthrough()
      .default({}),
    nextActionLabel: NullableString,
    nextActionReason: NullableString,
    portfolioContext: z.unknown().optional(),
    ritualTiming: z.unknown().optional(),
    topWarnings: ArrayOf(z.unknown()),
    evaluatedAt: NullableString,
  })
  .passthrough()

export const TradeParseRequestSchema = z.object({
  systemPrompt: z.string().optional(),
  base64: NonEmptyString,
  mediaType: z.string().optional(),
})

export default {
  CatalystEventSchema,
  FundamentalsEntrySchema,
  HoldingDossierSchema,
  OperatingContextSchema,
  projectHoldingDossierForModel,
  projectHoldingPositionForModel,
  TargetReportSchema,
  ThesisPillarSchema,
  ThesisRiskSchema,
  ThesisScorecardSchema,
  TradeParseRequestSchema,
}
