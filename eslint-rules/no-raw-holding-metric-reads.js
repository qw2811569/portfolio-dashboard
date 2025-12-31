// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-25 · missing-price boundary · PART B enforcement).
//
// After PART A, a held position with no resolvable price carries value/pnl/pct=null and
// `integrityIssue==='missing-price'`. But the legacy getters re-fabricate −cost / −100% from
// price=0 (their `typeof item.pnl === 'number'` guard falls through on null), and any consumer
// that reads `holding.pnl` / `.pct` / `.marketValue` directly — or calls those getters — gets
// the fabricated "total wipeout" the C1 saga was about. This rule forces display / aggregation
// / prompt / export modules to route through the integrity-aware resolver instead:
//
//   src/lib/holdingDisplayMetrics.js
//     getHoldingDisplayMetric(holding) → { hasMissingPrice, value, pnl, pct, ... }  (null when missing)
//     aggregateHoldingMetrics(holdings) → integrity-aware portfolio totals (excludes unpriced)
//     formatHoldingDisplayValue(value, fmt) → '—' for null, never $0 / -100%
//
// The metric-producer/resolver zone (holdings.js, holdingMath.js, holdingDisplayMetrics.js,
// holdingsGlanceMetrics.js) is allowlisted via eslint.config.js `ignores` — those files
// legitimately read raw fields / call getters because they have already proven the holding
// is priced (or they ARE the producer).
//
// Conservative by design (Codex/Qwen W1): it flags the unambiguous bypass — the three getter
// calls + the holding-specific member reads `.pnl` / `.pct` / `.marketValue` + their
// destructuring. Bare `.value` is too generic for CI (strategy.value / event.target.value /
// portfolio.totalValue) so it is OFF by default and only surfaced under `checkValueField:true`
// for the local inventory cross-check against the manual scan.
//
// Escape hatch (must carry a reason, per docs/decisions/2026-05-03-code-rules-governance.md):
//   // eslint-disable-next-line codebase-rules/no-raw-holding-metric-reads -- ticket=... reason=...
//   // eslint-disable-next-line codebase-rules/no-raw-holding-metric-reads -- grandfathered/2026-06-25 (pending migration)

/** Getters that recompute a price-dependent metric and so can re-fabricate the wipeout. */
const METRIC_GETTERS = new Set([
  'getHoldingMarketValue',
  'getHoldingUnrealizedPnl',
  'getHoldingReturnPct',
])
// getHoldingCostBasis is intentionally NOT here: cost basis is cost×qty, independent of price,
// so it stays honest even for a missing-price holding.

/** Property names specific enough to a holding metric that a raw read is almost always a bypass. */
const METRIC_FIELDS = new Set(['pnl', 'pct', 'marketValue'])

/**
 * Object identifiers that conventionally denote the resolver's OUTPUT (not a raw holding), so
 * reading `.pnl` / `.pct` off them is the sanctioned path. This is a convenience allowlist on
 * top of the in-file origin tracking below (which catches any name assigned from the resolver).
 */
const RESOLVER_OUTPUT_NAMES = new Set(['metric', 'displayMetric', 'display', 'agg', 'aggregate'])

/** The sanctioned entry points whose return value is integrity-aware (safe to read fields off). */
const RESOLVER_CALLS = new Set(['getHoldingDisplayMetric', 'aggregateHoldingMetrics'])

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Force display/aggregation/prompt/export code through the integrity-aware holding resolver (getHoldingDisplayMetric / aggregateHoldingMetrics) instead of reading raw holding.pnl/.pct/.marketValue or calling the metric getters — which re-fabricate -cost / -100% for a missing-price holding.',
    },
    schema: [
      {
        type: 'object',
        properties: { checkValueField: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      getterCall:
        'Raw holding metric getter `{{ name }}(...)`. For a missing-price holding it recomputes a fabricated -cost / -100% from price=0. ' +
        'Route through getHoldingDisplayMetric / aggregateHoldingMetrics (src/lib/holdingDisplayMetrics.js).\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-raw-holding-metric-reads -- ticket=... reason=...',
      memberRead:
        'Raw holding metric read `.{{ field }}`. A missing-price holding carries null here (PART A) but raw access lies elsewhere. ' +
        'Read it off getHoldingDisplayMetric(holding) instead (src/lib/holdingDisplayMetrics.js).\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-raw-holding-metric-reads -- ticket=... reason=...',
      destructure:
        'Raw holding metric destructure `{ {{ field }} }`. Use getHoldingDisplayMetric(holding) so missing-price stays null instead of a fabricated number.\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-raw-holding-metric-reads -- ticket=... reason=...',
    },
  },
  create(context) {
    const options = context.options[0] || {}
    const checkValueField = options.checkValueField === true

    // Names bound in this file to a resolver/aggregator return value, e.g.
    // `const agg = aggregateHoldingMetrics(holdings)` → reading `agg.pnl` is sanctioned.
    // ESLint visits declarations before their later reads, so a single-pass Set suffices for
    // the common `const x = resolver(); x.pnl` pattern (shadowing is rare and inventory mode
    // + the scan cross-check would surface any miss).
    const resolverDerived = new Set()

    const isCheckedField = (name) =>
      METRIC_FIELDS.has(name) || (checkValueField && name === 'value')

    return {
      VariableDeclarator(node) {
        if (
          node.id.type === 'Identifier' &&
          node.init &&
          node.init.type === 'CallExpression' &&
          node.init.callee.type === 'Identifier' &&
          RESOLVER_CALLS.has(node.init.callee.name)
        ) {
          resolverDerived.add(node.id.name)
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && METRIC_GETTERS.has(node.callee.name)) {
          context.report({ node, messageId: 'getterCall', data: { name: node.callee.name } })
        }
      },
      // `holding.pnl`, `h.pct`, `item.marketValue` — a metric field read off a BARE holding
      // identifier. Restricting to an Identifier object is what keeps `event.target.value`,
      // `row.metric.pnl`, and `getHoldingDisplayMetric(h).pnl` (non-identifier objects) clean.
      MemberExpression(node) {
        if (node.computed || node.property.type !== 'Identifier') return
        if (node.object.type !== 'Identifier') return
        const field = node.property.name
        if (!isCheckedField(field)) return
        if (RESOLVER_OUTPUT_NAMES.has(node.object.name)) return
        if (resolverDerived.has(node.object.name)) return
        context.report({ node, messageId: 'memberRead', data: { field } })
      },
      // `const { pnl, pct, marketValue } = holding`
      ObjectPattern(node) {
        for (const prop of node.properties) {
          if (
            prop.type === 'Property' &&
            !prop.computed &&
            prop.key.type === 'Identifier' &&
            isCheckedField(prop.key.name)
          ) {
            context.report({ node: prop, messageId: 'destructure', data: { field: prop.key.name } })
          }
        }
      },
    }
  },
}
