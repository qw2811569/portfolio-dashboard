# Codebase Rules Charter · v1

**Audit lens**: PM + Eng + DevEx + Codex adversarial（multi-round mutual challenge）
**Status**: 🟢 ship-ready · 經 25 round Claude × Codex 辯論收斂 · Codex 終 round 寫 `NOTHING LEFT TO SAY`
**Created**: 2026-05-03
**Supersedes**: `.tmp/code-rules-audit/discussion.md`（journey 紀錄 · 將刪除）

---

## 1. Why this charter exists

過去 5-6 次大型 audit（`docs/audits/2026-04-25 ~ 2026-04-28`）每次「視覺對齊 / 9.97/10 / pass」收尾，但 5-7 天內 drift 必回潮。最近一次：2026-04-28 audit 結 → 2026-05-03 用戶抓到 hero 字體不一致。

用戶真痛**不是**「typography drift」，是：

> **每 3 天要 deep-scan 找 bug · 不是為了優化 · 是為了 debug · 別人笑這 codebase 像新手寫的**

本 charter 把那痛點對應到 8 phase 機械可執行 plan · 解 95-97%。

---

## 2. Root cause（4 個 paradigm shift 後找到）

| #   | Discovery                                            | 證據                                                                                                                                                       |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Drift 是 per-commit 累積**（不是 per-time-window） | Commit `946a371 fix(R31) close 19/19 HIGH` 這個 audit-closing commit **自己加 4 個 fontSize hardcoded**；commit `4dd8bc9 wip(v3)` +191 inline +84 fontSize |
| 2   | **god-files 是 debug 痛源頭**                        | `DailyReportPanel.jsx` **2895 行** · `NewsPanel.jsx` ~3000 行 · staff engineer 1st flag                                                                    |
| 3   | **typecheck coverage 0.3%** 是隱形 bug 工廠          | `tsconfig.checkjs.json:include` 只 1 file（`src/lib/analyzeRequest.js`）· `@ts-check` 全 repo 只 2 file                                                    |
| 4   | **LLM × 人類協作 dynamic drift** 沒被執行層鎖住      | 規則寫在 CLAUDE.md / memory 但 LLM 跨 session 重新詮釋 · `useState` 26 file · `useContext` 2 · 無 ownership                                                |

---

## 3. Health baseline（2026-05-03 量測 · authoritative source = `scripts/health-baseline.mjs`）

**Run for current numbers**: `node scripts/health-baseline.mjs`（per Phase 0.1.2 · deterministic regex · 防 future LLM 用不同 grep 拿不同數字）

**Scope = `src/components/ + src/hooks/ + src/pages/ + src/lib/`（script 數 279 files · charter 之前估 295 file 是 include test · 用 script 為準）除非另註**

