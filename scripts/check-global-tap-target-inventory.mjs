// @ts-check

import { createHash } from 'node:crypto'
import { viteResolvedSrcModules } from './lib/vite-resolved-src-modules.mjs'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { format, resolveConfig } from 'prettier'
import ts from 'typescript'
import {
  DEFAULT_ENTRY_PATH,
  buildLiveImportGraph,
  buildLiveImportGraphDetailed,
  isRegularFile,
  isSourceFile,
  parseSource,
} from './lib/live-import-graph.mjs'

// the entry-rooted execution graph lives in scripts/lib (Codex R16 on #1117); re-exported
// for the callers that reach it through this module
export { DEFAULT_ENTRY_PATH, buildLiveImportGraph, buildLiveImportGraphDetailed }
import { GLOBAL_TAP_TARGET_SCENARIO_IDS } from '../tests/e2e/helpers/globalTapTargetFixtures.mjs'

export const INVENTORY_SCHEMA_VERSION = 2
export const DEFAULT_INVENTORY_PATH = 'tests/e2e/fixtures/global-tap-target-inventory.json'
export const DEFAULT_RETIREMENTS_PATH = 'tests/e2e/fixtures/tap-target-retirements.json'

const INTERACTIVE_ROLES = new Set(['button', 'link', 'option', 'tab'])
const NATIVE_INTERACTIVE_TAGS = new Set(['button', 'select', 'textarea', 'summary'])
const DEAD_RUNTIME_PATH_PATTERNS = Object.freeze([/^src\/App\.routes\.jsx$/u, /^src\/pages\//u])
const EVIDENCED_SOURCE_EXCLUSIONS = new Map([
  [
    'src/components/trade/TradeWizardStep1Upload.jsx::TradeWizardStep1Upload::input::data-testid=trade-upload-input',
    {
      reason: 'Hidden compatibility upload hook; it is not a user-operable target.',
      evidence:
        'TradeWizardStep1Upload.jsx sets the duplicate input hidden; the associated #fi input and its wrapping upload label own the visible interaction.',
    },
  ],
])

// Runtime checkpoints that no static source control maps to, each with its reason (#886 F4).
// Every catalog checkpoint needs a mapped candidate or an entry here. An entry fails as stale
// once a candidate maps to its checkpoint (or the generator would map one there), so the
// recorded reason is re-reviewed instead of outliving the code it describes.
export const SCENARIOS_WITHOUT_STATIC_CANDIDATES = Object.freeze({
  'route.research': Object.freeze({
    reason:
      'The research route renders only the chips panel, whose components draw read-only charts and cards; the runtime audit there measures shell chrome only.',
    evidence:
      'Every live src/components/chips/ file yields 0 candidates (no button, a[href], input, select, textarea, summary, interactive role or tabIndex); the generator maps /chips/ and /research/ sources to route.research.',
    verifiedAt: '2026-10-15',
  }),
})

function jsxAttributeMap(attributes) {
  const values = new Map()
  for (const property of attributes.properties || []) {
    if (!ts.isJsxAttribute(property)) continue
    const name = String(property.name.text)
    let value = true
    if (property.initializer) {
      value = ts.isStringLiteral(property.initializer)
        ? property.initializer.text
        : property.initializer.getText()
    }
    values.set(name.toLowerCase(), value)
  }
  return values
}

function objectPropertyName(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return name.getText()
}

function createElementPropertyMap(propsNode) {
  const values = new Map()
  if (!propsNode || !ts.isObjectLiteralExpression(propsNode)) return values

  for (const property of propsNode.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const name = objectPropertyName(property.name)
    const value = ts.isStringLiteralLike(property.initializer)
      ? property.initializer.text
      : property.initializer.getText()
    values.set(String(name).toLowerCase(), value)
  }
  return values
}

function unwrapAttributeValue(value) {
  return String(value ?? '')
    .trim()
    .replace(/^\{([\s\S]*)\}$/u, '$1')
    .replace(/^['"`]|['"`]$/gu, '')
    .trim()
}

function isDefinitelyHiddenInput(attributes) {
  if (!attributes.has('type')) return false
  return unwrapAttributeValue(attributes.get('type')).toLowerCase() === 'hidden'
}

function hasInteractiveRole(attributes) {
  if (!attributes.has('role')) return false
  const rawRole = unwrapAttributeValue(attributes.get('role')).toLowerCase()
  if (INTERACTIVE_ROLES.has(rawRole)) return true

  // Dynamic roles are conservatively candidates. A future role expression must
  // be explicitly inventoried rather than silently escaping the source gate.
  return rawRole !== '' && !/^[a-z-]+$/u.test(rawRole)
}

function hasEffectiveTabIndex(attributes) {
  if (!attributes.has('tabindex')) return false
  const rawTabIndex = unwrapAttributeValue(attributes.get('tabindex'))
  return rawTabIndex !== '-1'
}

function isSourceCandidate(tagName, attributes) {
  const normalizedTag = tagName.toLowerCase()
  if (NATIVE_INTERACTIVE_TAGS.has(normalizedTag)) return true
  if (tagName === 'Button' || tagName.endsWith('.Button')) return true
  if (normalizedTag === 'input') return !isDefinitelyHiddenInput(attributes)
  if (normalizedTag === 'a') return attributes.has('href')
  return hasInteractiveRole(attributes) || hasEffectiveTabIndex(attributes)
}

function namedFunctionFromNode(node) {
  let current = node.parent
  while (current) {
    if (
      (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) &&
      current.name?.text
    ) {
      return current.name.text
    }
    if (
      (ts.isArrowFunction(current) || ts.isFunctionExpression(current)) &&
      ts.isVariableDeclaration(current.parent) &&
      ts.isIdentifier(current.parent.name)
    ) {
      return current.parent.name.text
    }
    if (
      (ts.isMethodDeclaration(current) || ts.isGetAccessor(current) || ts.isSetAccessor(current)) &&
      current.name
    ) {
      return objectPropertyName(current.name)
    }
    current = current.parent
  }
  return '<module>'
}

function compactSource(value) {
  return String(value || '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function jsxChildHint(node) {
  if (!ts.isJsxElement(node.parent)) return ''
  const chunks = []
  for (const child of node.parent.children) {
    if (ts.isJsxText(child)) {
      const text = compactSource(child.text)
      if (text) chunks.push(text)
      continue
    }
    if (ts.isJsxExpression(child) && child.expression) {
      const text = compactSource(child.expression.getText())
      if (text) chunks.push(`{${text}}`)
    }
  }
  return compactSource(chunks.join(' '))
}

function createElementChildHint(callExpression) {
  return compactSource(
    callExpression.arguments
      .slice(2)
      .map((argument) =>
        ts.isStringLiteralLike(argument) ? argument.text : `{${argument.getText()}}`
      )
      .join(' ')
  )
}

function fingerprintIdentity(attributes, childHint) {
  const identityAttributes = [
    'data-testid',
    'aria-label',
    'id',
    'name',
    'placeholder',
    'href',
    'title',
    'role',
    'type',
    'tabindex',
  ]
  for (const name of identityAttributes) {
    if (!attributes.has(name)) continue
    const value = compactSource(unwrapAttributeValue(attributes.get(name)))
    if (value) return `${name}=${value}`
  }
  if (childHint) return `content=${compactSource(childHint).slice(0, 120)}`

  const attributeNames = Array.from(attributes.keys())
    .filter((name) => name !== 'style' && !name.startsWith('on'))
    .sort()
  return attributeNames.length > 0 ? `attrs=${attributeNames.join(',')}` : 'control'
}

function canonicalSignature(tagName, syntax, attributes, childHint) {
  const attributesSignature = Array.from(attributes.entries())
    .filter(([name]) => name !== 'style' && !name.startsWith('on'))
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([name, value]) => `${name}=${compactSource(value)}`)
    .join('|')
  return `${syntax}|${tagName}|${attributesSignature}|${compactSource(childHint)}`
}

function shortHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 10)
}

function candidateDraft({ file, component, tag, syntax, attributes, childHint }) {
  const testId = attributes.has('data-testid')
    ? compactSource(unwrapAttributeValue(attributes.get('data-testid')))
    : ''
  const identity = fingerprintIdentity(attributes, childHint)
  return {
    file,
    component,
    tag,
    syntax,
    testId: testId || null,
    identity,
    signature: canonicalSignature(tag, syntax, attributes, childHint),
  }
}

function createElementAliases(sourceFile) {
  const aliases = new Set(['React.createElement'])
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== 'react'
    ) {
      continue
    }

    const importClause = statement.importClause
    if (importClause?.name) aliases.add(`${importClause.name.text}.createElement`)
    if (importClause?.namedBindings && ts.isNamespaceImport(importClause.namedBindings)) {
      aliases.add(`${importClause.namedBindings.name.text}.createElement`)
    }
    if (importClause?.namedBindings && ts.isNamedImports(importClause.namedBindings)) {
      for (const element of importClause.namedBindings.elements) {
        const importedName = element.propertyName?.text || element.name.text
        if (importedName === 'createElement') aliases.add(element.name.text)
      }
    }
  }
  return aliases
}

