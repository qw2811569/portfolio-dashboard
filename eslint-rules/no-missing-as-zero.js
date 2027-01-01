// @ts-check

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-21 · docs/decisions/2026-06-21-deep-root-cause-fix.md · ROOT A;
// widened 2027-01-01 · PD-100 F1).
//
// Layer 1 (original ROOT-A):
//   Bans the `Number(x) || 0` / `parseFloat(x) || 0` / `parseInt(x) || 0` /
//   `Number(x) ?? 0` / `Number(x ?? 0)` family unconditionally.
//
// Layer 2 (PD-100 F1):
//   Bans missing-as-zero defaults (`?? 0`, `|| 0`, `{ field = 0 }`,
//   `typeof x === 'number' ? x : 0`, `Number.isFinite(x) ? x : 0`,
//   `toNumber(x) ?? 0`) on financial fields (amounts, prices, shares, lots,
//   ratios, institutional flows — English & Chinese) across all of `src/` and `api/`.
//   Explicitly ignores counts, time, indices, layout geometry, `reduce` initial 0,
//   and `?? null`.
//
// Grandfathered Layer 2 sites live in `config/missing-as-zero-known.json` (keyed
// by `file` + whitespace-normalized `expression` + `count`, line-number independent).
// Exceeding the known count fails; stale entries (code count < known count) also
// fail so the known list only shrinks.
//
// Canonical replacement (already in the repo):
//   - src/lib/numericUtils.js → toNullableNumber(value): number | null
// Keep `null` flowing; decide the display fallback ('—' / skip / honest-empty) at
// the UI/prompt boundary, NOT by silently coercing to 0 in the data layer.

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')
const DEFAULT_KNOWN_LIST_PATH = path.join(REPO_ROOT, 'config', 'missing-as-zero-known.json')

const COERCERS = new Set(['Number', 'parseFloat', 'parseInt'])

// ============================================================================
// Single centralized field-name table (English & Chinese, derived from git grep
// / AST inventory of `src/` and `api/`).
// ============================================================================

/**
 * Exact lowercase names that are NEVER financial values (counts, time, indices,
 * layout geometry, metadata, AI rule scores). Checked before financial tokens.
 */
const NON_FINANCIAL_EXACT_NAMES = new Set([
  // Counts
  'count',
  'counts',
  'length',
  'len',
  'size',
  'hits',
  'total',
  'totalstocks',
  'totaldays',
  'totaldatasets',
  'totalsteps',
  'totalanalyses',
  'totaltracked',
  'attempts',
  'attempt',
  'attemptsmax',
  'retries',
  'steps',
  'more',
  'accepted',
  'stored',
  'dropped',
  'processed',
  'deferred',
  'warmed',
  'succeeded',
  'failed',
  'skipped',
  'pending',
  'active',
  'visible',
  'matched',
  'limit',
  'cap',
  'max',
  'min',
  'seed',
  'digits',
  'decimals',
  'precision',
  'sample',
  'samplesize',
  'diagnostics',
  'tombstonesswept',
  'bytes',
  'bytesfreed',
  'chars',
  'maxchars',
  'tokens',
  'maxtokens',
  'lines',
  'cols',
  'columns',
  'pendingevents',
  'confirmeddatasets',
  'confirmedempty',
  'unknownempty',
  'assessmenthits',
  'ownerattestedfirmcount',
  'localonlymore',
  'cloudonlymore',
  'qtychangedmore',
  'localtradesmore',
  'remotetradesmore',
  'skippednonequity',
  'nodataskips',
  'finmindattempted',
  'finmindfailed',
  'prevsnapshotfailed',
  'nextsnapshotfailed',
  'prevfailed',
  'nextfailed',
  'prevtotal',
  'nexttotal',
  'quoted',
  // Time / dates / durations
  'time',
  'timestamp',
  'ts',
  'now',
  'ms',
  'millis',
  'second',
  'seconds',
  'minute',
  'minutes',
  'hour',
  'hours',
  'hourpart',
  'day',
  'days',
  'week',
  'weeks',
  'month',
  'months',
  'monthsback',
  'year',
  'years',
  'quarter',
  'date',
  'today',
  'rawdate',
  'duration',
  'durationms',
  'timeout',
  'timeoutms',
  'timeoutbudget',
  'ttl',
  'delay',
  'delayms',
  'interval',
  'age',
  'agems',
  'elapsed',
  'epoch',
  'lag',
  'window',
  'windowdays',
  'windowmonths',
  'lookback',
  'lookbackdays',
  'retentiondays',
  'retaindays',
  'countdown',
  'countdowntoopenms',
  'expiresat',
  'expiresatms',
  'startms',
  'endms',
  'oldestts',
  'lastattemptat',
  'lastanalysissyncat',
  'uploadedat',
  'fetchedat',
  'extractedat',
  'capturedat',
  'publishedat',
  'receivedat',
  'latestat',
  'retrystartedat',
  'openedatms',
  'firstdeltams',
  'pastdays',
  'deltamonths',
  'publishhour',
  'publishminute',
  'hitdays',
  // Indices / IDs / ranks / versions / scores / status
  'index',
  'idx',
  'i',
  'j',
  'k',
  'offset',
  'explicitoffset',
  'cursor',
  'page',
  'rank',
  'fallbackrank',
  'step',
  'memostep',
  'version',
  'analysisversion',
  'schemaversion',
  'parserversion',
  'pf-schema-version',
  'id',
  'seq',
  'collisionseq',
  'order',
  'priority',
  'depth',
  'level',
  'code',
  'status',
  'statuscode',
  'exitcode',
  'cleanupclass',
  'batchindex',
  'parentbatchindex',
  'splitfrombatchindex',
  'activeindex',
  'rowindex',
  'mergeindex',
  'replaytoken',
  'confidence',
  'score',
  '__score',
  'validationscore',
  'similarityscore',
  'suggestedconfidencechange',
  'helpful',
  'misleading',
  'risk',
  'error',
  'maxback',
  // Layout geometry / CSS typography
  'width',
  'widths',
  'halfwidths',
  'height',
  'heights',
  'top',
  'left',
  'right',
  'bottom',
  'padding',
  'paddingtop',
  'paddingbottom',
  'paddingleft',
  'paddingright',
  'margintop',
  'marginbottom',
  'marginleft',
  'marginright',
  'margininline',
  'marginblock',
  'gap',
  'radius',
  'borderradius',
  'fontsize',
  'fontweight',
  'lineheight',
  'letterspacing',
  'zindex',
  'opacity',
  'scale',
  'translate',
  'translatex',
  'translatey',
  'rotate',
  'strokewidth',
  'scrolltop',
  'scrollleft',
  'scrollwidth',
  'scrollheight',
  'clientwidth',
  'clientheight',
  'offsetwidth',
  'offsetheight',
  'dx',
  'dy',
  'cx',
  'cy',
  'rx',
  'ry',
  'px',
  'py',
])

