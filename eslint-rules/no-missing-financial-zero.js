// @ts-check

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isNumericCoercionCall, isZeroLiteral } from './no-missing-as-zero.js'

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (PD-100 F1 · companion to `codebase-rules/no-missing-as-zero`).
//
// Kept as its own rule name so the 182 legacy `eslint-disable-next-line
// codebase-rules/no-missing-as-zero` comments (for `Number(x) || 0`) can NEVER
// silently suppress a newly written `row.pnl ?? 0` when someone migrates away
// from `Number(...)`.
//
// Bans missing-as-zero defaults on financial fields (amounts, prices, shares,
// lots, ratios, institutional flows — English & Chinese) across all of `src/`
// and `api/` (`.js`, `.jsx`, `.mjs`):
//   - `row.pnl ?? 0`, `row?.todayPnl || 0`, `row['price'] ?? 0`, `(a.value ?? 0) + (b.value ?? 0)`
//   - `x.net?.foreign ?? 0`, institutional `row.total ?? 0`, local `pnl ?? 0`
//   - Same-function aliases: `const tmp = row.pnl; return tmp ?? 0`
//   - Destructuring / parameter defaults: `{ pnl = 0 }`
//   - Guarded ternaries returning a value vs 0:
//     - `typeof x === 'number' ? x : 0`
//     - `Number.isFinite(x) ? x : 0`
//     - `x == null ? 0 : x`, `x === null || x === undefined ? 0 : x`, `x != null ? x : 0`
//     - `currentPrice > 0 ? currentPrice : 0`, `hasNetPnl ? rawNetPnl : 0`
//   - Nullable numeric converter helpers followed by `?? 0` / `|| 0`:
//     - Cross-file converters (listed in `CROSS_FILE_CONVERTER_HELPERS` below)
//     - Same-file functions whose body can return `null` / `undefined` (e.g. `positive(row.qty) ?? 0`)
//   - `reduce((s, r) => s + (r.pnl || 0), 0)` (blocks inner fallback, allows initial 0)
//
// Explicitly allows:
//   - Counts (`count`, `length`, `size`, `*Count`, `used`), time/dates, indices,
//     layout geometry (`width`, `height`, `style.margin`, `marginTop`, `fontWeight`),
//     `reduce` initial value `0`, `?? null`, and count ternaries like
//     `Number.isFinite(row.price) ? 1 : 0`.
//
// Grandfathered sites live in `config/missing-as-zero-known.json` (keyed by
// `file` + whitespace-normalized `expression` + `count`, line-number independent).
// Exceeding the known count fails; stale entries (code count < known count) also
// fail so the known list only shrinks.

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')
const DEFAULT_KNOWN_LIST_PATH = path.join(REPO_ROOT, 'config', 'missing-as-zero-known.json')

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
  'used',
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
  'used',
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

/** Tokens inside a function name indicating a non-financial date/time/count/quota helper. */
const NON_FINANCIAL_FUNCTION_TOKENS = new Set([
  'date',
  'time',
  'timestamp',
  'clock',
  'count',
  'counts',
  'budget',
  'retry',
  'retries',
  'index',
  'offset',
  'duration',
  'timeout',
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
  'marketcap',
])

/** Sibling property keys in an object literal that prove `row.total` is an institutional/financial total. */
const INSTITUTIONAL_OR_FINANCIAL_SIBLING_KEYS = new Set([
  'foreign',
  'investment',
  'investmenttrust',
  'trust',
  'dealer',
  'inst',
  'buy',
  'sell',
  'pnl',
  'cost',
  'value',
  'price',
  'qty',
])

/** Receiver object names whose `.margin` property is CSS layout margin, NOT financial margin trading. */
const CSS_LAYOUT_RECEIVER_RE = /(?:^|_)(?:style|styles|css|layout|rect|box|sx)$/iu

/** Chinese non-financial suffixes (dates, codes, names, counts, layout dimensions). */
const CHINESE_NON_FINANCIAL_RE =
  /(日期|時間|代號|代碼|名稱|簡稱|單位|狀態|狀況|備註|類別|種類|筆數|檔數|天數|次數|家數|件數|項數|個數|頁數|列數|行數|長度|寬度|高度|索引|序號|版本)$/u

/** Chinese financial field keywords (derived from TWSE/TPEx/MOPS/broker schemas in src/ and api/). */
const CHINESE_FINANCIAL_RE =
  /(金額|價金|價格|價位|股價|現價|市價|收盤價|收盤|開盤價|開盤|昨收|最高價|最低價|參考價|認購價|目標價|停損價|成交價|成交單價|成交均價|單價|均價|成本|市值|淨值|損益|手續費|交易稅|證交稅|股利|配息|營收|毛利|營益|淨利|餘額|限額|面額|股數|張數|零股|成交量|漲跌價差|買賣超|買超|賣超|配股|融資|融券|外資|投信|自營商|大戶|比率|比例|報酬率|殖利率|漲跌幅|本益比|淨值比|毛利率|營益率|淨利率|換股率|配股率|百分比|佔比|占比)/u

/**
 * Cross-file nullable numeric converter helpers whose `number | null` result must not
 * be collapsed via `?? 0` / `|| 0`.
 * Note: same-file nullable helpers (like `positive(row.qty) ?? 0` in `tradeRowCheck.js`)
 * are detected automatically via AST inspection of functions defined in the same file,
 * so they do NOT need to be listed here.
 */
