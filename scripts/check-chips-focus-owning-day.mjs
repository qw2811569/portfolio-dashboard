// #1386: the §3 focus card's day must be a trading day, and collect-chips must judge the
// day before it loads or writes anything. Syntactic anchors only; the runtime witnesses run
// in the same npm gate.
import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMainModule } from './lib/is-main-module.mjs'

const FIELD = 'focusSeriesByPortfolio'
const COLLECTOR = 'collectChipsSnapshots'
const PRODUCER = 'api/cron/collect-chips.js'
const OWNERS = new Map([
  ['api/_lib/chips/focus-owning-day.js', 'the single reader, checks the owning day'],
  [PRODUCER, 'the producer, behind the closed-day gate below'],
  ['scripts/check-chips-focus-owning-day.mjs', 'this gate'],
])
const READER = 'api/chips-overview.js'
// Handler-local aliases and the real names behind them.
const PRODUCER_WORK = new Set([
  'loadTrackedStocksImpl',
  'loadTrackedStocks',
  'loadTrackedStocksWithFallback',
  'collectChipsSnapshots',
  'computeFocusImpl',
  'computeFocusSeriesByPortfolio',
  'buildSectorFlowImpl',
  'buildSectorFlow',
  'patchImpl',
  'patchChipsSnapshot',
  'writeChipsCoreSnapshotCas',
  'pruneOldChipsSnapshots',
])
const CLOSED_DAY_CALL = 'provenClosedMarketStatus'

const parse = (path, text) =>
  ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.JSX : ts.ScriptKind.JS
  )
const walk = (node, visit) => {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}
const isCallTo = (node, name) =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name
/** Identifier or string tokens named `name`; comments do not count. */
const tokens = (source, name) => {
  const found = []
  walk(source, (node) => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === name)
      found.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)
  })
  return found
}

const UNCONDITIONAL = new Set([
  ts.SyntaxKind.Block,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.AwaitExpression,
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.VariableDeclarationList,
  ts.SyntaxKind.VariableStatement,
])
/** Whether `node` runs on every call of `handler`, inside the cron lock's own callback. */
function isUnconditional(node, handler) {
  for (let child = node, parent = node.parent; child !== handler; child = parent) {
    parent = child.parent
    if (parent === handler || UNCONDITIONAL.has(parent.kind)) continue
    if (ts.isTryStatement(parent) && parent.tryBlock === child) continue
    if (
      (ts.isArrowFunction(parent) || ts.isFunctionExpression(parent)) &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression.getText() === 'withCronLockImpl'
    )
      continue
    return false
  }
  return true
}

/** The identifier a collector call passes as `date`, or null when it cannot be read off. */
function collectorDay(call) {
  const [argument] = call.arguments
  if (!argument || !ts.isObjectLiteralExpression(argument)) return null
  if (argument.properties.some((property) => ts.isSpreadAssignment(property))) return null
  const dates = argument.properties.filter((property) => property.name?.getText() === 'date')
  if (dates.length !== 1) return null
  if (ts.isShorthandPropertyAssignment(dates[0])) return 'date'
  return ts.isPropertyAssignment(dates[0]) && ts.isIdentifier(dates[0].initializer)
    ? dates[0].initializer.text
    : null
}

/**
 * The one accepted shape, so that the judged day is the day every collector call writes:
 * `const D = …`, `const V = provenClosedMarketStatus(D)`, then an unconditional `if (V)` (or
 * `V !== null`) whose branch returns, and `collectChipsSnapshots({ date: D })` each time.
 */