/**
 * If the final camelCase/snake_case token of an English identifier is in this set,
 * the identifier denotes a count, timestamp, index, layout dimension, or metadata
 * rather than a financial amount/price/share/ratio.
 */
const NON_FINANCIAL_SUFFIX_TOKENS = new Set([
  // Counts & capacities
  'count',
  'counts',
  'length',
  'len',
  'size',
  'hits',
  'attempts',
  'attempt',
  'retries',
  'steps',
  'more',
  'bytes',
  'chars',
  'tokens',
  'lines',
  'cols',
  'columns',
  'batches',
  'workers',
  'stocks',
  'holdings',
  'events',
  'items',
  'rows',
  'entries',
  'rules',
  'lessons',
  'records',
  'files',
  'codes',
  'datasets',
  'limit',
  'cap',
  'budget',
  'failed',
  'skipped',
  'succeeded',
  'dropped',
  'truncated',
  // Time & dates
  'time',
  'timestamp',
  'ts',
  'at',
  'date',
  'day',
  'days',
  'week',
  'weeks',
  'month',
  'months',
  'year',
  'years',
  'quarter',
  'hour',
  'hours',
  'minute',
  'minutes',
  'second',
  'seconds',
  'ms',
  'millis',
  'duration',
  'timeout',
  'ttl',
  'delay',
  'interval',
  'age',
  'elapsed',
  'epoch',
  'lag',
  'back',
  // Index / ID / rank / score / status
  'index',
  'idx',
  'offset',
  'cursor',
  'page',
  'rank',
  'step',
  'version',
  'id',
  'seq',
  'order',
  'priority',
  'depth',
  'level',
  'status',
  'code',
  'digits',
  'decimals',
  'precision',
  'score',
  'confidence',
  // Layout geometry
  'width',
  'widths',
  'height',
  'heights',
  'top',
  'left',
  'right',
  'bottom',
  'padding',
  'gap',
  'radius',
  'zindex',
  'opacity',
  'scale',
  'px',
  'py',
  // Non-numeric metadata
  'source',
  'kind',
  'type',
  'state',
  'mode',
  'label',
  'name',
  'key',
  'map',
  'list',
  'array',
  'flag',
  'loading',
  'error',
  'reason',
  'note',
  'message',
  'text',
  'url',
  'href',
  'path',
  'dir',
  'tone',
  'color',
  'style',
  'class',
  'unit',
  'asof',
  'confirmed',
  'complete',
  'stale',
  'available',
  'enabled',
  'disabled',
  'closed',
  'notice',
  'evidence',
])

/**
 * English financial tokens (amounts, prices, shares/lots/qty, ratios/rates/yields,
 * institutional chip flows) matched on the final/head token of an identifier.
 */
