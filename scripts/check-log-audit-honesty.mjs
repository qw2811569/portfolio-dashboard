// @ts-check

/**
 * Log audit honesty gate.
 *
 * What this gate proves:
 * - the visible 80-row page is requested with an N+1 probe and sliced back to 80;
 * - the 81st-row signal directly feeds `hasMore`, which directly feeds `degraded`;
 * - the canonical degraded flag is passed to `deriveLogCountStats`;
 * - yearless rows are rejected into `undatedCount`, which is returned and
 *   directly wired to the reviewed date-coverage copy;
 * - the count formatter and the named LogPanel aggregate consumers keep their
 *   reviewed degraded branches wired to that flag;
 * - the hero distinguishes complete, truncated, date-unknown, and combined
 *   coverage states.
 *
 * The checks below inspect the JSX/JavaScript AST. They do not pass merely
 * because disconnected strings or identifiers remain somewhere in the file.
 *
 * What this gate does NOT prove is printed as KNOWN GAP output on every run.
 * Keep the success message inside this bounded contract.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import ts from 'typescript'

export const SOURCE_PATH = 'src/components/log/LogPanel.jsx'

export const LOG_AUDIT_HONESTY_KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'G1',
    summary:
      'This bounded same-file AST check proves direct wiring and reviewed branches, not arbitrary interprocedural or runtime semantics; behavioral Vitest owns those guarantees.',
  }),
  Object.freeze({
    id: 'G2',
    summary:
      'The gate inventories the named aggregate consumers in LogPanel.jsx; a brand-new consumer in another file requires a consumer-scan and an explicit contract addition.',
  }),
  Object.freeze({
    id: 'G3',
    summary:
      'A backend cap below the requested N+1 limit, or incorrect backend hasMore/summary metadata, is not observable from this frontend static gate.',
  }),
])

/**
 * @param {ts.Expression} expression
 * @returns {ts.Expression}
 */