const CROSS_FILE_CONVERTER_HELPERS = new Set([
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
 * Strip trailing period/window suffix like `3d`, `5d`, `20d`, `1y`, `1m`, `4q`, or digits
 * from a token so `pct3d` -> `pct` (matching `changePct3d`).
 * @param {string} token
 * @returns {string}
 */
const stripWindowSuffix = (token) => token.replace(/\d+[dmywq]?$/u, '')

/**
 * @param {string} token
 * @returns {boolean}
 */
const isFinancialToken = (token) => {
  if (FINANCIAL_TOKENS.has(token)) return true
  const stripped = stripWindowSuffix(token)
  return Boolean(stripped) && FINANCIAL_TOKENS.has(stripped)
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
  if (FINANCIAL_EXACT_NAMES.has(lower)) return false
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
    if (isFinancialToken(head)) return false
  }
  // Event-anchored financial field like `priceAtResearch`, `priceAtEvent`, `priceAtExit`:
  // semantic head noun is BEFORE `at` when `at` is followed by another token.
  const atIdx = tokens.indexOf('at')
  if (atIdx > 0 && atIdx < tokens.length - 1 && isFinancialToken(tokens[atIdx - 1])) {
    return false
  }
  // Trailing time qualifier on a financial noun like `pnlToday` (not standalone `today`).
  if (
    tokens.length >= 2 &&
    tokens[tokens.length - 1] === 'today' &&
    isFinancialToken(tokens[tokens.length - 2])
  ) {
    return false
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
  if (byIdx > 0 && isFinancialToken(tokens[byIdx - 1])) return true
  const atIdx = tokens.indexOf('at')
  if (atIdx > 0 && atIdx < tokens.length - 1 && isFinancialToken(tokens[atIdx - 1])) {
    return true
  }
  if (
    tokens.length >= 2 &&
    tokens[tokens.length - 1] === 'today' &&
    isFinancialToken(tokens[tokens.length - 2])
  ) {
    return true
  }
  const last = tokens[tokens.length - 1]
  if (isFinancialToken(last)) return true
  return false
}

/**
 * Check if a function name clearly denotes a non-financial date/time/count/budget helper
 * (e.g., `parseTradeDateTuple`, `resolveBudgetUsed`, `normalizeCount`, `parseTimestampMs`).
 * Returns false if the name contains any financial token (e.g. `parsePriceAtDate`).
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
const isNonFinancialFunctionName = (name) => {
  if (!name || typeof name !== 'string') return false
  if (isExplicitNonFinancialName(name)) return true
  const tokens = tokenizeName(name)
  if (tokens.length === 0) return false
  if (tokens.some((t) => isFinancialToken(t))) return false
  return tokens.some((t) => NON_FINANCIAL_FUNCTION_TOKENS.has(t))
}

// ============================================================================
// AST & scope helpers
// ============================================================================

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {import('estree').Node | null | undefined}
 */
const unwrapChain = (node) => (node?.type === 'ChainExpression' ? node.expression : node)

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
 * True if `node` is a CSS layout `.margin` access such as `style.margin` or `el.style.margin`.
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isCssMarginMemberAccess = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'MemberExpression') return false
  const prop = extractStaticKeyName(unwrapped.property, unwrapped.computed)
  if (prop !== 'margin') return false
  const receiverName = extractFieldName(unwrapped.object)
  return Boolean(receiverName && CSS_LAYOUT_RECEIVER_RE.test(receiverName))
}

/**
 * True if `row.total` sits inside an ObjectExpression alongside institutional or financial
 * sibling keys (e.g. `{ foreign: row.foreign ?? 0, investment: ..., dealer: ..., total: row.total ?? 0 }`).
 * @param {import('estree').Node} exprNode
 * @param {import('estree').Node} contextNode
 * @returns {boolean}
 */
const isInstitutionalTotalContext = (exprNode, contextNode) => {
  const unwrapped = unwrapChain(exprNode)
  if (!unwrapped || unwrapped.type !== 'MemberExpression') return false
  const prop = extractStaticKeyName(unwrapped.property, unwrapped.computed)
  if (prop !== 'total') return false
  const parent = /** @type {any} */ (contextNode).parent
  if (parent?.type === 'Property' && parent.parent?.type === 'ObjectExpression') {
    const siblings = parent.parent.properties
    return siblings.some((sibling) => {
      if (sibling === parent || sibling.type !== 'Property') return false
      const sibName = extractStaticKeyName(sibling.key, Boolean(sibling.computed))
      return Boolean(sibName && INSTITUTIONAL_OR_FINANCIAL_SIBLING_KEYS.has(sibName.toLowerCase()))
    })
  }
  return false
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
 * True if `node` is a plain constant literal (e.g. `1`, `-1`, `'ok'`, `true`) — used so
 * indicator/count ternaries like `Number.isFinite(row.price) ? 1 : 0` are NOT flagged.
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isPlainConstantLiteral = (node) => {
  if (!node) return false
  if (node.type === 'Literal') return true
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '-' || node.operator === '+' || node.operator === '!') &&
    node.argument.type === 'Literal'
  ) {
    return true
  }
  return false
}