const FINANCIAL_TOKENS = new Set([
  // Amounts / money / values
  'pnl',
  'val',
  'value',
  'amt',
  'amount',
  'cost',
  'basis',
  'fee',
  'tax',
  'revenue',
  'notional',
  'cash',
  'equity',
  'balance',
  'dividend',
  'gain',
  'loss',
  'profit',
  'inflow',
  'outflow',
  'flow',
  'cf',
  'standalone',
  'sum',
  'sums',
  // Prices
  'price',
  'close',
  'open',
  'high',
  'low',
  'stoploss',
  'target',
  // Shares / lots / quantities / volume / margin trading
  'qty',
  'quantity',
  'share',
  'shares',
  'lot',
  'lots',
  'volume',
  'vol',
  'buy',
  'sell',
  'margin',
  'short',
  // Institutional / chips flows
  'foreign',
  'trust',
  'investment',
  'dealer',
  'inst',
  'big',
  'retail',
  'net',
  // Ratios / rates / percentages / valuation metrics
  'pct',
  'percent',
  'percentage',
  'rate',
  'ratio',
  'yield',
  'ret',
  'return',
  'weight',
  'weights',
  'change',
  'delta',
  'diff',
  'upside',
  'downside',
  'deviation',
  'drawdown',
  'mdd',
  'per',
  'pe',
  'pbr',
  'pb',
  'eps',
  'roe',
  'roa',
  'yoy',
  'mom',
  'qoq',
  'percentile',
  'sharpe',
  'beta',
  'alpha',
  'zscore',
])

/** Exact multi-word English financial names whose final token isn't in FINANCIAL_TOKENS. */
const FINANCIAL_EXACT_NAMES = new Set([
  'portfoliototal',
  'boughtinbatch',
  'explicittotal',
  'stoploss',
  'investmenttrust',
  'revenueyoy',
  'revenuemom',
  'revyoy',
  'epsttm',
])

/** Chinese non-financial suffixes (dates, codes, names, counts, layout dimensions). */
const CHINESE_NON_FINANCIAL_RE =
  /(日期|時間|代號|代碼|名稱|簡稱|單位|狀態|狀況|備註|類別|種類|筆數|檔數|天數|次數|家數|件數|項數|個數|頁數|列數|行數|長度|寬度|高度|索引|序號|版本)$/u

/** Chinese financial field keywords (derived from TWSE/TPEx/MOPS/broker schemas in src/ and api/). */
const CHINESE_FINANCIAL_RE =
  /(金額|價金|價格|價位|股價|現價|市價|收盤價|收盤|開盤價|開盤|昨收|最高價|最低價|參考價|認購價|目標價|停損價|成交價|成交單價|成交均價|單價|均價|成本|市值|淨值|損益|手續費|交易稅|證交稅|股利|配息|營收|毛利|營益|淨利|餘額|限額|面額|股數|張數|零股|買賣超|買超|賣超|配股|融資|融券|外資|投信|自營商|大戶|比率|比例|報酬率|殖利率|漲跌幅|本益比|淨值比|毛利率|營益率|淨利率|換股率|配股率|百分比|佔比|占比)/u

/** Numeric conversion helpers whose nullable result must not be collapsed via `?? 0` / `|| 0`. */
const NUMERIC_CONVERTER_HELPERS = new Set([
  'toNumber',
  'toNullableNumber',
  'toFiniteNumber',
  'toFiniteNumberOrNull',
  'toNumeric',
  'toNum',
  'toPercent',
  'parseNumber',
  'parseFormattedNumber',
  'parseNullablePercent',
  'parseOptionalNumber',
  'parseNumeric',
  'parseNum',
  'parsePercent',
  'parsePrice',
  'parseQty',
  'parseAmount',
  'safeNumber',
  'asNumber',
  'coerceNumber',
  'normalizeNumber',
  'roundForSignedDisplay',
  'pickFirstFinite',
])

const BOOLEAN_PREFIX_RE =
  /^(?:is|has|was|were|should|can|will|allow|hide|show|use|needs|require|include|exclude|skip|disable|enable)[A-Z_]/u

// ============================================================================
// Name classification helpers
// ============================================================================

/**
 * Split camelCase / PascalCase / snake_case / kebab-case into lowercase tokens.
 * @param {string} raw
 * @returns {string[]}
 */
const tokenizeName = (raw) => {
  const cleaned = raw.replace(/^_+/u, '').replace(/_+$/u, '')
  if (!cleaned) return []
  return cleaned
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .split(/[^a-zA-Z0-9]+/u)
    .map((part) => part.toLowerCase())
    .filter(Boolean)
}

