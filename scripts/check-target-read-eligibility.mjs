// @ts-check
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { parse } = require('espree')

// Each consumer owns a distinguishing behaviour test; this ratchet forbids bypassing that reader.
export const TARGET_READ_CONSUMERS = {
  'src/lib/stockSignalsBatch.js': ['summarizeQualifiedTargetsForPrompt'],
  'src/lib/analysisFramework.js': ['summarizeQualifiedTargetsForPrompt'],
  'src/lib/targetConsensus.js': ['readTargetEligibility'],
  'src/lib/completionLegacyTargets.js': ['readTargetEligibility'],
  'src/lib/holdingCompletion.js': ['readTargetEligibility'],
  'src/lib/holdingDetailDossier.js': ['readTargetEligibility', 'resolveTargetPriceAsOf'],
  'src/hooks/usePortfolioDerivedData.js': ['readTargetEligibility'],
  'src/lib/priceDeviation.js': ['resolveOperationalTarget'],
  'src/lib/holdingsFilters.js': ['resolveOperationalTarget'],
  'src/lib/holdingsActionRail.js': ['resolveOperationalTarget'],
  'src/lib/dashboardHeadline.js': ['resolveOperationalTarget', 'readTargetEligibility'],
  'src/lib/todayPriorityRanking.js': ['resolveOperationalTarget', 'readTargetEligibility'],
  'src/lib/reportRefreshRuntime.js': ['readTargetEligibility'],
  'src/lib/brainRuntime.js': ['resolveOperationalTarget', 'readTargetEligibility'],
  'src/lib/dossierUtils.js': ['readTargetEligibility', 'summarizeQualifiedTargetsForPrompt'],
  'src/lib/reportUtils.js': ['computeTargetConsensus', 'summarizeQualifiedTargetsForPrompt'],
  'src/lib/dailyAnalysisRuntime.js': ['readTargetEligibility', 'sanitizeTargetFinancialEvidence'],
  'src/lib/dailyPrintPayload.js': ['sanitizeTargetFinancialEvidence'],
  'src/hooks/usePortfolioPanelsContextComposer.js': ['readTargetEligibility'],
  'src/components/holdings/HoldingDetailPane.jsx': ['resolveOperationalTarget'],
  'src/components/holdings/HoldingDrillPane.jsx': [
    'readTargetEligibility',
    'resolveOperationalTarget',
  ],
  'src/components/holdings/HoldingsTable.jsx': ['resolveOperationalTarget'],
  'src/components/reports/StockBreakdownSection.jsx': ['sanitizeTargetFinancialEvidence'],
  'src/components/reports/DailyReportSummary.jsx': ['sanitizeTargetFinancialEvidence'],
  'api/cron/generate-daily-analysis.js': ['readTargetEligibility'],
  'api/research.js': ['summarizeQualifiedTargetsForPrompt', 'resolveDisplayTarget'],
  'scripts/lib/podcast-context-enricher.mjs': ['computeTargetConsensus', 'readTargetEligibility'],
}

