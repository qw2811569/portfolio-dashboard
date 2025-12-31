// @ts-check
/**
 * Reviewable SOURCE contracts, not word matching. The catalog is intentionally
 * explicit: discovery cannot infer the semantic role of arbitrary UI fields.
 * New producers passed to these component APIs are discovered at the callsite.
 * PR-1 has not migrated any consumer and cannot claim whole-app class closure.
 */
export const COMPONENT_SINKS = Object.freeze({
  'src/components/Header.jsx#Header': ['workflowCue'],
  'src/components/common/Base.jsx#EmptyState': ['title', 'description'],
  'src/components/common/EmptyState.jsx#EmptyState': [],
  'src/components/common/SoftMessage.jsx#SoftMessage': ['children'],
  'src/components/common/AccuracyGateBlock.jsx#AccuracyGateBlock': ['context'],
})
export const PRODUCER_FIELDS = Object.freeze({
  'src/lib/accuracyGateUi.js#buildAccuracyGateBlockModel': [
    'headline',
    'body',
    'reasonLabel',
    'resourceLabel',
  ],
  'src/lib/copyTokens.js#getSoftStateMessage': ['label', 'body'],
  'src/components/reports/AutoConfirmCard.jsx#buildAutoConfirmUiState': ['body', 'headline'],
  'src/lib/dashboardHeadlineEngine.js#buildConservativeHeadline': ['headline', 'subcopy', 'reason'],
  'src/hooks/useAppRuntime.js#buildHeaderWorkflowCue': ['reason', 'label', 'actionLabel'],
  'src/hooks/useUpstreamHealth.js#AUTH_BANNER': ['headline', 'body', 'actionLabel'],
  'src/hooks/useUpstreamHealth.js#SERVICE_BANNER': ['headline', 'body', 'actionLabel'],
})
export const REGISTRY_FILES = Object.freeze([
  'src/lib/copyTokens.js',
  'src/lib/accuracyGateUi.js',
  'src/components/common/EmptyState.jsx',
])
export const LEGACY_UI_PRODUCERS = Object.freeze([
  'src/components/chips/ChipsPanel.jsx#ChipsPanel',
  'src/components/holdings/HoldingDetailPane.jsx#HoldingDetailPane',
  'src/components/holdings/HoldingDrillPane.jsx#FreshnessCard',
  'src/components/holdings/ValuationNumberLine.jsx#ValuationNumberLine',
  'src/components/overview/DashboardPanel.jsx#TodayPnlHero',
  'src/components/reports/DailyPartialState.jsx#DailyPartialState',
  'src/components/reports/DailyReadyState.jsx#DailyReadyState',
  'src/components/reports/DailyWaitingState.jsx#DailyWaitingState',
  'src/components/reports/WeeklyExportNarrativeCard.jsx#WeeklyExportNarrativeCard',
])
// These are concrete registry APIs, not a naming-pattern allowlist.
export const REGISTRY_BINDINGS = Object.freeze({
  'src/lib/accuracyGateUi.js#REASON_LABELS': 'all',
  'src/lib/accuracyGateUi.js#RESOURCE_LABELS': 'all',
  'src/lib/dailyRitualCopy.js#READY_FALLBACKS': 'all',
})
export const RETURN_TEXT_SINKS = Object.freeze(['src/lib/dashboardHeadlineEngine.js#buildSubcopy'])

export const REQUIRED_CONTRACTS = Object.freeze([
  ...new Set([
    ...Object.keys(COMPONENT_SINKS),
    ...Object.keys(PRODUCER_FIELDS),
    ...Object.keys(REGISTRY_BINDINGS),
    ...RETURN_TEXT_SINKS,
    ...LEGACY_UI_PRODUCERS,
  ]),
])
