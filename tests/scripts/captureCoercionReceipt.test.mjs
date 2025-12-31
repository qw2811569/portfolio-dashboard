// @ts-check

import { describe, expect, it } from 'vitest'
import {
  assessSurfaceDerivation,
  classifyHttpError,
  COERCION_RECEIPT_ARTIFACT_SURFACES,
  COERCION_RECEIPT_BROWSER_SURFACES,
  isSemanticallyIdempotentReceiptRead,
  SURFACE_DERIVATION,
} from '../../scripts/capture-coercion-receipt.mjs'

const CHANGED_PRODUCTION_COMPONENTS = [
  'src/components/Header.jsx',
  'src/components/holdings/HoldingDetailPane.jsx',
  'src/components/holdings/HoldingDrillPane.jsx',
  'src/components/holdings/HoldingsAggregateOnlyPanel.jsx',
  'src/components/holdings/HoldingsGlanceViews.jsx',
  'src/components/holdings/HoldingsTable.jsx',
  'src/components/log/LogPanel.jsx',
  'src/components/news/CanonicalNewsSurface.jsx',
  'src/components/news/NewsTimelineViews.jsx',
  'src/components/ops/SilentDropLogBadge.jsx',
  'src/components/overview/DashboardPanel.jsx',
  'src/components/overview/OverviewPanel.jsx',
  'src/components/reports/DailyPartialState.jsx',
  'src/components/reports/DailyReadyState.jsx',
  'src/components/reports/DailyReportPanel.jsx',
  'src/components/reports/DailyWaitingState.jsx',
  'src/components/reports/StockBreakdownSection.jsx',
]

const CHANGED_NON_COMPONENT_PRODUCTION_FILES = [
  'api/_lib/target-price-snapshot.js',
  'api/cron/generate-daily-analysis.js',
  'api/report.js',
  'api/research-extract.js',
  'api/research.js',
  'src/hooks/useDailyAnalysisWorkflow.js',
  'src/hooks/usePortfolioDerivedData.js',
  'src/hooks/usePortfolioManagement.js',
  'src/hooks/usePortfolioPanelsContextComposer.js',
  'src/hooks/useResearchWorkflow.js',
  'src/lib/analysisRetry.js',
  'src/lib/analysisStatus.js',
  'src/lib/authSession.js',
  'src/lib/brain.js',
  'src/lib/brainRuntime.js',
  'src/lib/concentrationMetrics.js',
  'src/lib/contracts/index.js',
  'src/lib/contracts/index.mjs',
  'src/lib/dailyAnalysisRuntime.js',
  'src/lib/dailyPrintPayload.js',
  'src/lib/dailyReportContract.js',
  'src/lib/dailyRitualHelpers.js',
  'src/lib/dashboardHeadline.js',
  'src/lib/dashboardHeadlineEngine.js',
  'src/lib/dashboardWeeklyHitRate.js',
  'src/lib/dataAdapters/tdccLargeHolderAdapter.js',
  'src/lib/dataAdapters/twseOfficialUtils.js',
  'src/lib/dataAdapters/twseShareholdingAdapter.js',
  'src/lib/datetime.js',
  'src/lib/dossierUtils.js',
  'src/lib/holdingDetailDossier.js',
  'src/lib/holdingDisplayMetrics.js',
  'src/lib/holdingMath.js',
  'src/lib/holdings.js',
  'src/lib/holdingsFilters.js',
  'src/lib/institutionalStreak.js',
  'src/lib/knowledgeAvailability.js',
  'src/lib/newsTimelineHelpers.js',
  'src/lib/numberSelection.js',
  'src/lib/numericUtils.js',
  'src/lib/overviewCompare.js',
  'src/lib/pdfNarrativeTemplate.js',
  'src/lib/peerRanking.js',
  'src/lib/portfolioMetrics.js',
  'src/lib/portfolioUtils.js',
  'src/lib/priceDeviation.js',
  'src/lib/promptTemplateCatalog.js',
  'src/lib/reportUtils.js',
  'src/lib/researchRequestRuntime.js',
  'src/lib/runtimeLogger.js',
  'src/lib/stockClassifier.js',
  'src/lib/stockSignalBatchRunner.js',
  'src/lib/targetConsensus.js',
  'src/lib/todayPriorityRanking.js',
  'src/lib/tradeParseUtils.js',
  'src/lib/valuationEngine.js',
  'src/lib/weeklyPdfBuilder.js',
  'src/lib/x1ZScore.js',
]

const CHANGED_PRODUCTION_FILES = [
  ...CHANGED_PRODUCTION_COMPONENTS,
  ...CHANGED_NON_COMPONENT_PRODUCTION_FILES,
]

