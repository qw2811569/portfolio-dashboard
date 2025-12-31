# 2026-05-08 · Canonical Visual Acceptance Charter

> 🜕 **「pending user approval」是誤導，實作端的事實見下。**（2026-08-25 實查）
>
> `docs/charters/canonical-visual-acceptance-v3.yml` 的 `status` 已於 `2012d52a`（PR #1023）
> 改成 `spec-only--not-wired--references-superseded-bundle`，理由三條：
>
> 1. `canonical_render.source` 指向 2026-05-05 那個 bundle，而最後一版是 2026-06-09
>    （holdings.jsx 324 → 1115 行）。照現在的來源蓋 gate = 拿被重寫前的設計當標準。
> 2. 實作停在 2/24 surface：`tests/visual/canonical-baselines/` 只捕過 daily-waiting。
> 3. 2026-10-23(Fri) 更正：workflow 與 Playwright spec 早已存在；歷史 row 的
>    `blocking:false` 吞掉錯誤，並非「沒接線」。修復後 CI 比較 production PR base/head，
>    不啟用本舊設計矩陣，見 [實際驗收範圍](../runbooks/visual-regression-gate.md)。
>
> 所以**簽名不會啟用任何東西**——這裡沒有在等使用者拍板，是實作沒做完。
> 本檔的 RCA 分析（下面「RCA 共識」那節）仍然成立，只有「立 matrix 當 gate」那部分沒落地。
>
> **現在真正在守 UI 的是 per-page DESIGN-LOCK + `tests/design-fidelity/`**
> （[2026-06-11-design-fidelity-gate](./2026-06-11-design-fidelity-gate.md)，6 份 LOCK 住在
> `docs/design-handoff/2026-06-09設計交接檔/project/v2/`）。要改 UI 找那個，不是找這一份。

**Status**: 🜕 RCA ratified · implementation spec-only / not wired（原寫 "pending user approval"，見上）
**Source**: 7-round Claude × Codex adversarial RCA (`.tmp/v3-process-failure-rca/round-log.md`)
**Final consensus**: both sides 9.95/10 strict (R7)

## 起源

用戶 2026-05-08 17:50 抓到 meta 問題：

> 我先問交接的文件那麼多，我之前也截圖，你們為何都沒改好，還經歷兩次 qa

13 個 v3 PR + PR #47 step CSS fix + PR #48 legacy enum fix 全 merge 到 main `880988b` · CI 全綠 · Codex empirical Playwright 確認 cta 橘 step + ink 黑 hero · 用戶實際打開 production 看不到任何視覺 parity 改變。

兩次 QA 都沒抓到：

- (a) v3 charter 12 個 PR 期間的 mutual QA（每 PR C/A/M 9.95+）
- (b) 對抗式 5 輪辯論（5/8 早 zoom 到 `analysisStage='legacy'` enum bug）

## RCA 共識（7 輪 ratified · sharper version）

> 設計交接（mockup `.jsx` 4632 行 + spec 1010 行 + 用戶歷次截圖）跟用戶手動截圖**沒有先被收斂成一份 user-approved canonical visual acceptance matrix**（含 page/state/data fixture/canonical source or screenshot/threshold/owner）。因此：
>
> 1. spec 內部衝突（Daily 3-pill keep vs remove · holdings filter 命名衝突）被 engineer 自選邊
> 2. 用戶截圖語意被工程自行解讀 — 尤其「抽屜以我截圖的為準」(`jsonl:7692`, 2026-05-07T16:03:42)被讀成「維持現況」 → drawer scope 被手動降級（`.tmp/v3-ui-ux-spec-realign/codex-review-pr-h.md:8` 明文）
> 3. 13 個 PR + 兩輪 QA 都只驗 PR-local DOM/顏色/邏輯/sticky bug，沒有驗 production 第一屏對 canonical source/screenshot 的視覺 parity。

## 「2 次 QA 都沒抓到什麼」 1-sentence

> 兩次 QA 都只抓 PR-local DOM/顏色/邏輯與 sticky legacy bug · **沒有抓「裸 production URL 的 /daily、/holdings、drawer 第一屏是否和用戶截圖 / v2 canonical canvas 做到 perceptual parity」**。

## Trigger event (forensic-grade · file:line)