/**
 * Extract tap-target source declarations from one source file.
 *
 * @param {{ rootDir?: string, filePath: string, sourceText?: string }} options
 */
export function collectCandidatesFromSource({
  rootDir = process.cwd(),
  filePath,
  sourceText = readFileSync(filePath, 'utf8'),
}) {
  const absoluteRoot = resolve(rootDir)
  const absoluteFile = resolve(filePath)
  const sourceFile = parseSource(absoluteFile, sourceText)
  const relativeFile = relative(absoluteRoot, absoluteFile).replaceAll('\\', '/')
  const aliases = createElementAliases(sourceFile)
  const drafts = []

  const addCandidate = (node, tag, syntax, attributes, childHint) => {
    if (!isSourceCandidate(tag, attributes)) return
    drafts.push(
      candidateDraft({
        file: relativeFile,
        component: namedFunctionFromNode(node),
        tag,
        syntax,
        attributes,
        childHint,
      })
    )
  }

  const visit = (node) => {
    if (ts.isJsxElement(node)) {
      const openingElement = node.openingElement
      addCandidate(
        openingElement,
        openingElement.tagName.getText(),
        'jsx',
        jsxAttributeMap(openingElement.attributes),
        jsxChildHint(openingElement)
      )
    } else if (ts.isJsxSelfClosingElement(node)) {
      addCandidate(node, node.tagName.getText(), 'jsx', jsxAttributeMap(node.attributes), '')
    } else if (ts.isCallExpression(node) && aliases.has(node.expression.getText())) {
      const tagArgument = node.arguments[0]
      const tag = ts.isStringLiteralLike(tagArgument)
        ? tagArgument.text
        : tagArgument?.getText() || ''
      addCandidate(
        node,
        tag,
        'createElement',
        createElementPropertyMap(node.arguments[1]),
        createElementChildHint(node)
      )
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)

  const baseCounts = new Map()
  const signatureCounts = new Map()
  return drafts.map((draft) => {
    const base = `${draft.file}::${draft.component}::${draft.tag}::${draft.identity}`
    const baseCount = (baseCounts.get(base) || 0) + 1
    baseCounts.set(base, baseCount)

    const signatureKey = `${base}::${shortHash(draft.signature)}`
    const signatureCount = (signatureCounts.get(signatureKey) || 0) + 1
    signatureCounts.set(signatureKey, signatureCount)

    const needsVariant =
      drafts.filter(
        (candidate) =>
          `${candidate.file}::${candidate.component}::${candidate.tag}::${candidate.identity}` ===
          base
      ).length > 1
    const variant = needsVariant ? `::variant=${shortHash(draft.signature)}` : ''
    const instance = signatureCount > 1 ? `::instance=${signatureCount}` : ''
    return {
      fingerprint: `${base}${variant}${instance}`,
      file: draft.file,
      component: draft.component,
      tag: draft.tag,
      syntax: draft.syntax,
      testId: draft.testId,
      identity: draft.identity,
    }
  })
}

/**
 * @param {{ rootDir?: string, entryPath?: string }} [options]
 */
export async function collectLiveCandidates({ rootDir = process.cwd() } = {}) {
  // the production file set is what Vite resolves (page build, worker sub-builds,
  // emitted assets) — the shared oracle, not a hand-written walker (Codex R6/R10/R12
  // on #1117: a computed `resolve.alias`, a `.cjs` config, a second html entry each
  // let a live control vanish from the inventory while a regex "detector" said fine)
  const absoluteRoot = resolve(rootDir)
  // CODE only: a file production consumes as an asset (`?raw` JSX text, a `new URL(…)`
  // target) never executes, so a `<button>` in it is not a live control (Codex R16 on
  // #1117: the union set made a ghost button in a `?raw` fixture a candidate)
  const resolved = await viteResolvedSrcModules(absoluteRoot)
  const files = Array.from(resolved.code, (relativePath) => resolve(absoluteRoot, relativePath))
    .filter(isSourceFile)
    .sort((left, right) => left.localeCompare(right, 'en'))
  const candidates = files
    .flatMap((filePath) => collectCandidatesFromSource({ rootDir: absoluteRoot, filePath }))
    .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint, 'en'))

  return { files, candidates }
}

