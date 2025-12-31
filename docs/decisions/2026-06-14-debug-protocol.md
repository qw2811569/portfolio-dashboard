# Debug Protocol — 為什麼多輪 debug 仍反覆出失誤，怎麼結構性根除

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§3 P2 的固定三方對抗，以及 P3 的三方 10/10 形式。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

**日期**：2026-06-14
**狀態**：Adopted（三方共識 · Claude R1/R3 + Qwen R2/R4 + Codex R5）
**觸發**：用戶 2026-06-14「多輪 debug 一直出失誤，為何無法根除？寫成 skill/規範，說 debug 時三方確實達標」
**討論全文**：`.tmp/dogfood-gate/discussion.md`（R1-R5）

---

## 1. 問題：審視再多輪也漏掉使用者面 bug

一天內用戶「隨手一提」就抓到 3 個我們審視全沒抓到的 bug：

| Bug                                          | 我們有的關卡                   | 為何漏                                                           |
| -------------------------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| 手動填 00878/2891B 被擋                      | 1811+ 單元測試 + 三方 10/10/10 | 測試用**我們自己挑的代號**（2330/00637L），沒人列真實 ETF        |
| 手機匯出 PDF 沒 C/D 封面                     | jsdom 單元測試全綠             | 沒人在手機上真的匯出一份 PDF 用眼睛看                            |
| 華通顯示「外資連 6 日買超」（實際在賣+價跌） | live 整合測試 + 設計 LOCK      | 假 mock 在 live 缺資料時冒充真資料，沒人在週末 cold 狀態看那張卡 |

同類教訓 memory 已記 **4 次**（`feedback_qa_must_hunt_bugs`、`feedback_not_dogfooding_products`、`feedback_unit_tests_miss_pointer_events`、`feedback_verified_mechanism_not_product_value`）。記 4 次還犯 = 行為規則（「記得 dogfood」）無效。

## 2. 根因：我們驗的對象一直錯（code-truth ≠ lived-experience）

所有既有關卡（`verify:local` = typecheck/lint/vitest/build/healthcheck/smoke、mutual QA review diff、design-fidelity LOCK、check:tscheck-new）都在問**「程式 == 我們的想法」**。但這 3 個 bug 全是**「我們的想法 ≠ 現實」**：

- 單元測試斷言我們自己的假設 → 永遠綠（在同一個錯誤假設裡自洽）。
- mutual QA 看 diff → 看不到「真實輸入會被擋」。
- jsdom → 看不到手機 / 真實 PDF 產出。

**多少輪 code-truth 驗證都戳不破 intent-level 的錯。唯一能戳破的是撞現實**：真資料、真裝置、真產出物、把原始症狀重現。再加一個放大器——**mock / fallback 在正式 render path 冒充真資料**（華通、§1 資金光譜都是）。

## 3. Debug Protocol（說「debug」/ 收到 bug 回報 → 三方強制流程）

是 umbrella：包住既有 `2026-06-13-deep-multi-llm-consensus-protocol`（交叉詰問）、`2026-06-11-design-fidelity-gate`（UI 契約）、mutual-QA-10/10、Dogfood Gate。**debug 只有一個入口，其餘規範由它調用**，不疊床架屋。

- **P0 · 在現實重現**：先重現「用戶看到的那個症狀」才准診斷。無法本地直連 prod 時，用 **prod-derived sanitized 狀態 replay**：snapshot 注入 + 録下的 API response + time-travel（mock 系統時間/TZ）。（Codex R5：把絕對的「一定要打 prod」修正成「replay 重現」。）無法重現 = 還沒懂 bug。
- **P1 · 根因非症狀（Iron Law）**：file:line + 真資料證據，根因沒證實前不准修。沿用「3 個 fix 沒解就停下重讀」。
- **P1.5 · cross-cutting / boundary bug 先列 producer chokepoint（壞值在哪誕生），再列 consumer**（2026-06-26 · 缺價 -100% 6 輪教訓 · teaching 非 gate）。壞值若是**單一可修點**（producer / recompute / bypass chokepoint）→ 先修那裡，一次關掉大部分 consumer；若是**分散 producer** → 才允許 per-consumer 策略，且**必配 P-B closure inventory**。反例：缺價 boundary 先做 resolver-per-consumer（逐面）= 打地鼠 6 輪；真正關掉的是改 getter chokepoint 回 null。**避開 root/chokepoint 修法的 scope constraint 不准 LOCK，除非先跑機械 inventory 證 closure 可行 + 設 kill-criteria（同 class 新站出現 → lock 立即失效）**（P-C）。
- **P2 · 三方對抗診斷**：一方提根因，另兩方用證據**反駁**；每個 finding apply 前 grep / 真資料 verify（沿用 verify-before-apply）。
- **P3 · 修完用 lived-experience 驗收**：重跑**原始症狀路徑**在真資料 / 真裝置（含 375px 手機）上看它消失 + **用眼睛看產出物**對現實。跑 Dogfood Gate（下節）。對「修正」做 10/10 三方互評。
- **P4 · anti-pattern 掃描**：對照 §6 反模式登錄逐項勾。
- **P5 · capture**：新型 recurrence → 寫 memory；結構性 → 升級進此 protocol / CLAUDE.md。

### Dogfood Gate（P3 的 checklist）