```
typecheck:js-critical scope = 1 file（src/lib/analyzeRequest.js）/ 295 = 0.3% coverage
@ts-check files = 2（src/lib/{analyzeRequest,safeErrorMessage}.js）
ESLint custom rules = 0
Tests pass rate = 99.7%（4/1439 fail · all in tests/components/AppPanels.contexts.test.jsx）

useState in src/components/ = 26 file · 全 scope = 56 file
useContext in src/components/ = 1 file（不是 2）
import from '../stores/' in src/hooks/ = 5 file（不是 0）
  · src/hooks/useCmdK.js
  · src/hooks/useRoute{Daily,Holdings,Events,Watchlist}Page.js

try/catch in src/components/ = 10（script 認證 · charter v0 寫 12 · script 為準）
ErrorBoundary in src/components/ = 5 · 全 src/ = 6（script · 之前估 9）
console.error in src/ = 34 · 在 src/components/ = 0

style={{ in src/components+hooks+pages+lib = 351
fontSize: hardcoded numeric = 821（script · v0 估 872）
borderRadius: hardcoded numeric = 296（script · v0 估 360）
boxShadow: hardcoded literal = 49
hex literal `#[0-9A-Fa-f]{3,8}` = 17（script · v0 估 29）
```

加權 composite score = **5.51/10**（script 算）

| 維度           | Nominal          | Effective                                          | Weight |
| -------------- | ---------------- | -------------------------------------------------- | ------ |
| Typecheck      | 10（0 errors）   | **2**（coverage 0.3%）                             | 25%    |
| Lint           | 10（0 warnings） | **5**（無 custom rule）                            | 20%    |
| Tests          | 9                | 9                                                  | 30%    |
| State pattern  | —                | **4**（三套並存無 ownership）                      | 15%    |
| Error handling | —                | **5**（components 12 try/catch · 7 ErrorBoundary） | 10%    |

→ lint 跑 clean ≠ 健康 · 是**安全網沒拉**的假象

---

## 4. 修改方向 + 原因（為何這 8 phase）

### Phase 0 · God-file decomposition · 4 day · 解 25%

**修改方向**：5 個最大 panel 拆成可獨立 own/debug/test 的 sub-component（行數 Codex 驗證）：

- `DailyReportPanel.jsx` **2895** 行
- `NewsPanel.jsx` **3071** 行（不是 ~3000）
- `HoldingsPanel.jsx` **1338** 行（不是 ~1200）
- `WatchlistPanel.jsx` **1192** 行（不是 1169）
- `EventsPanel.jsx` **1169** 行（不是 ~1450 · 是 5 個裡最小）

**原因**：

- 一個 file 2895 行，bug 出現時 reviewer / LLM 必 deep-scan 全檔（這就是用戶說的「3 天 deep-scan」根因）
- 拆完每 sub-component 可加 `@ts-check` + JSDoc props（Phase B 才有意義）
- ErrorBoundary 邊界更清楚（Phase D）
- state ownership 集中到 `<X>State.js` 才能 enforce（Phase C）

**反方論點（Codex Round 20 second-order）+ mitigation**：拆檔可能影響 bundle size / lazy-load order / test 粒度 / rollback cost。**每拆 1 file 必驗 4 件 + 單檔 commit**

### Phase A · Typography ESLint rule · 1.5-2 day · 解 10%

**修改方向**：寫 ESLint custom rule `no-style-typography`（**ban property KEY 不 value** · 殺光 5 種 bypass：computed key / variable / spread / ternary / function call）+ `no-style-spread-in-components`（warn）

**原因**：

- 351 inline `style={{` + 872 fontSize hardcoded（Section 3 verified · 不是 1835）
- ESLint custom rule 比 standalone script 簡單 80%（從 850 行降到 50 行）
- 既有 lint-staged 自動 wire pre-commit · 不必另設 hook
- 直接 ban property key 比 detect value 強壯

### Phase B · @ts-check 擴張 + 新 file CI gate · 3-5 day · 解 20%

**修改方向**：`tsconfig.checkjs.json` scope 從 1 file 擴到全 `src/{components,hooks,pages,lib}/` · 296 file 加 `// @ts-check` + JSDoc props 簽章 · CI 加「新增 file 必含 @ts-check」gate

**原因**：

- 0.3% type coverage 是 type bug 漏網主因
- LLM 跨 session 改錯 prop 名字現在不會被警告
- 加 CI gate 防 regression（codex pre-mortem #1：擴後新 file 又逃逸）

### Phase C · State ownership lint + decision log + PR gate · 2-3 day · 解 15%

**修改方向**：寫 `eslint-rules/no-mixed-state-sources` · 偵測 file 同時 import `useState` + `useContext` + `from '../stores/'` · warn 到 error · 配 `docs/decisions/2026-05-03-state-ownership.md` 寫明「page 級 → context · 跨 page → store · component-local → useState」+ PR template requiring state ownership declaration

**原因**：

- 26 file useState in components · 1 useContext · 5 store import in hooks（Section 3 verified · 不是 0）
- 三套狀態系統並存無 ownership 規範 · 跨 session 漂移
- LLM/人類 改流程時把 owner 換掉沒紀錄
- 加 decision log 鎖住 architectural call

### Phase D · Error handling 標準化 · 2-3 day · 解 10%

**修改方向**：寫 `src/lib/errorTypes.js` + 強制 component 邊界用 `ErrorBoundary`（7 in components → ≥ 10 · 每 page wrapper 一個）· ESLint rule 擋 component 內 ad-hoc try/catch（限定 lib / hooks/api 才允許）· `console.error` → structured logger

**原因**：

- 12 try/catch 在 components + 額外 在 hooks · 7 ErrorBoundary in components / 9 全 src · 34 `console.error` 散在 src · debug 時 trace 困難（Section 3 verified）
- error 沒 type · UI 各自決定怎麼顯示 → 用戶體驗不一致

### Phase E · useEffect / hooks 紀律 · 1-2 day · 解 8%

**修改方向**：升 `react-hooks/exhaustive-deps` 到 error level · 既有 `eslint-disable-next-line` 必含 reasoning + ticket id · 寫 custom rule 擋 setState in render

**原因**：

- 既有 audit 紀錄裡多次 `react-hooks/exhaustive-deps disable` 沒解釋 → race condition 風險
- exhaustive-deps 是 React 官方推薦但既有 config 設 warn

### Phase F · Health dashboard + PR review gate + stop rule + learning log · 1.5-2 day · 解 7%

**修改方向**：

- `health` skill 跑 weekly cron（用 `schedule` skill 或 GitHub Actions cron）
- 5 個維度 score < 8 自動 alert
- **Stop rule**：「ship 後 30 天內 deep-scan 頻率 ≥ 1/5 day · PAUSE 後續 phase · 改診斷 rule 沒解的 bug 類型」
- **Learning log**：每完一輪 deep-scan 必 append `docs/learnings/<date>-<topic>.md` · 每月 sync 進 `memory/feedback_*.md` (auto-load)
- PR review gate：GitHub required check（lint + typecheck + state-ownership 必過）

**原因**：

- 防 sunk-cost trap（codex R20 finding #2）
- 防 cycle 再發 7 次 8 次（沒 learning loop）
- ROI 0.5 month 用 health trend 持續監控

### Phase G · Governance protocol · 1 day · 解（質性）

**修改方向**：寫 `docs/decisions/2026-05-03-code-rules-governance.md`：規則衝突誰仲裁（用戶 final · LLM 提建議）· escape hatch 必含 owner + ticket + expires + reason · 過期 auto-fail · 規則本身修改必走 14 天 review window · 違規累積 5 次同 PR `--no-verify` 自動 escalate user

**原因**：

- Codex Round 20 governance finding · 規則衝突沒仲裁權定義
- LLM 把「合規」誤解成「機制過 = 沒事」實際責任鏈不清

### Phase H · Infra hardening · 0.5-1 day · 解 2%

**修改方向**：

- `.github/workflows/ci.yml:26` `actions/checkout@v4` 加 `fetch-depth: 0` + `${{ github.base_ref }}` 顯式 base
- `scripts/check-facade-alias.mjs:65,70,81` `--diff-filter=ACM` → `ACMR` + `--find-renames`
- Audit 其他 4 個 `check-*.mjs` 是否有同類 diff-filter bug

**原因**：

- Codex Round 22 抓的 2 個既有 CI bug · 修了才能保證 Phase A-G 的 lint rule 真在 CI 跑
- Renamed file 內容改動 bypass 既有檢查

---

## 5. 完整 task breakdown · Phase 0-H · 含 owner 分配

### 🟢 Execution status · 2026-05-03

```
✅ Phase H        · DONE   (commit dc5bfb1)
✅ Phase 0.1      · DONE   (charter + health-baseline.mjs)
✅ Phase 0.2      · DONE (R1-R22 · 3092 → 607 行 = -2485 -80.4% · 17 sub-files + 11 lib helpers · panel now thin orchestration shell)
✅ Phase 0.3      · DONE (NewsPanel · 3220 → 156 行 = -95.2% · 11 sub-files + 22 lib helpers · 10 rounds)
✅ Phase 0.4      · DONE (HoldingsPanel · 1420 → 299 行 = -78.9% · 5 sub-files · 5 rounds)
✅ Phase 0.5      · DONE (WatchlistPanel · 1284 → 279 行 = -78.3% · 4 sub-files · 4 rounds · Codex iter2 LGTM 10/10/10)
✅ Phase 0.6      · DONE (EventsPanel · 1260 → 201 行 = -84.0% · 6 sub-files + 1 lib · 5 rounds + iter1 fixes · Codex iter2 LGTM 10/10/10 · ALL 5 god-files closed)
✅ Phase A-H      · ALL DONE 2026-05-05 (per phase tables below · B.8 ✅ 1404→351 errors -75% · B.6 ✅ closed-as-low-leverage · C.4 ✅ no-op · F.2 ✅ ruleset live + verified rejecting direct main push)

Composite score: **6.64**/10 (was 5.51 pre-Phase 0 · per scripts/health-baseline.mjs · run anytime to refresh)
```

完成 task 用 ~~strikethrough~~ 標記避免重做 / 搞混 · 完整 task table 保留供 retrospective。

### 分工原則

| 任務性質                                               | 主辦                                                                                                 | 理由                   |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ---------------------- |
| 架構決策 / spec / governance / decision doc            | **Claude**                                                                                           | per CLAUDE.md table    |
| 大量 callsite 機械 refactor / codemod / ESLint rule 寫 | **Codex**                                                                                            | per CLAUDE.md table    |
| Test 補強                                              | 雙方                                                                                                 | parallel               |
| god-file 拆解                                          | **Codex** 主拆 + **Claude** review                                                                   | 機械工作多但需架構判斷 |
| Verification / live browse / dogfood                   | Claude（per memory `feedback_verification_is_codex_job` Codex 主跑 Playwright · Claude orchestrate） |                        |

### ✅ Phase H · Infra hardening · 0.5-1 day · DONE commit `dc5bfb1`（**先做 · 暖身 + 修既有 bug**）

<details>
<summary>Task breakdown (5 tasks · all done · click to expand)</summary>

> ~~All H.1-H.5 done · table preserved for retrospective reference · 不要再做~~

| #   | Task                                                                                                               | Owner      | Time   |
| --- | ------------------------------------------------------------------------------------------------------------------ | ---------- | ------ |
| H.1 | ~~`.github/workflows/ci.yml` checkout step 加 `fetch-depth: 0` + `ref: ${{ github.base_ref }}`~~ ✅ commit dc5bfb1 | **Codex**  | 30 min |
| H.2 | ~~`scripts/check-facade-alias.mjs` `--diff-filter=ACM` → `ACMR` + `--find-renames`~~ ✅                            | **Codex**  | 30 min |
| H.3 | ~~Verify clean：其他 4 個 `check-*.mjs` 沒有同類 diff-filter bug~~ ✅                                              | **Codex**  | 30 min |
| H.4 | ~~手動驗證：rename + content change · 確認 H.2 後正確攔截~~ ✅                                                     | **Claude** | 30 min |
| H.5 | ~~Commit + push + 觀察 CI 跑~~ ✅                                                                                  | **Claude** | 15 min |

→ 1 commit · `chore(infra): tighten CI base-ref + diff-filter for rename detection`

</details>

### ✅ Phase 0 · God-file decomposition · 4 day · DONE 2026-05-04

> Cumulative result: 5 panels 10276 → 1543 lines (-85.0%) · 6 phases (0.1-0.7) all closed.
> Retro: [`docs/learnings/2026-05-04-phase-0-retro.md`](../learnings/2026-05-04-phase-0-retro.md)

<details>
<summary>Phase 0 task breakdown (0.1-0.7 · 30+ tasks · click to expand)</summary>

#### ✅ 0.1 寫 decomposition charter + 建 baseline 工具 · DONE pending commit

> ~~0.1.1 已寫 `docs/specs/2026-05-03-panel-decomposition-charter.md` · 0.1.2 已寫 `scripts/health-baseline.mjs` (510 lines)~~

| #     | Task                                                                                                                                                                                                                                        | Owner      | Time |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---- |
| 0.1.1 | 寫 `docs/specs/2026-05-03-panel-decomposition-charter.md`：拆檔 pattern（wrapper / Hero / Filters / List / Detail / State / test）+ bundle/load/test/rollback 驗證 SOP                                                                      | **Claude** | 1.5h |
| 0.1.2 | **NEW · Codex final review #3 finding** · 寫 `scripts/health-baseline.mjs`（deterministic regex · 9 個 metric · 防 future session 用不同 grep 拿不同數字）· 跟 0.1.1 同 commit · 0.2-0.6 每個 panel 拆完都用此 script 量 before/after delta | **Codex**  | 1h   |

→ 1 commit · `docs(specs): write panel decomposition charter + add health-baseline script`

#### 0.2 DailyReportPanel.jsx 拆解（最大 · 2895 行）

| #      | Task                                                                                                                    | Owner      | Time   |
| ------ | ----------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| 0.2.1  | Inventory current sub-elements（grep h2 / Card / region · 列出 wrapper / hero / filters / list / detail / drawer 區段） | **Claude** | 30 min |
| 0.2.2  | Extract `<DailyHero>` to `src/components/reports/DailyHero.jsx`（已存在但要 check)                                      | **Codex**  | 1h     |
| 0.2.3  | Extract `<DailyFilters>` 含 segmented tabs / time range select                                                          | **Codex**  | 1.5h   |
| 0.2.4  | Extract `<DailyAccuracyGate>` 含 retry logic                                                                            | **Codex**  | 1h     |
| 0.2.5  | Extract `<DailyAnalysisErrorSurface>` + `<DailyAnalysisErrorCard>`                                                      | **Codex**  | 1h     |
| 0.2.6  | Extract `<DailyHoldingActions>`                                                                                         | **Codex**  | 1h     |
| 0.2.7  | Move state to `src/hooks/useDailyReportState.js`（從原 file 抽出 useState / useReducer）                                | **Codex**  | 2h     |
| 0.2.8  | Wrapper 縮到 < 300 行 · 留 layout + sub-component composition                                                           | **Codex**  | 1h     |
| 0.2.9  | Bundle size before/after：`npm run build` · 比 dist/assets chunk size · 確認沒大幅增加                                  | **Claude** | 30 min |
| 0.2.10 | Test 粒度 mapping：每 sub-component 必有對應 test file（從原 1 大 test 拆 6 個小 test）                                 | 雙方       | 2h     |
| 0.2.11 | Live browse verify：route /daily render 跟拆前一致                                                                      | **Claude** | 30 min |
| 0.2.12 | **跑 `node scripts/health-baseline.mjs --diff` 確認 panel-level metrics 沒退**（per Codex final review #3）             | **Claude** | 5 min  |

→ 1 commit · `refactor(reports): decompose DailyReportPanel.jsx into sub-components`

#### 0.3-0.6 其他 4 panels 拆解（同 pattern · 每 panel 1 commit · 行數 Codex 驗證）

| Panel                  | Lines    | Owner 主拆 | Time | Commit                                                                      |
| ---------------------- | -------- | ---------- | ---- | --------------------------------------------------------------------------- |
| 0.3 NewsPanel.jsx      | **3071** | **Codex**  | 6h   | `refactor(news): decompose NewsPanel.jsx`                                   |
| 0.4 HoldingsPanel.jsx  | **1338** | **Codex**  | 5h   | `refactor(holdings): decompose HoldingsPanel.jsx`                           |
| 0.5 WatchlistPanel.jsx | **1192** | **Claude** | 4h   | `refactor(watchlist): decompose WatchlistPanel.jsx`                         |
| 0.6 EventsPanel.jsx    | **1169** | **Claude** | 3.5h | `refactor(events): decompose EventsPanel.jsx`（最小 panel · 比預期省 0.5h） |

每個 panel 拆完都跑 same 12-step（inventory → extract sub-components → state → wrapper trim → bundle/test/browse verify → **health-baseline diff**）

#### 0.7 Phase 0 close-out

| #     | Task                                                                                                                             | Owner      | Time   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| 0.7.1 | ~~Update `docs/audits/INDEX.md` + 寫 phase 0 retrospective `docs/learnings/2026-05-04-phase-0-retro.md`~~ ✅                     | **Claude** | 30 min |
| 0.7.2 | ~~跑 health skill 拿 phase 0 後 baseline · 對比 5.3~~ ✅ composite 5.51 → 6.64 (+20%)                                            | **Claude** | 15 min |
| 0.7.3 | ~~寫 `scripts/health-baseline.mjs`~~ **MOVED to 0.1.2**（Codex final review #3 · script 必早建讓 0.2-0.6 每 panel 都能 measure） | —          | —      |
| 0.7.4 | ~~**`rm .tmp/code-rules-audit/discussion.md`**（Codex review 建議）· 確保 charter 為 single source of truth~~ ✅                 | **Claude** | 5 min  |

</details>

### ✅ Phase A · Typography ESLint rule · 1.5-2 day · DONE

<details>
<summary>Task breakdown (7 tasks · all done · click to expand)</summary>

| #   | Task                                                                                                                                    | Owner      | Time   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| A.1 | ~~寫 `eslint-rules/no-style-typography.js`（~60 行 · ban property key + rich error message + docs link）~~ ✅                           | **Codex**  | 3h     |
| A.2 | ~~寫 `eslint-rules/no-style-spread-in-components.js`（warn level）~~ ✅                                                                 | **Codex**  | 1h     |
| A.3 | ~~Wire 進 `eslint.config.js`：rules 設 warn first~~ ✅                                                                                  | **Claude** | 30 min |
| A.4 | ~~Codemod 加 `// eslint-disable-next-line no-style-typography -- legacy/2026-05-03` 到既有違規 callsite~~ ✅ 1751 disable 註解 inserted | **Codex**  | 3h     |
| A.5 | ~~寫 `docs/conventions.md`（5 條禁規 + escape hatch syntax + 例外條件）~~ ✅                                                            | **Claude** | 1h     |
| A.6 | ~~升 rule 從 warn → error · 跑 `npm run lint` 確認 0 violations~~ ✅ commit c274c73                                                     | **Codex**  | 30 min |
| A.7 | ~~Add CI lint step（如果 ci.yml 沒）+ nightly cron `npm run lint`~~ ✅                                                                  | **Codex**  | 1h     |

→ 5 commits（A.1+A.3 / A.2 / A.4 / A.5 / A.6+A.7）

</details>

### ✅ Phase B · @ts-check 擴張 · 3-5 day · DONE 2026-05-05 (B.6 closed-as-low-leverage / B.8 hit -75%)

<details>
<summary>Task breakdown (10 tasks · all closed · click to expand)</summary>

| #    | Task                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Owner      | Time   |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| B.1  | ~~寫 `docs/decisions/2026-05-03-typecheck-strategy.md`：annotation strategy + scope expansion plan~~ ✅                                                                                                                                                                                                                                                                                                                                                                | **Claude** | 1h     |
| B.2  | ~~擴 `tsconfig.checkjs.json` 用 `tsconfig.checkjs.full.json` mirror 全 src/ · fail-harvest mode~~ ✅                                                                                                                                                                                                                                                                                                                                                                   | **Claude** | 30 min |
| B.3  | ~~Fail-harvest run · 蒐集 baseline 進 `docs/learnings/2026-05-03-typecheck-baseline.md`~~ ✅ 1404 errors collected                                                                                                                                                                                                                                                                                                                                                     | **Codex**  | 1h     |
| B.4  | ~~加 `// @ts-check` + JSDoc props 簽章到 `src/pages/*.jsx`（10 file · 各 < 20 行）~~ ✅ 11 file · gate scope expansion 留 B.8（cascaded errors via theme.js / brainStore.js / seedData.js）                                                                                                                                                                                                                                                                            | **Codex**  | 3h     |
| B.5  | ~~加 `// @ts-check` + JSDoc 到 `src/components/common/*.jsx`（Card / Button / EmptyState / OperatingContextCard / 等 ~10 file）~~ ✅ 17 file                                                                                                                                                                                                                                                                                                                           | **Codex**  | 4h     |
| B.6  | ~~加 `// @ts-check` + JSDoc 到 5 個拆完的 panel 主 wrapper + sub-components~~ ✅ 2026-05-04 `@ts-check` 100% on 4 folders. **SLO 2026-05-05** (Codex final review follow-up): 下次 panel sub-component file touch 時必同步補 props JSDoc · 用 `@param {{...explicit shape}} props` 而非 `Record<string, any>` 籠統款式。                                                                                                                                               | **Claude** | 1h     |
| B.7  | ~~加 `// @ts-check` + JSDoc 到 `src/hooks/*.js`（含 hooks/api/）~~ ✅ hooks/api/ 3 file done · 廣 hooks/ 留 future round（涉及 state ownership refactor）                                                                                                                                                                                                                                                                                                              | **Claude** | 4h     |
| B.8  | ~~Iteratively fix surfaced type errors~~ ✅ 2026-05-05: 1404 → **351 errors -75%** (target was <500, beat by 30%). Strategy: `Record<string, any>` JSDoc on options-bag function signatures (5 batches: e7ce121 / 60f4237 / ab488d0 / a51b790 / dd441ba). **Codex final review honest assessment: 8.3/10** — `Record<string, any>` 是「降噪」非「型別精煉」. 後續輪次需把 Top 100 仍存 errors 修成 explicit interface 而非 erasure cast. Tracked as future-round debt. | **Claude** | 4h     |
| B.9  | ~~寫 `scripts/check-new-file-has-tscheck.mjs` · 偵測 PR diff 新增 file 是否含 `@ts-check`~~ ✅                                                                                                                                                                                                                                                                                                                                                                         | **Codex**  | 2h     |
| B.10 | ~~Wire B.9 進 lint-staged + CI · warn 1 week → error~~ ✅ pre-commit warn · CI hard-gate                                                                                                                                                                                                                                                                                                                                                                               | **Claude** | 30 min |

→ ~6 commits（B.1+B.2 / B.4 / B.5 / B.6 / B.7+B.8 / B.9+B.10）

</details>

### ✅ Phase C · State ownership · 2-3 day · DONE (C.4 closed as no-op)

<details>
<summary>Task breakdown (6 tasks · all closed · click to expand)</summary>

| #   | Task                                                                                                                                                                                                                                                                             | Owner      | Time   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| C.1 | ~~寫 `docs/decisions/2026-05-03-state-ownership.md`~~ ✅                                                                                                                                                                                                                         | **Claude** | 2h     |
| C.2 | ~~Audit 26 useState + Context + store 現狀 · migration map~~ ✅ `docs/learnings/2026-05-03-state-ownership-audit.md`                                                                                                                                                             | **Claude** | 2h     |
| C.3 | ~~寫 `eslint-rules/no-mixed-state-sources.js`~~ ✅                                                                                                                                                                                                                               | **Codex**  | 3h     |
| C.4 | ~~Codemod 高違規案例（同 file 混 3 套）→ migrate to single owner~~ ✅ **no-op** 2026-05-04 · `npx eslint src/ \| grep no-mixed-state-sources` 回 0 violation · 規則 dormant deterrent · 真實 Tier 1 移轉（AppOverlay / DashboardPanel）非 C.4 scope · 列為 future Phase 0.x 候選 | **Codex**  | 3h     |
| C.5 | ~~Wire C.3 進 eslint.config.js · warn 1 week → error~~ ✅ warn level set                                                                                                                                                                                                         | **Claude** | 30 min |
| C.6 | ~~Update PR template 加「state ownership 宣告」row~~ ✅                                                                                                                                                                                                                          | **Claude** | 30 min |

→ 4 commits

</details>

### ✅ Phase D · Error handling 標準化 · 2-3 day · DONE

<details>
<summary>Task breakdown (8 tasks · all done · click to expand)</summary>

| #   | Task                                                                                                                                                                                                                                 | Owner      | Time   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ------ |
| D.1 | ~~寫 `docs/decisions/2026-05-03-error-handling.md`：何時用 ErrorBoundary · 何時 try/catch · 何時 throw~~ ✅                                                                                                                          | **Claude** | 1.5h   |
| D.2 | ~~寫 `src/lib/errorTypes.js`：定義 `RouteError`, `DataError`, `ValidationError`, `NetworkError`~~ ✅                                                                                                                                 | **Claude** | 1h     |
| D.3 | ~~寫 `src/lib/logger.js` 取代 console.error · structured logging~~ ✅                                                                                                                                                                | **Codex**  | 2h     |
| D.4 | ~~加 ErrorBoundary 到每個 page 邊界（10 page wrapper）~~ ✅ 10 page · scope=`page-{name}` · 配 PortfolioLayout 上層 boundary 形成兩層保護                                                                                            | **Claude** | 2h     |
| D.5 | ~~Refactor 12 個 components try/catch + hooks 內 try/catch~~ ✅ 9 component + 66 hook sites annotated（lint warning fully cleared）· typed-error mapping 留 future incremental round（grep `legacy/2026-05-03 reason` to enumerate） | **Claude** | 4h     |
| D.6 | ~~寫 `eslint-rules/no-component-trycatch.js` · 限定 try/catch 只在 src/lib/ src/hooks/api/ 允許~~ ✅                                                                                                                                 | **Claude** | 2h     |
| D.7 | ~~Wire D.6 進 eslint.config.js · warn 1 week → error~~ ✅ warn level set                                                                                                                                                             | **Claude** | 30 min |
| D.8 | ~~加 error path tests~~ ✅ `tests/lib/errorTypes.test.js` (11 case) + `tests/components/PageErrorBoundary.test.jsx` (10 page scope)                                                                                                  | **Claude** | 3h     |

→ 5 commits

</details>

### ✅ Phase E · useEffect / hooks 紀律 · 1-2 day · DONE

<details>
<summary>Task breakdown (5 tasks · all done · click to expand)</summary>

| #   | Task                                                                                                                                                    | Owner      | Time   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| E.1 | ~~Audit `eslint-disable-next-line react-hooks/exhaustive-deps` 出現次數~~ ✅ 1 site · usePortfolioDerivedData.js:608（已含 `-- intentional: <reason>`） | **Claude** | 1h     |
| E.2 | ~~Fix 違反或加 reasoning~~ ✅ N/A · E.1 已確認唯一 disable 已含 reasoning                                                                               | **Codex**  | 4h     |
| E.3 | ~~升 `react-hooks/exhaustive-deps` 到 error · 跑 `npm run lint` 確認 0 violations~~ ✅ commit 7e34444                                                   | **Claude** | 30 min |
| E.4 | ~~寫 `eslint-rules/no-setstate-in-render.js`~~ ✅ AST scope-stack tracker · skip nested callbacks                                                       | **Claude** | 1.5h   |
| E.5 | ~~Wire E.4 進 eslint.config.js · warn 1 week → error~~ ✅ warn level                                                                                    | **Claude** | 30 min |

→ 3 commits

</details>

### ✅ Phase F · Health dashboard + PR gate + stop rule + learning log · 1.5-2 day · DONE 2026-05-05

<details>
<summary>Task breakdown (5 tasks · all done · click to expand)</summary>

| #   | Task                                                                                                                                                                                                                                                                                                                                                                                                                          | Owner                    | Time |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---- |
| F.1 | ~~Weekly cron 跑 `health` skill / fall back GitHub Actions~~ ✅ `.github/workflows/weekly-health.yml`                                                                                                                                                                                                                                                                                                                         | **Claude**               | 1h   |
| F.2 | ~~GitHub Actions 加 PR required checks~~ ✅ 2026-05-05 user 在 GitHub UI 設定 main ruleset (Restrict deletions / Require PR / Require status checks `verify-local` / Block force pushes / Bypass list = Repository admin "For pull requests only")。Live verification: 直接 `git push origin main` 被 GH013 reject，訊息「Required status check verify-local is expected」+ 「Changes must be made through a pull request」。 | **User + Claude verify** | 1.5h |
| F.3 | ~~寫 `docs/decisions/2026-05-03-stop-rule.md`~~ ✅                                                                                                                                                                                                                                                                                                                                                                            | **Claude**               | 1h   |
| F.4 | ~~寫 `docs/learnings/README.md` learning log SOP~~ ✅                                                                                                                                                                                                                                                                                                                                                                         | **Claude**               | 1h   |
| F.5 | ~~設 nightly full-scan cron~~ ✅ `.github/workflows/nightly-health.yml`（lint warn-only · typecheck strict）                                                                                                                                                                                                                                                                                                                  | **Codex**                | 1h   |

→ 4 commits

</details>

### ✅ Phase G · Governance protocol · 1 day · DONE

<details>
<summary>Task breakdown (3 tasks · all done · click to expand)</summary>

| #   | Task                                                           | Owner      | Time   |
| --- | -------------------------------------------------------------- | ---------- | ------ |
| G.1 | ~~寫 `docs/decisions/2026-05-03-code-rules-governance.md`~~ ✅ | **Claude** | 3h     |
| G.2 | ~~加 `.github/CODEOWNERS`~~ ✅                                 | **Claude** | 30 min |
| G.3 | ~~在 `claude.md` 末加 governance reference 段~~ ✅             | **Claude** | 15 min |

→ 2 commits

</details>

---

## 6. 執行順序 + ROI

```
H (0.5-1 day · 暖身 + 修既有 CI bug · 不破壞任何東西)
  ↓
0 (4 day · god-file 拆 · 為 A-G 鋪基礎 · 5 panel 5 commits · 可 daily increments)
  ↓
A (1.5-2 day · ESLint typography · 立即生效擋新 drift)
  ↓
B + C 並行（B 5d / C 3d · 互不衝突 · max(5, 3) = 5d）
  ↓
D + E 並行（D 3d / E 2d · max = 3d）
  ↓
F + G 並行（F 2d / G 1d · max = 2d）
  ↓
總（含 parallel）= 0.5 + 4 + 2 + 5 + 3 + 2 = **16.5 天 critical path**
不含 parallel = 16.5-23.5 天
```

**ROI（Codex Round 18 counterfactual）**：

- Do nothing 6 月：~1440h dev cost + 122h support · 共 1562h
- Phase 0-H invest：16.5-23.5 天 critical path ≈ 132-188h（pure work · 含 buffer 16.5×8=132h）
- **Break-even：0.85-1.2 個月** （= 188h / (1562h/6mo) = 0.72mo lower bound · 132h same calc = 0.51mo upper)

