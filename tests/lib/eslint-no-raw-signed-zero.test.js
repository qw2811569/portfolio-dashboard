// @ts-check
/**
 * SWEEP-39 gate. `codebase-rules/no-raw-signed-zero` bans the hand-rolled
 * `${x >= 0 ? '+' : ''}${x.toFixed()/Math.round(x)/x.toLocaleString()}` template —
 * sign from the RAW value + rounded magnitude → a value that rounds to zero keeps
 * a misleading sign ("-0.0%", "−0"). This is the SWEEP-38 signed-zero family's
 * structural prevention: fixed reactively across ~30 files, it recurs without a gate.
 *
 * Uses RuleTester so the detection logic (and its false-positive guards for the
 * canonical round-first pattern) keeps its teeth independent of eslint.config.js.
 */
import { RuleTester } from 'eslint'
import rule from '../../eslint-rules/no-raw-signed-zero.js'

// RuleTester auto-integrates with vitest's global describe/it, so it must run at
// the top level (not nested inside our own describe/it).
const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
})

ruleTester.run('no-raw-signed-zero', rule, {
  valid: [
    // canonical round-first: sign value bound to roundForSignedDisplay (the migrated pattern)
    {
      code: 'const r = roundForSignedDisplay(x, 1) ?? 0; const s = `${r >= 0 ? "+" : ""}${r.toFixed(1)}%`',
    },
    // direct safe call as the sign source + Math.abs magnitude
    {
      code: 'const s = `${roundForSignedDisplay(x, 1) >= 0 ? "+" : ""}${Math.abs(x).toFixed(1)}%`',
    },
    // sign from an identifier bound to Math.abs
    { code: 'const a = Math.abs(x); const s = `${a >= 0 ? "+" : ""}${a.toFixed(2)}%`' },
    // bare ${x} — no rounding formatter → prints the real value, not a signed zero
    { code: 'const s = `${x >= 0 ? "+" : ""}${x}%`' },
    // tone / status ternary — consequent is not a sign literal
    { code: 'const s = `${x >= 0 ? "up" : "down"}${x.toFixed(1)}`' },
    // rounding but no sign ternary at all
    { code: 'const s = `${x.toFixed(1)}%`' },
    // sign ternary but no rounding of the same value elsewhere
    { code: 'const s = `${x >= 0 ? "+" : ""} ${label}`' },
    // Number(x.toFixed()) round-first idiom
    {
      code: 'const r = Number(x.toFixed(2)); const s = `${r >= 0 ? "+" : ""}${r.toFixed(2)}%`',
    },
    // R2: alias one hop — `const a = r` where r is round-first (Codex FP fix)
    {
      code: 'const r = roundForSignedDisplay(x, 1) ?? 0; const a = r; const s = `${a >= 0 ? "+" : ""}${a.toFixed(1)}%`',
    },
    // R2: division-wrapped safe value stays safe (Qwen FP fix)
    {
      code: 'const r = (roundForSignedDisplay(x, 1) ?? 0) / 100; const s = `${r >= 0 ? "+" : ""}${r.toFixed(2)}%`',
    },
  ],
  invalid: [
    // classic: raw x sign + x.toFixed
    {
      code: 'const s = `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // 3-way sign + Math.round(raw)
    {
      code: 'const s = `${pnl > 0 ? "+" : pnl < 0 ? "−" : ""}${Math.round(pnl)}`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // raw + toLocaleString
    {
      code: 'const s = `${v >= 0 ? "+" : ""}${v.toLocaleString()}`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // member value: raw property sign + property.toFixed
    {
      code: 'const s = `${row.pct >= 0 ? "+" : ""}${row.pct.toFixed(2)}%`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // R2: precomputed toFixed one declarator away (the historical heatmap shape, Codex)
    {
      code: 'const rounded = x.toFixed(1); const s = `${x >= 0 ? "+" : ""}${rounded}%`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // R2: precomputed Math.round identifier
    {
      code: 'const r = Math.round(pnl); const s = `${pnl >= 0 ? "+" : ""}${r}`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // R2: whitespace/parens drift between sign and magnitude (Codex brittleness fix)
    {
      code: 'const s = `${(a - b) >= 0 ? "+" : ""}${(a-b).toFixed(1)}`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
    // R2: reassigned let is not trusted even if first init was round-first (Codex soundness)
    {
      code: 'let r = roundForSignedDisplay(x, 1) ?? 0; r = x; const s = `${r >= 0 ? "+" : ""}${r.toFixed(1)}%`',
      errors: [{ messageId: 'rawSignedZero' }],
    },
  ],
})