- **A 真實輸入清單**：用真實使用者會帶的輸入測（持倉→真前 N 大代號含 ETF/特別股；上傳→真券商 CSV；PDF→真的產一份），禁止只用自編 happy-path。
- **B 真機走查**：Playwright 375px 手機＋桌機做真實動作（點/上傳/匯出），非只 jsdom。留 artifact。
- **C 產出物用眼睛看**：PDF/報告/卡片實際看渲染結果＋對現實/最新設計。
- **D 角色端到端**：用真 persona（35-45 上班族 iPhone）走完整條。**只能進 dispatch/template 當人工步驟，不能當 CI gate**（機器無法驗 tester 真的代入角色 — Codex R5）。
- **E sign-off 附證據 artifact**，不是只「測試綠」。

### 小奎-proxy 對抗自審（自驅時 P2/P3 內建）

每個 gate 前用用戶的聲音自轟一遍（詳 memory `feedback_xiaokui_proxy_self_drive`）：真機/真資料看過沒？mock 會不會冒充真資料？數字跟現實對得上嗎？漏掉哪個真實輸入/裝置/persona？在驗機制還是驗產出價值？三方真對抗還是蓋章？有牙齒還是空話？一次只做一件事？

## 4. 強制力：今天就做（MVP）vs roadmap

純靠紀律必死（已 4 次）。但也不能假裝基建已存在（Codex R5 戳破：prod-synced top-holdings、label 自動化、撤 merge 權限都**不是今天 repo 的 primitive**——CI 權限是 `contents:read`/`pull-requests:read`，沒有 label write）。

**MVP（今天可落地）**：

1. **`debug-gate` required check**：always-present。PR 無 `bug` label → pass as not-applicable；有 `bug` label → 強制跑 P0/P3/P4 步驟。沒有「標 blocked / 撤權限」這種需要 write 權限的動作。
2. **bug-repro replay fixtures**：`tests/e2e/bug-repros/<bug-id>/`（`repro.json` + `storage.json` + `api/*.json` + `expected.md`），重用既有 `tests/e2e/bugHunt.spec.mjs`（localStorage seed / `page.route` API fulfill / mock Date）與 `realUserSim.spec.mjs`（trace/screenshot/jsonl evidence）。每修一個 bug，留一份能重跑的 repro。
3. **anti-pattern lint/grep（P4）**：可寫成規則的先寫（見 §6）。
4. **dispatch hygiene（見 §7）**：派工 template 內建 P0-P5 必填欄位。
5. **真機 + 產出物眼睛看**：Playwright 已有 chromium/webkit/ios-safari project，bug PR 必附手機+桌機 artifact。

**Roadmap（要新基建，逐步補）**：prod 匿名化 top-holdings 同步管線、screenshot-diff（Percy/Applitools 或 pdf-diff）、`pull_request_target` + label 自動化、效能預算（Lighthouse/Web Vitals）、a11y（axe-core）、跨瀏覽器矩陣、離線/弱網注入——這些是 Qwen R2 點的盲區，不在 MVP，列入後續。

## 5. 分級（控成本 · Qwen R2）

避免 typo PR 也跑全套：

- **L1 輕量**（CSS class/文案/icon 微調）：A+B 自動化部分（~5 min）。
- **L2 標準**（新 UI 元件/表單欄位/按鈕行為/route）：A+B+E（~20 min）。
- **L3 完整**（核心使用者旅程/PDF·報表產出/新裝置/重大 UX）：A+B+C+D+E（~60 min）。
- 自動判定：改 `src/components/**` 且 diff >50 行 → L2；改核心旅程/PDF 匯出 → L3；只改 `*.css`/locale 且 <20 行 → L1。或 reviewer 標 `needs-full-dogfood`。

## 6. 反模式登錄（P4 逐項掃 · 持續累加）

1. **mock/fallback 在正式 render path 冒充真資料**（華通 CHIP_FOCUS、§1 CHIP_FLOW）。lint 規則：正式 component 不得 import 具名 demo fixture（只能走 `isDemo` prop）。
2. **合計指標貼單一標籤**（`inst`=外資+投信+自營 卻被讀成外資）。
3. **舊資料標成新鮮**（cache 過期卻顯示「最後更新：今天」）。
4. **只驗 code-truth**（單元測試 mirror 我們的假設，沒撞真實輸入/裝置）。
5. **測試只是鏡射假設**（用自己挑的 happy-path 值，沒用真實使用者輸入）。

## 7. Dispatch hygiene（這次 session 的 meta 教訓）

- **派 agent 不要 `2>&1 | tail -N`** — 會把 deliverable 截掉（這次 Qwen R4 全文遺失，只救回結論）。
- **要求 agent `cat >>` 進共享檔，派完驗有沒有進檔**（Qwen 會只寫 stdout）。
- **不收 agent 自寫的「對方評分」**（這次 Codex 自寫一份「Claude 10/10」是 theater）——每方評分各自親自產出。
- 這幾條寫進 `docs/templates/debug-dispatch-brief-template.md`。

## 8. 落地清單（後續 PR）

- [ ] `docs/templates/debug-dispatch-brief-template.md`（P0-P5 + hygiene）
- [ ] CLAUDE.md 新增「Debug Protocol」章節（auto-load trigger）
- [ ] `.github/workflows` 加 `debug-gate` required check（not-applicable / bug-label gated）
- [ ] `tests/e2e/bug-repros/` 結構 + 第一個 repro（2026-06-14 華通 weekend-cold）
- [ ] anti-pattern lint 規則（先做「正式 component 不得 import 具名 demo fixture」）