// Discovery inventory includes operational sinks, transport, reference views and writers.
// It is a path ratchet, not an assertion that every occurrence is an operational read.
export const TARGET_FIELD_INVENTORY = new Set([
  'api/_lib/cnyes-target-price.js',
  'api/_lib/finmind-snapshot-fallback.js',
  'api/_lib/target-price-snapshot.js',
  'api/_lib/target-prices-store.js',
  'api/cron/collect-target-prices.js',
  'api/cron/generate-daily-analysis.js',
  'api/research-extract.js',
  'api/research.js',
  'api/target-prices.js',
  'scripts/lib/podcast-context-enricher.mjs',
  'src/components/common/StaleBadge.jsx',
  'src/components/holdings/HoldingDetailPane.jsx',
  'src/components/holdings/HoldingDrillPane.jsx',
  'src/components/holdings/HoldingsTable.jsx',
  'src/components/reports/DailyReportSummary.jsx',
  'src/components/reports/StockBreakdownSection.jsx',
  'src/hooks/useAppRuntimeComposer.derived.js',
  'src/hooks/useHoldingCompletion.js',
  'src/hooks/usePortfolioDerivedData.js',
  'src/hooks/usePortfolioDossierActions.js',
  'src/hooks/usePortfolioPersistence.js',
  'src/hooks/usePortfolioSnapshotRuntime.js',
  'src/hooks/useThesisTracking.js',
  'src/lib/brainRuntime.js',
  'src/lib/completionLegacyTargets.js',
  'src/lib/dailyAnalysisRuntime.js',
  'src/lib/dashboardHeadline.js',
  'src/lib/dataAdapters/cronTargetsAdapter.js',
  'src/lib/dossierCompleteness.js',
  'src/lib/dossierUtils.js',
  'src/lib/holdingCompletion.js',
  'src/lib/holdingDetailDossier.js',
  'src/lib/holdings.js',
  'src/lib/holdingsFilters.js',
  'src/lib/knowledgeAvailability.js',
  'src/lib/portfolioReadings.js',
  'src/lib/reportRefreshRuntime.js',
  'src/lib/reportUtils.js',
  'src/lib/targetConsensus.js',
  'src/lib/targetEligibility.js',
  'src/lib/targetReportMerge.js',
  'src/lib/targetProvenance.js',
  'src/lib/todayPriorityRanking.js',
  'src/lib/tradeParseUtils.js',
  'src/stores/holdingsStore.js',
])
const TARGET_FIELDS = new Set([
  'targets',
  'targetAggregate',
  'targetPrice',
  'targetMeanPrice',
  'targetCoverageCount',
  'targetConsensus',
  'avgTarget',
  'meanTarget',
  'medianTarget',
  'highTarget',
])
function sourceFiles(dir) {
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .flatMap((entry) =>
          entry.isDirectory()
            ? sourceFiles(path.join(dir, entry.name))
            : /\.(js|jsx|mjs)$/.test(entry.name)
              ? [path.join(dir, entry.name)]
              : []
        )
    : []
}

function visit(node, fn) {
  if (!node || typeof node !== 'object') return
  if (typeof node.type === 'string') fn(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((item) => visit(item, fn))
    else if (value && typeof value === 'object') visit(value, fn)
  }
}

// Scope the ratchet to named sinks: an unrelated helper call cannot satisfy these reads.
const SINKS = {
  'src/lib/stockSignalsBatch.js': {
    buildBatchTargetContextLines: 'summarizeQualifiedTargetsForPrompt',
  },
  'src/lib/analysisFramework.js': { formatFrameworkSections: 'summarizeQualifiedTargetsForPrompt' },
  'src/lib/targetConsensus.js': {
    computeTargetConsensus: 'readTargetEligibility',
    resolveOperationalTarget: 'computeTargetConsensus',
    resolveDisplayTarget: 'readTargetEligibility',
  },
  'src/lib/dashboardHeadline.js': {
    resolveValuationState: 'resolveOperationalTarget',
    hasMissingData: 'readTargetEligibility',
  },
  'src/lib/todayPriorityRanking.js': { detectTargetBreach: 'resolveOperationalTarget' },
  'src/components/holdings/HoldingDetailPane.jsx': {
    resolveDrawerTargetPriceWithSource: 'resolveOperationalTarget',
  },
  'src/components/holdings/HoldingDrillPane.jsx': { TargetReferenceRows: 'readTargetEligibility' },
  'src/components/reports/StockBreakdownSection.jsx': {
    formatTargetConsensusStrip: 'sanitizeTargetFinancialEvidence',
    buildKpiCells: 'sanitizeTargetFinancialEvidence',
    resolveFinancialEvidence: 'sanitizeTargetFinancialEvidence',
  },
  'src/lib/priceDeviation.js': {
    resolveHoldingTargetPrice: 'resolveOperationalTarget',
    resolveHoldingTargetCount: 'resolveOperationalTarget',
  },
  'scripts/lib/podcast-context-enricher.mjs': { fetchTargetPriceContext: 'computeTargetConsensus' },
}
// Parameter destructuring is also a read boundary. These paths only transport
// fields or render a qualified value supplied by the inventoried producer.
for (const file of [
  'src/components/holdings/PricePositionBar.jsx',
  'src/components/holdings/ValuationNumberLine.jsx',
  'src/hooks/useAppRuntime.js',
  'src/hooks/useAppRuntimeComposer.boot.js',
  'src/hooks/useAppRuntimeCoreLifecycle.js',
  'src/lib/appShellRuntime.js',
  'src/lib/priceDeviation.js',
  'src/lib/stockSignalBatchRunner.js',
])
  TARGET_FIELD_INVENTORY.add(file)