/**
 * Resolve the nearest lexical binding for an identifier.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Identifier} idNode
 */
const resolveVariable = (context, idNode) => {
  let scope
  try {
    scope = context.sourceCode.getScope(idNode)
  } catch {
    return null
  }
  for (let current = scope; current; current = current.upper) {
    const variable = current.variables.find((candidate) => candidate.name === idNode.name)
    if (variable) return variable
  }
  return null
}

/**
 * Find the latest initializer or assignment expression written to `idNode` before `before`.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Identifier} idNode
 * @param {number} before
 * @returns {{ value: import('estree').Node, position: number } | null}
 */
const findLatestWrite = (context, idNode, before) => {
  const variable = resolveVariable(context, idNode)
  if (!variable) return null

  /** @type {Array<{ value: import('estree').Node, position: number }>} */
  const writes = []
  for (const definition of variable.defs) {
    const declarator = definition.node
    if (declarator?.type !== 'VariableDeclarator' || !declarator.init) continue
    const position = declarator.id.range?.[0] ?? declarator.range?.[0] ?? -1
    writes.push({ value: declarator.init, position })
  }
  for (const reference of variable.references) {
    if (typeof reference.isWrite !== 'function' || !reference.isWrite() || !reference.writeExpr) {
      continue
    }
    const position = reference.identifier.range?.[0] ?? -1
    writes.push({ value: reference.writeExpr, position })
  }

  return (
    writes
      .filter((write) => write.position >= 0 && write.position < before)
      .sort((left, right) => right.position - left.position)[0] || null
  )
}

/**
 * Inspect a function body (AST) to determine:
 *   1. `returnsNull`: whether the function can return `null` or `undefined`
 *   2. `callsNumericParser`: whether its body invokes a numeric parser/coercer
 * @param {import('estree').Node} fnNode
 * @param {Record<string, readonly string[]>} visitorKeys
 * @returns {{ returnsNull: boolean, callsNumericParser: boolean }}
 */
const analyzeFunctionNode = (fnNode, visitorKeys) => {
  let returnsNull = false
  let callsNumericParser = false

  /** @param {any} node */
  const isNullishExpr = (node) => {
    if (!node) return false
    if (node.type === 'Literal' && node.value === null) return true
    if (node.type === 'Identifier' && node.name === 'undefined') return true
    if (node.type === 'ConditionalExpression') {
      return isNullishExpr(node.consequent) || isNullishExpr(node.alternate)
    }
    if (node.type === 'LogicalExpression') {
      return isNullishExpr(node.left) || isNullishExpr(node.right)
    }
    return false
  }

  /** @param {any} node */
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return
    // Do not descend into nested function bodies.
    if (
      node !== fnNode &&
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression')
    ) {
      return
    }
    if (node.type === 'ReturnStatement' && isNullishExpr(node.argument)) {
      returnsNull = true
    }
    if (node.type === 'CallExpression') {
      const name = extractCalleeName(node)
      if (
        isNumericCoercionCall(node) ||
        (name &&
          (CROSS_FILE_CONVERTER_HELPERS.has(name) ||
            name === 'isFinite' ||
            /^(?:parse|normalize|to|read|coerce)[A-Z].*(?:Number|Num|Numeric|Percent|Price|Qty|Amount|Float|Int)/u.test(
              name
            )))
      ) {
        callsNumericParser = true
      }
    }
    for (const key of visitorKeys[node.type] || []) {
      const child = node[key]
      if (Array.isArray(child)) {
        for (const item of child) walk(item)
      } else if (child && typeof child.type === 'string') {
        walk(child)
      }
    }
  }

  if (fnNode.type === 'ArrowFunctionExpression' && fnNode.body.type !== 'BlockStatement') {
    if (isNullishExpr(fnNode.body)) returnsNull = true
    walk(fnNode.body)
  } else {
    walk(/** @type {any} */ (fnNode).body)
  }

  return { returnsNull, callsNumericParser }
}

/**
 * Scan the file AST once on Program entry to collect:
 *   - `sameFileNullableHelpers`: name -> { callsNumericParser } for functions returning null/undefined
 *   - `privateHelperFunctions`: Set of non-exported function names defined in this file
 *   - `callArgsByFnName`: Map of function name -> array of first-argument AST nodes across the file
 * @param {import('estree').Program} programNode
 * @param {Record<string, readonly string[]>} visitorKeys
 */
