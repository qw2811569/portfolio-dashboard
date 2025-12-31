# Code Conventions · Codebase Rules

**Status**: 🟢 active · enforced by ESLint custom rules
**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase A
**Updated**: 2026-05-03

---

## 1. Inline style policy（Phase A · `codebase-rules/no-style-typography`）

### ⛔ Banned in `src/{components,hooks,pages,lib}/`

```jsx
// ❌ BANNED · all of these will lint-warn (and later lint-error)
<div style={{ fontSize: 14 }} />                         // literal
<div style={{ fontSize: someVar }} />                    // variable
<div style={{ fontSize: condition ? 14 : 16 }} />        // ternary
<div style={{ fontSize: theme.size }} />                 // function/property access
<div style={{ ['fontSize']: 14 }} />                     // computed key
<div style={{ fontWeight: 600 }} />                      // also ban these:
<div style={{ lineHeight: 1.5 }} />
<div style={{ letterSpacing: '-0.02em' }} />
<div style={{ borderRadius: 8 }} />
<div style={{ boxShadow: '0 2px 4px ...' }} />
```

**Rule bans the property KEY regardless of value type** · 殺光 5 種 bypass。

### ✅ Use class instead

| Old inline                                               | New class                                                   |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| `style={{ fontSize: 92, fontWeight: 600 }}` (hero h2)    | `className="serif display-headline"`                        |
| `style={{ fontSize: 64, fontWeight: 600 }}` (section h2) | `className="serif display-section"`                         |
| `style={{ fontSize: 42 }}` (soft)                        | `className="serif display-soft"`                            |
| `style={{ fontSize: 72, fontWeight: 800 }}` (display)    | `className="serif display-xl"`                              |
| `style={{ fontSize: 120, fontWeight: 900 }}` (number)    | `className="num hero-num"`                                  |
| Other typography                                         | `<div className="serif">` + 看 `src/index.css` 既有 utility |

### Escape hatch（合法例外）

```jsx
// eslint-disable-next-line no-style-typography -- legacy/2026-05-03
<div style={{ fontSize: 14 }} />

// or with reason
// eslint-disable-next-line no-style-typography -- needed for animation: dynamic font-size from Framer Motion
<motion.div style={{ fontSize: animValue }} />
```

Rule **要求** disable comment 含 `-- <reason>` · 不寫 reason 會被 review 退。

---

## 2. Spread in style policy（Phase A · `codebase-rules/no-style-spread-in-components`）

### ⚠️ Warn level

```jsx
// ⚠️ Warn · spread bypasses no-style-typography enforcement
<div style={{ ...someStyle, color: 'red' }} />
```

**Why warn not error**: spread is sometimes necessary（merging dynamic styles · 3rd-party libs）· 但 reviewer 該確認 spread 來源沒含 typography keys。

**Recommendation**: 若 `someStyle` 是 component-internal · explicit 列 properties。

---

## 3. Color token policy（Phase 4 D · TBD）

### Rule (TBD)

Raw hex literals like `'#FF5733'` / `'#fff'` will be banned in `src/components/` · 走 `C.*` token from `src/theme.js`。

### 現況

29 raw hex 散在 src/{components,hooks,pages,lib}/ · Phase D 處理。

---

## 4. Data fetch policy（Phase D · TBD）

### Rule (TBD)

`src/components/` + `src/hooks/`（非 `api/`）禁直 `fetch(` · 走 `src/hooks/api/use*.js`（react-query 套殼）或 `src/lib/dataAdapters/`。

---

## 5. State ownership policy（Phase C · TBD）

### Rule (TBD · `codebase-rules/no-mixed-state-sources`)

同 file 不准同時 import：

- `useState` (local)
- `useContext` (page level)
- from `'../stores/'` (cross page)

每個 file 必選 1 owner。

---

## 6. View syntax policy（Phase 0 · file-level）

每 file 用 `h()` createElement OR JSX `<Tag>` 二擇一 · **不准混用**。

repo 既有 49 file `h()` only · 23 file JSX only · 1 file mixed（待修）。

未來不強制全 repo 統一 · 但**新 file** 該採 `h()`（per `check-fast-refresh-boundaries.mjs` 暗示 fast-refresh / Vite HMR 行為更穩）。

---

## 6.1 `@ts-check` expectation（Phase B · per `2026-05-03-typecheck-strategy.md`）

每個 `src/{components,hooks,pages,lib}/**/*.{js,jsx}` source file 必須在第 1 行（或緊接 shebang / 檔頭單行 comment 之後）加：

```js
// @ts-check
```

**Why**：JSDoc 型別檢查 opt-in 機制 · 沒這 pragma 時 tsc 完全不檢 file。

**CI gate**：新增 file 缺 pragma → `scripts/check-new-file-has-tscheck.mjs` 在 PR 擋下。
既有 file 漸進式補齊（per Phase B.4-B.6）· 4 個 panel folder（reports/holdings/watchlist/events）已 100% coverage 2026-05-04。

**Coverage tracking**：`scripts/health-baseline.mjs` 既有 `typecheckCoverage` metric · 加 `--include-typecheck-full` flag 多收一個 `typecheckFullErrors.errorCount`（跑 `npm run typecheck:full` 慢 ~30s 故 opt-in）。

**Escape hatch**: 若 file 必須 disable type checking · 用 `// @ts-nocheck` + reason comment（罕見 · 涉及 dynamic import 或型別衝突）。

---

## 7. ESLint disable syntax（governance）

**Required syntax**:

```js
// eslint-disable-next-line <rule-name> -- <reason>
```

**Examples**:

```js
// eslint-disable-next-line no-style-typography -- legacy/2026-05-03
// eslint-disable-next-line no-style-typography -- dynamic font-size from animation
// eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: parent passes stable refs
```

**Forbidden**（會被 PR review 退）:

```js
// eslint-disable-next-line no-style-typography
// eslint-disable some rule
```

---

## 8. 規則衝突 · 仲裁

per Charter Section 9 governance protocol:

- 規則衝突 → user final · LLM 提建議
- Escape hatch 過期 → auto-fail
- 規則本身修改 → 14 天 review window

完整規則治理見 `docs/decisions/2026-05-03-code-rules-governance.md`（Phase G · DONE 2026-05-03）。

---

## 9. Reference

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md`
- ESLint rules source: `eslint-rules/no-style-typography.js` + `no-style-spread-in-components.js`
- Health baseline: `scripts/health-baseline.mjs`（跑 `node scripts/health-baseline.mjs` 看 9 個 metric）
