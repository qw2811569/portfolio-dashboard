/**
 * `codebase-rules/no-inline-soft-state` (B-020 split B4, full-sweep
 * 2026-05-25). Catches inline copy in `src/components/**` that
 * duplicates one of the canonical soft-state tokens from
 * `src/lib/copyTokens.js`. The intent is NOT to ban every bespoke
 * narrative phrase (most `<SoftMessage>` callsites legitimately
 * render domain-specific copy like "估值資料暫時還沒跟上"); only the
 * exact registry phrases trigger.
 *
 * Why a hardcoded list instead of importing the registry:
 * - ESLint rule modules run synchronously at config-load time and
 *   live in a different module graph from the runtime. Importing
 *   the registry would couple two graphs and slow lint startup.
 * - Sync is enforced by `tests/lib/lintNoInlineSoftStateDriftGuard.test.js`,
 *   which fails if the registry adds a phrase the rule doesn't know
 *   about. R2 (Codex Wave 4d P2): the drift guard now derives the
 *   surface list from `SOFT_STATE_SURFACES` so new surfaces close
 *   the cross-check automatically.
 *
 * Escape hatch: when a callsite genuinely needs to repeat a registry
 * phrase (e.g. a fixture string, a copy A/B test), add
 * `// eslint-disable-next-line codebase-rules/no-inline-soft-state -- ticket=<ID> reason=<why>`.
 *
 * Static-analysis limitation (R2, Codex Wave 4d P3 ask):
 * - The rule operates on AST literals. It cannot see runtime values.
 *   `<SoftMessage>{label}</SoftMessage>` where `label` resolves to a
 *   banned phrase at runtime is NOT flagged because the AST only
 *   carries the identifier `label`, not its eventual string value.
 *   This is by design — runtime data-flow analysis would require
 *   type-aware lint which we deliberately do not run for this rule.
 *   The intended catch is the source-level drift (a contributor
 *   typing the string literal anywhere in the codebase); for runtime
 *   interpolation, code review + the registry-imported `getSoftStateMessage`
 *   helper is the gate instead.
 */

// Tier defaults (loading / empty / error / degraded) — match
// `DEFAULTS` in `src/lib/copyTokens.js`. Surface-override labels
// follow below.
const BANNED_PHRASES = new Set([
  // Current registry labels (#1116); retain the old labels below to reject regressions.
  '正在讀取資料',
  '正在讀取組合資料',
  '組合訊號不足',
  '正在讀取持倉資料',
  '正在讀取研究資料',
  // Shared service banner (#1116 Round 2); keep both prior headlines as regression traps.
  '部分資料狀態異常或更新失敗',
  '部分區塊可能沿用前一次成功的資料，請留意資料日期與狀態提示。',
  '多項資料狀態需確認 · 請檢查日期與範圍',
  '資料源暫時卡住 · 系統先用前一版數字撐 · 稍後自動補正',
  // DEFAULTS
  '資料還在補齊',
  '這輪沒料',
  '卡住了',
  '只看得到一部分',
  // news surface overrides
  '新聞脈絡整理中',
  '今天沒新動靜',
  '新聞卡住了',
  // overview surface overrides
  '組合資料補齊中',
  '組合先看明天',
  // holdings / daily / research surface overrides
  '持倉資料補齊中',
  '收盤分析在跑',
  '研究資料補齊中',
])

const RULE_NAME = 'codebase-rules/no-inline-soft-state'

function buildMessage(phrase) {
  return (
    `Inline soft-state phrase "${phrase}" duplicates a token from ` +
    `the owning copy registry. Use <SoftStateMessage surface="…" state="…" /> ` +
    `or <UpstreamHealthBanner> so the registry stays the single source of truth.\n` +
    `If you need the literal copy on purpose, disable per-line with: ` +
    `// eslint-disable-next-line ${RULE_NAME} -- ticket=<ID> reason=<why>`
  )
}

function checkText(value, node, context) {
  if (typeof value !== 'string') return
  for (const phrase of BANNED_PHRASES) {
    if (value.includes(phrase)) {
      context.report({ node, message: buildMessage(phrase) })
      return
    }
  }
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow inline copy that duplicates soft-state tokens from src/lib/copyTokens.js.',
    },
    schema: [],
  },
  create(context) {
    return {
      // String literals appearing as JSX children: <div>資料還在補齊</div>
      JSXText(node) {
        checkText(node.value, node, context)
      },
      // String literals embedded as expression: <div>{'資料還在補齊'}</div>
      Literal(node) {
        // Skip non-strings + skip the registry source itself (only fires
        // hooks are also in the configured lint scope).
        const filename = context.getFilename ? context.getFilename() : ''
        if (filename.endsWith('copyTokens.js')) return
        // SERVICE_BANNER owns these tokens. Only its direct object values are
        // exempt; duplicate literals elsewhere in this hook still fail lint.
        const property = node.parent
        const declaration = property?.parent?.parent
        if (
          filename.endsWith('src/hooks/useUpstreamHealth.js') &&
          property?.type === 'Property' &&
          property.value === node &&
          declaration?.type === 'VariableDeclarator' &&
          declaration.id?.name === 'SERVICE_BANNER'
        )
          return
        checkText(node.value, node, context)
      },
      // Template literals: <div>{`資料還在補齊`}</div>
      TemplateLiteral(node) {
        for (const quasi of node.quasis || []) {
          const cooked = quasi.value?.cooked
          if (typeof cooked === 'string' && cooked) {
            checkText(cooked, node, context)
          }
        }
      },
    }
  },
}