const indexFileFunctions = (programNode, visitorKeys) => {
  /** @type {Map<string, { callsNumericParser: boolean }>} */
  const sameFileNullableHelpers = new Map()
  /** @type {Set<string>} */
  const exportedNames = new Set()
  /** @type {Set<string>} */
  const definedFnNames = new Set()
  /** @type {Map<string, Array<import('estree').Node | null>>} */
  const callArgsByFnName = new Map()

  /** @param {any} node */
  const recordFunction = (name, node, isExported) => {
    if (!name) return
    definedFnNames.add(name)
    if (isExported) exportedNames.add(name)
    if (isNonFinancialFunctionName(name)) return
    const info = analyzeFunctionNode(node, visitorKeys)
    if (info.returnsNull) {
      sameFileNullableHelpers.set(name, { callsNumericParser: info.callsNumericParser })
    }
  }

  /** @param {any} node @param {any} parent */
  const walk = (node, parent) => {
    if (!node || typeof node.type !== 'string') return

    if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration?.type === 'FunctionDeclaration' && node.declaration.id) {
        exportedNames.add(node.declaration.id.name)
      }
      if (node.declaration?.type === 'VariableDeclaration') {
        for (const decl of node.declaration.declarations) {
          if (decl.id?.type === 'Identifier') exportedNames.add(decl.id.name)
        }
      }
      for (const spec of node.specifiers || []) {
        if (spec.local?.type === 'Identifier') exportedNames.add(spec.local.name)
      }
    }
    if (node.type === 'ExportDefaultDeclaration') {
      if (node.declaration?.type === 'Identifier') exportedNames.add(node.declaration.name)
      if (node.declaration?.type === 'FunctionDeclaration' && node.declaration.id) {
        exportedNames.add(node.declaration.id.name)
      }
    }

    if (node.type === 'FunctionDeclaration' && node.id) {
      const isExported =
        parent?.type === 'ExportNamedDeclaration' || parent?.type === 'ExportDefaultDeclaration'
      recordFunction(node.id.name, node, isExported)
    } else if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'Identifier' &&
      (node.init?.type === 'ArrowFunctionExpression' || node.init?.type === 'FunctionExpression')
    ) {
      const isExported = parent?.parent?.type === 'ExportNamedDeclaration'
      recordFunction(node.id.name, node.init, isExported)
    }

    if (node.type === 'CallExpression' && node.callee?.type === 'Identifier') {
      const fnName = node.callee.name
      const list = callArgsByFnName.get(fnName) || []
      list.push(node.arguments[0] || null)
      callArgsByFnName.set(fnName, list)
    }

    for (const key of visitorKeys[node.type] || []) {
      const child = node[key]
      if (Array.isArray(child)) {
        for (const item of child) walk(item, node)
      } else if (child && typeof child.type === 'string') {
        walk(child, node)
      }
    }
  }

  walk(programNode, null)

  /** @type {Set<string>} */
  const privateFnNames = new Set()
  for (const name of definedFnNames) {
    if (!exportedNames.has(name)) privateFnNames.add(name)
  }

  return { sameFileNullableHelpers, privateFnNames, callArgsByFnName }
}

/**
 * Determine whether an expression is EXPLICITLY non-financial (count, time, index, layout),
 * tracing local variable aliases within the same scope.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @param {Set<object>} [seen]
 * @returns {boolean}
 */
const isExplicitNonFinancialExpression = (context, node, seen = new Set()) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return false
  if (isCssMarginMemberAccess(unwrapped)) return true
  if (unwrapped.type === 'MemberExpression') {
    return isExplicitNonFinancialName(extractFieldName(unwrapped))
  }
  if (unwrapped.type === 'Identifier') {
    if (isExplicitNonFinancialName(unwrapped.name)) return true
    if (
      isFinancialFieldName(unwrapped.name) &&
      unwrapped.name !== 'value' &&
      unwrapped.name !== 'val'
    ) {
      return false
    }
    const variable = resolveVariable(context, unwrapped)
    if (variable && !seen.has(variable)) {
      seen.add(variable)
      const pos = unwrapped.range?.[0] ?? Number.POSITIVE_INFINITY
      const write = findLatestWrite(context, unwrapped, pos)
      if (write && isExplicitNonFinancialExpression(context, write.value, seen)) {
        return true
      }
    }
    return false
  }
  if (
    unwrapped.type === 'LogicalExpression' &&
    (unwrapped.operator === '||' || unwrapped.operator === '??')
  ) {
    const parts = flattenLogicalChain(unwrapped)
    let hasExplicitNonFinancial = false
    for (const part of parts) {
      if (part.type === 'Literal') continue
      const name = extractFieldName(part)
      if (isFinancialFieldName(name) && !isCssMarginMemberAccess(part)) return false
      if (isExplicitNonFinancialExpression(context, part, seen)) hasExplicitNonFinancial = true
    }
    return hasExplicitNonFinancial
  }
  if (unwrapped.type === 'BinaryExpression') {
    const leftNonLit = unwrapped.left.type !== 'Literal'
    const rightNonLit = unwrapped.right.type !== 'Literal'
    if (leftNonLit && !rightNonLit)
      return isExplicitNonFinancialExpression(context, unwrapped.left, seen)
    if (rightNonLit && !leftNonLit)
      return isExplicitNonFinancialExpression(context, unwrapped.right, seen)
    return (
      isExplicitNonFinancialExpression(context, unwrapped.left, seen) &&
      isExplicitNonFinancialExpression(context, unwrapped.right, seen)
    )
  }
  if (unwrapped.type === 'CallExpression') {
    const calleeName = extractCalleeName(unwrapped)
    if (
      isNumericCoercionCall(unwrapped) ||
      (calleeName && CROSS_FILE_CONVERTER_HELPERS.has(calleeName))
    ) {
      return isExplicitNonFinancialExpression(context, unwrapped.arguments[0], seen)
    }
    const callee = unwrapChain(unwrapped.callee)
    if (callee?.type === 'MemberExpression') {
      const method = extractStaticKeyName(callee.property, callee.computed)
      if (method === 'slice' || method === 'substring' || method === 'trim') {
        return isExplicitNonFinancialExpression(context, callee.object, seen)
      }
      if (method === 'get' && isExplicitNonFinancialExpression(context, callee.object, seen)) {
        return true
      }
      if (method && isExplicitNonFinancialName(method)) return true
    }
    if (calleeName && isNonFinancialFunctionName(calleeName)) return true
  }
  if (unwrapped.type === 'ConditionalExpression') {
    return (
      isExplicitNonFinancialExpression(context, unwrapped.consequent, seen) &&
      isExplicitNonFinancialExpression(context, unwrapped.alternate, seen)
    )
  }
  if (unwrapped.type === 'ArrayExpression') {
    const nonNull = unwrapped.elements.filter((el) => el && el.type !== 'SpreadElement')
    return (
      nonNull.length > 0 &&
      nonNull.every((el) => isExplicitNonFinancialExpression(context, el, seen))
    )
  }
  return false
}