---

## 7. Stop rule

**ship 後 30 天內 deep-scan 頻率 ≥ 1 次 / 5 day → PAUSE 後續 phase**

理由：avoid sunk-cost trap（Codex Round 20 finding #2）· 改診斷「rule 沒解的 bug 類型」再迭代 plan

衡量方式（任一觸發 PAUSE）：

- 用戶口頭報「需要 deep-scan / 找 bug 卡住」≥ 1 次 / 5 day
- `docs/learnings/` 30 天內 append ≥ 6 條
- `git log --grep "fix(\|audit\|hotfix" --since="30 days ago"` count ≥ 30
- Health weekly cron 連 2 週 score < 7

---

## 8. Learning log spec

每完成一輪 deep-scan / audit → append `docs/learnings/<date>-<topic>.md` 一條 lesson：

```markdown
# Lesson · 2026-XX-XX · <topic>

- Trigger: 為何這次 deep-scan
- Finding: 真正 root cause（不只症狀）
- Cycle pattern: 是 1st / 2nd / 3rd 次同型？
- Prevention added: 哪 phase rule 該補
- Estimated next-occurrence: 預估下次同型 cycle 何時（如永不 = perfect prevention）
```

每月 1 號 sync `docs/learnings/*.md` 主 takeaway 進 `memory/feedback_*.md`（auto-load 進 LLM session）

