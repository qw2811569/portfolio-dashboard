# Decision · Typecheck Strategy

**Date**: 2026-05-03
**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase B.1
**Status**: 🟢 active
**Owner**: User（final）· Claude / Codex（execute）

---

## 1. 為何擴 typecheck

per Charter Section 2 root cause #3 + Section 4 Phase B：

- typecheck:js-critical scope = 1 file（src/lib/analyzeRequest.js）/ 295 = **0.3% coverage**
- type bug 漏網主因 · LLM 改 prop 名沒警告
- 既有 audit 多次 type-related debug 沒早期型別防線

---

## 2. Annotation strategy · staged adoption

### Tier 1 · 必含 `@ts-check`（high-value · mechanical）

| Tier    | Files                                                                  | Estimated time |
| ------- | ---------------------------------------------------------------------- | -------------- |
| Tier 1a | `src/pages/*.jsx`（10 file · thin wrappers · < 10 行 each）            | 1h（Codex）    |
| Tier 1b | `src/components/common/*.jsx`（~10 file · widely-imported primitives） | 3h（Codex）    |
| Tier 1c | `src/hooks/api/*.js`（react-query wrappers）                           | 2h（Codex）    |

### Tier 2 · 漸進補（target ≥ 50% coverage by Phase B end）

| Tier    | Files                                          | Estimated time                |
| ------- | ---------------------------------------------- | ----------------------------- |
| Tier 2a | `src/lib/*.js`（~20 file · pure utilities）    | 4h（Codex）                   |
| Tier 2b | Decomposed sub-components（per Phase 0.2-0.6） | 加進 Phase 0 拆檔當步驟       |
| Tier 2c | Top 5 panel wrappers（DailyReportPanel etc）   | 6h（Codex · 等 Phase 0.2 完） |

### Tier 3 · god-files / infrequent edits

剩 hooks 大檔 + utility 大檔 · low priority · 不強制這 phase 補。

---

## 3. tsconfig 擴張策略

### Step 1 · Fail-harvest mode（Phase B.2 · current）

```json
// tsconfig.checkjs.json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "noEmitOnError": false, // ← Fail-harvest · don't block builds
    "strict": false, // ← lenient
    "skipLibCheck": true
  },
  "include": [
    "src/**/*.{js,jsx}" // ← Expanded from 1 file to all
  ],
  "exclude": ["node_modules", "tests"]
}
```

**Expected**: 跑 `npm run typecheck:js-critical` 報 100+ errors。

**Action**: 不阻 commit / CI · 收集 errors 進 `docs/learnings/2026-05-03-typecheck-baseline.md` · 為 Tier 1-2 加 `@ts-check` 的工作排序。

### Step 2 · Tier 1 加 `@ts-check`（Phase B.4-B.6）

每 file 頂端加：

```js
// @ts-check
```

每 export function 加 JSDoc：

```js
/** @param {{ portfolioId: string }} props */
export function MyComponent({ portfolioId }) { ... }
```

errors 在 Tier 1 file 必修（小型 file · 修起來快）。

### Step 3 · CI gate（Phase B.9-B.10）

寫 `scripts/check-new-file-has-tscheck.mjs`：

- Parse PR diff（per Phase H 修的 fetch-depth + diff-filter ACMR）
- 新增 `*.{js,jsx}` 必含 `// @ts-check` 在前 5 行
- 沒 → fail PR

Wire 進 `.github/workflows/ci.yml` lint job · warn 1 週後升 error。

---

## 4. Strict 升級時點

`tsconfig.checkjs.json` 從 lenient → strict：

- 條件：≥ 50% file 有 `@ts-check` + Tier 1 全部 0 errors
- 動作：
  ```diff
  - "strict": false
  + "strict": true
  + "noImplicitAny": true
  ```
- 升級時 expected new errors · per governance Section 4 · 14 天 review window

---

## 5. 既有 baseline（per scripts/health-baseline.mjs · 2026-05-03）

```
typecheck:js-critical scope = 1 file
@ts-check files = 2（src/lib/{analyzeRequest,safeErrorMessage}.js）
Total files in scope = 279（components + hooks + pages + lib）
Coverage = 0.36%
```

Target after Phase B：

- Phase B end: ≥ 50% coverage（≥ 140 files）
- Long-term: ≥ 80% coverage

---

## 6. Rollback criteria

如果 Phase B 進行中 lint warn time > previously planned 50% + new types 不停回頭重改：

- Pause Phase B
- Re-evaluate strict level（可能 lenient 不夠 useful · strict 太苦）
- 寫 `docs/learnings/2026-05-XX-typecheck-rollback.md`

---

## 7. Cross-link

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md` · Section 4-5 Phase B
- Governance: `docs/decisions/2026-05-03-code-rules-governance.md` · Section 4 (rule modification 14-day window)
- Conventions: `docs/conventions.md` · Section 6.1 `@ts-check` expectation (added 2026-05-05)