/**
 * Determine whether an expression explicitly represents a financial value — either directly
 * by field/identifier name, via a same-function local alias (`const tmp = row.pnl; return tmp ?? 0`),
 * or via a financial getter / converter call with a financial argument.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @param {Map<string, { callsNumericParser: boolean }>} sameFileNullableHelpers
 * @param {boolean} [allowGenericValueName]
 * @param {Set<object>} [seen]
 * @returns {boolean}
 */
const isFinancialExpression = (
  context,
  node,
  sameFileNullableHelpers,
  allowGenericValueName = true,
  seen = new Set()
) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return false
  if (isCssMarginMemberAccess(unwrapped)) return false

  if (unwrapped.type === 'MemberExpression') {
    const name = extractFieldName(unwrapped)
    if (!name) return false
    if (!allowGenericValueName && (name === 'value' || name === 'val')) return false
    return isFinancialFieldName(name)
  }

  if (unwrapped.type === 'Identifier') {
    if (isExplicitNonFinancialName(unwrapped.name)) return false
    // Check alias provenance first if variable holds an explicitly non-financial value
    // (e.g. `const todayPnlCoverageExpectedValue = toNullableNumber(x?.expectedCount)`).
    const variable = resolveVariable(context, unwrapped)
    if (variable && !seen.has(variable)) {
      seen.add(variable)
      const pos = unwrapped.range?.[0] ?? Number.POSITIVE_INFINITY
      const write = findLatestWrite(context, unwrapped, pos)
      if (write) {
        if (isExplicitNonFinancialExpression(context, write.value)) return false
        if (
          isFinancialExpression(
            context,
            write.value,
            sameFileNullableHelpers,
            allowGenericValueName,
            seen
          )
        ) {
          return true
        }
      }
    }
    if (!allowGenericValueName && (unwrapped.name === 'value' || unwrapped.name === 'val')) {
      return false
    }
    return isFinancialFieldName(unwrapped.name)
  }

  if (unwrapped.type === 'CallExpression') {
    const callee = unwrapChain(unwrapped.callee)
    const calleeName = extractCalleeName(unwrapped)
    if (calleeName && CROSS_FILE_CONVERTER_HELPERS.has(calleeName)) {
      const arg0 = unwrapped.arguments[0]
      if (!arg0) return false
      if (isExplicitNonFinancialExpression(context, arg0)) return false
      return isFinancialExpression(
        context,
        arg0,
        sameFileNullableHelpers,
        allowGenericValueName,
        seen
      )
    }
    if (calleeName && sameFileNullableHelpers.has(calleeName)) {
      const arg0 = unwrapped.arguments[0]
      if (arg0 && isExplicitNonFinancialExpression(context, arg0)) return false
      if (
        arg0 &&
        isFinancialExpression(context, arg0, sameFileNullableHelpers, allowGenericValueName, seen)
      ) {
        return true
      }
    }
    if (callee?.type === 'MemberExpression') {
      const method = extractStaticKeyName(callee.property, callee.computed)
      if (method === 'get') {
        const mapName = extractFieldName(callee.object)
        if (isFinancialFieldName(mapName)) return true
      }
    }
    if (calleeName && /^(?:get|read|calc|compute|resolve)[A-Z]/u.test(calleeName)) {
      if (isFinancialFieldName(calleeName)) return true
    }
    return false
  }

  if (
    unwrapped.type === 'LogicalExpression' &&
    (unwrapped.operator === '||' || unwrapped.operator === '??')
  ) {
    return flattenLogicalChain(unwrapped).some((part) =>
      isFinancialExpression(context, part, sameFileNullableHelpers, allowGenericValueName, seen)
    )
  }

  if (unwrapped.type === 'BinaryExpression') {
    return (
      isFinancialExpression(
        context,
        unwrapped.left,
        sameFileNullableHelpers,
        allowGenericValueName,
        seen
      ) ||
      isFinancialExpression(
        context,
        unwrapped.right,
        sameFileNullableHelpers,
        allowGenericValueName,
        seen
      )
    )
  }

  return false
}

