# 2026-06-04 Workflow Discipline · 3-way Mutual QA + Risk-Class Gates

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§1–4、§6–7 的固定三方／指定模型 lane、10/10/10 與互評輪次。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

**狀態**: ✅ **R5 ratified 10/10/10** · W3 起激活
**Owner**: Claude (架構) + Codex (caller / Playwright / hostile review) + Qwen (numeric / UI hostile)
**範圍**: 所有 W3+ PR 走這份規範。W2 已 ship 不溯及既往。
**Supersedes**: 部分 `CLAUDE.md` 內 5 條鐵律的具體執行細節（鐵律本身保留 · 此文件補 measurable rubric + risk-class gates）
**Ratification 历程**: R1 三方 review · R2 ratify (Codex `b00km66kr` + Qwen `bl674y9il`) · R3 hostile review (Codex 8.0/7.5/8.0 + Qwen 8.5/8.0/9.0 NOT LGTM · 15 fixes applied) · R4 hostile review (Codex `bgxrz9dol` 9.0/8.5/9.0 NOT LGTM + Qwen `b2896f3x7` 9.0/9.0/9.0 LGTM-with-risks · 9 additional fixes applied) · R5 pending ratification

**Repo infra 狀態** (Codex R3 probe 2026-06-04 verify):

- ✅ `playwright.config.mjs` exists
- ✅ `@playwright/test` installed
- ✅ `@axe-core/playwright` installed
  → 因此 Class B UI behavior 不允许「no-Playwright」escape (見 §3 Class B)

> 「採納 round workflow · 把硬規則改成 risk-class gates · 流程要防漏不要變阻塞儀式。」
> — Codex workflow position, 2026-06-04

## 0 · 為何寫這份

本 session W1-A R3 / CI 優化 / W2 三個 PR 全 Codex 10/10/10 LGTM ship 後，user 要求把 workflow 從 ad-hoc 升 codify：

- 三方 mutual QA 的 10/10/10「10 分」是什麼 measurable
- 哪些任務必跑 3-way、哪些不用
- E-trimmed 等任務發現 silent dependency 該怎麼處理

Codex (`.tmp/workflow-discussion/codex-position.md`) + Qwen (`.tmp/w3-discussion/qwen-r2-ratification.md`) 兩位 R2 ratify 完成 · 6 unanimous + 4 ratified + rubric tightened + 6 E rules。本文件是這份共識的 ground truth。

## 1 · Round structure (R0-R∞)

| Round                       | Owner                                              | 目的                              |
| --------------------------- | -------------------------------------------------- | --------------------------------- |
| **R0** Design proposal      | 任一可主辦 (架構 by Claude · impl by Codex)        | 提 API shape / scope / risk class |
| **R1** Pre-flight challenge | 對位另一方 (e.g. Claude propose → Codex challenge) | code 動之前找 P0 假設錯誤         |
| **R2** Implementation       | R0 owner                                           | 動 code + self-test + push        |
| **R3** Hostile review       | 對位 + Qwen (UI / numeric / storage 時)            | 找 NEW bugs · diff hostile review |
| **R4-R∞** Iterate           | 依 finding                                         | 直到 stop condition               |

**R0/R1 packet 必填欄位** (Codex R3 fix · 否則 §2 risk class 無法 apply):

- **Risk class** (Logic / UI behavior / Infra / Storage / Cron-auth / Mixed)
- **Required reviewer lanes** (per §2 表)
- **Bounded packet** (per §2 定義: ≥3 file globs + ≥2 commands + ≥1 edge case + artifact path + max scope)
- **Closure inventory** (2026-06-26 · 缺價 -100% 6 輪教訓 · **value-integrity / data-honesty boundary PR 必填**)：附 enforcement rule（或 grep）命令 + inventory output——**全部 consumer 站數 + 每站狀態分類**（fixed / grandfathered-with-reason / deferred-with-named-acceptor）。三欄全可 grep、零判斷力。**未附 = packet unbounded · 不啟動 review**。鎖任何「只在 X 層修」的 scope constraint 前，此 inventory 必須先證 closure 可行（站數 ≤ 可控上限）+ 設 kill-criteria（同 class 新站出現 → lock 失效）。

無此 4 欄位（boundary PR）/ 3 欄位（其餘）→ R0/R1 packet 視為「unbounded · task not ready」· 不啟動 review。

**Stop condition** (Codex F gap 20):
三方各自列 `remaining risk = none` 或 `skipped with reason + named risk acceptor`。
**不是「everyone says 10」就停**。