/**
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
const isExplicitNonFinancialName = (name) => {
  if (!name || typeof name !== 'string') return false
  const trimmed = name.trim()
  if (!trimmed) return false
  if (/[\u4e00-\u9fff]/u.test(trimmed)) {
    return CHINESE_NON_FINANCIAL_RE.test(trimmed)
  }
  const stripped = trimmed.replace(/^_+/u, '')
  const lower = stripped.toLowerCase()
  if (NON_FINANCIAL_EXACT_NAMES.has(lower)) return true
  if (BOOLEAN_PREFIX_RE.test(stripped)) return true
  const tokens = tokenizeName(stripped)
  if (tokens.length === 0) return false
  // Map-key style like `usageCountById`, `lastUsedAtById`, `valueByCode`, `qtyByCode`:
  // classify by the semantic head noun BEFORE `by`, not the map key suffix (`code`/`id`).
  const byIdx = tokens.indexOf('by')
  if (byIdx > 0) {
    const head = tokens[byIdx - 1]
    if (NON_FINANCIAL_SUFFIX_TOKENS.has(head)) return true
    if (FINANCIAL_TOKENS.has(head)) return false
  }
  const last = tokens[tokens.length - 1]
  if (NON_FINANCIAL_SUFFIX_TOKENS.has(last)) return true
  return false
}

/**
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
const isFinancialFieldName = (name) => {
  if (!name || typeof name !== 'string') return false
  const trimmed = name.trim()
  if (!trimmed) return false
  if (isExplicitNonFinancialName(trimmed)) return false
  if (/[\u4e00-\u9fff]/u.test(trimmed)) {
    return CHINESE_FINANCIAL_RE.test(trimmed)
  }
  const stripped = trimmed.replace(/^_+/u, '')
  const lower = stripped.toLowerCase()
  if (FINANCIAL_EXACT_NAMES.has(lower)) return true
  const tokens = tokenizeName(stripped)
  if (tokens.length === 0) return false
  const byIdx = tokens.indexOf('by')
  if (byIdx > 0 && FINANCIAL_TOKENS.has(tokens[byIdx - 1])) return true
  const last = tokens[tokens.length - 1]
  if (FINANCIAL_TOKENS.has(last)) return true
  // Handle digit-suffixed financial tokens like `changePct3d` -> `pct3d` -> `pct`.
  const lastAlpha = last.replace(/\d+$/u, '')
  if (lastAlpha && FINANCIAL_TOKENS.has(lastAlpha)) return true
  return false
}

// ============================================================================
// AST helpers
// ============================================================================

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {import('estree').Node | null | undefined}
 */
const unwrapChain = (node) => (node?.type === 'ChainExpression' ? node.expression : node)

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node is a call to Number()/parseFloat()/parseInt(),
 *   including the `Number.parseFloat()` / `Number.parseInt()` member forms.
 */
const isNumericCoercionCall = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'CallExpression') return false
  const callee = unwrapped.callee
  if (callee.type === 'Identifier') return COERCERS.has(callee.name)
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.type === 'Identifier'
  ) {
    return callee.property.name === 'parseFloat' || callee.property.name === 'parseInt'
  }
  return false
}

/**
 * The operand that actually feeds into `... <op> 0`. For a left-associative `||`
 * chain like `a || Number(x) || 0` (AST `(a || Number(x)) || 0`), the coercer is
 * the right child of the left LogicalExpression — unwrap it so the chain is caught.
 * @param {import('estree').Node} left
 */
const feedingOperand = (left) => {
  if (left.type === 'LogicalExpression' && left.operator === '||') return left.right
  return left
}

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node is the literal 0 (incl 0.0 / -0)
 */
const isZeroLiteral = (node) => {
  if (!node) return false
  if (node.type === 'Literal') return node.value === 0
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    return node.argument.type === 'Literal' && node.argument.value === 0
  }
  return false
}

/**
 * Extract the static property name from a MemberExpression or Property key.
 * @param {import('estree').Node | null | undefined} key
 * @param {boolean} computed
 * @returns {string | null}
 */
const extractStaticKeyName = (key, computed) => {
  if (!key) return null
  if (!computed && key.type === 'Identifier') return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  if (key.type === 'TemplateLiteral' && key.expressions.length === 0 && key.quasis.length === 1) {
    return key.quasis[0].value.cooked ?? key.quasis[0].value.raw ?? null
  }
  return null
}

/**
 * Extract the terminal field/identifier name from a value expression.
 * @param {import('estree').Node | null | undefined} node
 * @returns {string | null}
 */
const extractFieldName = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return null
  if (unwrapped.type === 'Identifier') return unwrapped.name
  if (unwrapped.type === 'MemberExpression') {
    return extractStaticKeyName(unwrapped.property, unwrapped.computed)
  }
  return null
}

/**
 * Extract the callee name from a CallExpression.
 * @param {import('estree').CallExpression} node
 * @returns {string | null}
 */
const extractCalleeName = (node) => {
  const callee = unwrapChain(node.callee)
  if (!callee) return null
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression') {
    return extractStaticKeyName(callee.property, callee.computed)
  }
  return null
}

