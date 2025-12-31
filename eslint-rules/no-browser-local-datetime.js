// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-27 · browser-local-time-display class · marathon R7).
//
// Bans Date#toLocaleTimeString / Date#toLocaleDateString (and Date#toLocaleString on a
// `new Date(...)` receiver) that DON'T pin a `timeZone`. Without it the call renders in the
// BROWSER's local zone — wrong on this Asia/Taipei post-close surface for any non-Taipei reader.
// This one class kept recurring instance-by-instance across PRs #635 (news timeline),
// #636 (Header), #637 (daily report ×2 / trade fallback / event review + 3 hand-rolled
// getHours() formatters) — a textbook "trimmed the leaf, never gated the class". This rule
// is the gate: a new browser-local datetime display can no longer reach main.
//
// Canonical replacements (already in the repo):
//   - src/lib/datetime.js → getTaipeiClock(date) → { marketDate:'YYYY-MM-DD', hour, minute }
//   - or pass { timeZone: 'Asia/Taipei' } (=== MARKET_TIMEZONE) to the toLocale* call directly.
// Keep the display on the Taipei market clock, not the viewer's wall clock.
//
// SCOPE / known limitation (per the multi-LLM design, 2026-06-27 .tmp/loop-design/discuss.md):
//   - This rule covers the toLocale* family precisely (low false-positive). It deliberately does
//     NOT blanket-ban hand-rolled `getMonth()/getHours()` string-building, because those getters
//     are also legitimate in date validation / tests. That sub-pattern is surrogate-gated by the
//     canonical helper + a grep in the loop regression-check, not by AST.
//   - `Number#toLocaleString` (money / share counts) is INTENTIONALLY untouched: only a literal
//     `new Date(...).toLocaleString(...)` receiver is flagged, never a numeric receiver.
//
// Extension (2026-07-03 · marathon SWEEP-25 · #54 + accuracyGateUi.formatRetryAt): the toLocale*
// family above is one way to reach the browser-local clock; `new Intl.DateTimeFormat(locale, opts)`
// is the OTHER, and R7 didn't cover it — so trackedStocksSync.formatTrackedStocksSyncTime and
// accuracyGateUi.formatRetryAt both rendered an absolute instant's hour:minute in the viewer's zone
// (a Tokyo reader saw the wrong sync/retry clock). We gate ONLY the time-of-day case: an
// `Intl.DateTimeFormat` options literal that carries hour/minute/second (or timeStyle) but no
// timeZone. Date-only Intl.DateTimeFormat (month/day, en-CA 'YYYY-MM-DD' part extraction) is left
// legal on purpose — those are fed local-constructed dates where pinning Taipei could day-shift a
// far-east reader (the parseFlexibleDate concern), so blanket-banning them would trade one bug for
// another. Time-of-day is where the viewer-zone divergence is unambiguously wrong.
//   GATED forms (all equivalent renderings): `new Intl.DateTimeFormat(opts)` AND the callable
//   `Intl.DateTimeFormat(opts)` (no `new` — spec-equivalent, Codex R1), with options read from an
//   inline object literal including computed *literal* keys (`{ ['hour']: … }`).
//   OUT OF SCOPE (documented — identical conservatism to classifyOptions on the toLocale* family, which
//   likewise does not resolve variables): options behind an identifier (`new Intl.DateTimeFormat(loc,
//   opts)`), a dynamic spread (`{ ...opts }`), a function-call result, or an aliased constructor
//   (`const DTF = Intl.DateTimeFormat`). The rule cannot see those fields statically and does NOT
//   report (zero false positives). Holding this extension to same-scope variable resolution would apply
//   a stricter bar than the base toLocale* rule it extends. That residual is covered by defense-in-depth:
//   the two fixed sites carry TZ-forced behavior tests (trackedStocksSync / accuracyGateUi timezone
//   tests) that fail if the Taipei pin is ever lost, whatever the syntax.
//
// Escape hatch (must carry a reason, per docs/decisions/2026-05-03-code-rules-governance.md):
//   // eslint-disable-next-line codebase-rules/no-browser-local-datetime -- ticket=... reason=...
//   // eslint-disable-next-line codebase-rules/no-browser-local-datetime -- grandfathered/2026-06-27 (server-side date, server-TZ class DEFERRED)

const LOCALE_DATE_METHODS = new Set(['toLocaleTimeString', 'toLocaleDateString'])

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node is `new Date(...)`
 */
const isNewDate = (node) =>
  !!node &&
  node.type === 'NewExpression' &&
  node.callee.type === 'Identifier' &&
  node.callee.name === 'Date'