describe('candidate 6 Part 1b bounded receipt inventory', () => {
  it('classifies every component in the supplied inventory and separates unreachable files', () => {
    const audit = assessSurfaceDerivation(CHANGED_PRODUCTION_COMPONENTS)

    expect(audit.unclassified_components).toEqual([])
    expect(audit.unreachable_components).toEqual([
      'src/components/holdings/HoldingDrillPane.jsx',
      'src/components/ops/SilentDropLogBadge.jsx',
    ])
    expect(audit.mapped_components).toHaveLength(CHANGED_PRODUCTION_COMPONENTS.length - 2)
    expect(audit.undeclared_derived_surfaces).toEqual([])
    expect(audit.declared_but_unmapped_surfaces).toEqual([])
    expect(COERCION_RECEIPT_BROWSER_SURFACES).toContain('holdings-aggregate-only')
    expect(COERCION_RECEIPT_BROWSER_SURFACES).toContain('auth-required')
    expect(COERCION_RECEIPT_ARTIFACT_SURFACES).toEqual(['weekly-pdf'])
    expect(SURFACE_DERIVATION.non_browser_terminal_sinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sink: 'persisted holdings migration' }),
        expect.objectContaining({
          sink: 'daily, stress-test, event-review, research and weekly model prompts',
        }),
        expect.objectContaining({ sink: 'server-rendered report HTML' }),
      ])
    )
  })

  it('labels the manual inventory limitation instead of claiming surface closure', () => {
    expect(COERCION_RECEIPT_BROWSER_SURFACES).toHaveLength(23)
    expect(SURFACE_DERIVATION.inventory_scope).toBe('manually-maintained-bounded-inventory')
    expect(SURFACE_DERIVATION.limitations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('does not discover routes or mounted states'),
        expect.stringContaining('omitted from both the mapping and declared surface list'),
      ])
    )
  })

  it('fails closed when a newly changed production component has no dataflow mapping', () => {
    const audit = assessSurfaceDerivation([
      ...CHANGED_PRODUCTION_COMPONENTS,
      'src/components/UnexpectedCoercionSurface.jsx',
    ])

    expect(audit.unclassified_components).toEqual(['src/components/UnexpectedCoercionSurface.jsx'])
  })

  it('maps supplied API, hook, and lib files to explicit transitive sinks', () => {
    const changedFiles = [
      'api/research-extract.js',
      'src/hooks/usePortfolioManagement.js',
      'src/lib/holdings.js',
    ]
    const audit = assessSurfaceDerivation(changedFiles)

    expect(audit.changed_production_files).toEqual(changedFiles)
    expect(audit.mapped_production_files).toEqual(changedFiles)
    expect(audit.unclassified_production_files).toEqual([])
    expect(audit.file_derivations).toHaveLength(changedFiles.length)
    expect(
      audit.file_derivations.every(
        (derivation) => derivation.surfaces.length + derivation.terminal_sinks.length > 0
      )
    ).toBe(true)
  })

  it('fails closed for unclassified changed API, hook, and lib files', () => {
    const unknownFiles = [
      'api/unexpected-coercion-route.js',
      'src/hooks/useUnexpectedCoercion.js',
      'src/lib/unexpectedCoercion.js',
    ]
    const audit = assessSurfaceDerivation(unknownFiles)

    expect(audit.unclassified_production_files).toEqual(unknownFiles)
  })

  it('classifies the full changed production inventory instead of component-only sampling', () => {
    const audit = assessSurfaceDerivation(CHANGED_PRODUCTION_FILES)

    expect(audit.changed_production_files).toHaveLength(75)
    expect(audit.unclassified_production_files).toEqual([])
    expect(audit.unreachable_production_files).toEqual([
      'src/components/holdings/HoldingDrillPane.jsx',
      'src/components/ops/SilentDropLogBadge.jsx',
      'src/lib/pdfNarrativeTemplate.js',
    ])
    expect(audit.mapped_production_files).toHaveLength(72)
  })

  it('keeps the deliberate auth gate separate from unexpected HTTP failures', () => {
    expect(
      classifyHttpError({
        page_group: 'auth',
        status: 401,
        url: 'http://127.0.0.1:3002/api/session/bootstrap',
      })
    ).toMatchObject({ expected: true, classification: 'expected-auth-gate' })
    expect(
      classifyHttpError({
        page_group: 'route-matrix',
        status: 401,
        url: 'http://127.0.0.1:3002/api/session/bootstrap',
      })
    ).toMatchObject({ expected: false, classification: 'unexpected-http-error' })
    expect(
      classifyHttpError({
        page_group: 'auth',
        status: 500,
        url: 'http://127.0.0.1:3002/api/session/bootstrap',
      })
    ).toMatchObject({ expected: false, classification: 'unexpected-http-error' })
  })

  it('allowlists only the exact read-like POST used by the chips overview query', () => {
    expect(
      isSemanticallyIdempotentReceiptRead({
        method: 'POST',
        url: 'http://127.0.0.1:3002/api/chips-overview',
      })
    ).toBe(true)
    expect(
      isSemanticallyIdempotentReceiptRead({
        method: 'POST',
        url: 'http://127.0.0.1:3002/api/chips-overview-write',
      })
    ).toBe(false)
    expect(
      isSemanticallyIdempotentReceiptRead({
        method: 'POST',
        url: 'http://127.0.0.1:3002/api/research',
      })
    ).toBe(false)
  })
})
