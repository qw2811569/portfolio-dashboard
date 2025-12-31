// @ts-check
/**
 * Unit test for the `no-raw-holding-metric-reads` AST rule (missing-price boundary · PART B
 * enforcement). Exercises the rule directly via RuleTester so the AST coverage is pinned:
 * getter calls + holding-specific member reads + destructuring are flagged, while the
 * resolver output, generic `.value`, and non-holding fields are NOT (the W1 false-positive
 * surface Codex/Qwen called out).
 *
 * RuleTester.run() drives the global describe/it itself, so it is invoked at the top level
 * (calling it inside a vitest `it()` throws "Calling the suite function inside test function").
 */
import { RuleTester } from 'eslint'

import rule from '../../eslint-rules/no-raw-holding-metric-reads.js'

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
})

ruleTester.run('no-raw-holding-metric-reads (default)', rule, {
  valid: [
    // Sanctioned path: read off the resolver output.
    'const metric = getHoldingDisplayMetric(holding); const p = metric.pnl',
    'const p = getHoldingDisplayMetric(holding).pnl',
    'const p = row.metric.pnl',
    'const a = aggregateHoldingMetrics(holdings); const v = a.pnl',
    // Generic non-holding fields must NOT trip the rule (default: value off).
    'const v = event.target.value',
    'const v = strategy.value',
    'const v = portfolio.totalValue',
    'const v = holding.value', // value off by default
    'const { totalValue } = portfolio',
    // Non-metric holding fields are fine.
    'const c = holding.code; const q = holding.qty; const k = holding.cost',
  ],
  invalid: [
    // Getter calls — the unambiguous bypass.
    { code: 'const p = getHoldingMarketValue(holding)', errors: [{ messageId: 'getterCall' }] },
    { code: 'const p = getHoldingUnrealizedPnl(item)', errors: [{ messageId: 'getterCall' }] },
    { code: 'const p = getHoldingReturnPct(h)', errors: [{ messageId: 'getterCall' }] },
    // Holding-specific member reads.
    {
      code: 'const p = holdings.map((holding) => holding.pnl)',
      errors: [{ messageId: 'memberRead' }],
    },
    { code: 'const p = holdings.filter((h) => h.pct > 0)', errors: [{ messageId: 'memberRead' }] },
    { code: 'const v = holding.marketValue', errors: [{ messageId: 'memberRead' }] },
    // Destructuring.
    { code: 'const { pnl } = holding', errors: [{ messageId: 'destructure' }] },
    {
      code: 'const { pct, marketValue } = holding',
      errors: [{ messageId: 'destructure' }, { messageId: 'destructure' }],
    },
  ],
})

ruleTester.run('no-raw-holding-metric-reads (checkValueField)', rule, {
  valid: [
    // event.target.value object is a MemberExpression, not a holding identifier → still safe.
    { code: 'const v = event.target.value', options: [{ checkValueField: true }] },
  ],
  invalid: [
    {
      code: 'const v = holding.value',
      options: [{ checkValueField: true }],
      errors: [{ messageId: 'memberRead' }],
    },
    {
      code: 'const v = holdings.reduce((s, item) => s + item.value, 0)',
      options: [{ checkValueField: true }],
      errors: [{ messageId: 'memberRead' }],
    },
  ],
})