const STALE_AUTHORITY_FILE = 'src/lib/targetStaleness.js'
const STALE_REEXPORT_FILE = 'src/lib/targetEligibility.js'
const STALE_FETCH_AGE_ALLOWLIST = new Set(['src/lib/dataAdapters/cronTargetsAdapter.js'])
const STALE_HELPER_EXPORTS = new Set([
  'TARGET_PRICE_STALE_DAYS',
  'isTargetPriceStale',
  'formatTargetPriceStaleLabel',
])
const STALE_CONSUMERS = [
  'src/lib/targetConsensus.js',
  'src/components/holdings/HoldingDrillPane.jsx',
  'src/components/holdings/HoldingsTable.jsx',
  'src/lib/holdingCompletion.js',
  'api/research.js',
  'src/components/reports/StockBreakdownSection.jsx',
  'src/lib/dailyAnalysisRuntime.js',
]
const AGE_IDENTIFIER_NAMES = new Set([
  'ageDays',
  'freshnessDays',
  'targetFreshnessDays',
  'targetAgeDays',
])
const BANNED_STALE_DAYS = new Set([30, 90])
const BANNED_STALE_COPY_PATTERN = /已過\s*(?:30|90)\s*天|過期，僅參考/u
const STALE_CONST_NAME_PATTERN = /TARGET.*(?:STALE|FRESHNESS|EXPIRE).*DAYS/iu

function referencesAgeIdentifier(node) {
  if (!node) return false
  if (node.type === 'Identifier') return AGE_IDENTIFIER_NAMES.has(node.name)
  if (node.type === 'MemberExpression') {
    const key = node.computed
      ? node.property?.type === 'Literal' && typeof node.property.value === 'string'
        ? node.property.value
        : ''
      : node.property?.type === 'Identifier'
        ? node.property.name
        : ''
    return AGE_IDENTIFIER_NAMES.has(key)
  }
  if (node.type === 'LogicalExpression') {
    return referencesAgeIdentifier(node.left) || referencesAgeIdentifier(node.right)
  }
  if (node.type === 'ConditionalExpression') {
    return referencesAgeIdentifier(node.consequent) || referencesAgeIdentifier(node.alternate)
  }
  return false
}

function isBannedDayLiteral(node) {
  return (
    node?.type === 'Literal' && typeof node.value === 'number' && BANNED_STALE_DAYS.has(node.value)
  )
}

function checkStalenessAuthority(root, errors) {
  const full = path.join(root, STALE_AUTHORITY_FILE)
  let ast
  try {
    ast = parse(fs.readFileSync(full, 'utf8'), {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    })
  } catch {
    errors.push(`${STALE_AUTHORITY_FILE}: missing or unparseable staleness authority`)
    return
  }
  let hasStaleDays90 = false
  let hasStaleLabelFn = false
  visit(ast, (node) => {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) return
    if (node.declaration.type === 'VariableDeclaration') {
      for (const decl of node.declaration.declarations) {
        if (
          decl.id?.name === 'TARGET_PRICE_STALE_DAYS' &&
          decl.init?.type === 'Literal' &&
          decl.init.value === 90
        ) {
          hasStaleDays90 = true
        }
      }
    }
    if (
      node.declaration.type === 'FunctionDeclaration' &&
      node.declaration.id?.name === 'formatTargetPriceStaleLabel'
    ) {
      hasStaleLabelFn = true
    }
  })
  if (!hasStaleDays90) {
    errors.push(`${STALE_AUTHORITY_FILE}: must export TARGET_PRICE_STALE_DAYS = 90`)
  }
  if (!hasStaleLabelFn) {
    errors.push(`${STALE_AUTHORITY_FILE}: must export formatTargetPriceStaleLabel`)
  }
  const reexportFull = path.join(root, STALE_REEXPORT_FILE)
  try {
    const reexportAst = parse(fs.readFileSync(reexportFull, 'utf8'), {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    })
    const reexported = new Set()
    visit(reexportAst, (node) => {
      if (node.type === 'ExportNamedDeclaration' && Array.isArray(node.specifiers)) {
        node.specifiers.forEach((spec) => {
          if (spec.exported?.name) reexported.add(spec.exported.name)
        })
      }
    })
    for (const sym of STALE_HELPER_EXPORTS) {
      if (!reexported.has(sym)) {
        errors.push(`${STALE_REEXPORT_FILE}: must re-export ${sym} from ${STALE_AUTHORITY_FILE}`)
      }
    }
  } catch {
    errors.push(`${STALE_REEXPORT_FILE}: missing or unparseable staleness re-export`)
  }
}