/**
 * @param {import('estree').Node | undefined} node the first argument of a `.replace(...)` call
 * @returns {boolean} true if it targets a forward slash — `'/'` or a regex like `/\//g`. This keeps
 *   the new-Date-from-replace check scoped to the slash→dash date idiom (not e.g. `.replace('Z','')`).
 */
const targetsSlash = (node) => {
  if (!node || node.type !== 'Literal') return false
  if (typeof node.value === 'string') return node.value.includes('/')
  // Regex literal: ESTree exposes `.regex.pattern` (e.g. '\\/' for /\//).
  return !!(node.regex && typeof node.regex.pattern === 'string' && node.regex.pattern.includes('/'))
}

/**
 * @param {import('estree').CallExpression} node
 * @returns {string | null} the toLocale* method name if this is a non-computed member call, else null
 */
const localeMethodName = (node) => {
  const callee = node.callee
  if (callee.type !== 'MemberExpression' || callee.computed) return null
  if (callee.property.type !== 'Identifier') return null
  return callee.property.name
}

/**
 * @param {import('estree').Node | undefined} optionsArg the 2nd arg of the toLocale* call
 * @returns {'missing' | 'no-timezone' | 'ok' | 'unknown'}
 *   missing      → no options object at all
 *   no-timezone  → an object literal WITHOUT a timeZone property
 *   ok           → an object literal WITH a timeZone property (or spread we can't see into → trust)
 *   unknown      → options is an identifier / call we can't statically inspect → don't report (conservative)
 */
const classifyOptions = (optionsArg) => {
  if (!optionsArg) return 'missing'
  if (optionsArg.type !== 'ObjectExpression') return 'unknown'
  for (const prop of optionsArg.properties) {
    // A spread (...opts) could carry timeZone — be conservative and treat as ok.
    if (prop.type === 'SpreadElement') return 'ok'
    if (
      prop.type === 'Property' &&
      // Identifier keys must be non-computed (`{ timeZone }`); Literal keys are readable either way
      // (`{ 'timeZone' }` or the computed `{ ['timeZone'] }`).
      ((prop.key.type === 'Identifier' && !prop.computed && prop.key.name === 'timeZone') ||
        (prop.key.type === 'Literal' && prop.key.value === 'timeZone'))
    ) {
      return 'ok'
    }
  }
  return 'no-timezone'
}

/** Intl.DateTimeFormat options keys that render a time-of-day component (viewer-zone sensitive). */
const TIME_OF_DAY_FIELDS = new Set(['hour', 'minute', 'second', 'timeStyle', 'dayPeriod', 'fractionalSecondDigits'])

/**
 * @param {import('estree').Node | undefined} optionsArg an Intl.DateTimeFormat options literal
 * @returns {boolean} true if it declares a time-of-day field (hour/minute/second/timeStyle/…).
 *   Date-only option sets (month/day/year/weekday) return false → left legal (see header SCOPE note).
 */
const hasTimeOfDayField = (optionsArg) => {
  if (!optionsArg || optionsArg.type !== 'ObjectExpression') return false
  return optionsArg.properties.some(
    (prop) =>
      prop.type === 'Property' &&
      // Identifier keys must be non-computed (`{ hour }`); Literal keys are readable either way
      // (`{ 'hour' }` or the computed `{ ['hour'] }`).
      ((prop.key.type === 'Identifier' && !prop.computed && TIME_OF_DAY_FIELDS.has(prop.key.name)) ||
        (prop.key.type === 'Literal' && TIME_OF_DAY_FIELDS.has(String(prop.key.value)))),
  )
}

/**
 * @param {import('estree').Node} callee the callee of a New/Call expression
 * @returns {boolean} true if callee is the `Intl.DateTimeFormat` member expression. Used by BOTH the
 *   `new Intl.DateTimeFormat(...)` (NewExpression) and the equivalent callable `Intl.DateTimeFormat(...)`
 *   (CallExpression) forms — the spec allows either and they render identically.
 */