function scenarioSuggestions(candidate) {
  const file = candidate.file
  const component = candidate.component

  if (file === 'src/main.jsx' || /AuthExpiredOverlay/u.test(file)) {
    return ['shell.auth-expired']
  }
  if (/Header\.jsx$/u.test(file)) return ['shell.base', 'shell.mobile-actions', 'shell.mobile-tabs']
  if (/CmdKPalette\.jsx$/u.test(file)) return ['shell.cmdk.empty', 'shell.cmdk.results']
  if (/OnboardingTour\.jsx$/u.test(file)) {
    return [
      'shell.onboarding.step1',
      'shell.onboarding.step2',
      'shell.onboarding.step3',
      'shell.onboarding.step4',
    ]
  }
  if (/HoldingsSyncConflictBanner\.jsx$/u.test(file)) return ['shell.sync-conflict']
  if (/UpstreamHealthBanner\.jsx$/u.test(file)) return ['shell.upstream-health']
  if (/DataError\.jsx$/u.test(file) || /ErrorBoundary\.jsx$/u.test(file)) {
    return ['shell.data-error']
  }
  if (/Dialogs\.jsx$/u.test(file)) {
    return component === 'TextFieldDialog' ? ['shell.text-dialog'] : ['shell.confirm-dialog']
  }

  if (file.includes('/holdings/')) {
    if (/HoldingDetailPane\.jsx$/u.test(file)) {
      return ['holdings.drawer.base', 'holdings.drawer.news', 'holdings.drawer.hidden-filter']
    }
    if (/ThesisQuickForm/u.test(file)) return ['holdings.thesis-modal']
    if (/HoldingsGlanceViews\.jsx$/u.test(file)) {
      return ['holdings.agate', 'holdings.spectrum']
    }
    return ['route.holdings', 'holdings.list']
  }

  if (file.includes('/news/')) {
    if (/InformationEventDrawer\.jsx$/u.test(file)) return ['news.event-drawer']
    if (/NewsTimelineControls\.jsx$/u.test(file)) {
      return [
        'news.timeline.lanes',
        'news.timeline.window.editorial-9d',
        'news.timeline.window.week',
        'news.timeline.window.month',
        'news.timeline.window.quarter',
        'news.timeline.window.all',
      ]
    }
    if (/NewsTimelineViews\.jsx$/u.test(file)) {
      return ['news.timeline.lanes', 'news.timeline.tooltip']
    }
    return ['route.news', 'news.empty', 'news.populated']
  }

  if (file.includes('/events/')) return ['route.events']

  if (file.includes('/trade/')) {
    if (/TradeDisclaimerModal\.jsx$/u.test(file)) return ['trade.disclaimer']
    if (/Step1/u.test(file) || /TradePanel\.jsx$/u.test(file)) {
      return ['route.trade', 'trade.step1.file', 'trade.step1.text', 'trade.step1.manual']
    }
    if (/Step2/u.test(file)) return ['trade.step2']
    if (/Step3/u.test(file)) return ['trade.step3']
    if (/Step4/u.test(file)) return ['trade.step4']
    return ['route.trade']
  }

  if (file.includes('/log/')) {
    return [
      'route.log',
      'log.empty',
      'log.populated',
      'log.search',
      'log.filter',
      'log.selected-row',
    ]
  }

  if (file.includes('/watchlist/')) {
    if (/WatchlistEditor\.jsx$/u.test(file)) {
      return ['watchlist.editor', 'watchlist.delete-confirm']
    }
    return ['route.watchlist', 'watchlist.empty', 'watchlist.populated', 'watchlist.expanded']
  }

  if (file.includes('/reports/')) {
    if (/DailyWaitingState/u.test(file)) return ['daily.waiting']
    if (/DailyPartialState/u.test(file)) return ['daily.partial']
    if (/DailyArchive/u.test(file)) return ['daily.archive']
    return ['route.daily', 'daily.ready', 'daily.breakdown.collapsed', 'daily.breakdown.expanded']
  }

  if (file.includes('/overview/')) {
    return component.includes('Overview') ? ['route.overview'] : ['route.dashboard']
  }

  if (file.includes('/research/') || file.includes('/chips/')) return ['route.research']

  // Shared primitives are exercised through the shell plus the route matrix.
  if (file.includes('/common/') || file.endsWith('/Md.jsx')) return ['shell.base']
  return ['route.dashboard']
}

