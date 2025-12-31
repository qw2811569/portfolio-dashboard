# Decision · State Ownership

**Date**: 2026-05-03
**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase C.1
**Status**: 🟢 active
**Owner**: User（final）· Claude / Codex（提建議 + execute）

---

## 1. 為何要這 rule

per Charter Section 4 Phase C：

- 26 file useState in components · 1 useContext · 5 store import in hooks
- **三套狀態系統並存無 ownership 規範**
- LLM / 人類跨 session 改流程時把同流程 owner 換掉 · 沒紀錄
- bug 出現時 trace state flow 困難 · debug cost 高

state mgmt 三套並存無 ownership 是 Charter 4 個 root cause 的第 4 個（LLM × 人類協作 dynamic drift）的具體 instance。

---

## 2. State ownership matrix

| Scope                                          | Owner                           | When                                                            |
| ---------------------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| **Component-local**（一個 component 內生死）   | `useState` / `useReducer`       | UI state · form input · toggle · expanded-row                   |
| **Page-level**（跨多 component · 同 route 內） | `useContext` + `<X>Context.jsx` | Route 層共享狀態 · 例：dashboard 內多卡片共用的「展開哪個 row」 |
| **Cross-page**（跨 route 持久化）              | `src/stores/` Zustand store     | Portfolio data · session · settings · auth · holdings cache     |

### 邊界判斷

| 問題                              | 答案                                                            |
| --------------------------------- | --------------------------------------------------------------- |
| 這個 state 換 page 會丟嗎？       | yes → useState/context · no → store                             |
| 多個 sibling component 要共用嗎？ | yes → context（同 page）/ store（跨 page）· no → useState       |
| 改這個 state 要影響其他 page 嗎？ | yes → store · no → context/useState                             |
| 寫進 localStorage 才合理嗎？      | yes → store（store handles persistence）· no → useState/context |

---

## 3. 強制紀律 · 禁止三套混用

### Rule (`codebase-rules/no-mixed-state-sources` · Phase C.3)

**同 file 不准同時 import 三套**：

```js
// ❌ BANNED
import { useState } from 'react'
import { usePanelsContext } from '../../contexts/PortfolioPanelsContext.jsx'
import { useHoldingsStore } from '../../stores/holdingsStore.js'

// ↑ 同 file 三套混用 = ownership 不清 = trace 困難 → lint error
```

```js
// ✅ OK · 二選一
import { useState } from 'react'
import { usePanelsContext } from '../../contexts/PortfolioPanelsContext.jsx'
// 只兩套也 OK · 但要在 file 頂端註明 ownership
// State ownership: useState for local UI · context for cross-component within page
```

### Escape hatch

少數合法情境（per governance Section 3 escape syntax）：

```js
/* eslint-disable codebase-rules/no-mixed-state-sources --
   reason: route-bridge component intentionally bridges 3 layers
   owner: @user · expires: 2026-12-31 · ticket: ROUTE-BRIDGE
*/
```

---

## 4. 既有違規 audit（per health-baseline.mjs · 2026-05-03）

### 三套混用 file count = 0（截至 2026-05-03）

```
useState in src/components/    : 26 file
useContext in src/components/  : 1 file
store import in src/hooks/     : 5 file
store import in src/components/: 0 file（直接 import store 進 component 為 0 · 走 hooks 包裝）
```

組合：

- useState + useContext 在 components: ≤ 1 file（最壞情況 · grep 後驗）
- useState + store 在 components: 0（store 沒進 components）
- useState + useContext + store: 0（component 不 import store）

→ **目前 components 沒有三套混用** · rule ship 後是 forward-looking guard · 不破壞既有 code

### Migration map

| File                                                 | 類別               | Owner                                                |
| ---------------------------------------------------- | ------------------ | ---------------------------------------------------- |
| 26 useState files in components                      | UI / form / toggle | local（per current code · 沒違規）                   |
| 1 useContext file（components）                      | shared within page | page（OK）                                           |
| 5 store imports in hooks（useCmdK + useRoute\*Page） | cross-page         | store（OK · 在 hooks 層接 · component 透過 hook 取） |

→ Phase C 後**不需 codemod existing code** · rule 主要擋未來 drift。

---

## 5. PR template addendum（Phase C.6）

Charter 規範 PR template 加 row。具體 syntax：

```markdown
## State ownership declaration（per docs/decisions/2026-05-03-state-ownership.md）

- [ ] 此 PR 沒 introduce 新 state file
- [ ] 此 PR 加新 state · 用 single source: useState / useContext / store · 在 PR 描述標明
- [ ] 此 PR 含合法 mixed-state escape · 必含 reason + owner + expires + ticket
```

---

## 6. Rollback criteria

如果 lint rule ship 後 1 週內 ≥ 3 次合法情境必須 escape：

- Re-evaluate rule scope（可能太嚴）
- 或 rule 設計需細化（區分 UI state vs business state）
- 寫 `docs/learnings/2026-05-XX-state-ownership-rollback.md`

---

## 7. Cross-link

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md` · Section 4 Phase C / Section 5 Phase C
- Governance: `docs/decisions/2026-05-03-code-rules-governance.md` · Section 3 escape syntax / Section 4 rule modification
- Conventions: `docs/conventions.md` · Section 5 state ownership policy
- ESLint rule (after Phase C.3 ship): `eslint-rules/no-mixed-state-sources.js`
