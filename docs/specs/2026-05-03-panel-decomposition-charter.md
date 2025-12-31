# Panel Decomposition Charter · Phase 0 SOP

**Created**: 2026-05-03
**Belongs to**: Charter v1 Phase 0 · `docs/audits/2026-05-03-codebase-rules-charter.md`
**Audience**: Claude / Codex 拆 5 個 god-file panel 時照這裡 SOP

---

## 1. 拆檔 pattern · 每個 panel 拆成這結構

```
src/components/<feature>/
├── <Feature>Panel.jsx          (wrapper · < 300 行 · layout + composition only)
├── <Feature>Hero.jsx           (hero block · serif 標語 · 最頂)
├── <Feature>Filters.jsx        (filter / segmented / tab logic)
├── <Feature>List.jsx           (list / grid rendering · table row)
├── <Feature>Detail.jsx         (detail pane / drawer · expanded view)
└── <Feature>State.js           (集中 useState / useReducer · ownership 顯式)

src/hooks/
└── use<Feature>State.js        (跨 component state hook · 對應 Phase C state ownership)

tests/components/<feature>/
├── <Feature>Panel.test.jsx     (wrapper-level integration test)
├── <Feature>Hero.test.jsx
├── <Feature>Filters.test.jsx
├── <Feature>List.test.jsx
└── <Feature>Detail.test.jsx
```

**例外**：實際 panel 內部結構不一定有「Detail」或「Filters」· 按 file 真實內容拆 · pattern 是 guideline 不是 dogma

---

## 2. 拆檔 12-step SOP（per panel · 同 commit）

### Step 0 · Pre-decomposition baseline

```bash
node scripts/health-baseline.mjs --component=<FeaturePanel>.jsx --output=before.json
npm run build && du -sh dist/assets/*.js | sort -rh | head -5 > before-bundle.txt
npm run test:run -- --reporter=basic 2>&1 | tail -10 > before-tests.txt
```

### Step 1 · Inventory

讀整個 file · 列每個 sub-section（從 grep h2 / h3 / Card / region / 分隔註解）：

```
- Lines 1-100:    imports + utility functions
- Lines 100-300:  hero block (h2 .serif)
- Lines 300-800:  filter / tabs / time range
- Lines 800-1500: main list / table
- Lines 1500-2200: detail / drawer
- Lines 2200-2895: error states / accuracy gate / etc
```

### Step 2-6 · Extract sub-components（一個 commit message 一個 sub-component 不行 · 但 file by file · 5 file extract 完算 1 panel commit）

每個 extract:

1. 把對應 lines 移到新 file `<Feature>X.jsx`
2. wrapper props 收斂：只接這 sub-component 真正需要的 prop
3. 加 `// @ts-check` + JSDoc props（preempt Phase B）
4. import in wrapper · 替換原 inline JSX

### Step 7 · State extraction

抽 useState / useReducer 到 `src/hooks/use<Feature>State.js`：

- 集中所有 state declaration
- 提供 stable selector + setter
- wrapper 從原本 inline state → 改用 hook
- 加 `// @ts-check` + JSDoc on hook return type

### Step 8 · Wrapper trim

確認 `<Feature>Panel.jsx` < 300 行：

- 留 layout（grid / flex / responsive logic）
- 留 sub-component composition
- 不留 business logic（移到 hook）
- 不留 inline style（preempt Phase A）

### Step 9 · Bundle verification

```bash
npm run build
du -sh dist/assets/*.js | sort -rh | head -5 > after-bundle.txt
diff before-bundle.txt after-bundle.txt
```

**Pass criteria**: total bundle size 不超 before 5%（拆檔可能微增 due to module overhead · 5% 內可接受）

### Step 10 · Test verification

```bash
npm run test:run -- --reporter=basic 2>&1 | tail -10 > after-tests.txt
diff before-tests.txt after-tests.txt
```

**Pass criteria**: 沒新增 fail · pass count 至少持平（拆檔後可能多了 sub-component test → pass count 增加 OK）

### Step 11 · Live browse verify

```bash
npm run dev &
# Open http://127.0.0.1:3002/portfolio/me/<route>
# Visual diff vs before · 用 browse skill screenshot 比對
```

**Pass criteria**: route render 跟拆前 1:1 一致 · DOM tree 跟 computed CSS 沒 regression

### Step 12 · Health-baseline diff

```bash
node scripts/health-baseline.mjs --component=<FeaturePanel>.jsx --output=after.json
node scripts/health-baseline.mjs --diff before.json after.json
```

**Pass criteria**: 9 個 metric 沒退 · 拆檔後 inline / hardcoded 數量持平或下降（不該大幅增加）

---

## 3. Rollback 策略

每 panel = 1 commit · `git revert <hash>` 可單檔還原（不影響其他 panel）。

如果某 panel 拆完發現嚴重 regression（test fail / browse 走鐘 / bundle 大增）：

1. `git revert HEAD` 立刻還原
2. Document 在 `docs/learnings/2026-05-03-phase-0-<panel>-rollback.md`
3. 重新 inventory · 不同拆法再試

---

## 4. 5 個 panel 順序 · 從大到小

| Order | Panel                | Lines | Owner  |
| ----- | -------------------- | ----- | ------ |
| 1     | DailyReportPanel.jsx | 2895  | Codex  |
| 2     | NewsPanel.jsx        | 3071  | Codex  |
| 3     | HoldingsPanel.jsx    | 1338  | Codex  |
| 4     | WatchlistPanel.jsx   | 1192  | Claude |
| 5     | EventsPanel.jsx      | 1169  | Claude |

理由：先大後小 · Codex 主拆前 3 大（機械工作多）· Claude 拆後 2 小（輕量 + verify Codex 拆法）。

---

## 5. 共用紀律

- **不准 mix multiple panel 拆解 in 1 commit**（per panel = 1 commit · 方便 revert）
- **每 step 必跑前面 baseline 比對**（不是「最後一次跑」）
- **發現 regression 立刻 stop · 不繼續推 · 寫 learning log 重 inventory**
- **拆檔同時 preempt Phase A/B**：sub-component 必含 `@ts-check` + JSDoc + 不引入新 inline style

---

## 6. 跟 Phase A-G 的銜接

拆完 5 panel 後（Phase 0 完成）：

- Phase A typography ESLint rule 跑 · 拆出來的 sub-component 應該 0 violations（preempt OK）
- Phase B `@ts-check` 擴 scope · 拆出來的 sub-component 應該 0 type errors（preempt OK）
- Phase C state ownership lint · `<Feature>State.js` 集中 · 應該 single owner（preempt OK）
- Phase D ErrorBoundary 強制 · sub-component 邊界更清楚 · 補 boundary 容易（preempt OK）

→ Phase 0 是 Phase A-G 的「土壤鬆動」· 拆完後 A-G 才好下種

---

**Status**: ready · Phase 0 拆檔即用此 SOP