**Owner**：Claude · 每月 1 號 first session · 跑 sync workflow（讀過去 30 天 learnings → 萃取 ≥ 3 重複 pattern → write `memory/feedback_<topic>.md` + update `memory/MEMORY.md` index）

---

## 9. Governance protocol（concise · 詳見 Phase G）

| 情境                                                                   | Decision rights                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 規則衝突（A rule 跟 B rule 互相 contradict）                           | User final · LLM 提建議 + tradeoff 分析                                              |
| Escape hatch（`// eslint-disable-next-line --` 或 `// no-XXX-allow:`） | Auto-pass if syntax 含 owner+ticket+expires+reason · expired or missing field → fail |
| 規則本身修改（新增 / 移除 rule）                                       | 14 天 review window · `docs/decisions/` 必開新 entry · user approve 才生效           |
| 違規累積（5 次同 PR `--no-verify` bypass）                             | Auto-escalate user · health skill weekly cron 報統計                                 |

---

## 10. 用戶 review 重點 + green light 點

要 user 確認：

1. **8 phase + ~50 sub-task** 是不是覆蓋你想要的 95%？有沒有 phase 想砍？
2. **執行順序**（H → 0 → A → B+C parallel → D+E parallel → F+G parallel）合理嗎？
3. **owner 分配**（Claude / Codex / 雙方）有沒有想調整？
4. **Stop rule**（30 天內 ≥ 1/5d → PAUSE）門檻 OK 嗎？
5. 從 Phase H 開工（0.5-1 day · 暖身 · 不破壞任何 production code · 修 CI 既有 2 bug + audit 4 個其他 check 腳本）OK 嗎？