/**
 * Flatten a chain of `||` / `??` expressions into its leaf operands.
 * @param {import('estree').Node} node
 * @param {import('estree').Node[]} [out]
 * @returns {import('estree').Node[]}
 */
const flattenLogicalChain = (node, out = []) => {
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '??')) {
    flattenLogicalChain(node.left, out)
    flattenLogicalChain(node.right, out)
  } else {
    out.push(node)
  }
  return out
}

/**
 * Determine whether an expression passed to `typeof`, `Number.isFinite`, or a
 * numeric converter helper is EXPLICITLY non-financial (count, time, index, layout).
 * Generic names like `x`, `val`, `n`, `parsed`, `number` return `false` so they
 * remain guarded by the rule.
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isExplicitNonFinancialExpression = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return false
  if (unwrapped.type === 'Identifier' || unwrapped.type === 'MemberExpression') {
    return isExplicitNonFinancialName(extractFieldName(unwrapped))
  }
  if (
    unwrapped.type === 'LogicalExpression' &&
    (unwrapped.operator === '||' || unwrapped.operator === '??')
  ) {
    const parts = flattenLogicalChain(unwrapped)
    let hasExplicitNonFinancial = false
    for (const part of parts) {
      const name = extractFieldName(part)
      if (isFinancialFieldName(name)) return false
      if (isExplicitNonFinancialExpression(part)) hasExplicitNonFinancial = true
    }
    return hasExplicitNonFinancial
  }
  if (unwrapped.type === 'BinaryExpression') {
    const leftNonLit = unwrapped.left.type !== 'Literal'
    const rightNonLit = unwrapped.right.type !== 'Literal'
    if (leftNonLit && !rightNonLit) return isExplicitNonFinancialExpression(unwrapped.left)
    if (rightNonLit && !leftNonLit) return isExplicitNonFinancialExpression(unwrapped.right)
    return (
      isExplicitNonFinancialExpression(unwrapped.left) &&
      isExplicitNonFinancialExpression(unwrapped.right)
    )
  }
  if (unwrapped.type === 'CallExpression') {
    // e.g. Number(result?.fallbackRawItemCount), toNullableNumber(summary.count), rawDate.slice(0, 4)
    const calleeName = extractCalleeName(unwrapped)
    if (
      isNumericCoercionCall(unwrapped) ||
      (calleeName && NUMERIC_CONVERTER_HELPERS.has(calleeName))
    ) {
      return isExplicitNonFinancialExpression(unwrapped.arguments[0])
    }
    const callee = unwrapChain(unwrapped.callee)
    if (callee?.type === 'MemberExpression') {
      const method = extractStaticKeyName(callee.property, callee.computed)
      if (method === 'slice' || method === 'substring' || method === 'trim') {
        return isExplicitNonFinancialExpression(callee.object)
      }
      if (method === 'get' && isExplicitNonFinancialExpression(callee.object)) {
        return true
      }
      if (method && isExplicitNonFinancialName(method)) return true
    }
    if (calleeName && isExplicitNonFinancialName(calleeName)) return true
  }
  if (unwrapped.type === 'ConditionalExpression') {
    return (
      isExplicitNonFinancialExpression(unwrapped.consequent) &&
      isExplicitNonFinancialExpression(unwrapped.alternate)
    )
  }
  if (unwrapped.type === 'ArrayExpression') {
    // e.g. pickFirstFinite([holding?.changePct3d, ...])
    const nonNull = unwrapped.elements.filter((el) => el && el.type !== 'SpreadElement')
    return nonNull.length > 0 && nonNull.every((el) => isExplicitNonFinancialExpression(el))
  }
  return false
}

/**
 * Check if an expression explicitly references a financial field name (not just generic `x`/`value`).
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isExplicitFinancialExpression = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return false
  if (unwrapped.type === 'Identifier' || unwrapped.type === 'MemberExpression') {
    const name = extractFieldName(unwrapped)
    if (!name || name === 'value' || name === 'val') return false
    return isFinancialFieldName(name)
  }
  if (
    unwrapped.type === 'LogicalExpression' &&
    (unwrapped.operator === '||' || unwrapped.operator === '??')
  ) {
    return flattenLogicalChain(unwrapped).some((part) => isExplicitFinancialExpression(part))
  }
  if (unwrapped.type === 'BinaryExpression') {
    return (
      isExplicitFinancialExpression(unwrapped.left) ||
      isExplicitFinancialExpression(unwrapped.right)
    )
  }
  return false
}

/**
 * Walk ancestors up to the nearest VariableDeclarator / Function to see if a generic-arg
 * converter/typeof/isFinite expression is strictly computing a count, time, index, or layout value.
 * Never skips when the operand itself names a financial field (e.g. `const count = toNumber(row.pnl) ?? 0`).
 * @param {import('estree').Node} node
 * @param {import('estree').Node | null | undefined} operand
 * @returns {boolean}
 */