## 2 · Risk class · task → required reviewers

| Risk class                                                        | Trigger                                                                                    | Required reviewers                                      | Qwen 角色                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Logic** (lib / contract / pure refactor)                        | `src/lib/**` 純函數 / pure transformation                                                  | Claude + Codex                                          | 補 numeric edge cases · 非 blocking                                            |
| **UI behavior** (drawer / modal / portal / route / focus / a11y)  | `src/components/**` 含 state machine / Pointer / Keyboard / aria                           | Claude + Codex + **Qwen**                               | UI hostile · 3 entry path 必跑 · blocking if Qwen flagged                      |
| **Infra** (CI / yaml / package.json / ESLint / decision doc only) | `.github/**` / `package.json` / `eslint.config.js` / `docs/decisions/**` 非 gate-affecting | Claude + Codex                                          | (skip)                                                                         |
| **Gate-affecting decision doc** (R3 fix · Codex)                  | 動 §3 rubric / §4 E1-E6 / §6 ownership / §7-§11 task allocation                            | Claude + Codex + **Qwen hostile**                       | **blocking** · 雖無 production code 但動 process gate                          |
| **Storage** (localStorage / IndexedDB / blob / persistence)       | `localStorageCrypto.js` / `pf-*-v*` key / encryption                                       | Claude + Codex + **Qwen as hostile QA** (not architect) | Hostile QA · veto ≠ block · 若 Qwen skip 則 Claude + Codex consensus overrides |
| **Cron / scheduling / auth**                                      | `systemd timer` / `cronOps` / `auth-tiers`                                                 | Claude + Codex + post-merge VM E2E                      | (skip)                                                                         |
| **Mixed** (logic + UI + 等)                                       | 跨 class                                                                                   | 各 class 都觸發其 reviewer                              | per UI / per Storage                                                           |

**Bounded packet 定義** (R3 fix · Codex + Qwen 共同):

R0/R1 packet 必含以下 5 件 · 缺任 1 → packet 視為「unbounded · task not ready」(不是 Qwen skip · 是任務沒準備好):

| 欄位                    | 最低標準                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| **File paths / globs**  | ≥3 specific path 或 glob (e.g. `src/lib/numericUtils.js`, `src/lib/dailyReport*.js`, `tests/lib/*.test.js`) |
| **Test commands**       | ≥2 explicit command (e.g. `npm run test:run` + `npx vitest run tests/lib/dailyReport*`)                     |
| **Edge cases to probe** | ≥1 explicit edge (e.g. `null / undefined / NaN / "0" / boolean`) · 不准 vague「edge case」                  |
| **Artifact path**       | `.tmp/<topic>/` 內預期 review report 路徑                                                                   |
| **Max scope**           | 數字上限 (e.g. ≤5 production files / ≤1 contract boundary / ≤30 min CI estimate)                            |

**Qwen capacity gate** (R3 revised · Codex 修正 + R4 fix · Qwen):

- DashScope `qwen3.6-plus` free quota 充足時走預設

  > 🜕 **下面這條已無法成立，勿照著擋人。** 用戶 2026-08-22 停用 Qwen，不存在「Qwen 任 lane required」的狀態。
  > 本檔在 `index.md` 的「🔴 開工前必讀」清單裡，落在這一行的人會去派一個已停用的 agent、或因為派不出來而卡住。
  > 其餘 W3+ round 結構與 risk-class gates 不受影響。

- **Qwen 任 lane required 時不允許「bounded packet 寫不出來 → Qwen skipped」這條 escape**：unbounded packet = task not ready · 應該 reject 任務不是 skip Qwen
- **唯一允許 Qwen skip**: quota / latency · 且必有 named risk acceptor + 已存在 bounded packet
- Qwen 自己評: **storage / a11y / WebGL 等 tool-dependent 必須有支援 infra 才能 blocking**

**Qwen skip + Playwright/axe 雙重要求** (R4 fix · Qwen Risk 2):
**Qwen skip 不豁免 Playwright/axe artifact 要求**:

- 若 UI lane Qwen skip (per quota/latency) · Playwright artifact 仍須由 Codex OR independent reviewer 提交
- 若 a11y lane Qwen skip · axe-core probe 仍須由 Codex 提交
- **任一 (Qwen skip + 無 Playwright) 或 (Qwen skip + 無 axe)** → NOT LGTM blocker · 不允許「兩邊都跳」過關

**Gate-affecting decision doc 判定** (R4 fix · Qwen Contradiction 1):