const isIntlDateTimeFormatCallee = (callee) => {
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Intl' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'DateTimeFormat'
  )
}

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban Date#toLocaleTimeString / toLocaleDateString (and new Date().toLocaleString) without a timeZone — they render in the browser local zone instead of the Asia/Taipei market clock. Pass { timeZone: "Asia/Taipei" } or use getTaipeiClock (src/lib/datetime.js).',
    },
    schema: [],
    messages: {
      browserLocalDatetime:
        'Browser-local datetime display: `{{ method }}(...)` without a `timeZone`. ' +
        "On this Asia/Taipei post-close surface this renders in the viewer's local zone — wrong for any non-Taipei reader.\n" +
        "Pass { timeZone: 'Asia/Taipei' } (=== MARKET_TIMEZONE), or derive from getTaipeiClock(date) in src/lib/datetime.js.\n" +
        'Escape: // eslint-disable-next-line codebase-rules/no-browser-local-datetime -- ticket=... reason=...',
      newDateFromSlashReplace:
        'Browser-local date parse: `new Date(x.replace(...))`. The slash→dash rewrite turns a date-only ' +
        'string into an ISO date, which `new Date` reads as UTC midnight — so getDate()/getDay() roll ' +
        'back a day west of UTC (a NY user saw 4/26 週日 for a 4/27 市場日期).\n' +
        'Use parseFlexibleDate (src/lib/datetime.js): it builds via `new Date(y, m-1, d)` (local), so the ' +
        'calendar day + weekday stay correct in every zone.\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-browser-local-datetime -- ticket=... reason=...',
      intlTimeOfDayNoTimezone:
        'Browser-local time display: `Intl.DateTimeFormat(...)` with a time-of-day field ' +
        '(hour/minute/second) but no `timeZone`. On this Asia/Taipei post-close surface it renders the ' +
        "instant in the viewer's local zone — a non-Taipei reader sees the wrong clock.\n" +
        "Pass { timeZone: 'Asia/Taipei' } (=== MARKET_TIMEZONE), or derive from getTaipeiClock(date) in src/lib/datetime.js.\n" +
        'Escape: // eslint-disable-next-line codebase-rules/no-browser-local-datetime -- ticket=... reason=...',
    },
  },
  create(context) {
    // Report a tz-less time-of-day Intl.DateTimeFormat (either `new Intl.DateTimeFormat(...)` or the
    // equivalent callable `Intl.DateTimeFormat(...)`). Only fires when the options literal declares a
    // time-of-day field and has no timeZone; date-only sets and un-inspectable options are left alone.
    const reportIfTzLessTimeOfDay = (node, optionsArg) => {
      if (hasTimeOfDayField(optionsArg) && classifyOptions(optionsArg) === 'no-timezone') {
        context.report({ node, messageId: 'intlTimeOfDayNoTimezone' })
      }
    }

    return {
      CallExpression(node) {
        // Callable form `Intl.DateTimeFormat(locale, { hour, ... })` (no `new`) — spec-equivalent to the
        // constructor and renders identically, so gate it the same way (Codex R1).
        if (isIntlDateTimeFormatCallee(node.callee)) {
          reportIfTzLessTimeOfDay(node, node.arguments[1])
          return
        }

        const method = localeMethodName(node)
        if (!method) return

        // toLocaleTimeString / toLocaleDateString: ALWAYS a Date method → always in scope.
        // toLocaleString: only when the receiver is literally `new Date(...)` (never a number).
        const callee = /** @type {import('estree').MemberExpression} */ (node.callee)
        const isLocaleDateMethod = LOCALE_DATE_METHODS.has(method)
        const isDateToLocaleString = method === 'toLocaleString' && isNewDate(callee.object)
        if (!isLocaleDateMethod && !isDateToLocaleString) return

        const verdict = classifyOptions(node.arguments[1])
        if (verdict === 'missing' || verdict === 'no-timezone') {
          context.report({ node, messageId: 'browserLocalDatetime', data: { method } })
        }
      },
      // `new Date(x.replace(<slash>, ...))` — the slash→dash-then-parse idiom that mints UTC-midnight
      // dates. Scoped to a slash-targeting replace so an unrelated `.replace('Z','')` etc. is not
      // flagged (Codex R1). Precise + zero false positive on the repo. NOTE: a bare `new Date(dashStr)`
      // (no .replace) is intentionally NOT caught — `new Date(<string>)` is too broad to ban (27 UI
      // sites), so that residual is surrogate-gated by the parseFlexibleDate convention, not AST.
      NewExpression(node) {
        // `new Intl.DateTimeFormat(locale, { hour, minute, ... })` without a timeZone — the constructor
        // twin of the toLocale* class. Scoped to time-of-day option sets so date-only extraction
        // (month/day, en-CA part-reading) stays legal (see header SCOPE note).
        if (isIntlDateTimeFormatCallee(node.callee)) {
          reportIfTzLessTimeOfDay(node, node.arguments[1])
          return
        }

        if (node.callee.type !== 'Identifier' || node.callee.name !== 'Date') return
        const arg = node.arguments[0]
        if (
          arg &&
          arg.type === 'CallExpression' &&
          arg.callee.type === 'MemberExpression' &&
          !arg.callee.computed &&
          arg.callee.property.type === 'Identifier' &&
          arg.callee.property.name === 'replace' &&
          targetsSlash(arg.arguments[0])
        ) {
          context.report({ node, messageId: 'newDateFromSlashReplace' })
        }
      },
    }
  },
}