const isInExplicitNonFinancialBinding = (node, operand) => {
  if (operand && isExplicitFinancialExpression(operand)) return false
  let cur = /** @type {any} */ (node).parent
  while (cur) {
    if (cur.type === 'VariableDeclarator' && cur.id?.type === 'Identifier') {
      if (isExplicitNonFinancialName(cur.id.name)) return true
    }
    if (cur.type === 'FunctionDeclaration' && cur.id?.type === 'Identifier') {
      return isExplicitNonFinancialName(cur.id.name)
    }
    if (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') {
      const fnParent = cur.parent
      if (fnParent?.type === 'VariableDeclarator' && fnParent.id?.type === 'Identifier') {
        return isExplicitNonFinancialName(fnParent.id.name)
      }
      if (fnParent?.type === 'MethodDefinition' || fnParent?.type === 'Property') {
        const keyName = extractStaticKeyName(fnParent.key, Boolean(fnParent.computed))
        return isExplicitNonFinancialName(keyName)
      }
      return false
    }
    cur = cur.parent
  }
  return false
}

/**
 * Check if a CallExpression operand in `call(...) ?? 0` / `|| 0` should be flagged.
 * @param {import('estree').CallExpression} callNode
 * @param {import('estree').Node} logicalNode
 * @returns {boolean}
 */
const isFlaggedCallOperand = (callNode, logicalNode) => {
  const callee = unwrapChain(callNode.callee)
  if (!callee) return false

  // 1. Named numeric converter helper: `toNumber(x) ?? 0`, `toNullableNumber(row.pnl) ?? 0`, etc.
  const calleeName = extractCalleeName(callNode)
  if (calleeName && NUMERIC_CONVERTER_HELPERS.has(calleeName)) {
    const arg0 = callNode.arguments[0]
    if (arg0 && isExplicitNonFinancialExpression(arg0)) return false
    if (isInExplicitNonFinancialBinding(logicalNode, arg0)) return false
    return true
  }

  // 2. Map lookup on a financial map: `valueByCode.get(code) ?? 0`, `qtyByCode.get(code) ?? 0`
  if (callee.type === 'MemberExpression') {
    const method = extractStaticKeyName(callee.property, callee.computed)
    if (method === 'get') {
      const mapName = extractFieldName(callee.object)
      if (isFinancialFieldName(mapName)) return true
    }
  }

  // 3. Direct getter whose name denotes a financial metric: `getNullableMetricPnl(row) ?? 0`
  if (calleeName && /^(?:get|read|calc|compute|resolve)[A-Z]/u.test(calleeName)) {
    if (isFinancialFieldName(calleeName)) return true
  }

  return false
}

/**
 * Check if a BinaryExpression is `typeof <expr> === 'number'` (or `!==` / `==` / `!=`).
 * @param {import('estree').Node | null | undefined} node
 * @returns {{ target: import('estree').Node, negated: boolean } | null}
 */
const matchTypeofNumberCheck = (node) => {
  if (!node || node.type !== 'BinaryExpression') return null
  if (!['===', '==', '!==', '!='].includes(node.operator)) return null
  const negated = node.operator === '!==' || node.operator === '!='
  if (
    node.left.type === 'UnaryExpression' &&
    node.left.operator === 'typeof' &&
    node.right.type === 'Literal' &&
    node.right.value === 'number'
  ) {
    return { target: node.left.argument, negated }
  }
  if (
    node.right.type === 'UnaryExpression' &&
    node.right.operator === 'typeof' &&
    node.left.type === 'Literal' &&
    node.left.value === 'number'
  ) {
    return { target: node.right.argument, negated }
  }
  return null
}

/**
 * Check if a node is `Number.isFinite(<expr>)` or `isFinite(<expr>)`.
 * @param {import('estree').Node | null | undefined} node
 * @returns {{ target: import('estree').Node, negated: boolean } | null}
 */
const matchIsFiniteCheck = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'CallExpression' || unwrapped.arguments.length !== 1) {
    return null
  }
  const callee = unwrapped.callee
  if (callee.type === 'Identifier' && callee.name === 'isFinite') {
    return { target: unwrapped.arguments[0], negated: false }
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'isFinite'
  ) {
    return { target: unwrapped.arguments[0], negated: false }
  }
  return null
}

/**
 * Collect all `typeof ... === 'number'` and `Number.isFinite(...)` guard targets in a
 * ConditionalExpression test, tracking effective negation polarity.
 * @param {import('estree').Node | null | undefined} node
 * @param {boolean} negated
 * @param {Array<{ target: import('estree').Node, negated: boolean, kind: 'typeof' | 'isFinite' }>} out
 */