- **YES gate-affecting**: 動 §3 rubric / §4 E1-E6 / §6 ownership / §7-§11 task allocation · §5 gap rules
  - 例: 本文件 `2026-06-04-workflow-discipline.md` · `2026-06-03-daily-surface-selector.md`（動 §11 W5 gate 定義）
- **NO 純 infra-only**: 不動上述 sections 的 decision/runbook · 例: PR #333 `ci/timing-paths-filter` (純 CI 優化 · 不動 gate rules)
- 不確定時 default 走 gate-affecting (保守) · author 證明 non-gate-affecting 才走 infra-only

**Storage Qwen role 明確化** (R3 fix · Qwen):

- Storage lane Qwen 角色 = bounded QA (hostile probe · NOT architect)
- Qwen veto ≠ PR block (Qwen 不否決 design)
- 若 Qwen 帶 reason skip storage lane → Claude + Codex consensus 即可 LGTM

## 3 · 10/10/10 measurable rubric · per task class

### Class A · Pure logic

| 維度              | 10 分 criteria                                                                                                                                                    | Cap rule                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Correctness       | (a) `rg` 全 callers 列 (b) 每 changed caller 加 explicit fixture (c) before/after diff 無非預期 behavior change                                                   | 漏 1 caller → **8.0** · 漏 fixture → **9.0** |
| Regression-safety | (a) full vitest 4496+ pass (b) ≥1 false-pass 探針 (e.g. `0` 與 `"0"` 真零保)                                                                                      | 漏 false-pass probe → **9.0**                |
| Coverage          | (a) Phase 1/2 audit 每 instance 都 covered (b) edge matrix: `null / undefined / NaN / Infinity / "" / "0" / true / false / whitespace / "-" / "N/A"` 各 1 fixture | 漏 boolean fixture → **9.0** · 漏 edge → 9.5 |

### Class B · UI behavior

**Repo infra**: Playwright + axe-core 已安裝 (per R3 probe). Class B 不允許「no-Playwright」escape · 也不允許「no-axe」escape for a11y task.

| 維度              | 10 分 criteria                                                                                                                                                         | Cap rule (R3 tightened)                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Correctness       | (a) JSDOM unit test pass (b) **Playwright real-pointer probe** 至少 3: 主路徑 + 1 edge + 1 cancel/Escape                                                               | **No Playwright → NOT LGTM blocker · 不允許 cap 與 risk acceptor escape (infra 已存在)** |
| Regression-safety | (a) drawer invariant matrix **6 項** replay (per §5 gap 13): URL query / focus / body lock / scroll / valuation fetch / chips (b) post-merge VM canary 0 console error | 任 1 invariant 漏 → **8.0** · 全漏 → NOT LGTM                                            |
| Coverage          | (a) 3 entry path (click / Escape / backdrop) 各 1 test (b) mobile viewport (≤768px) 1 test                                                                             | 漏 mobile → **8.5** if drawer layout touched · 全漏 → NOT LGTM                           |

**a11y dimension** (extra): **No axe-core → NOT LGTM blocker** for a11y-specific task (infra 已存在)
**Required artifacts**: activeElement before/after + body scroll-lock + URL query before/after + desktop screenshot + mobile screenshot

**Cap value 用法澄清** (R3 fix · Codex): cap value 是 score diagnostic · **若 required artifact 缺 → LGTM invalid 不能 cap 7 通過**. 唯一通過路徑: 整個 lane 顯式 defer (task not ready · 不在這 round 跑)。

### Class C · Infra