function buildInventoryBaseline(files, candidates) {
  const jsxCandidates = candidates.filter((candidate) => candidate.syntax === 'jsx').length
  return {
    reachableFiles: files.length,
    candidates: candidates.length,
    jsxCandidates,
    createElementCandidates: candidates.length - jsxCandidates,
  }
}

function buildInventoryDocument(files, candidates, { existingEntries = [] } = {}) {
  const knownScenarios = new Set(GLOBAL_TAP_TARGET_SCENARIO_IDS)
  const existingByFingerprint = new Map(existingEntries.map((entry) => [entry.fingerprint, entry]))
  const entries = candidates.map((candidate) => {
    const existing = existingByFingerprint.get(candidate.fingerprint)
    if (existing?.exclusion) return { ...candidate, exclusion: existing.exclusion }
    if (Array.isArray(existing?.scenarios) && existing.scenarios.length > 0) {
      return { ...candidate, scenarios: existing.scenarios }
    }

    const exclusion = EVIDENCED_SOURCE_EXCLUSIONS.get(candidate.fingerprint)
    if (exclusion) return { ...candidate, exclusion }

    const scenarios = scenarioSuggestions(candidate)
    for (const scenario of scenarios) {
      if (!knownScenarios.has(scenario)) {
        throw new Error(`Inventory generator returned unknown scenario "${scenario}"`)
      }
    }
    return { ...candidate, scenarios }
  })

  return {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    entry: DEFAULT_ENTRY_PATH,
    baseline: buildInventoryBaseline(files, candidates),
    entries,
  }
}

/**
 * @param {Array<Record<string, any>>} candidates
 * @param {Array<Record<string, any>>} inventoryEntries
 */
export function compareCandidateInventory(candidates, inventoryEntries) {
  const currentByFingerprint = new Map(
    candidates.map((candidate) => [candidate.fingerprint, candidate])
  )
  const inventoryByFingerprint = new Map(
    inventoryEntries.map((candidate) => [candidate.fingerprint, candidate])
  )

  return {
    missing: candidates.filter((candidate) => !inventoryByFingerprint.has(candidate.fingerprint)),
    stale: inventoryEntries.filter((candidate) => !currentByFingerprint.has(candidate.fingerprint)),
  }
}