function checkTargetStalenessAst(file, ast, errors) {
  if (STALE_FETCH_AGE_ALLOWLIST.has(file)) return
  const isAuthority = file === STALE_AUTHORITY_FILE
  visit(ast, (node) => {
    if (node.type === 'Property') {
      const key = node.key?.name || node.key?.value
      if (key === 'freshnessDaysThreshold' && isBannedDayLiteral(node.value)) {
        errors.push(`${file}: hardcoded freshnessDaysThreshold: ${node.value.value}`)
      }
    }
    if (node.type === 'AssignmentPattern') {
      if (node.left?.name === 'freshnessDaysThreshold' && isBannedDayLiteral(node.right)) {
        errors.push(`${file}: hardcoded freshnessDaysThreshold = ${node.right.value}`)
      }
    }
    if (node.type === 'BinaryExpression' && ['>', '>=', '<', '<='].includes(node.operator)) {
      const leftAge = referencesAgeIdentifier(node.left)
      const rightAge = referencesAgeIdentifier(node.right)
      if (leftAge && isBannedDayLiteral(node.right)) {
        errors.push(`${file}: hardcoded target age threshold ${node.right.value}`)
      }
      if (rightAge && isBannedDayLiteral(node.left)) {
        errors.push(`${file}: hardcoded target age threshold ${node.left.value}`)
      }
    }
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') {
      const name = node.id.name
      if (name === 'TARGETS_FRESHNESS_THRESHOLDS' && node.init?.type === 'ObjectExpression') {
        for (const prop of node.init.properties) {
          const propKey = prop?.key?.name || prop?.key?.value
          if (propKey === 'aging' && isBannedDayLiteral(prop.value)) {
            errors.push(
              `${file}: hardcoded TARGETS_FRESHNESS_THRESHOLDS aging: ${prop.value.value}`
            )
          }
        }
      }
      if (STALE_CONST_NAME_PATTERN.test(name) && isBannedDayLiteral(node.init)) {
        if (!(isAuthority && name === 'TARGET_PRICE_STALE_DAYS' && node.init.value === 90)) {
          errors.push(`${file}: hardcoded target staleness constant ${name} = ${node.init.value}`)
        }
      }
    }
    if (node.type === 'Literal' && typeof node.value === 'string') {
      if (BANNED_STALE_COPY_PATTERN.test(node.value)) {
        errors.push(`${file}: hardcoded stale target copy literal "${node.value}"`)
      }
    }
    if (node.type === 'TemplateElement') {
      const text = node.value?.cooked ?? node.value?.raw ?? ''
      if (BANNED_STALE_COPY_PATTERN.test(text)) {
        errors.push(`${file}: hardcoded stale target copy template "${text}"`)
      }
    }
  })
}