const collectNumericGuardChecks = (node, negated, out) => {
  if (!node) return
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    collectNumericGuardChecks(node.argument, !negated, out)
    return
  }
  if (node.type === 'LogicalExpression' && (node.operator === '&&' || node.operator === '||')) {
    collectNumericGuardChecks(node.left, negated, out)
    collectNumericGuardChecks(node.right, negated, out)
    return
  }
  const typeofHit = matchTypeofNumberCheck(node)
  if (typeofHit) {
    out.push({
      target: typeofHit.target,
      negated: negated ? !typeofHit.negated : typeofHit.negated,
      kind: 'typeof',
    })
    return
  }
  const finiteHit = matchIsFiniteCheck(node)
  if (finiteHit) {
    out.push({ target: finiteHit.target, negated, kind: 'isFinite' })
  }
}

// ============================================================================
// Known-list loader with mtime cache
// ============================================================================

/**
 * @typedef {{ file: string, expression: string, count: number, reason: string }} KnownEntry
 */

/** @type {{ path: string, mtimeMs: number, entries: KnownEntry[] } | null} */
let cachedKnownList = null

/**
 * @param {string} listPath
 * @returns {KnownEntry[]}
 */
const loadKnownEntriesFromDisk = (listPath) => {
  if (!existsSync(listPath)) return []
  const mtimeMs = statSync(listPath).mtimeMs
  if (cachedKnownList && cachedKnownList.path === listPath && cachedKnownList.mtimeMs === mtimeMs) {
    return cachedKnownList.entries
  }
  const parsed = JSON.parse(readFileSync(listPath, 'utf8'))
  const entries = Array.isArray(parsed) ? parsed : []
  cachedKnownList = { path: listPath, mtimeMs, entries }
  return entries
}

/**
 * Normalize source text by collapsing whitespace to single spaces (line-number independent).
 * @param {string} raw
 * @returns {string}
 */