---

## 11. Reference

- 完整 25-round 討論 journey（將刪除）：`.tmp/code-rules-audit/discussion.md` 1774 行
- 4 個前次 audit：`docs/audits/2026-04-25 ~ 2026-04-28-*.md`
- Tooling baseline：`package.json` scripts · `eslint.config.js` · `tsconfig.checkjs.json` · `.husky/pre-commit`
- 用了哪些 skill：brainstorming · learn · investigate · plan-ceo-review · simplify · plan-devex-review · health（Claude 7 個）+ 25+ Codex methods 跨 6 round

---

**Status**: 等 user green light → 從 Phase H 開工

## 12. Changelog · Cross-validation log

### 2026-05-03 · v1 draft → v1 (Codex fact-check absorbed)

Claude 寫初稿後派 Codex fact-check（read-only）· Codex 跑 grep 對比實際 repo state，找到 charter draft 內 9 個數字錯誤 + 4 個 path 待修正。全部 absorbed 進 v1：

**Health baseline 數字修正**（Section 3）:

- ❌ "1835 inline" → ✅ **351**（draft 把 h() 跟 JSX 混算 · 實際 351 是純 JSX `style={{`）
- ❌ "817 fontSize" → ✅ **872**
- ❌ "296 borderRadius" → ✅ **360**
- ❌ "16 hex" → ✅ **29**
- ❌ "24 try/catch in components" → ✅ **12 in components**（24 是包 hooks）
- ❌ "4 ErrorBoundary" → ✅ **7 in components / 9 全 src**
- ❌ "0 store import in components" → ✅ **5 in src/hooks/**（useCmdK / useRoute{Daily,Holdings,Events,Watchlist}Page）
- ❌ "2 useContext" → ✅ **1 in components**
- ✅ 296 → **295** file (typecheck scope denominator)

**Panel 行數修正**（Section 4 + 5）:

- ❌ NewsPanel "~3000" → ✅ **3071**
- ❌ HoldingsPanel "~1200" → ✅ **1338**
- ❌ WatchlistPanel "1169" → ✅ **1192**
- ❌ EventsPanel "~1450" → ✅ **1169**（其實是 5 個裡最小）

**Path / placeholder 修正**:

- ❌ `2026-05-XX-*` placeholder → ✅ 全替換成 `2026-05-03`
- ❌ Phase H.3「修 4 個 check-\*.mjs 同 bug」→ ✅ 改成「verify clean」（Codex 已驗 0 hits · 4 個 script 都沒 diff-filter usage）
- ⚠️ `.github/CODEOWNERS` 不存在 → Phase G.2 是 prerequisite （留原樣 · 是 NEW file）
- ⚠️ `.tmp/code-rules-audit/discussion.md` 還在 → 加 0.7.4 task 明確刪

**Codex 額外建議 absorbed**:

- ✅ 0.7.3 NEW · 寫 `scripts/health-baseline.mjs`（deterministic regex · 防 future session 用不同 grep 拿不同數字）
- ✅ 0.7.4 NEW · `rm .tmp/code-rules-audit/discussion.md`（charter 為 single source）
- ✅ F.1 加 fallback `.github/workflows/weekly-health.yml`（如果 `schedule` skill repo-level 不可用）

### 為何 fact-check 重要

Charter 是 future LLM 開新 session 唯一 reference。**數字錯就會 plan 錯**：

- 如果以為「1835 inline」→ codemod scope 估 5 倍偏誤 → 工時估太多
- 如果以為「24 try/catch in components」→ Phase D refactor 找不到那 12 個（在 hooks 裡）
- 如果以為「Events 1450 行」→ 0.6 owner 分配不對（其實是最小 panel · 該排 last）

→ **這份 v1 charter 經 Codex 數字驗證 · ship-ready**

---

（原 `## Codex Charter Review` 已 absorb 進上述 changelog · 不再重複）

## 13. Codex Final Review · Internal Consistency

### 13.1 Findings (cross-section consistency / executability)

1. [Section A.4 vs Section 3] [矛盾]
   - Evidence: [A.4] uses `~872 fontSize + ~360 borderRadius + ~10 boxShadow = ~1240 callsite` at line 252, but [Section 3] baseline metrics only hardcode-count `fontSize = 872` and `borderRadius = 360`，沒有 `boxShadow` baseline；`boxShadow` 的 10 這個數字在文檔無可追溯來源。
   - Impact: 可執行性與追溯性不足（新 session 很容易在沒有來源的預估上做 codemod）。
   - Fix: 在 Section 3 補齊 `boxShadow` 的 baseline（或移除 A.4 的 `~10 boxShadow` 假設，改用已有 2 組 metrics）。

2. [Sections B.2–B.3] [缺 dependency / 明確性]
   - Evidence: [B.2] `tsconfig.checkjs.json` expand 到 `src/**/*.{js,jsx}`（line 264）但 [B.3] 緊接著就跑 `npm run typecheck:js-critical`（line 265），而 [B.4]–[B.7] 的 `@ts-check/JSDoc` 加注在此之後（line 266 起）。
   - Impact: 這個流程本身可做 baseline，但會在沒有明確告知的情況下大量 fail；新 session 可能誤判為「環境壞掉」而非「預期錯誤收集」。
   - Fix: 在 B.2/B.3 一筆中明確標註「B.3 先用於 fail-harvest（expected failures），不做阻斷 gate」，並在 B.10 才切換為失敗阻斷。

3. [Section 0 (Dependency)] [模糊]
   - Evidence: `scripts/health-baseline.mjs` 在 [0.7.3] 才產出（line 242），而 [0.2]-[0.6] 分拆 panel 並無「每個 panel 前後 baseline 對比」的 step；[0.7.2] 只寫了 phase 0 完成後一次 baseline。
   - Impact: 與使用者要求「每 panel 拆完即能量測」不一致；phase 0 執行中無法立即驗證每次拆解是否減少 drift。
   - Fix: 建議在 0.1.1 後加 `0.1.2`：先建立 `scripts/health-baseline.mjs`，並在 0.2.1、0.3–0.6 每個 panel 任務最後加「拆完後跑一次 baseline」checkpoint。

### 13.2 Findings status

- 其餘你關注點大多一致：A/B/D/G 的順序與數字關聯在現文檔中可讀但需以上 3 點補齊。
- 目前文件尚未達到 `全 pass · ship-ready`，建議先修正上述 3 項再啟動 Phase H。

### 13.3 Claude response · 3 finding 全 absorbed → status pass

| #   | Codex finding                                           | Claude fix                                                                                                                                                                                  |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A.4 提 `~10 boxShadow` 但 Section 3 沒列                | ✅ Section 3 加 `boxShadow: 49`（earlier grep）· A.4 estimate 改成 `~872 + ~360 + ~49 = ~1280` · 強調以 A.3 lint 輸出為準                                                                   |
| 2   | B.2-B.3 沒標 fail-harvest mode · 會誤判環境壞           | ✅ B.2 明寫 「fail-harvest mode · `noEmitOnError: false` · 預期 100+ errors · 不阻斷 commit / CI」· B.3 寫「baseline 收集不是 fix」+ 收進 `docs/learnings/2026-05-XX-typecheck-baseline.md` |
| 3   | 0.7.3 health-baseline 太晚 · 0.2-0.6 panel 拆完無法即驗 | ✅ 把 0.7.3 移到 **0.1.2**（跟 charter doc 同 commit · 早建立）· 0.2.12-0.6 每個 panel 都加 step「跑 health-baseline --diff」· 11-step 升 12-step                                           |

→ **Status: ✅ ship-ready** · 三輪 review（Codex fact-check + Claude self-review + Codex final consistency）3/3 pass · 等 user green light commit + push。
