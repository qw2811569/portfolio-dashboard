import { readFileSync } from 'node:fs'

import noConsoleError from './eslint-rules/no-console-error.js'
import js from '@eslint/js'
import globals from 'globals'
import reactPlugin from 'eslint-plugin-react'
import reactHooksPlugin from 'eslint-plugin-react-hooks'
import noStyleTypography from './eslint-rules/no-style-typography.js'
import noStyleSpreadInComponents from './eslint-rules/no-style-spread-in-components.js'
import noMixedStateSources from './eslint-rules/no-mixed-state-sources.js'
import noComponentTrycatch from './eslint-rules/no-component-trycatch.js'
import noSetstateInRender from './eslint-rules/no-setstate-in-render.js'
import noInlineSoftState from './eslint-rules/no-inline-soft-state.js'
import noMissingAsZero from './eslint-rules/no-missing-as-zero.js'
import noMissingFinancialZero from './eslint-rules/no-missing-financial-zero.js'
import noBrowserLocalDatetime from './eslint-rules/no-browser-local-datetime.js'
import noIsfiniteNumberCoercion from './eslint-rules/no-isfinite-number-coercion.js'
import noRawHoldingMetricReads from './eslint-rules/no-raw-holding-metric-reads.js'
import noAriaSelectedWithoutSupportingRole from './eslint-rules/no-aria-selected-without-supporting-role.js'
import noUnguardedOptionalStringify from './eslint-rules/no-unguarded-optional-stringify.js'
import noRawSignedZero from './eslint-rules/no-raw-signed-zero.js'

const finiteFlowRatchetBaseline = JSON.parse(
  readFileSync(new URL('./config/finite-flow-ratchet-baseline.json', import.meta.url), 'utf8')
)