/**
 * Walk ancestors up to the nearest VariableDeclarator / Function to check if a generic-arg
 * converter/typeof/isFinite expression lives strictly inside a non-financial binding,
 * non-financial helper function (`parseTradeDateTuple`, `resolveBudgetUsed`, `normalizeCount`),
 * or a private helper whose EVERY call site in this file passes an explicitly non-financial arg
 * (e.g. `toNumberOrZero(snapshot.holdingsCount)`).
 * Never skips when the operand itself explicitly names a financial field.
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node} node
 * @param {import('estree').Node | null | undefined} operand
 * @param {{
 *   sameFileNullableHelpers: Map<string, { callsNumericParser: boolean }>,
 *   privateFnNames: Set<string>,
 *   callArgsByFnName: Map<string, Array<import('estree').Node | null>>,
 * }} fileIndex
 * @returns {boolean}
 */
const isInNonFinancialContext = (context, node, operand, fileIndex) => {
  if (
    operand &&
    isFinancialExpression(context, operand, fileIndex.sameFileNullableHelpers, false)
  ) {
    return false
  }

  /** @param {string} fnName */
  const isPrivateNonFinancialHelper = (fnName) => {
    if (!fileIndex.privateFnNames.has(fnName)) return false
    const callArgs = fileIndex.callArgsByFnName.get(fnName)
    if (!callArgs || callArgs.length === 0) return false
    return callArgs.every((arg) => arg != null && isExplicitNonFinancialExpression(context, arg))
  }

  let cur = /** @type {any} */ (node).parent
  while (cur) {
    if (cur.type === 'VariableDeclarator' && cur.id?.type === 'Identifier') {
      if (isExplicitNonFinancialName(cur.id.name)) return true
    }
    if (cur.type === 'FunctionDeclaration' && cur.id?.type === 'Identifier') {
      const fnName = cur.id.name
      if (isNonFinancialFunctionName(fnName) || isPrivateNonFinancialHelper(fnName)) return true
      return false
    }
    if (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') {
      const fnParent = cur.parent
      if (fnParent?.type === 'VariableDeclarator' && fnParent.id?.type === 'Identifier') {
        const fnName = fnParent.id.name
        return isNonFinancialFunctionName(fnName) || isPrivateNonFinancialHelper(fnName)
      }
      if (fnParent?.type === 'MethodDefinition' || fnParent?.type === 'Property') {
        const keyName = extractStaticKeyName(fnParent.key, Boolean(fnParent.computed))
        return isNonFinancialFunctionName(keyName)
      }
      return false
    }
    cur = cur.parent
  }
  return false
}

// ============================================================================
// Ternary guard matching (`typeof`, `isFinite`, nullish, comparison, bool alias)
// ============================================================================

/**
 * @typedef {{
 *   target: import('estree').Node,
 *   negated: boolean,
 *   kind: 'typeof' | 'isFinite' | 'nullish' | 'comparison',
 * }} GuardCheck
 */

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isNullOrUndefinedNode = (node) => {
  if (!node) return false
  if (node.type === 'Literal' && node.value === null) return true
  if (node.type === 'Identifier' && node.name === 'undefined') return true
  return false
}

/**
 * Match `typeof <expr> === 'number'` or `typeof <expr> === 'undefined'` (and negated forms).
 * @param {import('estree').Node | null | undefined} node
 * @returns {GuardCheck | null}
 */
const matchTypeofCheck = (node) => {
  if (!node || node.type !== 'BinaryExpression') return null
  if (!['===', '==', '!==', '!='].includes(node.operator)) return null
  const isNotEq = node.operator === '!==' || node.operator === '!='
  /** @type {import('estree').Node | null} */
  let target = null
  /** @type {string | null} */
  let typeName = null
  if (
    node.left.type === 'UnaryExpression' &&
    node.left.operator === 'typeof' &&
    node.right.type === 'Literal' &&
    typeof node.right.value === 'string'
  ) {
    target = node.left.argument
    typeName = node.right.value
  } else if (
    node.right.type === 'UnaryExpression' &&
    node.right.operator === 'typeof' &&
    node.left.type === 'Literal' &&
    typeof node.left.value === 'string'
  ) {
    target = node.right.argument
    typeName = node.left.value
  }
  if (!target || !typeName) return null
  if (typeName === 'number') {
    return { target, negated: isNotEq, kind: 'typeof' }
  }
  if (typeName === 'undefined') {
    // `typeof x === 'undefined'` is true when missing (negated polarity).
    return { target, negated: !isNotEq, kind: 'nullish' }
  }
  return null
}

/**
 * Match `x == null`, `x === null`, `x === undefined`, `x != null`, `x !== null`, `x !== undefined`.
 * @param {import('estree').Node | null | undefined} node
 * @returns {GuardCheck | null}
 */
const matchNullishComparison = (node) => {
  if (!node || node.type !== 'BinaryExpression') return null
  if (!['===', '==', '!==', '!='].includes(node.operator)) return null
  const isNullCheck = node.operator === '==' || node.operator === '==='
  if (isNullOrUndefinedNode(node.right) && !isNullOrUndefinedNode(node.left)) {
    return { target: node.left, negated: isNullCheck, kind: 'nullish' }
  }
  if (isNullOrUndefinedNode(node.left) && !isNullOrUndefinedNode(node.right)) {
    return { target: node.right, negated: isNullCheck, kind: 'nullish' }
  }
  return null
}

/**
 * Match `x > 0`, `x >= 0`, `x <= 0`, `x < 0` (and reversed `0 < x`, etc.).
 * @param {import('estree').Node | null | undefined} node
 * @returns {GuardCheck | null}
 */