| Layer                    | Evidence                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User raw message         | `~/.claude/projects/-Users-chenkuichen-app-test/f7d8d587-483d-48c6-8221-5d51d4a66b3e.jsonl:7692` · 2026-05-07T16:03:42.622Z · 「ok你們繼續做，要清磁碟就請codex清，**抽屜以我截圖的為準**」 |
| Claude misinterpretation | 解讀成「production 3-pillar drawer 結構維持，不用大改」 → 取消內部規劃的整面 drawer redesign                                                                                                |
| Durable artifact         | `.tmp/v3-ui-ux-spec-realign/codex-review-pr-h.md:8` · 「production 3-pillar drawer 結構維持。**只 PR-H 的「不要紅」改色保留** (其他結構性改動取消)。」                                      |
| PR-H 實際 commit scope   | `cbefd45` · 只改 pillar 顏色 (safe/watch/danger 跟 cta-soft 取代紅) · drawer 整體 layout / P&L hero / POSITION grid 全沒做                                                                  |

## Falsifier (R3 confirmed)

`grep` 全 repo 找 perceptual visual regression：

| Discovery                           | Evidence                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 唯一 `toHaveScreenshot`             | `tests/e2e/dashboardHeroPoster.spec.mjs:108-110` · **且被 skip** (`tests/e2e/dashboardHeroPoster.spec.mjs:121-131`) · scope 只 dashboard hero |
| canonical mockup vs production diff | **零** test 把 `project/v2/*.jsx` 跟 production 做 perceptual diff                                                                            |
| 結論                                | canonical visual gate **從沒存在** · process failure 是 lying-by-omission（從沒驗）· 不是 lying-by-claim（誤宣稱通過）                        |

## Live empirical (R4 · Codex Playwright on jcv-dev VM)

| URL / 條件                                                                | finalUrl                  | data-daily-state | 結論                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 裸 `/` clean session                                                      | `/portfolio/me/dashboard` | n/a              | **裸 URL 落 dashboard tab · 不是 /daily** (per `src/constants.js:27` `DEFAULT_CANONICAL_PORTFOLIO_TAB='dashboard'`)                                                             |
| 裸 `/` + sticky `pf-me-last-active-tab-v1='daily'` + sticky legacy report | `/portfolio/me/daily`     | `ready`          | PR #48 fix 生效（sticky legacy 進 ready surface）但**仍無 3-pill toggle**（`isDailyDemoToggleEnabled()` production gate · `src/components/reports/DailyReportPanel.jsx:80-92`） |

## 為何 mutual QA + 5 輪辯論都沒抓

| 失誤                        | 原因                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Mutual QA 9.95/10/10 三維度 | C/A/M 問「這個 PR 的 code 對嗎/好看嗎/好維護嗎」· 不問「production 看起來像 canonical mockup 嗎」                    |
| 對抗式 5 輪辯論             | 起點 framing 太窄（「step card 沒變」）· zoom 進 `analysisStage='legacy'` 一個 bug · 沒抓 holdings/drawer 整片沒對齊 |
| 用戶截圖解讀                | 「抽屜以我截圖的為準」當「現況描述」不是「canonical target」· 直接 trigger scope 收窄                                |

## Path forward · β (RCA closure + 新 charter)

5 個 implementation PR 讓 canonical visual acceptance matrix v0.1 operable：

| PR   | Scope                                               | File 觸及                                                                                                    |
| ---- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| PR-1 | canvas `__designState` hook                         | `project/v2/{app,panes,drawer}.jsx` 加 `useState(() => window.__designState?.tab \|\| 'dashboard')` 1-line   |
| PR-2 | `scripts/capture-canonical-baselines.mjs`           | 完整 ~50 line script (per Codex R5 spec sketch · `.tmp/v3-process-failure-rca/round-log.md:866-957`)         |
| PR-3 | `.github/workflows/visual-canonical-gate.yml`       | Playwright `toHaveScreenshot` · maxDiffPixelRatio 0.02 default · webkit-mobile 0.04 · per-region overrides   |
| PR-4 | `docs/status/charter-owner-ledger.json` + lint rule | implementation_owner != review_owner · qa_owner = codex-playwright · ledger_cap 3                            |
| PR-5 | `docs/charters/canonical-visual-acceptance-v3.yml`  | matrix v0.1 · daily 3 state + holdings list + holdings drawer + 其他 surface · 必須 **user approval** 才啟動 |

## Schema v2.1 (R7 final)