function hasEvidenceText(value) {
  return typeof value === 'string' && value.trim().length >= 12
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * Every runtime checkpoint has a static source control mapped to it, or a recorded reason it
 * has none (#886 F4). A declared checkpoint is stale once an inventory entry maps to it; a new
 * control under chips/ reaches it through the --write generator (scenarioSuggestions).
 *
 * @param {Array<Record<string, any>>} entries
 * @param {Record<string, any>} [declarations]
 * @param {readonly string[]} [scenarioIds]
 */
export function validateScenarioCandidateCoverage(
  entries,
  declarations = SCENARIOS_WITHOUT_STATIC_CANDIDATES,
  scenarioIds = GLOBAL_TAP_TARGET_SCENARIO_IDS
) {
  const errors = []
  const known = new Set(scenarioIds)
  for (const [scenario, declaration] of Object.entries(declarations)) {
    if (!known.has(scenario)) {
      errors.push(`zero-candidate declaration names an unknown checkpoint: ${scenario}`)
    }
    if (!hasEvidenceText(declaration?.reason) || !hasEvidenceText(declaration?.evidence)) {
      errors.push(`zero-candidate declaration for ${scenario} needs a reason and evidence`)
    }
    if (!isCalendarDate(declaration?.verifiedAt)) {
      errors.push(`zero-candidate declaration for ${scenario} needs verifiedAt as YYYY-MM-DD`)
    }
  }

  for (const scenario of scenarioIds) {
    const mapped = entries.filter((entry) => entry.scenarios?.includes(scenario))
    if (!Object.prototype.hasOwnProperty.call(declarations, scenario)) {
      if (mapped.length === 0) {
        errors.push(
          `${scenario} has no static candidate mapped to it: add a source control for it, or record why it has none in SCENARIOS_WITHOUT_STATIC_CANDIDATES`
        )
      }
      continue
    }
    if (mapped.length > 0) {
      errors.push(
        `${scenario} is declared to have no static candidates, but ${mapped.length} now map to it; re-review the recorded reason and remove the declaration:\n${mapped
          .map((entry) => `  + ${entry.fingerprint}`)
          .join('\n')}`
      )
    }
  }
  return errors
}

function normalizedRepositoryPath(rootDir, filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new Error('source file path must be a non-empty string')
  }
  const absoluteRoot = resolve(rootDir)
  const absoluteFile = resolve(absoluteRoot, filePath)
  const normalized = relative(absoluteRoot, absoluteFile).replaceAll('\\', '/')
  if (
    normalized === '' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    resolve(absoluteRoot, normalized) !== absoluteFile
  ) {
    throw new Error(`source file path must stay inside the repository: ${filePath}`)
  }
  return normalized
}

function portableFingerprint(entry, expectedFile = entry.file) {
  const prefix = `${expectedFile}::`
  if (!entry?.fingerprint?.startsWith(prefix)) {
    throw new Error(
      `inventory fingerprint does not belong to ${expectedFile}: ${entry?.fingerprint}`
    )
  }
  return entry.fingerprint.slice(prefix.length)
}

function expectedRetirementAuthorization(retirement) {
  if (retirement.disposition === 'renamed') {
    return `--rename-file=${retirement.file}:${retirement.replacementFile}`
  }
  return `--accept-removed-file=${retirement.file}`
}

function validateSourceFileRetirements(sourceFileRetirements, rootDir, candidates) {
  const errors = []
  if (!Array.isArray(sourceFileRetirements)) {
    return ['tap-target retirement ledger must be an array']
  }

  const retiredFiles = new Set()
  const retiredFingerprints = new Set()
  const currentFingerprints = new Set(candidates.map((candidate) => candidate.fingerprint))
  for (const retirement of sourceFileRetirements) {
    let retiredFile
    try {
      retiredFile = normalizedRepositoryPath(rootDir, retirement?.file)
    } catch (error) {
      errors.push(`invalid source-file retirement: ${error?.message || error}`)
      continue
    }
    if (retiredFile !== retirement.file) {
      errors.push(`source-file retirement path must be normalized: ${retirement.file}`)
    }
    if (retiredFiles.has(retiredFile)) {
      errors.push(`duplicate source-file retirement: ${retiredFile}`)
    }
    retiredFiles.add(retiredFile)
    if (existsSync(resolve(rootDir, retiredFile))) {
      errors.push(`retired source file exists again: ${retiredFile}`)
    }

    if (!['deleted', 'renamed'].includes(retirement.disposition)) {
      errors.push(`source-file retirement must declare deleted or renamed: ${retiredFile}`)
    }
    if (retirement.disposition === 'renamed') {
      let replacementFile
      try {
        replacementFile = normalizedRepositoryPath(rootDir, retirement.replacementFile)
      } catch (error) {
        errors.push(`invalid rename destination for ${retiredFile}: ${error?.message || error}`)
      }
      if (replacementFile && replacementFile !== retirement.replacementFile) {
        errors.push(
          `source-file rename destination must be normalized: ${retirement.replacementFile}`
        )
      }
    } else if ('replacementFile' in retirement) {
      errors.push(`deleted source-file retirement must not name a replacement: ${retiredFile}`)
    }
    const expectedAuthorization = expectedRetirementAuthorization(retirement)
    if (retirement.authorization !== expectedAuthorization) {
      errors.push(
        `source-file retirement authorization must be ${expectedAuthorization}: ${retiredFile}`
      )
    }

    if (!Array.isArray(retirement.fingerprints) || retirement.fingerprints.length === 0) {
      errors.push(`source-file retirement must name its removed controls: ${retiredFile}`)
      continue
    }
    for (const fingerprint of retirement.fingerprints) {
      if (typeof fingerprint !== 'string' || !fingerprint.startsWith(`${retiredFile}::`)) {
        errors.push(`retired control does not belong to ${retiredFile}: ${fingerprint}`)
        continue
      }
      if (retiredFingerprints.has(fingerprint)) {
        errors.push(`duplicate retired inventory fingerprint: ${fingerprint}`)
      }
      retiredFingerprints.add(fingerprint)
      if (currentFingerprints.has(fingerprint)) {
        errors.push(`retired inventory fingerprint is live again: ${fingerprint}`)
      }
    }
  }

  return errors
}

function validateInventoryDocument(document, sourceFileRetirements, rootDir, files, candidates) {
  const errors = []
  if (document?.schemaVersion !== INVENTORY_SCHEMA_VERSION) {
    errors.push(`inventory schemaVersion must be ${INVENTORY_SCHEMA_VERSION}`)
  }
  if (document?.entry !== DEFAULT_ENTRY_PATH) {
    errors.push(`inventory entry must be ${DEFAULT_ENTRY_PATH}`)
  }
  if (!Array.isArray(document?.entries)) errors.push('inventory entries must be an array')
  if (
    document &&
    typeof document === 'object' &&
    Object.prototype.hasOwnProperty.call(document, 'sourceFileRetirements')
  ) {
    errors.push(
      `inventory must not embed sourceFileRetirements; keep them in ${DEFAULT_RETIREMENTS_PATH}`
    )
  }

  const expectedBaseline = buildInventoryBaseline(files, candidates)
  const baselineKeys = Object.keys(expectedBaseline)
  const baselineIsDerived =
    document?.baseline &&
    Object.keys(document.baseline).length === baselineKeys.length &&
    baselineKeys.every((key) => document.baseline[key] === expectedBaseline[key])
  if (!baselineIsDerived) {
    errors.push(
      `inventory baseline must equal derived graph metadata:\n` +
        `  expected ${JSON.stringify(expectedBaseline)}\n` +
        `  received ${JSON.stringify(document?.baseline)}`
    )
  }

  const relativeFiles = files.map((file) => relative(rootDir, file).replaceAll('\\', '/'))
  const deadFiles = relativeFiles.filter((file) =>
    DEAD_RUNTIME_PATH_PATTERNS.some((pattern) => pattern.test(file))
  )
  if (deadFiles.length > 0) {
    errors.push(`dead route family leaked into live graph: ${deadFiles.join(', ')}`)
  }

  const entries = Array.isArray(document?.entries) ? document.entries : []
  const fingerprints = new Set()
  const knownScenarios = new Set(GLOBAL_TAP_TARGET_SCENARIO_IDS)
  for (const entry of entries) {
    if (!entry?.fingerprint) {
      errors.push('inventory entry is missing fingerprint')
      continue
    }
    if (fingerprints.has(entry.fingerprint)) {
      errors.push(`duplicate inventory fingerprint: ${entry.fingerprint}`)
    }
    fingerprints.add(entry.fingerprint)
    if (/:\d+(?::\d+)?(?:$|::)/u.test(entry.fingerprint)) {
      errors.push(`line-number fingerprint is forbidden: ${entry.fingerprint}`)
    }

    const hasScenarios = Array.isArray(entry.scenarios) && entry.scenarios.length > 0
    const hasExclusion =
      entry.exclusion &&
      typeof entry.exclusion.reason === 'string' &&
      entry.exclusion.reason.trim().length >= 12 &&
      typeof entry.exclusion.evidence === 'string' &&
      entry.exclusion.evidence.trim().length >= 12
    if (hasScenarios === hasExclusion) {
      errors.push(
        `${entry.fingerprint} must have scenarios or an evidenced exclusion, never both/neither`
      )
    }
    for (const scenario of entry.scenarios || []) {
      if (!knownScenarios.has(scenario)) {
        errors.push(`${entry.fingerprint} maps unknown scenario: ${scenario}`)
      }
    }
  }

  errors.push(...validateSourceFileRetirements(sourceFileRetirements, rootDir, candidates))

  const comparison = compareCandidateInventory(candidates, entries)
  if (comparison.missing.length > 0) {
    errors.push(
      `new unmapped controls (${comparison.missing.length}):\n${comparison.missing
        .map((candidate) => `  + ${candidate.fingerprint}`)
        .join('\n')}`
    )
  }
  if (comparison.stale.length > 0) {
    errors.push(
      `stale inventory controls (${comparison.stale.length}):\n${comparison.stale
        .map((candidate) => `  - ${candidate.fingerprint}`)
        .join('\n')}`
    )
  }

  return errors
}

// Checkpoint coverage is enforced here, not in --write: the writer reconciles fingerprints, and
// whether a checkpoint may stay without a source control is a reviewed declaration.
export async function checkGlobalTapTargetInventory({
  rootDir = process.cwd(),
  inventoryPath = DEFAULT_INVENTORY_PATH,
  retirementsPath = DEFAULT_RETIREMENTS_PATH,
  scenariosWithoutCandidates = SCENARIOS_WITHOUT_STATIC_CANDIDATES,
} = {}) {
  const absoluteRoot = resolve(rootDir)
  const absoluteInventory = resolve(absoluteRoot, inventoryPath)
  const absoluteRetirements = resolve(absoluteRoot, retirementsPath)
  const { files, candidates } = await collectLiveCandidates({ rootDir: absoluteRoot })
  if (!isRegularFile(absoluteInventory)) {
    throw new Error(`Tap-target inventory does not exist: ${inventoryPath}`)
  }
  if (!isRegularFile(absoluteRetirements)) {
    throw new Error(`Tap-target retirement ledger does not exist: ${retirementsPath}`)
  }
  const document = JSON.parse(readFileSync(absoluteInventory, 'utf8'))
  const sourceFileRetirements = JSON.parse(readFileSync(absoluteRetirements, 'utf8'))
  const errors = [
    ...validateInventoryDocument(document, sourceFileRetirements, absoluteRoot, files, candidates),
    ...validateScenarioCandidateCoverage(
      Array.isArray(document?.entries) ? document.entries : [],
      scenariosWithoutCandidates
    ),
  ]
  if (errors.length > 0) throw new Error(errors.join('\n\n'))
  return { files, candidates, document, sourceFileRetirements }
}

function mergeSourceFileRetirements(existingRetirements, acceptedRetirements) {
  const retirementsByFile = new Map()
  for (const retirement of [...existingRetirements, ...acceptedRetirements]) {
    const normalizedRetirement = {
      file: retirement.file,
      disposition: retirement.disposition || 'deleted',
      ...(retirement.replacementFile ? { replacementFile: retirement.replacementFile } : {}),
      authorization:
        retirement.authorization ||
        expectedRetirementAuthorization({
          ...retirement,
          disposition: retirement.disposition || 'deleted',
        }),
      fingerprints: new Set(retirement.fingerprints),
    }
    const existing = retirementsByFile.get(retirement.file)
    if (!existing) {
      retirementsByFile.set(retirement.file, normalizedRetirement)
      continue
    }
    if (
      existing.disposition !== normalizedRetirement.disposition ||
      existing.replacementFile !== normalizedRetirement.replacementFile
    ) {
      throw new Error(`conflicting source-file retirement records: ${retirement.file}`)
    }
    for (const fingerprint of normalizedRetirement.fingerprints) {
      existing.fingerprints.add(fingerprint)
    }
  }
  return Array.from(retirementsByFile.values(), (retirement) => ({
    file: retirement.file,
    disposition: retirement.disposition,
    ...(retirement.replacementFile ? { replacementFile: retirement.replacementFile } : {}),
    authorization: retirement.authorization,
    fingerprints: Array.from(retirement.fingerprints).sort((left, right) =>
      left.localeCompare(right, 'en')
    ),
  })).sort((left, right) => left.file.localeCompare(right.file, 'en'))
}

export async function writeInventory({
  rootDir = process.cwd(),
  inventoryPath = DEFAULT_INVENTORY_PATH,
  retirementsPath = DEFAULT_RETIREMENTS_PATH,
  acceptedRemovedFiles = [],
  renamedFiles = [],
} = {}) {
  const absoluteRoot = resolve(rootDir)
  const absoluteInventory = resolve(absoluteRoot, inventoryPath)
  const absoluteRetirements = resolve(absoluteRoot, retirementsPath)
  const { files, candidates } = await collectLiveCandidates({ rootDir: absoluteRoot })
  if (!isRegularFile(absoluteInventory)) {
    throw new Error(
      `cannot update a missing tap-target inventory: ${inventoryPath}; restore the checked-in fixture first`
    )
  }
  if (!isRegularFile(absoluteRetirements)) {
    throw new Error(
      `cannot update a missing tap-target retirement ledger: ${retirementsPath}; restore the checked-in ledger first`
    )
  }
  const existingDocument = JSON.parse(readFileSync(absoluteInventory, 'utf8'))
  if (
    existingDocument &&
    typeof existingDocument === 'object' &&
    Object.prototype.hasOwnProperty.call(existingDocument, 'sourceFileRetirements')
  ) {
    throw new Error(
      `cannot update an inventory with embedded sourceFileRetirements; move them to ${retirementsPath}`
    )
  }
  const existingSourceFileRetirements = JSON.parse(readFileSync(absoluteRetirements, 'utf8'))
  const existingRetirementErrors = validateSourceFileRetirements(
    existingSourceFileRetirements,
    absoluteRoot,
    candidates
  )
  if (existingRetirementErrors.length > 0) {
    throw new Error(
      `cannot update an invalid tap-target retirement ledger:\n${existingRetirementErrors.join(
        '\n\n'
      )}`
    )
  }
  const existingEntries = Array.isArray(existingDocument.entries) ? existingDocument.entries : []
  const comparison = compareCandidateInventory(candidates, existingEntries)

  const acceptedFiles = new Set(
    acceptedRemovedFiles.map((file) => normalizedRepositoryPath(absoluteRoot, file))
  )
  const renameBySource = new Map()
  for (const rename of renamedFiles) {
    const sourceFile = normalizedRepositoryPath(absoluteRoot, rename?.from)
    const replacementFile = normalizedRepositoryPath(absoluteRoot, rename?.to)
    if (renameBySource.has(sourceFile)) {
      throw new Error(`duplicate --rename-file source: ${sourceFile}`)
    }
    if (acceptedFiles.has(sourceFile)) {
      throw new Error(
        `${sourceFile} cannot use both --accept-removed-file and --rename-file in one write`
      )
    }
    renameBySource.set(sourceFile, replacementFile)
  }
  const staleByFile = new Map()
  for (const entry of comparison.stale) {
    if (!staleByFile.has(entry.file)) staleByFile.set(entry.file, [])
    staleByFile.get(entry.file).push(entry)
  }

  // Portable fingerprints carried by files that are NEW to the inventory. A
  // "deleted" file whose controls reappear verbatim in such a file is a rename
  // disguised as a deletion; the deletion path must refuse it and demand
  // --rename-file so the controls are reconciled, not silently retired.
  const previouslyInventoriedFiles = new Set(existingEntries.map((entry) => entry.file))
  const portableByNewFile = new Map()
  for (const candidate of candidates) {
    if (previouslyInventoriedFiles.has(candidate.file)) continue
    if (!portableByNewFile.has(candidate.file)) portableByNewFile.set(candidate.file, new Set())
    portableByNewFile.get(candidate.file).add(portableFingerprint(candidate, candidate.file))
  }

  const updateErrors = []
  for (const acceptedFile of acceptedFiles) {
    if (!staleByFile.has(acceptedFile)) {
      updateErrors.push(
        `--accept-removed-file=${acceptedFile} does not match any existing inventory controls`
      )
    }
  }
  for (const [sourceFile, replacementFile] of renameBySource) {
    if (!staleByFile.has(sourceFile)) {
      updateErrors.push(
        `--rename-file=${sourceFile}:${replacementFile} does not match any existing inventory controls`
      )
    }
  }
  for (const [file, staleEntries] of staleByFile) {
    const replacementFile = renameBySource.get(file)
    if (!acceptedFiles.has(file) && !replacementFile) {
      updateErrors.push(
        `--write would delete existing inventory controls from ${file}:\n${staleEntries
          .map((entry) => `  - ${entry.fingerprint}`)
          .join('\n')}\n` +
          (existsSync(resolve(absoluteRoot, file))
            ? '  the source file still exists; restore or review the changed controls'
            : `  rerun with --accept-removed-file=${file}`)
      )
      continue
    }
    if (existsSync(resolve(absoluteRoot, file))) {
      updateErrors.push(
        `cannot retire inventory controls from a source file that still exists: ${file}\n${staleEntries
          .map((entry) => `  - ${entry.fingerprint}`)
          .join('\n')}`
      )
      continue
    }
    if (replacementFile) {
      if (!existsSync(resolve(absoluteRoot, replacementFile))) {
        updateErrors.push(`rename destination does not exist: ${file} -> ${replacementFile}`)
        continue
      }
      if (existingEntries.some((entry) => entry.file === replacementFile)) {
        updateErrors.push(
          `rename destination was already inventoried before this write: ${replacementFile}`
        )
        continue
      }

      const replacementFingerprints = new Set(
        candidates
          .filter((candidate) => candidate.file === replacementFile)
          .map((candidate) => portableFingerprint(candidate, replacementFile))
      )
      const lostEntries = staleEntries.filter(
        (entry) => !replacementFingerprints.has(portableFingerprint(entry, file))
      )
      if (lostEntries.length > 0) {
        updateErrors.push(
          `rename ${file} -> ${replacementFile} would lose inventoried controls (${lostEntries.length}):\n${lostEntries
            .map((entry) => `  - ${entry.fingerprint}`)
            .join('\n')}`
        )
      }
    } else {
      const retiredPortables = staleEntries.map((entry) => portableFingerprint(entry, file))
      const disguiseHits = []
      for (const [newFile, portables] of portableByNewFile) {
        const matched = retiredPortables.filter((portable) => portables.has(portable))
        if (matched.length > 0) disguiseHits.push({ newFile, matched })
      }
      if (disguiseHits.length > 0) {
        updateErrors.push(
          `--accept-removed-file=${file} looks like a rename, not a deletion:\n${disguiseHits
            .map(
              ({ newFile, matched }) =>
                `  - retired controls reappear in ${newFile}:\n${matched
                  .map((portable) => `      ${portable}`)
                  .join('\n')}`
            )
            .join('\n')}\n` +
            `  rerun with --rename-file=${file}:<new-file> so the controls are reconciled, not retired`
        )
      }
    }
  }
  if (updateErrors.length > 0) {
    throw new Error(updateErrors.join('\n\n'))
  }

  const acceptedRetirements = Array.from(acceptedFiles, (file) => ({
    file,
    disposition: 'deleted',
    authorization: `--accept-removed-file=${file}`,
    fingerprints: staleByFile.get(file).map((entry) => entry.fingerprint),
  }))
  for (const [file, replacementFile] of renameBySource) {
    acceptedRetirements.push({
      file,
      disposition: 'renamed',
      replacementFile,
      authorization: `--rename-file=${file}:${replacementFile}`,
      fingerprints: staleByFile.get(file).map((entry) => entry.fingerprint),
    })
  }
  const sourceFileRetirements = mergeSourceFileRetirements(
    existingSourceFileRetirements,
    acceptedRetirements
  )
  const document = buildInventoryDocument(files, candidates, { existingEntries })
  const validationErrors = validateInventoryDocument(
    document,
    sourceFileRetirements,
    absoluteRoot,
    files,
    candidates
  )
  if (validationErrors.length > 0) {
    throw new Error(`refusing to write an invalid inventory:\n${validationErrors.join('\n\n')}`)
  }

  const prettierConfig = (await resolveConfig(absoluteInventory)) || {}
  const retirementsPrettierConfig = (await resolveConfig(absoluteRetirements)) || {}
  const serialized = await format(JSON.stringify(document), {
    ...prettierConfig,
    filepath: absoluteInventory,
    parser: 'json',
  })
  const serializedRetirements = await format(JSON.stringify(sourceFileRetirements), {
    ...retirementsPrettierConfig,
    filepath: absoluteRetirements,
    parser: 'json',
  })
  writeFileSync(absoluteInventory, serialized)
  writeFileSync(absoluteRetirements, serializedRetirements)
  return { ...document, sourceFileRetirements }
}

function isDirectExecution() {
  const invokedPath = process.argv[1]
  return Boolean(invokedPath) && import.meta.url === pathToFileURL(resolve(invokedPath)).href
}

if (isDirectExecution()) {
  try {
    const acceptedRemovedFiles = process.argv
      .slice(2)
      .filter((argument) => argument.startsWith('--accept-removed-file='))
      .map((argument) => argument.slice('--accept-removed-file='.length))
    const renamedFiles = process.argv
      .slice(2)
      .filter((argument) => argument.startsWith('--rename-file='))
      .map((argument) => {
        const specification = argument.slice('--rename-file='.length)
        const separator = specification.indexOf(':')
        if (separator <= 0 || separator === specification.length - 1) {
          throw new Error(`--rename-file must use old-path:new-path: ${specification}`)
        }
        return {
          from: specification.slice(0, separator),
          to: specification.slice(separator + 1),
        }
      })
    if (process.argv.includes('--write')) {
      const document = await writeInventory({ acceptedRemovedFiles, renamedFiles })
      console.log(
        `[global-tap-target inventory] wrote ${document.entries.length} candidates from ${document.baseline.reachableFiles} reachable files`
      )
    } else if (acceptedRemovedFiles.length > 0 || renamedFiles.length > 0) {
      throw new Error('--accept-removed-file and --rename-file require --write')
    } else {
      const result = await checkGlobalTapTargetInventory()
      const jsxCount = result.candidates.filter((candidate) => candidate.syntax === 'jsx').length
      const createElementCount = result.candidates.length - jsxCount
      console.log(
        `[global-tap-target inventory] PASS ${result.candidates.length} candidates (${jsxCount} JSX, ${createElementCount} createElement) across ${result.files.length} reachable files`
      )
    }
  } catch (error) {
    console.error(`[global-tap-target inventory] FAIL\n${error?.message || error}`)
    process.exitCode = 1
  }
}