const matchZeroComparison = (node) => {
  if (!node || node.type !== 'BinaryExpression') return null
  if (!['>', '>=', '<', '<='].includes(node.operator)) return null
  if (isZeroLiteral(node.right) && !isZeroLiteral(node.left)) {
    const isPositiveGuard = node.operator === '>' || node.operator === '>='
    return { target: node.left, negated: !isPositiveGuard, kind: 'comparison' }
  }
  if (isZeroLiteral(node.left) && !isZeroLiteral(node.right)) {
    const isPositiveGuard = node.operator === '<' || node.operator === '<='
    return { target: node.right, negated: !isPositiveGuard, kind: 'comparison' }
  }
  return null
}

/**
 * Match `Number.isFinite(<expr>)` or `isFinite(<expr>)`.
 * @param {import('estree').Node | null | undefined} node
 * @returns {GuardCheck | null}
 */
const matchIsFiniteCheck = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'CallExpression' || unwrapped.arguments.length !== 1) {
    return null
  }
  const callee = unwrapped.callee
  if (callee.type === 'Identifier' && callee.name === 'isFinite') {
    return { target: unwrapped.arguments[0], negated: false, kind: 'isFinite' }
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'isFinite'
  ) {
    return { target: unwrapped.arguments[0], negated: false, kind: 'isFinite' }
  }
  return null
}

/**
 * Collect all guard checks (`typeof`, `isFinite`, nullish, `> 0`, plus boolean null-guard
 * aliases like `const hasNetPnl = rawNetPnl != null; hasNetPnl ? rawNetPnl : 0`) inside
 * a ConditionalExpression test, tracking effective negation polarity.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @param {boolean} negated
 * @param {GuardCheck[]} out
 * @param {Set<object>} [seen]
 */