| 維度              | 10 分 criteria                                                                       | Cap rule               |
| ----------------- | ------------------------------------------------------------------------------------ | ---------------------- |
| Correctness       | (a) path-filter fixture test (per PR #333 R2) (b) workflow_dispatch path test 獨立跑 | 漏 dispatch test → 8.0 |
| Regression-safety | (a) main merge CI 跑過 (b) **no quota burn over estimate · 量化 CI minutes/jobs**    | 超 estimate 20% → 9.0  |
| Coverage          | (a) docs-only / tests-only / app-changed 三 PR class 各 1 fixture test               | 漏 → 9.0               |

### Class D · Storage migration

| 維度              | 10 分 criteria                                                                                                              | Cap rule (R3 tightened)                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Correctness       | (a) 5 hostile scenarios pass (見下) (b) threat model 含 fixture name + command + rollback artifact path + reviewer sign-off | 漏 1 scenario → 8.0 · 漏 acceptance checklist → NOT LGTM                               |
| Regression-safety | (a) before/after persistence probe (b) **rollback drill 真跑 · 必有 output artifact at named path**                         | **漏 rollback execute → NOT LGTM blocker** (P0 storage risk · CLAUDE.md Rule 3 spirit) |
| Coverage          | (a) write / read / migrate 三 path 各 hostile fixture (b) partial-success vocab 同步 caller                                 | 漏 vocab sync → **8.0**                                                                |

**5 hostile scenarios** (Codex R1 F gap 11):

1. setItem 成 + removeItem throw
2. encrypted 存在 + 舊 plaintext 也存在
3. decrypt fail + plaintext 仍存在
4. migration 跑兩次保 idempotent
5. rollback / read path 不 silent drop usable data

**Threat model acceptance checklist** (R3 fix + R4 tighten · Codex + Qwen 共同):

- (a) ≥3 attack vectors enumerated. **For Cluster H storage encryption migration** (R4 fix · Qwen domain-specific examples):
  - concurrent read/write race during migration
  - key rotation during active write (partial ciphertext + new key state)
  - partial ciphertext corruption (50% bytes flipped · decrypt should fail loud not silently drop)
  - concurrent migration + rollback (simultaneous user open 2 tabs · 1 migrating 1 rolling back)
  - 任 ≥3 domain-specific 列在 R0 brief
- (b) 每 vector 對應 ≥1 hostile fixture · 必列:
  - fixture name (e.g. `concurrent-write-rollback-test`)
  - **explicit command** (e.g. `npx vitest run tests/lib/localStorageCrypto.concurrent.test.js`)
  - expected fixture output path
- (c) Rollback drill:
  - script path (e.g. `scripts/h-storage-rollback-drill.sh`)
  - **explicit command** to run on fresh VM (e.g. `bash scripts/h-storage-rollback-drill.sh --dry-run=false`)
  - 預期跑時間 <5 min
  - 真跑 output 路徑 `.tmp/<storage-topic>/rollback-output.log`
- (d) Named risk acceptor for any unmitigated vector
- (e) Reviewer sign-off: Claude (architecture) + Codex (storage probe + Playwright e2e command path) + Qwen (bounded QA)
- (f) **Probe command 必明示**: 任何 「probe」 字眼必附 `npx ... | tee .tmp/.../probe.log` 形式的可重跑命令

未滿足 (a)-(f) → §10 H 不允許開實作 PR (per §10)。

## 4 · Mutual QA rules · E1-E6 必含 + stop condition

每 R1+ hostile review brief 必含:

**E1 · Carry-over invariants replay**

- R3 必 replay R1/R2 已 LGTM 的 invariant
- 限 touched files 的 callers / risk class / previous bug fixes
- 範圍超過 review value → R3+ ROI gate 標 skip reason

**E2 · False-pass question**

- 必含「如果這 PR false-pass · 哪個 test/mock 在騙我們?」
- Reviewer 必回答 · 不能跳過

**E3 · Probe-driven LGTM**

- 每 LGTM 必附: grep / fixture / trace / screenshot evidence
- 無 evidence 即「opinion 不 review」· 不算數

**E4 · Evidence ledger** (Codex+Qwen 共同提)

- 每 finding: `file:line` + 命令/probe + expected + actual + artifact link/path
- 無 ledger 即不可 verify

**E5 · Current-state gate** (Codex 提)

- Review 開始必標: base commit SHA + branch currency + dirty worktree status + 是否有 Playwright/axe/storage infra
- 比對 `git status --short --branch` 必跑

**E6 · Adversarial false-pass attempt** (Codex+Qwen 共同提 + R3 tightened)

- Reviewer 必答: 「我試著讓這 PR false-pass 通過 \_\_\_」

**E6 probe quality criteria** (R3 fix · Codex + Qwen 共同):
E6 probe 必符:

- (a) **Target changed file:line** 列 specific path · 不准只說「the affected area」
- (b) **Observable diff assertion**: before vs after (e.g. payload structure / DOM attribute / localStorage key 數量 / network call count) · 不准只說「test passed」
- (c) **Negative or mutation-style assertion**: 「如果這 code 被刪 / signature 改 · X 應 fail」 · 至少 1 條
- (d) **Artifact**: probe 命令 + stdout 截圖 OR JSON 路徑 `.tmp/<topic>/probe-<name>.{log,json}`

無 (a)-(d) → E6 invalid · auto-downgrade NOT LGTM · 強制 R+1

**Stop condition** (Codex F gap 20 · Qwen E6):
LGTM 條件: 三方各列 `remaining risk = none` OR `skipped with reason + named risk acceptor`

- 「everyone says 10」**不夠**
- 必須 explicit「我 list 的 risk 都收掉了」

**No naked LGTM** (Qwen E6 強化):

- 10/10/10 沒 probes / 沒 file:line / 沒 false-pass question → invalid
- Auto downgrade NOT LGTM 強制 R+1

## 5 · 20 process gaps adopted (Codex F + Qwen capacity self-eval · R3 dedupe + status column)

每 gap 加「implemented by」+「status」防 dangling reference / silent regression。

| #   | Gap                                 | Rule                                                                                              | Implemented by                                                                                                                                | Status                   |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | Skip reason discipline              | 跳 Qwen / VM / visual / axe 必標 `skip reason + risk acceptor`                                    | §2 capacity gate + §6 skip rules                                                                                                              | active                   |
| 2   | Dirty worktree gate                 | PR 前後 `git status --short --branch` 必跑 · pre-existing dirty 必標隔離                          | §4 E5 current-state gate                                                                                                                      | active                   |
| 3   | Review packet template              | 每 round 固定: changed files / risk class / required probes / artifacts / skips                   | §1 R0/R1 packet 必填 + §4 E5                                                                                                                  | active                   |
| 4   | False-pass hunt                     | (重複 with E6)                                                                                    | §4 E6 已 codify                                                                                                                               | dedup of E6              |
| 5   | Rollback plan                       | cron / auth / storage / VM PR 前必知怎麼停 怎麼回復                                               | §10 H acceptance checklist (c)                                                                                                                | active                   |
| 6   | Artifact retention                  | screenshots / DOM snapshot / CI telemetry / VM logs 統一放 `.tmp/<topic>/`                        | §4 E4 evidence ledger                                                                                                                         | active                   |
| 7   | Flake policy                        | 重跑過 ≠ pass · 標 flake source + quarantine 決定                                                 | pending (W4 加)                                                                                                                               | pending                  |
| 8   | Scope fingerprint                   | PR description 列 production files + routes + storage keys + cron labels                          | §1 R0/R1 packet 必填 max scope                                                                                                                | active                   |
| 9   | Secret hygiene                      | dispatch prompt / telemetry / logs 都 redact token / cookie / ssh key / raw env                   | `feedback_secret_redaction_must_blanket` + brief 紀律                                                                                         | active                   |
| 10  | Budget beyond CI                    | LLM rounds + VM time + human interruption 也算 cost                                               | pending (W4 加 telemetry)                                                                                                                     | pending                  |
| 11  | Post-merge canary owner             | merge 後 30 min 誰看 live console / storage / cron status 寫清楚                                  | §6 角色表 + PR description 必填 canary owner                                                                                                  | active                   |
| 12  | Drawer owner lock                   | 1 active drawer PR at a time · 防 F-series race                                                   | §8 Phase 2 已 codify                                                                                                                          | active                   |
| 13  | Drawer invariant matrix             | 6 項 list (URL query / focus / body lock / scroll / valuation fetch / chips)                      | **inline in §3 Class B regression-safety + J PR 開前 (Phase 1 · 不是 Phase 2) 必寫到 `docs/decisions/2026-06-04-drawer-invariant-matrix.md`** | **blocker for J PR**     |
| 14  | R3+ ROI gate                        | replay cost > review value → skip with reason                                                     | §4 E1 carry-over invariant scoped                                                                                                             | active                   |
| 15  | JSDOM false-pass dedicated question | E6 強制含 「JSDOM 抓不到 X」cases                                                                 | §4 E6 probe (c) negative assertion                                                                                                            | active                   |
| 16  | Single-push limit                   | ≤5 production files **OR** ≤1 contract boundary · tests/docs/codemod 不算                         | §1 R0/R1 packet max scope                                                                                                                     | active                   |
| 17  | PR-specific threat model            | 每 R1 brief 含 "top 3 known failure modes for this scope"                                         | §1 R0/R1 packet edge cases                                                                                                                    | active                   |
| 18  | Pre-flight 9th question             | 「if this false-passes, which test/mock is lying?」                                               | §4 E6                                                                                                                                         | active (overlap with E6) |
| 19  | Carry-over invariant scoped         | (重複 with E1)                                                                                    | §4 E1 已 codify                                                                                                                               | dedup of E1              |
| 20  | W2 surface selector stability gate  | W5 不啟動直到 `selectDailyReportForSurface` API frozen + replay passes + caller migration fixture | §11 W5 long-tail                                                                                                                              | active                   |

**Drawer invariant matrix 預定 6 項** (R3 fix · 必須在 J PR 開前 inline 到本表 OR 寫出獨立 doc · 不可 dangling):

1. URL query (`?stockCode=...&modal=detail`) clean on close
2. focus return to trigger element (per `feedback_extract_chat_pasted_images` drawer focus 教訓)
3. body scroll lock release on close (per W1-A drawer body class management)
4. scroll position preserved during re-render (F-2 scope)
5. valuation fetch cache invalidation (F-3 scope)
6. chip atomic display (F-1 scope)

## 6 · 角色 · 一個 invariant 一個 owner

per Codex R1 amendment: NOT 按 file 數切半。

| Lane                                                                | Primary owner ownership | Helper roles                                  |
| ------------------------------------------------------------------- | ----------------------- | --------------------------------------------- |
| Architecture / data contract / runtime semantics / docs / decision  | **Claude**              | Codex challenge                               |
| Caller sweep / codemod / Playwright VM verify / diff hostile review | **Codex**               | Claude review architecture · Qwen verify edge |
| Bounded QA / UI smoke / numeric / a11y static / copy hostile        | **Qwen**                | Codex Playwright back · Claude architecture   |

**Skip rules**:

- Storage architecture · NEVER Qwen primary (Qwen 自評: storage 需 real browser API · Qwen 沒)
- Crypto key rotation · NEVER Qwen primary
- Visual canonical parity · `qwen3.6-plus` free quota 沒 Vision · 需 Codex Playwright + screenshot
- a11y blocking · **infra 已有 (`@axe-core/playwright` installed) → 必 axe-core probe · NOT LGTM blocker if missing** (per §3 Class B a11y dimension · 一致 unified rule)

**Tie-break ownership** (R3 fix · Codex):
當兩位 reviewer 評分衝突或 specific veto 對立 · tie-breaker 規則 (per invariant 一個 owner):

| Veto domain                                                       | Veto owner | 衝突時誰勝                                                                      |
| ----------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------- |
| 語意 / API contract / runtime semantics                           | **Claude** | Claude veto > Codex impl shortcut · Claude veto > Qwen UI concern               |
| Caller sweep coverage / Playwright evidence / git diff fact       | **Codex**  | Codex veto > Claude review opinion · Codex veto > Qwen test-existence claim     |
| Numeric / UI hostile / a11y edge case (when lane required)        | **Qwen**   | Qwen veto > Codex「impl complete」· Qwen veto > Claude「architecture OK」       |
| 跨 domain 真衝突無法解 (e.g. Claude semantic vs Qwen UI 直接矛盾) | (escalate) | User 仲裁 · per `feedback_stop_fabricating_decision_points` 只此 case 才問 user |

**「Codex impl + Codex caller sweep + Codex Playwright」是否破立場**: 同一 owner 做 impl + caller sweep OK · 但 **不可** 同一 owner 做 impl + 獨立 reviewer。caller sweep evidence (e.g. `rg <symbol> | wc -l` count) 必須由非 impl owner 真去跑 verify (Claude 或 Qwen 跑就算 verify)。

## 7 · W3 Phase 1 division of labor (pending ratification → 激活)

| Lane  | Task                                                                            | Primary impl                      | Independent reviewer 1                                                                                          | Independent reviewer 2                                                                         | Mutual QA target                                                               | CI estimate                |
| ----- | ------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------- |
| **A** | D-guard manual targeted patch · 復用 `src/lib/numericUtils.js:toNullableNumber` | **Codex** impl + caller sweep     | **Claude** architecture (semantic veto) + decision doc                                                          | **Qwen** numeric false-pass (`0` / `"0"` 真零保 + boolean + edge matrix · numeric veto)        | Class A rubric                                                                 | ~13 min                    |
| **B** | J drawer URL/focus invariant · `usePortfolioPanelsContextComposer.js:728`       | **Codex** sync close handler impl | **Claude** drawer invariant matrix (URL query / focus / body lock / scroll / valuation / chips · semantic veto) | **Qwen** UI hostile · 3 entry path (click / Escape / backdrop · UI veto · Playwright required) | Class B rubric · **Playwright/axe NOT LGTM blocker** if missing (infra 已存在) | ~13 min + Playwright setup |

**Lane scheduler** (R3 fix · Codex):

- Codex 同時可 prep 兩 lane 的 implementation code
- **任何時間 · Codex-primary PR landing/active review 最多 1 個** · 另一 lane 在 prep / R0 / R1 stage
- Codex **不可** 作為自己 implementation 的 independent reviewer (因此 Lane A 完整 LGTM 需 Claude + Qwen 都 approve)
- Lane A 與 Lane B PR 間隔 ≥1 hour 開 review · 避免 reviewer 同時 paged 兩個

**Caller sweep verify rule** (R3 fix · Codex):

- Codex 跑 `rg <symbol>` 列 callers · Claude **必須** 親自跑同樣 command verify count 一致 (不光看 Codex screenshot)
- 否則 Lane A correctness dim cap 9.0 (per §3 Class A)

## 8 · Phase 2 sequential after J merge · drawer owner lock

| Order | Task                                   | Primary    | Gate                                                                                                         |
| ----- | -------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ |
| 1     | F-1 chip atomic                        | Codex      | 繼承 J close/focus invariant test · replay                                                                   |
| 2     | F-3 cache TTL                          | Codex      | `rg "useTaiexProxyTodayPct"` caller sweep + URL contract review · 若需 caller date params → `F-3-split` 移後 |
| 3     | F-2 scroll memory                      | Codex      | Playwright real-pointer scroll preservation · regression vs F-1                                              |
| 4     | F-4-split                              | Codex/Qwen | a11y vs AccuracyGate 拆                                                                                      |
| 5     | F-6 daily aria-live                    | Codex/Qwen | **axe-core probe required** (per §3 Class B a11y · NOT LGTM blocker if missing · 一致 unified rule)          |
| 6     | F-5 drawer lifecycle regression matrix | Codex      | test-only PR · 防 future drawer race                                                                         |

**Drawer owner lock**: 任何時間最多 1 active drawer PR · 別人 prep code 但不開 PR landing。

## 9 · Phase 3 parallel after Phase 2

| Lane | Task                                            | Primary                                                          | Note                                                                                                                                                                                                                                                                                                                                                                       |
| ---- | ----------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X    | **E-trimmed** one lifecycle owner               | **Claude**                                                       | **BLOCKED 直到 stub fate decided + caller/blocker catalog accepted** (R3 fix · Codex+Qwen). 兩 path 二選一: (A) `runDailyAnalysis` stub 拔掉 + 改 callers (PR 先 ship) (B) stub 故意保留 + 寫 decision doc 說 why。然後再做 catalog of remaining intentional blockers + stale callers。Phase 3 X 開前必 fresh grep verify line numbers 仍對 (per §12.1 finding 可能 drift) |
| Y    | **D1 cache_ok gate audit** (Qwen 補)            | **Qwen** independent audit · bounded enumerated files / patterns | Codex 接 implementation if scope expand                                                                                                                                                                                                                                                                                                                                    |
| Z    | **D3 headline contract decision doc** (Qwen 補) | **Claude**                                                       | Codex challenge · 影響 W5 headline migration timing                                                                                                                                                                                                                                                                                                                        |

## 10 · W4 sequential

1. **G** market-calendar source contract (no UI code yet · 純 contract spec)
2. **H** storage encryption migration · **threat model acceptance checklist (per §3 Class D) 全滿足才開實作 PR**:
   - ≥3 attack vectors enumerated
   - 每 vector 對應 ≥1 hostile fixture name 列在 §3 Class D
   - Rollback drill script · 預期 <5 min on fresh VM · 真跑 output 在 `.tmp/cluster-h/rollback-output.log` 路徑
   - Named risk acceptor for any unmitigated vector
   - Reviewer sign-off: Claude + Codex + Qwen (per §6 角色)
   - **Rollback drill 必須 executed 不是 documented · 漏 execute → NOT LGTM (per §3 Class D)**
3. **C-Stage 2** historical context schema · 等 W2 selector stability evidenced (見 §11 W5 gate)

## 11 · W5 long-tail

W5 啟動 gate (per §5 gap 20 · R3 fix · Codex 推 hybrid):

**Primary gate · evidence-driven**:

- Export replay passes for 4 scenarios: today + same-day archive + cross-date archive block + no-report
  - 「pass」definition: 4/4 scenarios 100% success rate
  - **Explicit command** (R4 fix · Qwen Risk 3): `npx vitest run tests/integration/dailyReportSurfaceSelector*`
  - Output path: `.tmp/w5-gate/export-replay.log`
- Prompt template + dashboard headline migration 各有 fixture 證明 no UNUSABLE report 漏入 (fixture path 列在 W5 R0 brief)

**Secondary gate · calendar cooldown**:

- `selectDailyReportForSurface` API signature (params + return type + exported names) frozen **14 calendar days**
- "變動" 定義:
  - **重 reset clock**: API signature change · return shape change · exported names change · 任 intent semantic change
  - **不 reset clock**: internal logic refactor (signature stable) · test-only change · doc-only change · added new intent (additive only)

兩 gate 都過才啟動 W5: B-Stage 3 prompt template migration · C-Stage 3 historical PDF

## 12 · Critical findings (must preserve as ground truth)

### 12.1 W2 PR #334 `runDailyAnalysis` stub 未 remove

Codex 2026-06-04 verify:

- Current `main` HEAD merge commit `5e254d68`
- PR head was `1f55c628`
- `git diff 5e254d68^1 5e254d68^2 -- src/hooks/useRouteDailyPage.js` 顯示**沒有改動**
- Current code 仍在 `useRouteDailyPage.js:86-88`: `runDailyAnalysis` → `warnBlockedRouteWrite('runDailyAnalysis')`

**Implication**: E-trimmed 任何「stub removed」假設都是錯。Phase 3 X prerequisite 改成「catalog remaining intentional blockers AND stale callers; explicit decision 才 remove or preserve」。

### 12.2 Qwen self-assessment (per §6 skip rules)

per Qwen R2 §D Y self-eval:

- Acceptable: bounded audit with enumerated files / patterns / expected fixtures
- NOT acceptable: open-ended cache architecture or codemod ownership
- 若 scope expand → `Qwen skipped: capacity/latency, accepted by Claude` · Codex 接 implementation · Qwen 保留 reviewer 角色

### 12.3 Storage 3-way降為 Qwen-as-QA-lane

per Qwen C3 + Codex D self-eval:

- Cluster H 不是 3-way 必須 · 是 「Codex + Claude 主辦 + Qwen bounded hostile QA」
- Qwen 不當 storage architect · 也不當 crypto designer
- Qwen 做: bounded fixture verify + caller sweep + edge case probe

## 13 · 變更 / 失效紀錄

- 2026-06-04 v1 draft
- 2026-06-04 R1 三方 review (Codex `bhjk88mwk` + Qwen `bzmk53ms2`)
- 2026-06-04 R2 ratify (Codex `b00km66kr` + Qwen `bl674y9il`)
- 2026-06-04 R3 hostile review on this doc (Codex `bup2z613d` 8.0/7.5/8.0 + Qwen `bn21t95nl` 8.5/8.0/9.0 NOT LGTM)
- 2026-06-04 R3 fixes applied (15 fixes per consolidated review)
- 2026-06-04 R4 hostile review (Codex `bgxrz9dol` 9.0/8.5/9.0 NOT LGTM · Qwen `b2896f3x7` 9.0/9.0/9.0 LGTM-with-risks)
- 2026-06-04 R4→R5 fixes applied (9 additional fixes: top status / drawer matrix count / a11y unify / H commands / gap 13 timeline / Qwen-skip Playwright dual / W5 explicit command / gate-affecting boundary / H domain vectors)
- 2026-06-04 **R5 ratified 10/10/10**:
  - Codex `beo45htnv` 9.5/10/10 (only line 7 stale text remained · fix applied before Qwen R5 ran)
  - Qwen `bhboagya6` 10/10/10 LGTM remaining risk = none (verified post-fix doc)
  - Stop condition met per §1: Qwen explicit `none`; Codex remaining risk = line 7 (applied) · 三方 ratified
- W3 Phase 1 activated 2026-06-04
- W2 ship 後 next session 必先驗 §12.1 是否仍 active (若有 follow-up PR remove stub 則 unblock E-trimmed)
- Rubric cap rule 每 W ship 後檢視 1 次 · 若 W3-W5 跑出 false-pass 模式 → tighten cap

## Non-Decisions

- ~~是否建 Playwright + axe-core infra 為 W3 必須?~~ **R3 resolved**: infra 已存在 (Codex probe confirmed) · Class B 不允許 escape
- Qwen 付費 paid tier (qwen3.7-max) 是否充值? 等 user 決定 · 目前用 free `qwen3.6-plus` 自評可以 cover Phase 1/3 task
- ~~是否強制 W5 selector stability 14 天 calendar gate · 還是 evidence-driven gate · 兩者並行~~ **R3 resolved**: hybrid · evidence-gate primary + 14 days calendar cooldown only for API signature change (見 §11)