function unwrapExpression(expression) {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/**
 * @param {ts.PropertyName | ts.BindingName | undefined} name
 * @returns {string | null}
 */
function propertyNameText(name) {
  if (!name) return null
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return null
}

/**
 * @param {ts.Expression | undefined} expression
 * @returns {string | null}
 */
function expressionPath(expression) {
  if (!expression) return null
  const current = unwrapExpression(expression)
  if (ts.isIdentifier(current)) return current.text
  if (ts.isPropertyAccessExpression(current)) {
    const owner = expressionPath(current.expression)
    return owner ? `${owner}.${current.name.text}` : null
  }
  return null
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {string} expected
 * @returns {boolean}
 */
function isPath(expression, expected) {
  return expressionPath(expression) === expected
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {string} expected
 * @returns {boolean}
 */
function isStringValue(expression, expected) {
  if (!expression) return false
  const current = unwrapExpression(expression)
  return (
    (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) &&
    current.text === expected
  )
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {number} expected
 * @returns {boolean}
 */
function isNumericValue(expression, expected) {
  if (!expression) return false
  const current = unwrapExpression(expression)
  return ts.isNumericLiteral(current) && Number(current.text) === expected
}

/**
 * @param {ts.Expression} expression
 * @param {ts.SyntaxKind} operator
 * @returns {ts.Expression[]}
 */
function flattenBinaryOperands(expression, operator) {
  const current = unwrapExpression(expression)
  if (ts.isBinaryExpression(current) && current.operatorToken.kind === operator) {
    return [
      ...flattenBinaryOperands(current.left, operator),
      ...flattenBinaryOperands(current.right, operator),
    ]
  }
  return [current]
}

/**
 * @param {ts.Expression | undefined} expression
 * @returns {ts.Expression | null}
 */
function booleanArgument(expression) {
  if (!expression) return null
  const current = unwrapExpression(expression)
  if (
    ts.isCallExpression(current) &&
    isPath(current.expression, 'Boolean') &&
    current.arguments.length === 1
  ) {
    return current.arguments[0]
  }
  return current
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {string} leftPath
 * @param {ts.SyntaxKind} operator
 * @param {string | number} right
 * @returns {boolean}
 */
function isBinaryContract(expression, leftPath, operator, right) {
  if (!expression) return false
  const current = unwrapExpression(expression)
  if (!ts.isBinaryExpression(current) || current.operatorToken.kind !== operator) return false
  if (!isPath(current.left, leftPath)) return false
  return typeof right === 'number'
    ? isNumericValue(current.right, right)
    : isPath(current.right, right) || isStringValue(current.right, right)
}

/**
 * @param {ts.ObjectLiteralExpression} objectLiteral
 * @param {string} key
 * @returns {ts.Expression | null}
 */
function objectPropertyInitializer(objectLiteral, key) {
  for (const property of objectLiteral.properties) {
    if (ts.isPropertyAssignment(property) && propertyNameText(property.name) === key) {
      return property.initializer
    }
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === key) {
      return property.name
    }
  }
  return null
}

/**
 * @param {ts.Expression | undefined} expression
 * @returns {ts.ObjectLiteralExpression | null}
 */
function asObjectLiteral(expression) {
  if (!expression) return null
  const current = unwrapExpression(expression)
  return ts.isObjectLiteralExpression(current) ? current : null
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {string} callee
 * @param {string[]} argumentPaths
 * @returns {boolean}
 */
function isCallWithPaths(expression, callee, argumentPaths) {
  if (!expression) return false
  const current = unwrapExpression(expression)
  return (
    ts.isCallExpression(current) &&
    isPath(current.expression, callee) &&
    argumentPaths.every((path, index) => isPath(current.arguments[index], path))
  )
}

/**
 * @param {ts.Expression | undefined} expression
 * @param {string} prefix
 * @param {string} valuePath
 * @param {string} [suffix]
 * @returns {boolean}
 */
function isSingleValueTemplate(expression, prefix, valuePath, suffix = '') {
  if (!expression) return false
  const current = unwrapExpression(expression)
  return (
    ts.isTemplateExpression(current) &&
    current.head.text === prefix &&
    current.templateSpans.length === 1 &&
    isPath(current.templateSpans[0].expression, valuePath) &&
    current.templateSpans[0].literal.text === suffix
  )
}

/**
 * @param {ts.JsxAttributes} attributes
 * @param {string} name
 * @returns {ts.Expression | null}
 */
function jsxAttributeExpression(attributes, name) {
  for (const property of attributes.properties) {
    if (!ts.isJsxAttribute(property) || propertyNameText(property.name) !== name) continue
    if (!property.initializer) return null
    if (ts.isStringLiteral(property.initializer)) return property.initializer
    if (ts.isJsxExpression(property.initializer)) return property.initializer.expression ?? null
  }
  return null
}

/**
 * @param {ts.JsxElement | ts.JsxSelfClosingElement} node
 * @returns {ts.JsxAttributes}
 */
function jsxAttributes(node) {
  return ts.isJsxElement(node) ? node.openingElement.attributes : node.attributes
}

/**
 * @param {ts.JsxElement | ts.JsxSelfClosingElement} node
 * @returns {string | null}
 */
function jsxTagName(node) {
  const tag = ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName
  return ts.isIdentifier(tag) ? tag.text : null
}

/**
 * @typedef {{
 *   variables: Map<string, ts.Expression[]>,
 *   functions: Map<string, ts.FunctionDeclaration>,
 *   declarations: ts.VariableDeclaration[],
 *   calls: ts.CallExpression[],
 *   jsx: Array<ts.JsxElement | ts.JsxSelfClosingElement>,
 *   conditionals: ts.ConditionalExpression[],
 * }} SourceIndex
 */

/**
 * @param {ts.SourceFile} sourceFile
 * @returns {SourceIndex}
 */
function buildSourceIndex(sourceFile) {
  /** @type {SourceIndex} */
  const index = {
    variables: new Map(),
    functions: new Map(),
    declarations: [],
    calls: [],
    jsx: [],
    conditionals: [],
  }

  const visit = (/** @type {ts.Node} */ node) => {
    if (ts.isVariableDeclaration(node)) index.declarations.push(node)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const current = index.variables.get(node.name.text) ?? []
      current.push(node.initializer)
      index.variables.set(node.name.text, current)
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      index.functions.set(node.name.text, node)
    }
    if (ts.isCallExpression(node)) index.calls.push(node)
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) index.jsx.push(node)
    if (ts.isConditionalExpression(node)) index.conditionals.push(node)
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return index
}

/**
 * @param {SourceIndex} index
 * @param {string} name
 * @param {(expression: ts.Expression) => boolean} predicate
 * @returns {boolean}
 */
function hasVariable(index, name, predicate) {
  return (index.variables.get(name) ?? []).some(predicate)
}

/**
 * @param {SourceIndex} index
 * @param {string} name
 * @returns {ts.CallExpression[]}
 */
function callsNamed(index, name) {
  return index.calls.filter((call) => isPath(call.expression, name))
}

/**
 * @param {SourceIndex} index
 * @param {string} label
 * @returns {ts.JsxSelfClosingElement | null}
 */
function statCellByLabel(index, label) {
  for (const node of index.jsx) {
    if (!ts.isJsxSelfClosingElement(node) || jsxTagName(node) !== 'StatCell') continue
    if (isStringValue(jsxAttributeExpression(node.attributes, 'label') ?? undefined, label)) {
      return node
    }
  }
  return null
}

/**
 * @param {ts.Expression | null} expression
 * @param {string} conditionPath
 * @param {string} whenTrue
 * @param {string} whenFalse
 * @returns {boolean}
 */
function isConditionalStrings(expression, conditionPath, whenTrue, whenFalse) {
  if (!expression) return false
  const current = unwrapExpression(expression)
  return (
    ts.isConditionalExpression(current) &&
    isPath(current.condition, conditionPath) &&
    isStringValue(current.whenTrue, whenTrue) &&
    isStringValue(current.whenFalse, whenFalse)
  )
}

/**
 * @param {string} source
 * @returns {{ checked: number, failures: string[] }}
 */
export function analyzeLogAuditHonesty(source) {
  const sourceFile = ts.createSourceFile(
    SOURCE_PATH,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JSX
  )
  const index = buildSourceIndex(sourceFile)

  const visibleLimitIs80 = hasVariable(index, 'LOG_AUDIT_VISIBLE_LIMIT', (expression) =>
    isNumericValue(expression, 80)
  )
  const requestLimitIsNPlusOne = hasVariable(index, 'LOG_AUDIT_REQUEST_LIMIT', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      isPath(current.left, 'LOG_AUDIT_VISIBLE_LIMIT') &&
      isNumericValue(current.right, 1)
    )
  })
  const buildUrl = index.functions.get('buildTradeAuditUrl')
  const requestUsesNPlusOne =
    buildUrl?.parameters.length === 2 &&
    isPath(buildUrl.parameters[1].initializer, 'LOG_AUDIT_REQUEST_LIMIT')
  const responseSlicesVisiblePage = hasVariable(index, 'entries', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      isPath(current.expression.expression, 'rawAuditEntries') &&
      current.expression.name.text === 'slice' &&
      isNumericValue(current.arguments[0], 0) &&
      isPath(current.arguments[1], 'LOG_AUDIT_VISIBLE_LIMIT')
    )
  })
  const hasMoreConsumesNPlusOne = hasVariable(index, 'hasMore', (expression) => {
    const argument = booleanArgument(expression)
    if (!argument) return false
    return flattenBinaryOperands(argument, ts.SyntaxKind.BarBarToken).some((operand) =>
      isBinaryContract(
        operand,
        'rawAuditEntries.length',
        ts.SyntaxKind.GreaterThanToken,
        'LOG_AUDIT_VISIBLE_LIMIT'
      )
    )
  })
  const degradedConsumesHasMore = hasVariable(index, 'degraded', (expression) => {
    const argument = booleanArgument(expression)
    if (!argument) return false
    return flattenBinaryOperands(argument, ts.SyntaxKind.BarBarToken).some((operand) =>
      isPath(operand, 'hasMore')
    )
  })
  const readyPayloadStoresSignals = callsNamed(index, 'setAuditPayload').some((call) => {
    const payload = asObjectLiteral(call.arguments[0])
    return (
      payload &&
      isPath(objectPropertyInitializer(payload, 'hasMore') ?? undefined, 'hasMore') &&
      isPath(objectPropertyInitializer(payload, 'degraded') ?? undefined, 'degraded')
    )
  })
  const canonicalDegradedFlag = hasVariable(index, 'auditDataDegraded', (expression) => {
    const operands = flattenBinaryOperands(expression, ts.SyntaxKind.AmpersandAmpersandToken)
    return (
      operands.some((operand) => isPath(operand, 'auditPayloadMatchesPortfolio')) &&
      operands.some((operand) => isPath(operand, 'auditPayload.degraded'))
    )
  })
  const canonicalHasMoreFlag = hasVariable(index, 'auditHasMore', (expression) => {
    const operands = flattenBinaryOperands(expression, ts.SyntaxKind.AmpersandAmpersandToken)
    return (
      operands.some((operand) => isPath(operand, 'auditPayloadMatchesPortfolio')) &&
      operands.some((operand) => isPath(operand, 'auditPayload.hasMore'))
    )
  })
  const statsReceiveCanonicalDegraded = callsNamed(index, 'deriveLogCountStats').some((call) => {
    const options = asObjectLiteral(call.arguments[3])
    return (
      isPath(call.arguments[0], 'items') &&
      isPath(call.arguments[2], 'activeAuditSummary') &&
      options &&
      isPath(objectPropertyInitializer(options, 'degraded') ?? undefined, 'auditDataDegraded')
    )
  })
  const yearlessRowsFeedUndatedCount = (() => {
    const statsFunction = index.functions.get('deriveLogCountStats')
    if (!statsFunction?.body) return false
    let matched = false
    const visit = (/** @type {ts.Node} */ node) => {
      if (matched) return
      if (ts.isIfStatement(node)) {
        const condition = unwrapExpression(node.expression)
        const rejectedCall =
          ts.isPrefixUnaryExpression(condition) &&
          condition.operator === ts.SyntaxKind.ExclamationToken
            ? unwrapExpression(condition.operand)
            : null
        const testedPattern =
          rejectedCall !== null &&
          ts.isCallExpression(rejectedCall) &&
          ts.isPropertyAccessExpression(rejectedCall.expression) &&
          rejectedCall.expression.name.text === 'test'
            ? unwrapExpression(rejectedCall.expression.expression)
            : null
        const rejectsYearlessSourceDate =
          rejectedCall !== null &&
          ts.isCallExpression(rejectedCall) &&
          ts.isPropertyAccessExpression(rejectedCall.expression) &&
          rejectedCall.expression.name.text === 'test' &&
          testedPattern !== null &&
          ts.isRegularExpressionLiteral(testedPattern) &&
          testedPattern.text === '/^\\d{4}[/-]/u' &&
          rejectedCall.arguments.length === 1 &&
          isPath(rejectedCall.arguments[0], 'sourceDate')
        const rejectedBlock = ts.isBlock(node.thenStatement) ? node.thenStatement : null
        const incrementsUndatedCount =
          rejectedBlock?.statements.some((statement) => {
            if (!ts.isExpressionStatement(statement)) return false
            const expression = unwrapExpression(statement.expression)
            return (
              ts.isBinaryExpression(expression) &&
              expression.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken &&
              isPath(expression.left, 'undatedCount') &&
              isNumericValue(expression.right, 1)
            )
          }) ?? false
        const exitsCurrentItem =
          rejectedBlock?.statements.some(
            (statement) => ts.isReturnStatement(statement) && !statement.expression
          ) ?? false

        if (rejectsYearlessSourceDate && incrementsUndatedCount && exitsCurrentItem) {
          matched = true
          return
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(statsFunction.body)
    return matched
  })()
  const statsReturnUndatedCount = (() => {
    const statsFunction = index.functions.get('deriveLogCountStats')
    if (!statsFunction?.body) return false
    let matched = false
    const visit = (/** @type {ts.Node} */ node) => {
      if (matched) return
      if (ts.isReturnStatement(node)) {
        const returned = asObjectLiteral(node.expression)
        if (
          returned &&
          isPath(objectPropertyInitializer(returned, 'undatedCount') ?? undefined, 'undatedCount')
        ) {
          matched = true
          return
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(statsFunction.body)
    return matched
  })()
  const logPanelConsumesUndatedCount = index.declarations.some((declaration) => {
    if (!ts.isObjectBindingPattern(declaration.name) || !declaration.initializer) return false
    const initializer = unwrapExpression(declaration.initializer)
    if (
      !ts.isCallExpression(initializer) ||
      !isPath(initializer.expression, 'deriveLogCountStats')
    ) {
      return false
    }
    return declaration.name.elements.some(
      (element) =>
        ts.isIdentifier(element.name) &&
        element.name.text === 'undatedCount' &&
        (!element.propertyName || propertyNameText(element.propertyName) === 'undatedCount')
    )
  })
  const hasUndatedRecordsUsesCount = hasVariable(index, 'hasUndatedRecords', (expression) =>
    isBinaryContract(expression, 'undatedCount', ts.SyntaxKind.GreaterThanToken, 0)
  )
  const countCoverageCopyDistinguishesReasons = hasVariable(
    index,
    'countCoverageSub',
    (expression) => {
      const truncated = unwrapExpression(expression)
      if (
        !ts.isConditionalExpression(truncated) ||
        !isPath(truncated.condition, 'auditDataDegraded')
      ) {
        return false
      }
      const truncatedCoverage = unwrapExpression(truncated.whenTrue)
      const completeCoverage = unwrapExpression(truncated.whenFalse)
      return (
        ts.isConditionalExpression(truncatedCoverage) &&
        isPath(truncatedCoverage.condition, 'hasUndatedRecords') &&
        isStringValue(truncatedCoverage.whenTrue, '只計已載入、日期明確的紀錄') &&
        isStringValue(truncatedCoverage.whenFalse, '只計目前載入紀錄') &&
        ts.isConditionalExpression(completeCoverage) &&
        isPath(completeCoverage.condition, 'hasUndatedRecords') &&
        isSingleValueTemplate(completeCoverage.whenTrue, '另有 ', 'undatedCount', ' 筆日期不明') &&
        isStringValue(completeCoverage.whenFalse, '')
      )
    }
  )
  const statsUseDegradedInput = hasVariable(index, 'localCountsAreComplete', (expression) => {
    const operands = flattenBinaryOperands(expression, ts.SyntaxKind.AmpersandAmpersandToken)
    return operands.some((operand) => {
      const current = unwrapExpression(operand)
      return (
        ts.isPrefixUnaryExpression(current) &&
        current.operator === ts.SyntaxKind.ExclamationToken &&
        isPath(current.operand, 'degraded')
      )
    })
  })
  const countFormatterUsesStatus = (() => {
    const formatter = index.functions.get('formatCountForCoverage')
    if (!formatter?.body) return false
    let matched = false
    const visit = (/** @type {ts.Node} */ node) => {
      if (matched) return
      if (ts.isReturnStatement(node) && node.expression) {
        const current = unwrapExpression(node.expression)
        if (
          ts.isConditionalExpression(current) &&
          isBinaryContract(
            current.condition,
            'status',
            ts.SyntaxKind.EqualsEqualsEqualsToken,
            'degraded'
          ) &&
          isSingleValueTemplate(current.whenTrue, '至少 ', 'value') &&
          isCallWithPaths(current.whenFalse, 'String', ['value'])
        ) {
          matched = true
          return
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(formatter.body)
    return matched
  })()

  const yearStat = statCellByLabel(index, '今年總筆數')
  const yearStatConsumesCoverage =
    yearStat !== null &&
    isCallWithPaths(
      jsxAttributeExpression(yearStat.attributes, 'value') ?? undefined,
      'formatCountForCoverage',
      ['yearTotal', 'yearTotalStatus']
    ) &&
    isPath(jsxAttributeExpression(yearStat.attributes, 'sub') ?? undefined, 'yearCountSub') &&
    isPath(jsxAttributeExpression(yearStat.attributes, 'quality') ?? undefined, 'yearTotalStatus')
  const yearCountUsesCoverageReason = hasVariable(index, 'yearCountSub', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isBinaryContract(
        current.condition,
        'yearTotalStatus',
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        'degraded'
      ) &&
      isPath(current.whenTrue, 'countCoverageSub') &&
      isStringValue(current.whenFalse, '')
    )
  })
  const monthStat = statCellByLabel(index, '本月')
  const monthStatConsumesCoverage =
    monthStat !== null &&
    isCallWithPaths(
      jsxAttributeExpression(monthStat.attributes, 'value') ?? undefined,
      'formatCountForCoverage',
      ['monthTotal', 'monthTotalStatus']
    ) &&
    isPath(jsxAttributeExpression(monthStat.attributes, 'sub') ?? undefined, 'monthDeltaText') &&
    isPath(jsxAttributeExpression(monthStat.attributes, 'quality') ?? undefined, 'monthTotalStatus')
  const monthDeltaSuppressesComparison = hasVariable(index, 'monthDeltaText', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isBinaryContract(
        current.condition,
        'monthDeltaStatus',
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        'degraded'
      ) &&
      isPath(current.whenTrue, 'countCoverageSub')
    )
  })
  const aggregateQualityUsesDegraded = hasVariable(index, 'aggregateQuality', (expression) =>
    isConditionalStrings(expression, 'auditDataDegraded', 'degraded', 'ok')
  )
  const realizedDegradedUsesOwnerSync = hasVariable(index, 'realizedDegraded', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isPath(current.condition, 'useOwnerLocalTradeLog') &&
      isPath(current.whenTrue, 'ownerListsUnsynced') &&
      isPath(current.whenFalse, 'auditDataDegraded')
    )
  })
  const realizedQualityUsesDegraded =
    realizedDegradedUsesOwnerSync &&
    hasVariable(index, 'realizedQuality', (expression) =>
      isConditionalStrings(expression, 'realizedDegraded', 'degraded', 'ok')
    )
  const realizedHidesPartialTotal = hasVariable(index, 'realizedPresentation', (expression) => {
    const current = unwrapExpression(expression)
    if (!ts.isConditionalExpression(current) || !isPath(current.condition, 'realizedDegraded')) {
      return false
    }
    const degradedPresentation = asObjectLiteral(current.whenTrue)
    return (
      degradedPresentation !== null &&
      isStringValue(objectPropertyInitializer(degradedPresentation, 'value') ?? undefined, '—')
    )
  })
  const realizedStat = statCellByLabel(index, '累積實現損益')
  const realizedStatConsumesQuality =
    realizedStat !== null &&
    isPath(
      jsxAttributeExpression(realizedStat.attributes, 'value') ?? undefined,
      'realizedPresentation.value'
    ) &&
    isPath(
      jsxAttributeExpression(realizedStat.attributes, 'quality') ?? undefined,
      'realizedQuality'
    ) &&
    realizedQualityUsesDegraded
  const syncReceivesCanonicalDegraded = callsNamed(index, 'resolveSyncPresentation').some(
    (call) => {
      const options = asObjectLiteral(call.arguments[0])
      return (
        options !== null &&
        isPath(objectPropertyInitializer(options, 'degraded') ?? undefined, 'auditDataDegraded') &&
        isPath(objectPropertyInitializer(options, 'hasMore') ?? undefined, 'auditHasMore')
      )
    }
  )
  const syncStat = statCellByLabel(index, '後台同步')
  const syncStatConsumesQuality =
    syncStat !== null &&
    isPath(
      jsxAttributeExpression(syncStat.attributes, 'value') ?? undefined,
      'syncPresentation.value'
    ) &&
    isPath(
      jsxAttributeExpression(syncStat.attributes, 'quality') ?? undefined,
      'syncPresentation.quality'
    )
  const buyLabelUsesLowerBound = hasVariable(index, 'buyCountLabel', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isPath(current.condition, 'auditDataDegraded') &&
      isSingleValueTemplate(current.whenTrue, '買 至少 ', 'buyCount')
    )
  })
  const sellLabelUsesLowerBound = hasVariable(index, 'sellCountLabel', (expression) => {
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isPath(current.condition, 'auditDataDegraded') &&
      isSingleValueTemplate(current.whenTrue, '賣 至少 ', 'sellCount')
    )
  })
  const tabsExposeAggregateQuality = index.jsx.some((node) => {
    const expression = jsxAttributeExpression(jsxAttributes(node), 'data-count-quality')
    if (!expression) return false
    const current = unwrapExpression(expression)
    return (
      ts.isConditionalExpression(current) &&
      isBinaryContract(current.condition, 'key', ts.SyntaxKind.EqualsEqualsEqualsToken, 'all') &&
      isStringValue(current.whenTrue, 'ok') &&
      isPath(current.whenFalse, 'aggregateQuality')
    )
  })
  const listSuffixReceivesQuality = callsNamed(index, 'resolveLogCountSuffix').some((call) => {
    const options = asObjectLiteral(call.arguments[0])
    return (
      options !== null &&
      isPath(objectPropertyInitializer(options, 'degraded') ?? undefined, 'auditDataDegraded') &&
      isPath(objectPropertyInitializer(options, 'hasMore') ?? undefined, 'auditHasMore')
    )
  })
  const visibleWarningUsesCanonicalDegraded = index.conditionals.some((conditional) => {
    if (!isPath(conditional.condition, 'auditDataDegraded')) return false
    let found = false
    const visit = (/** @type {ts.Node} */ node) => {
      if (found) return
      if (
        (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) &&
        jsxTagName(node) === 'SoftStateMessage' &&
        isStringValue(
          jsxAttributeExpression(jsxAttributes(node), 'state') ?? undefined,
          'degraded'
        ) &&
        isStringValue(
          jsxAttributeExpression(jsxAttributes(node), 'testId') ?? undefined,
          'trade-log-degraded'
        )
      ) {
        found = true
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(conditional.whenTrue)
    return found
  })
  const visibleDateWarningUsesUndatedCount = index.conditionals.some((conditional) => {
    if (!isPath(conditional.condition, 'hasUndatedRecords')) return false
    let found = false
    const visit = (/** @type {ts.Node} */ node) => {
      if (found) return
      if (
        ts.isJsxElement(node) &&
        jsxTagName(node) === 'SoftStateMessage' &&
        isStringValue(
          jsxAttributeExpression(jsxAttributes(node), 'state') ?? undefined,
          'degraded'
        ) &&
        isStringValue(
          jsxAttributeExpression(jsxAttributes(node), 'testId') ?? undefined,
          'trade-log-date-warning'
        ) &&
        node.children.some(
          (child) =>
            ts.isJsxExpression(child) &&
            isSingleValueTemplate(
              child.expression ?? undefined,
              '有 ',
              'undatedCount',
              ' 筆成交日期不明，暫未計入年度與月份統計。'
            )
        )
      ) {
        found = true
        return
      }
      ts.forEachChild(node, visit)
    }
    visit(conditional.whenTrue)
    return found
  })
  const heroTitleDistinguishesCoverage = hasVariable(index, 'heroTitle', (expression) => {
    const truncated = unwrapExpression(expression)
    if (
      !ts.isConditionalExpression(truncated) ||
      !isPath(truncated.condition, 'auditDataDegraded')
    ) {
      return false
    }
    const truncatedTitles = unwrapExpression(truncated.whenTrue)
    const completeTitles = unwrapExpression(truncated.whenFalse)
    return (
      ts.isConditionalExpression(truncatedTitles) &&
      isPath(truncatedTitles.condition, 'hasUndatedRecords') &&
      isStringValue(truncatedTitles.whenTrue, '先看近期成交，部分日期也待確認。') &&
      isStringValue(truncatedTitles.whenFalse, '先看近期成交，更早紀錄尚未列入。') &&
      ts.isConditionalExpression(completeTitles) &&
      isPath(completeTitles.condition, 'hasUndatedRecords') &&
      isStringValue(completeTitles.whenTrue, '成交都在，部分日期待確認。') &&
      isStringValue(completeTitles.whenFalse, '所有成交，一覽到底。')
    )
  })
  const heroRendersReviewedTitle = index.jsx.some((node) => {
    if (!ts.isJsxElement(node) || jsxTagName(node) !== 'h2') return false
    if (
      !isStringValue(
        jsxAttributeExpression(node.openingElement.attributes, 'className') ?? undefined,
        'trade-log-title'
      )
    ) {
      return false
    }
    return node.children.some((child) => {
      if (!ts.isJsxExpression(child) || !child.expression) return false
      return isPath(child.expression, 'heroTitle')
    })
  })

  const contracts = [
    ['the visible audit limit remains 80', visibleLimitIs80],
    ['the request limit is the visible limit plus one', requestLimitIsNPlusOne],
    ['the audit URL defaults to the N+1 request limit', requestUsesNPlusOne],
    ['the N+1 response is sliced back to the visible page', responseSlicesVisiblePage],
    ['the 81st-row comparison directly feeds hasMore', hasMoreConsumesNPlusOne],
    ['hasMore directly feeds the ready-state degraded flag', degradedConsumesHasMore],
    ['the ready audit payload stores hasMore and degraded together', readyPayloadStoresSignals],
    ['the active payload exposes the canonical degraded flag', canonicalDegradedFlag],
    ['the active payload exposes the canonical has-more flag', canonicalHasMoreFlag],
    ['deriveLogCountStats receives the canonical degraded flag', statsReceiveCanonicalDegraded],
    [
      'deriveLogCountStats rejects yearless sourceDate into undatedCount',
      yearlessRowsFeedUndatedCount,
    ],
    ['deriveLogCountStats returns undatedCount for consumers', statsReturnUndatedCount],
    ['LogPanel consumes undatedCount from deriveLogCountStats', logPanelConsumesUndatedCount],
    ['the date-coverage flag is derived from undatedCount', hasUndatedRecordsUsesCount],
    [
      'count sub-label copy distinguishes truncation from unknown dates',
      countCoverageCopyDistinguishesReasons,
    ],
    [
      'deriveLogCountStats uses its degraded input to reject complete local counts',
      statsUseDegradedInput,
    ],
    ['formatCountForCoverage renders degraded values as lower bounds', countFormatterUsesStatus],
    ['the year stat consumes count value and quality together', yearStatConsumesCoverage],
    ['the year stat explains its active coverage reason', yearCountUsesCoverageReason],
    ['the month stat consumes count value and quality together', monthStatConsumesCoverage],
    ['month comparison copy is suppressed for degraded counts', monthDeltaSuppressesComparison],
    ['aggregate quality follows the canonical degraded flag', aggregateQualityUsesDegraded],
    ['partial cumulative realized P&L is hidden', realizedHidesPartialTotal],
    ['the realized-P&L stat consumes aggregate quality', realizedStatConsumesQuality],
    ['sync presentation receives degraded and has-more flags', syncReceivesCanonicalDegraded],
    ['the sync stat consumes sync quality', syncStatConsumesQuality],
    ['the buy tab renders a degraded lower bound', buyLabelUsesLowerBound],
    ['the sell tab renders a degraded lower bound', sellLabelUsesLowerBound],
    ['buy and sell tabs expose aggregate count quality', tabsExposeAggregateQuality],
    ['the list suffix receives degraded and has-more flags', listSuffixReceivesQuality],
    [
      'the visible warning is gated by the canonical degraded flag',
      visibleWarningUsesCanonicalDegraded,
    ],
    ['the visible date warning consumes undatedCount', visibleDateWarningUsesUndatedCount],
    ['the hero title distinguishes all reviewed coverage states', heroTitleDistinguishesCoverage],
    ['the hero renders the reviewed coverage title', heroRendersReviewedTitle],
  ]
  const failures = contracts
    .filter(([, passed]) => !passed)
    .map(([label]) => `missing AST contract: ${label}`)

  return { checked: contracts.length, failures }
}

/**
 * @param {string} prefix
 * @param {(message: string) => void} log
 */
function printKnownGaps(prefix, log = console.log) {
  for (const gap of LOG_AUDIT_HONESTY_KNOWN_GAPS) {
    log(`[${prefix}] KNOWN GAP ${gap.id}: ${gap.summary}`)
  }
}

export function runLogAuditHonestyGate() {
  const source = readFileSync(resolve(process.cwd(), SOURCE_PATH), 'utf8')
  const result = analyzeLogAuditHonesty(source)

  if (result.failures.length > 0) {
    console.error(`Log audit honesty gate failed in ${SOURCE_PATH}:`)
    for (const failure of result.failures) console.error(`- ${failure}`)
    console.error(
      `[check-log-audit-honesty] SUMMARY: ${result.checked - result.failures.length}/${result.checked} bounded AST contracts verified.`
    )
    printKnownGaps('check-log-audit-honesty', console.error)
    return 1
  }

  console.log(
    `Log audit honesty gate passed: ${result.checked}/${result.checked} bounded AST contracts verify the direct N+1 → hasMore → degraded wiring, yearless-date rejection, and named LogPanel coverage consumers.`
  )
  printKnownGaps('check-log-audit-honesty')
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exit(runLogAuditHonestyGate())
}