const collectGuardChecks = (context, node, negated, out, seen = new Set()) => {
  if (!node) return
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    collectGuardChecks(context, node.argument, !negated, out, seen)
    return
  }
  if (node.type === 'LogicalExpression' && (node.operator === '&&' || node.operator === '||')) {
    collectGuardChecks(context, node.left, negated, out, seen)
    collectGuardChecks(context, node.right, negated, out, seen)
    return
  }
  const typeofHit = matchTypeofCheck(node)
  if (typeofHit) {
    out.push({
      target: typeofHit.target,
      negated: negated ? !typeofHit.negated : typeofHit.negated,
      kind: typeofHit.kind,
    })
    return
  }
  const nullishHit = matchNullishComparison(node)
  if (nullishHit) {
    out.push({
      target: nullishHit.target,
      negated: negated ? !nullishHit.negated : nullishHit.negated,
      kind: 'nullish',
    })
    return
  }
  const cmpHit = matchZeroComparison(node)
  if (cmpHit) {
    out.push({
      target: cmpHit.target,
      negated: negated ? !cmpHit.negated : cmpHit.negated,
      kind: 'comparison',
    })
    return
  }
  const finiteHit = matchIsFiniteCheck(node)
  if (finiteHit) {
    out.push({ target: finiteHit.target, negated, kind: 'isFinite' })
    return
  }
  // Boolean guard alias: `const hasNetPnl = rawNetPnl != null; hasNetPnl ? rawNetPnl : 0`
  if (node.type === 'Identifier') {
    const variable = resolveVariable(context, node)
    if (variable && !seen.has(variable)) {
      seen.add(variable)
      const pos = node.range?.[0] ?? Number.POSITIVE_INFINITY
      const write = findLatestWrite(context, node, pos)
      if (write) {
        collectGuardChecks(context, write.value, negated, out, seen)
      }
    }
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
        'Ban missing-as-zero defaults on financial fields across src/ and api/. Grandfathered sites are tracked in config/missing-as-zero-known.json.',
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

    /** @type {ReturnType<typeof indexFileFunctions>} */
    let fileIndex = {
      sameFileNullableHelpers: new Map(),
      privateFnNames: new Set(),
      callArgsByFnName: new Map(),
    }

    /**
     * Record a violation against `config/missing-as-zero-known.json`.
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

    /**
     * Check if a CallExpression operand in `call(...) ?? 0` / `|| 0` should be flagged.
     * @param {import('estree').CallExpression} callNode
     * @param {import('estree').Node} logicalNode
     * @returns {boolean}
     */
    const isFlaggedCallOperand = (callNode, logicalNode) => {
      const callee = unwrapChain(callNode.callee)
      if (!callee) return false

      const calleeName = extractCalleeName(callNode)
      const arg0 = callNode.arguments[0]

      // 1. Cross-file nullable numeric converter helper (e.g. `toNumber(x) ?? 0`).
      if (calleeName && CROSS_FILE_CONVERTER_HELPERS.has(calleeName)) {
        if (arg0 && isExplicitNonFinancialExpression(context, arg0)) return false
        if (isInNonFinancialContext(context, logicalNode, arg0, fileIndex)) return false
        return true
      }

      // 2. Same-file nullable helper (returns null/undefined, e.g. `positive(row.qty) ?? 0`).
      if (calleeName && fileIndex.sameFileNullableHelpers.has(calleeName)) {
        if (arg0 && isExplicitNonFinancialExpression(context, arg0)) return false
        if (isInNonFinancialContext(context, logicalNode, arg0, fileIndex)) return false
        const helperInfo = fileIndex.sameFileNullableHelpers.get(calleeName)
        if (
          (arg0 && isFinancialExpression(context, arg0, fileIndex.sameFileNullableHelpers, true)) ||
          helperInfo?.callsNumericParser
        ) {
          return true
        }
      }

      // 3. Map lookup on a financial map: `valueByCode.get(code) ?? 0`, `quarterSums.get(...) || 0`
      if (callee.type === 'MemberExpression') {
        const method = extractStaticKeyName(callee.property, callee.computed)
        if (method === 'get') {
          const mapName = extractFieldName(callee.object)
          if (isFinancialFieldName(mapName)) return true
        }
      }

      // 4. Direct getter whose name denotes a financial metric: `getNullableMetricPnl(row) ?? 0`
      if (calleeName && /^(?:get|read|calc|compute|resolve)[A-Z]/u.test(calleeName)) {
        if (isFinancialFieldName(calleeName)) return true
      }

      return false
    }

    return {
      Program(programNode) {
        fileIndex = indexFileFunctions(programNode, context.sourceCode.visitorKeys)
      },

      // `<financial> ?? 0`, `<financial> || 0`, `toNumber(x) ?? 0`, `positive(row.qty) ?? 0`,
      // `const tmp = row.pnl; tmp ?? 0`, institutional `row.total ?? 0`.
      LogicalExpression(node) {
        if (node.operator !== '||' && node.operator !== '??') return
        if (!isZeroLiteral(node.right)) return

        // Direct `Number(x) || 0` / `Number(x || 0)` stays owned by `no-missing-as-zero`.
        const parent = /** @type {any} */ (node).parent
        if (
          parent &&
          parent.type === 'CallExpression' &&
          isNumericCoercionCall(parent) &&
          parent.arguments[0] === node
        ) {
          return
        }
        const feeding =
          node.left.type === 'LogicalExpression' && node.left.operator === '||'
            ? node.left.right
            : node.left
        if (isNumericCoercionCall(feeding)) return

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
            if (isCssMarginMemberAccess(unwrapped)) continue
            if (isInstitutionalTotalContext(unwrapped, node)) {
              reportFinancialZero(node)
              return
            }
            if (
              isFinancialExpression(context, unwrapped, fileIndex.sameFileNullableHelpers, true)
            ) {
              reportFinancialZero(node)
              return
            }
          }
        }
      },

      // Destructuring & parameter defaults `{ pnl = 0 }`, `{ price: p = 0 }`, `function f(pnl = 0)`.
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

      // Guarded ternaries returning a value vs 0:
      //   - `typeof x === 'number' ? x : 0`
      //   - `Number.isFinite(x) ? x : 0`
      //   - `x == null ? 0 : x`, `x === null || x === undefined ? 0 : x`
      //   - `currentPrice > 0 ? currentPrice : 0`, `hasNetPnl ? rawNetPnl : 0`
      ConditionalExpression(node) {
        const altIsZero = isZeroLiteral(node.alternate)
        const consIsZero = isZeroLiteral(node.consequent)
        if (!altIsZero && !consIsZero) return
        // Avoid flagging `cond ? 0 : 0` or count/indicator ternaries like `Number.isFinite(p) ? 1 : 0`.
        if (altIsZero && consIsZero) return
        const valueBranch = altIsZero ? node.consequent : node.alternate
        if (isPlainConstantLiteral(valueBranch)) return

        /** @type {GuardCheck[]} */
        const checks = []
        collectGuardChecks(context, node.test, false, checks)
        if (checks.length === 0) return

        const matching = checks.filter(
          (c) => (altIsZero && !c.negated) || (consIsZero && c.negated)
        )
        if (matching.length === 0) return

        // Layer A: `typeof` and `Number.isFinite` guards (blocks generic `x` too unless excluded).
        const typeOrFinite = matching.filter((c) => c.kind === 'typeof' || c.kind === 'isFinite')
        if (typeOrFinite.length > 0) {
          const allExcluded = typeOrFinite.every(
            (c) =>
              isExplicitNonFinancialExpression(context, c.target) ||
              isInNonFinancialContext(context, node, c.target, fileIndex)
          )
          if (!allExcluded) {
            reportFinancialZero(node)
            return
          }
        }

        // Layer B: nullish (`== null` / `!= null`) and comparison (`> 0` / `<= 0`) guards —
        // require a financial target or financial valueBranch (and not an excluded count/time).
        const nullOrCmp = matching.filter((c) => c.kind === 'nullish' || c.kind === 'comparison')
        if (nullOrCmp.length > 0) {
          const hasFinancialTarget = nullOrCmp.some(
            (c) =>
              !isExplicitNonFinancialExpression(context, c.target) &&
              isFinancialExpression(context, c.target, fileIndex.sameFileNullableHelpers, false)
          )
          const hasFinancialBranch =
            !isExplicitNonFinancialExpression(context, valueBranch) &&
            isFinancialExpression(context, valueBranch, fileIndex.sameFileNullableHelpers, false)
          if (
            (hasFinancialTarget || hasFinancialBranch) &&
            !isInNonFinancialContext(
              context,
              node,
              hasFinancialTarget ? nullOrCmp[0].target : valueBranch,
              fileIndex
            )
          ) {
            reportFinancialZero(node)
          }
        }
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