```yaml
version: "v3"
status: "draft" | "approved-by-user" | "shipped"
approver: "<user>"
approval_date: "YYYY-MM-DD"

tooling:
  visual_diff: "@playwright/test toHaveScreenshot"
  threshold_default: { maxDiffPixelRatio: 0.02 }
  config_path: "playwright.config.mjs"
  baseline_dir: "tests/visual/canonical-baselines"
  diff_dir: "tests/visual/diffs"

baseline_path_template: "tests/visual/canonical-baselines/{surface_id}--{browser}--{viewport_label}.png"

canonical_render:
  source: "docs/design-handoff/2026-05-05設計交接檔/project/v2/index.html"
  capture_command: "node scripts/capture-canonical-baselines.mjs --row <row.yml>"
  state_injection: "window.__designState · canvas hook 必先 patch (PR-1)"

browser_matrix:
  - chromium @ 1280x800 desktop
  - webkit @ 390x844 mobile (iPhone 14)

surfaces:
  - id: "/daily-waiting"
    canonical_ref:
      mockup_source: "docs/design-handoff/2026-05-05設計交接檔/project/v2/panes.jsx"
      mockup_anchor: "WAITING state · line 96-132"
    production_url: "/portfolio/me/daily?dailyDemoToggle=1&dailyDemoState=waiting"
    parity_bullets:
      - "[L] WAITING/PARTIAL/READY 三 pill toggle 可見 + 標 selected"
      - "[L] H1 「等明早 08:30。」 serif weight 900"
      - "[L] 黑底 hero 1.15fr/1fr grid · ink #0B120E"
      - "[D] 倒數卡 大 serif 17:42:08 + 持倉浮動 +12,840 +0.42% sub + 5 日命中率 78% 4/5天 sub"
    visual_gate:
      tool: "Playwright toHaveScreenshot"
      threshold:
        default: { maxDiffPixelRatio: 0.02 }
        per_browser:
          webkit-mobile: { maxDiffPixelRatio: 0.04 }
      blocking: true
    ownership:
      round_id: "v3-r6"
      implementation_owner: "codex"
      review_owner: "claude"
      qa_owner: "codex-playwright"
  # ... daily-partial / daily-ready / holdings-list / holdings-drawer
```

## Owner Triad

| 角色                                               | 責任                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude (PM/Architect)**                          | 起頭 charter 時把 design handoff + 用戶截圖 + spec 衝突收斂成 user-approved canonical visual acceptance matrix · 每張 page/state 一行 · spec 衝突 / 截圖語意模糊立刻 escalate 給用戶裁決 · **不准 engineer 自選邊** |
| **Implementation owner** (Claude OR Codex per row) | PR scope = matrix 列出的單一 row · 完成才 close                                                                                                                                                                     |
| **Review owner** (the OTHER LLM)                   | mutual QA 4th 維度加 visual canonical parity                                                                                                                                                                        |
| **QA owner** (Codex Playwright)                    | 三層驗：(1) logic correctness · (2) production routing/data · (3) **perceptual parity vs canonical** · 三層全綠才回 user「已改好」                                                                                  |

## 防再犯規則

1. **每次 v3 / canonical 對齊任務開頭先做**:
   - 讀全 design handoff `.jsx` mockup（不是只讀 spec text）
   - 產 punch list（每 surface vs canonical 缺多少）
   - 給用戶確認 scope · approval 後才開 PR
2. **mutual QA 加 4th 維度** = canonical parity
3. **不開「修一條」micro PR** · PR title 必須是「{surface} canonical alignment」級別
4. **用戶截圖 = canonical · 不是 production status report**
5. **大 PR merge 後立即派 Codex VM Playwright 抓實際渲染 screenshot + computed styles**（不只看 jsdom test）

## Cross-link

- `feedback_adversarial_debug_5round_pattern.md` (2026-05-08 · 5+ 輪辯論 pattern)
- `feedback_not_dogfooding_products.md` (2026-04-24 · 不親自點導致看不到)
- `.tmp/v3-process-failure-rca/round-log.md` (完整 7 輪辯論記錄)
- `.tmp/v3-debug-no-visible-change/round-log.md` (5 輪 daily visibility 辯論記錄)

## 用戶 sign-off (待)

- [ ] User 看完此 RCA 認可 root cause
- [ ] User approval matrix v0.1 各 surface acceptance bullets
- [ ] User authorize PR-1 ~ PR-5 implementation 啟動