const normalizeExpression = (raw) =>
  String(raw || '')
    .replace(/\s+/gu, ' ')
    .trim()

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban Number(x)||0 coercions and missing-as-zero defaults on financial fields across src/ and api/. Grandfathered sites are tracked in config/missing-as-zero-known.json.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          knownEntries: {
            type: 'array',
            items: {
              type: 'object',
              required: ['file', 'expression', 'count', 'reason'],
              properties: {
                file: { type: 'string' },
                expression: { type: 'string' },
                count: { type: 'integer', minimum: 1 },
                reason: { type: 'string' },
              },
              additionalProperties: false,
            },
          },
          knownListPath: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      missingAsZero:
        'Missing-as-zero coercion `{{ coercer }}(...) {{ op }} 0`. ' +
        'Number(null)===0 so this turns "no data" into a real 0 and the app/AI lies with a fake number.\n' +
        'Use toNullableNumber (src/lib/numericUtils.js) and keep null flowing; ' +
        "pick the display fallback ('—' / skip) at the UI/prompt boundary.\n" +
        'Escape: // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=... reason=...',
      missingFinancialAsZero:
        'Missing-as-zero default `{{ expression }}` turns missing financial data into 0. ' +
        'Keep `null` flowing (use toNullableNumber / ?? null) and render an explicit missing-data state at the UI/prompt boundary.',
      staleKnownEntry:
        'Stale entry in config/missing-as-zero-known.json for `{{ file }}`: ' +
        '`{{ expression }}` expects count {{ expected }} but found {{ actual }}. ' +
        'Remove or decrement this entry so the known list only shrinks.',
    },
  },
  create(context) {
    const options = context.options[0] || {}
    const hasInlineKnown = Array.isArray(options.knownEntries)
    const knownListPath =
      typeof options.knownListPath === 'string' ? options.knownListPath : DEFAULT_KNOWN_LIST_PATH
    /** @type {KnownEntry[]} */
    const allKnownEntries = hasInlineKnown
      ? options.knownEntries
      : loadKnownEntriesFromDisk(knownListPath)

    const cwd = typeof context.cwd === 'string' ? context.cwd : process.cwd()
    const physicalFilename =
      typeof context.physicalFilename === 'string'
        ? context.physicalFilename
        : typeof context.getPhysicalFilename === 'function'
          ? context.getPhysicalFilename()
          : context.getFilename()
    const relativeFilename = path.relative(cwd, physicalFilename).split(path.sep).join('/')

    /** @type {Map<string, number>} */
    const expectedByExpr = new Map()
    for (const entry of allKnownEntries) {
      if (entry.file !== relativeFilename) continue
      const expr = normalizeExpression(entry.expression)
      expectedByExpr.set(expr, (expectedByExpr.get(expr) || 0) + entry.count)
    }

    /** @type {Map<string, number>} */
    const seenByExpr = new Map()

    /**
     * Record a Layer-2 violation against `config/missing-as-zero-known.json`.
     * Allows up to `expected` occurrences per (file, expression); reports any excess.
     * @param {import('estree').Node} node
     * @param {import('estree').Node} [anchorNode]
     */
    const reportFinancialZero = (node, anchorNode = node) => {
      const expression = normalizeExpression(context.sourceCode.getText(anchorNode))
      const seen = (seenByExpr.get(expression) || 0) + 1
      seenByExpr.set(expression, seen)
      const allowed = expectedByExpr.get(expression) || 0
      if (seen <= allowed) return
      context.report({
        node,
        messageId: 'missingFinancialAsZero',
        data: { expression },
      })
    }

    const reportCoercer = (node, op) => {
      context.report({ node, messageId: 'missingAsZero', data: { coercer: 'Number', op } })
    }

    return {
      // Layer 1: `Number(x) || 0`, `Number(x) ?? 0`, `a || Number(x) || 0`.
      // Layer 2: `<financial> ?? 0`, `<financial> || 0`, `toNumber(x) ?? 0`, etc.
      LogicalExpression(node) {
        if (node.operator !== '||' && node.operator !== '??') return
        if (!isZeroLiteral(node.right)) return

        // If this `x || 0` / `x ?? 0` is the direct argument of `Number(x || 0)`,
        // Layer 1's CallExpression visitor already handles and reports it.
        const parent = /** @type {any} */ (node).parent
        if (
          parent &&
          parent.type === 'CallExpression' &&
          isNumericCoercionCall(parent) &&
          parent.arguments[0] === node
        ) {
          return
        }

        if (isNumericCoercionCall(feedingOperand(node.left))) {
          reportCoercer(node, node.operator)
          return
        }

        const operands = flattenLogicalChain(node.left)
        for (const operand of operands) {
          const unwrapped = unwrapChain(operand)
          if (!unwrapped) continue
          if (unwrapped.type === 'CallExpression') {
            if (isFlaggedCallOperand(unwrapped, node)) {
              reportFinancialZero(node)
              return
            }
            continue
          }
          if (unwrapped.type === 'Identifier' || unwrapped.type === 'MemberExpression') {
            const name = extractFieldName(unwrapped)
            if (isFinancialFieldName(name)) {
              reportFinancialZero(node)
              return
            }
          }
        }
      },

      // Layer 1: 0-default INSIDE the coercer: `Number(x ?? 0)`, `Number(x || 0)`,
      // `parseFloat(x || 0)` — null arg collapses to a real 0 before coercion.
      CallExpression(node) {
        if (!isNumericCoercionCall(node)) return
        const arg = node.arguments[0]
        if (
          arg &&
          arg.type === 'LogicalExpression' &&
          (arg.operator === '||' || arg.operator === '??') &&
          isZeroLiteral(arg.right)
        ) {
          reportCoercer(node, `(${arg.operator} inside)`)
        }
      },

      // Layer 2: Destructuring & parameter defaults `{ pnl = 0 }`, `{ price: p = 0 }`, `function f(pnl = 0)`.
      AssignmentPattern(node) {
        if (!isZeroLiteral(node.right)) return
        const parent = /** @type {any} */ (node).parent
        if (parent && parent.type === 'Property') {
          const keyName = extractStaticKeyName(parent.key, parent.computed)
          const bindingName = node.left.type === 'Identifier' ? node.left.name : null
          if (isExplicitNonFinancialName(keyName)) return
          if (isFinancialFieldName(keyName) || isFinancialFieldName(bindingName)) {
            reportFinancialZero(node, parent)
          }
          return
        }
        if (node.left.type === 'Identifier' && isFinancialFieldName(node.left.name)) {
          reportFinancialZero(node)
        }
      },

      // Layer 2: `typeof x === 'number' ? x : 0` and `Number.isFinite(x) ? x : 0` (incl. negated forms).
      ConditionalExpression(node) {
        const altIsZero = isZeroLiteral(node.alternate)
        const consIsZero = isZeroLiteral(node.consequent)
        if (!altIsZero && !consIsZero) return

        /** @type {Array<{ target: import('estree').Node, negated: boolean, kind: 'typeof' | 'isFinite' }>} */
        const checks = []
        collectNumericGuardChecks(node.test, false, checks)
        if (checks.length === 0) return

        // Polarity: positive check with alternate=0, OR negated check with consequent=0.
        const matching = checks.filter(
          (c) => (altIsZero && !c.negated) || (consIsZero && c.negated)
        )
        if (matching.length === 0) return

        const allExcluded = matching.every(
          (c) =>
            isExplicitNonFinancialExpression(c.target) ||
            isInExplicitNonFinancialBinding(node, c.target)
        )
        if (allExcluded) return

        reportFinancialZero(node)
      },

      // Ratchet: report stale entries in `config/missing-as-zero-known.json` for this file.
      'Program:exit'(programNode) {
        for (const [expression, expected] of expectedByExpr) {
          const actual = seenByExpr.get(expression) || 0
          if (actual < expected) {
            context.report({
              node: programNode,
              loc: { line: 1, column: 0 },
              messageId: 'staleKnownEntry',
              data: {
                file: relativeFilename,
                expression,
                expected: String(expected),
                actual: String(actual),
              },
            })
          }
        }
      },
    }
  },
}