export function checkTargetReadEligibility(root = process.cwd()) {
  const errors = []
  const targetFiles = new Set([
    ...TARGET_FIELD_INVENTORY,
    ...Object.keys(TARGET_READ_CONSUMERS),
    'src/lib/dateUtils.js',
  ])
  for (const full of ['src', 'api', 'scripts/lib'].flatMap((dir) =>
    sourceFiles(path.join(root, dir))
  )) {
    const file = path.relative(root, full).split(path.sep).join('/')
    try {
      const ast = parse(fs.readFileSync(full, 'utf8'), {
        ecmaVersion: 'latest',
        range: true,
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      })
      if (targetFiles.has(file)) {
        checkTargetStalenessAst(file, ast, errors)
      }
      const allowedFunctions = []
      if (file === 'src/lib/portfolioUtils.js')
        for (const statement of ast.body) {
          const declaration =
            statement.type === 'ExportNamedDeclaration' ? statement.declaration : null
          if (
            declaration?.type === 'FunctionDeclaration' &&
            declaration.id?.name === 'persistTargetSnapshot'
          )
            allowedFunctions.push(declaration.range)
        }
      let observed = false
      visit(ast, (node) => {
        if (
          allowedFunctions.some(
            ([start, end]) => node.range?.[0] >= start && node.range?.[1] <= end
          )
        )
          return
        if (
          (node.type === 'MemberExpression' &&
            TARGET_FIELDS.has(node.computed ? node.property.value : node.property.name)) ||
          (node.type === 'ObjectPattern' &&
            node.properties.some((prop) => TARGET_FIELDS.has(prop.key?.name || prop.key?.value)))
        )
          observed = true
      })
      if (observed && !TARGET_FIELD_INVENTORY.has(file))
        errors.push(file + ': new target field path requires consumer or reference classification')
    } catch {
      errors.push(file + ': unparseable discovery scope')
    }
  }
  for (const [file, functions] of Object.entries(TARGET_READ_CONSUMERS)) {
    let ast
    try {
      ast = parse(fs.readFileSync(path.join(root, file), 'utf8'), {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      })
    } catch {
      errors.push(`${file}: missing or unparseable consumer`)
      continue
    }
    const imports = new Set(),
      calls = new Set(),
      functionsByName = new Map()
    visit(ast, (node) => {
      if (node.type === 'FunctionDeclaration' && node.id) functionsByName.set(node.id.name, node)
      if (
        node.type === 'ImportDeclaration' &&
        /targetEligibility|targetConsensus/.test(node.source.value)
      ) {
        node.specifiers.forEach((spec) => {
          if (spec.imported) imports.add(spec.local.name)
        })
      }
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier')
        calls.add(node.callee.name)
      if (
        file === 'src/lib/priceDeviation.js' &&
        node.type === 'MemberExpression' &&
        node.property?.name === 'targetMeanPrice'
      )
        errors.push(`${file}: legacy mean scalar bypass`)
    })
    for (const [sink, reader] of Object.entries(SINKS[file] || {})) {
      let wired = false
      visit(functionsByName.get(sink), (node) => {
        if (node.type === 'CallExpression' && node.callee?.name === reader) wired = true
      })
      if (!wired) errors.push(`${file}: ${sink} missing qualified read ${reader}`)
    }
    for (const name of functions)
      if (!imports.has(name) || !calls.has(name))
        errors.push(`${file}: missing qualified read ${name}`)
  }
  checkStalenessAuthority(root, errors)
  for (const file of STALE_CONSUMERS) {
    let ast
    try {
      ast = parse(fs.readFileSync(path.join(root, file), 'utf8'), {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      })
    } catch {
      continue
    }
    let importsStaleHelper = false
    visit(ast, (node) => {
      if (node.type === 'ImportDeclaration' && /targetEligibility/.test(node.source.value)) {
        node.specifiers.forEach((spec) => {
          if (spec.imported && STALE_HELPER_EXPORTS.has(spec.imported.name)) {
            importsStaleHelper = true
          }
        })
      }
    })
    if (!importsStaleHelper) {
      errors.push(
        `${file}: missing shared staleness import from targetEligibility (TARGET_PRICE_STALE_DAYS / isTargetPriceStale / formatTargetPriceStaleLabel)`
      )
    }
  }
  return errors
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkTargetReadEligibility(process.argv[2] || process.cwd())
  if (errors.length) {
    errors.forEach((error) => console.error(error))
    process.exitCode = 1
  } else
    console.log(
      `PASS target-read eligibility: ${Object.keys(TARGET_READ_CONSUMERS).length} consumers`
    )
}