function findClosedDayGate(handler) {
  const consts = new Set()
  const declared = new Map()
  const verdicts = new Map()
  const collectorDays = []
  walk(handler, (node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    )
      declared.set(node.name.text, (declared.get(node.name.text) ?? 0) + 1)
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.parent.flags & ts.NodeFlags.Const
    ) {
      consts.add(node.name.text)
      const [day, ...rest] = node.initializer?.arguments ?? []
      if (
        node.initializer &&
        isCallTo(node.initializer, CLOSED_DAY_CALL) &&
        day &&
        ts.isIdentifier(day) &&
        rest.length === 0
      )
        verdicts.set(node.name.text, day.text)
    }
    if (isCallTo(node, COLLECTOR)) collectorDays.push(collectorDay(node))
  })
  const judgesWrittenDay = (node) => {
    if (!ts.isIdentifier(node) || !verdicts.has(node.text)) return false
    const day = verdicts.get(node.text)
    return (
      consts.has(day) &&
      declared.get(day) === 1 && // a shadowing declaration would be another day
      declared.get(node.text) === 1 &&
      collectorDays.length > 0 &&
      collectorDays.every((written) => written === day)
    )
  }
  const isCondition = (node) =>
    judgesWrittenDay(node) ||
    (ts.isBinaryExpression(node) &&
      [ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        node.operatorToken.kind
      ) &&
      judgesWrittenDay(node.left) &&
      node.right.kind === ts.SyntaxKind.NullKeyword)
  let gate = null
  walk(handler, (node) => {
    if (gate || !ts.isIfStatement(node) || !isCondition(node.expression)) return
    const last = ts.isBlock(node.thenStatement)
      ? node.thenStatement.statements.at(-1)
      : node.thenStatement
    if (last && ts.isReturnStatement(last) && isUnconditional(node, handler)) gate = node
  })
  return gate
}

/** @param {{ files: string[], read: (path: string) => string }} input */
export function inspectFocusOwningDay({ files, read }) {
  const failures = []
  for (const path of files) {
    if (OWNERS.has(path)) continue
    const text = read(path)
    if (!text.includes(FIELD) && !text.includes(COLLECTOR)) continue
    const source = parse(path, text)
    for (const line of tokens(source, FIELD))
      failures.push(`${path}:${line} reads ${FIELD} outside focus-owning-day.js`)
    for (const line of tokens(source, COLLECTOR))
      failures.push(`${path}:${line} reaches ${COLLECTOR} past the handler's closed-day gate`)
  }

  let selects = false
  walk(parse(READER, read(READER)), (node) => {
    if (isCallTo(node, 'selectFocusForOwningDay')) selects = true
  })
  if (!selects) failures.push(`${READER}: focus is not selected through focus-owning-day.js`)

  let handler = null
  const collectorTokens = []
  walk(parse(PRODUCER, read(PRODUCER)), (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'handleCollectChips') handler = node
    if (ts.isIdentifier(node) && node.text === COLLECTOR) collectorTokens.push(node)
  })
  if (!handler) return [...failures, `${PRODUCER}: handleCollectChips not found`]
  const gate = findClosedDayGate(handler)
  if (!gate) return [...failures, `${PRODUCER}: no closed-day gate for every written day`]
  walk(handler, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      PRODUCER_WORK.has(node.expression.text) &&
      node.pos < gate.end
    )
      failures.push(`${PRODUCER}: ${node.expression.text} runs before the closed-day gate`)
  })
  for (const token of collectorTokens) {
    const declares = ts.isFunctionDeclaration(token.parent) && token.parent.name === token
    const calledByHandler =
      ts.isCallExpression(token.parent) &&
      token.parent.expression === token &&
      token.pos > handler.pos &&
      token.end < handler.end
    if (!declares && !calledByHandler)
      failures.push(`${PRODUCER}: ${COLLECTOR} is used outside handleCollectChips`)
  }
  return failures
}

export const productionFiles = () =>
  execFileSync('git', ['ls-files', '--', 'api', 'src', 'scripts', 'agent-bridge-standalone'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((path) => /\.(?:c|m)?jsx?$/u.test(path) && !/\.test\./u.test(path))

if (isMainModule(import.meta.url)) {
  const failures = inspectFocusOwningDay({
    files: productionFiles(),
    read: (path) => readFileSync(path, 'utf8'),
  })
  for (const failure of failures) console.error(failure)
  if (failures.length) process.exitCode = 1
  else console.log('chips focus owning day: structural anchors PASS (runtime witnesses follow)')
}