export default [
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { 'client-diagnostics': { rules: { 'no-console-error': noConsoleError } } },
    rules: { 'client-diagnostics/no-console-error': 'error' },
  },
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', '**/*.min.js'],
  },
  {
    files: [
      'src/components/**/*.{js,jsx}',
      'src/hooks/**/*.{js,jsx}',
      'src/pages/**/*.{js,jsx}',
      'src/lib/**/*.{js,jsx}',
    ],
    plugins: {
      'codebase-rules': {
        rules: {
          'no-style-typography': noStyleTypography,
          'no-style-spread-in-components': noStyleSpreadInComponents,
          'no-mixed-state-sources': noMixedStateSources,
          'no-component-trycatch': noComponentTrycatch,
          'no-setstate-in-render': noSetstateInRender,
          'no-inline-soft-state': noInlineSoftState,
          'no-missing-as-zero': noMissingAsZero,
          'no-missing-financial-zero': noMissingFinancialZero,
          'no-browser-local-datetime': noBrowserLocalDatetime,
          'no-isfinite-number-coercion': noIsfiniteNumberCoercion,
          'no-raw-holding-metric-reads': noRawHoldingMetricReads,
          'no-aria-selected-without-supporting-role': noAriaSelectedWithoutSupportingRole,
          'no-unguarded-optional-stringify': noUnguardedOptionalStringify,
          'no-raw-signed-zero': noRawSignedZero,
        },
      },
    },
    rules: {
      // signed-zero gate (2026-07-08 · SWEEP-39, structural prevention for the
      // SWEEP-38/38b/38c signed-zero family). 'error' for CI teeth — `npm run lint`
      // exits 0 on warnings, so warn-level has no gate. The family was fixed
      // reactively across ~55 sites in 3 sweeps and kept recurring in audit-missed
      // files (lib/hooks); this rule blocks NEW hand-rolled `${x>=0?'+':''}${x.toFixed()}`
      // signed formatters. Post-migration tree is clean (0 violations), so no
      // grandfather disables are needed.
      'codebase-rules/no-raw-signed-zero': 'error',
      'codebase-rules/no-style-typography': 'error',
      'codebase-rules/no-style-spread-in-components': 'warn',
      'codebase-rules/no-mixed-state-sources': 'warn',
      'codebase-rules/no-component-trycatch': 'warn',
      'codebase-rules/no-setstate-in-render': 'warn',
      // B-020 split B4 (full-sweep 2026-05-25). Wave 4d R2 (Codex P1):
      // promoted from `warn` → `error` because plain `npm run lint`
      // exits 0 on warnings, so a warn-level rule has no CI teeth —
      // a future inline registry phrase could land green. The two
      // intentional existing sites (DashboardPanel hero pull-quote +
      // accuracyGateUi REASON_LABELS) carry explicit per-line
      // disables with ticket=B-020-B4 + reason=..., so promoting is
      // safe today.
      'codebase-rules/no-inline-soft-state': 'error',
      // ROOT-A gate (2026-06-21 deep root-cause fix). 'error' for CI teeth —
      // `npm run lint` exits 0 on warnings, so warn-level has no gate. Existing
      // ~200 src violations carry grandfather disables (grep
      // `grandfathered/2026-06-21` for the migration backlog); NEW
      // `Number(x)||0` / `parseFloat(x)||0` / `Number(x)??0` is blocked.
      'codebase-rules/no-missing-as-zero': 'error',
      'codebase-rules/no-missing-financial-zero': 'error',
      // browser-local-time-display gate (2026-06-27 · marathon R7). 'error' for CI teeth.
      // This class recurred instance-by-instance across #635/#636/#637 with no gate; this rule
      // blocks any NEW Date#toLocale{Time,Date}String / new Date().toLocaleString without a
      // timeZone in client display code. The 7 known sites are fixed in this same PR (#637), so
      // src/ starts clean (zero grandfather disables needed). Server-side api/ date formatting is
      // a separate root (server-TZ) and intentionally out of this block's scope.
      'codebase-rules/no-browser-local-datetime': 'error',
      // aria-selected-on-unsupported-role gate (2026-06-27 · marathon canary). 'error' for CI teeth.
      // The repo has no jsx-a11y plugin, so an invalid `aria-selected` on a bare <button> (silently
      // ignored by screen readers) slipped in twice (LogPanel filter tabs, CmdKPalette items). Both
      // are fixed in this same PR (LogPanel gains role="tab" inside its tablist; CmdKPalette switches
      // to aria-current), so src/ starts clean. role="tab"/option/row/... keep aria-selected; a
      // dynamic role={expr} is left alone.
      'codebase-rules/no-aria-selected-without-supporting-role': 'error',
      // optional-stringify-renders-undefined gate (2026-06-27 · marathon canary). 'error' for CI teeth.
      // `${x?.toLocaleString()}元` renders "undefined元" when x is nullish (the `?.` admits x can be
      // null). The 3 known sites (TradePanel ×2, DailyReportSections) are fixed in this same PR with a
      // `!= null ? … : '—'` fallback, so src/ starts clean. Guarded `x?.toLocaleString() ?? ''` is allowed.
      'codebase-rules/no-unguarded-optional-stringify': 'error',
    },
  },
  {
    // Register data-boundary rules for src areas outside the legacy UI/lib scope above,
    // including stores, contexts, src root files, and `.mjs` modules (e.g. src/lib/contracts/index.mjs).
    files: ['src/*.{js,jsx,mjs}', 'src/**/*.{js,jsx,mjs}'],
    ignores: [
      'src/components/**/*.{js,jsx}',
      'src/hooks/**/*.{js,jsx}',
      'src/pages/**/*.{js,jsx}',
      'src/lib/**/*.{js,jsx}',
    ],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    plugins: {
      'codebase-rules': {
        rules: {
          'no-missing-as-zero': noMissingAsZero,
          'no-missing-financial-zero': noMissingFinancialZero,
          'no-isfinite-number-coercion': noIsfiniteNumberCoercion,
        },
      },
    },
    rules: {
      'codebase-rules/no-missing-as-zero': 'error',
      'codebase-rules/no-missing-financial-zero': 'error',
    },
  },
  {
    // ROOT-A and nullable-coercion gates extend to api/ — the original missing-as-zero bug
    // (finmind-cross-source margin → fabricated -100%) lived here. api/ is not
    // otherwise linted, so this block registers only the data-boundary rules needed here
    // instead of retro-enforcing the full client ruleset on Node code.
    // no-browser-local-datetime joins them for #1105: on the server the "local" zone is the
    // VM's (TZ unset, so UTC), and an unpinned toLocale* printed the day before for anything
    // between Taipei 00:00 and 08:00 (api/research.js report dates, api/analyst-reports.js
    // publish dates). api/ had exactly those two violations, both fixed with this rule.
    files: ['api/**/*.js'],
    plugins: {
      'codebase-rules': {
        rules: {
          'no-missing-as-zero': noMissingAsZero,
          'no-missing-financial-zero': noMissingFinancialZero,
          'no-isfinite-number-coercion': noIsfiniteNumberCoercion,
          'no-browser-local-datetime': noBrowserLocalDatetime,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'codebase-rules/no-missing-as-zero': 'error',
      'codebase-rules/no-missing-financial-zero': 'error',
      'codebase-rules/no-browser-local-datetime': 'error',
    },
  },
  {
    // Extend only the two missing-as-zero gates to api/**/*.mjs without expanding other rules.
    files: ['api/**/*.mjs'],
    plugins: {
      'codebase-rules': {
        rules: {
          'no-missing-as-zero': noMissingAsZero,
          'no-missing-financial-zero': noMissingFinancialZero,
        },
      },
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'codebase-rules/no-missing-as-zero': 'error',
      'codebase-rules/no-missing-financial-zero': 'error',
    },
  },
  {
    // ROOT (missing-price boundary) gate. After PART A emits null metrics for an unpriced
    // holding, the getters still re-fabricate -cost/-100% and a raw `.pnl`/`.pct`/`.marketValue`
    // read lies elsewhere — this rule forces display/aggregation/prompt/export code through
    // getHoldingDisplayMetric / aggregateHoldingMetrics (src/lib/holdingDisplayMetrics.js).
    // Enforced 'error' on the fully read-eliminated aggregation path; the `files` scope EXPANDS
    // per themed backlog PR as each file's raw reads are migrated. A 2026-08-02 default-rule probe
    // over src/** (before producer/resolver classification) found 143 violations across 40 files;
    // that is an unclassified inventory, not a trustworthy "sites left" count.
    // The producer/resolver zone is intentionally NOT in scope (it legitimately reads raw).
    // No `plugins` key here: the main src block (which also matches these files) already
    // registers the `codebase-rules` plugin, and flat config forbids redefining it. We only
    // raise the severity for this scope.
    files: ['src/hooks/usePortfolioDerivedData.js'],
    rules: {
      'codebase-rules/no-raw-holding-metric-reads': 'error',
    },
  },
  {
    // Nullable/unknown Number-extraction gate (2026-06-27 canary + 2026-08-02 follow-up).
    // The finite-flow baseline binds existing lint-visible flows to both their raw source and
    // controlling guard; it remains an active ESLint input, not a standalone ratchet artifact.
    //
    // Migration plan:
    //   A. BASELINE runtime protection: trace aliases, boolean guards, negation, reassignment, and
    //      callee aliases. Exact finite-flow fingerprints grandfather only today's guard semantics.
    //   B. MUST FIX strict batch: news event normalization/render extraction is fully raw-free in
    //      this round and gets `banRawNumberCalls` below. That source-level hard line blocks alias
    //      chain, boolean guard, negation, and reassignment without relying on guard AST shape.
    //      Boolean sorting uses booleanSortKey; verified date/time digit tokens use a named parser.
    //   C. #941: optional/member extraction. D. #942: identifier/arithmetic/defaulting conversion.
    //      Both have owner + trigger in the baseline. The verified date-fragment and intentional
    //      toFixed round-trip exceptions are exact named entries there; boolean ordering uses the
    //      named booleanSortKey helper.
    //
    // Scope covers every src JS/JSX file plus api/. The plugin is registered by the legacy src,
    // expanded src, and api blocks above without applying browser-only rules to Node code.
    files: ['src/*.{js,jsx}', 'src/**/*.{js,jsx}', 'api/**/*.js'],
    ignores: ['src/lib/numericUtils.js', 'src/lib/holdingsActionRail.js'],
    rules: {
      'codebase-rules/no-isfinite-number-coercion': [
        'error',
        {
          traceGuardAliases: true,
          grandfatheredFiniteFlows: finiteFlowRatchetBaseline.flows,
        },
      ],
    },
  },
  {
    // First strict hard-line batch: these modules consume raw news/event payloads and are now free
    // of direct Number() calls. Any reintroduction fails even if it is hidden behind an alias,
    // reassignment, or a guard shape the source-level hard line does not need to understand.
    files: [
      'src/lib/newsTimelineHelpers.js',
      'src/components/news/CanonicalNewsSurface.jsx',
      'src/components/news/NewsTimelineViews.jsx',
    ],
    rules: {
      'codebase-rules/no-isfinite-number-coercion': ['error', { banRawNumberCalls: true }],
    },
  },
  {
    files: ['src/**/*.{js,jsx}'],
    ignores: ['src/lib/dataAdapters/finmindClient.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    settings: {
      react: {
        version: 'detect',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...reactPlugin.configs.recommended.rules,
      ...reactHooksPlugin.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      // Phase E.3 · per Charter Phase E · upgrade exhaustive-deps to error
      'react-hooks/exhaustive-deps': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'prefer-const': 'warn',
      'no-var': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "Literal[value='https://api.finmindtrade.com/api/v4/data']",
          message:
            'Route FinMind access through src/lib/dataAdapters/finmindAdapter.js or finmindClient.js boundary.',
        },
        {
          // Phase 4B (UTC date trap sweep) — block re-introduction of the
          // canonical `new Date().toISOString().slice(...)` pattern (the
          // "today UTC" trap Phase 1 R1 identified). Use `todayStorageDate()`
          // / `todaySlashDate()` / `todayCompactDate()` from
          // `src/lib/datetime.js`. Narrowed to `new Date()` (no args) +
          // `.toISOString()` + `.slice(...)` chain — does NOT block legitimate
          // formatting of a specific Date object via `someDate.toISOString().slice(...)`,
          // which may be intentional (caller passing UTC-anchored Date).
          selector:
            "CallExpression[callee.object.callee.object.type='NewExpression'][callee.object.callee.object.callee.name='Date'][callee.object.callee.object.arguments.length=0][callee.object.callee.property.name='toISOString'][callee.property.name='slice']",
          message:
            'UTC date trap: `new Date().toISOString().slice(...)` returns UTC, not Asia/Taipei. Use `todayStorageDate()` / `todaySlashDate()` / `todayCompactDate()` from `src/lib/datetime.js`.',
        },
      ],
    },
  },
  // 2026-06-03 W2 (Codex pre-flight §Step 7 amendment): UI surface scope
  // must not call the low-level `selectLatestDailyReport` primitive
  // directly. Use `selectDailyReportForSurface(intent, ctx)` from
  // src/lib/dailyReportSurfaceSelection.js instead. The library callers
  // (dailyReportSurfaceSelection.js itself, runtime-selection, prompt
  // template + dashboard headline engine pending W5 migration) are
  // outside this `files` scope and therefore unaffected.
  // Decision doc: docs/decisions/2026-06-03-daily-surface-selector.md §7.
  {
    files: [
      'src/components/**/*.{js,jsx}',
      'src/pages/**/*.{js,jsx}',
      'src/hooks/useRoute*Page.js',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/dailyReportContract.js', '**/dailyReportContract'],
              importNames: ['selectLatestDailyReport'],
              message:
                'Use `selectDailyReportForSurface(intent, ctx)` from `src/lib/dailyReportSurfaceSelection.js` instead. See docs/decisions/2026-06-03-daily-surface-selector.md §7.',
            },
          ],
        },
      ],
    },
  },
]
