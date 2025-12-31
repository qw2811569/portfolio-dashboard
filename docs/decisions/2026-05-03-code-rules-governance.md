# Decision · Code Rules Governance Protocol

**Date**: 2026-05-03
**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase G
**Status**: 🟢 active
**Owner**: User（final arbiter）· Claude / Codex（提建議 + 執行）

---

## 1. 什麼是這份 doc

回答 4 個 governance question：

1. **規則衝突**時誰仲裁？
2. **Escape hatch**（`eslint-disable-next-line`）合法 syntax 是什麼？
3. **規則本身**怎麼修改 / 新增 / 移除？
4. **違規累積**怎麼 escalate？

per Codex Round 20 governance finding（25-round audit 第 5 個非技術 layer · 沒這份 doc · LLM 把「合規」誤解成「機制過 = 沒事」實際責任鏈不清）。

---

## 2. 規則衝突仲裁

### 情境

- Rule A 跟 rule B 同 PR 同 line 互打（例：A 要求用 class · B 因為 dynamic value 必 spread style）
- ESLint plugin 之間 conflict（react-hooks/exhaustive-deps vs custom rule）
- Charter 跟 既有 audit 結論 contradict

### Decision rights

| Role                 | 權限                                                             |
| -------------------- | ---------------------------------------------------------------- |
| **User**             | Final arbiter · 拍板「rule A 還是 rule B」· 可推翻 LLM consensus |
| **Claude**           | 提建議 + 寫 trade-off 分析 · 不可單方 decide                     |
| **Codex**            | 提 second opinion · 反駁 Claude · 不可單方 decide                |
| **CI / lint-staged** | Mechanically enforce 已生效 rule · 不仲裁 conflict               |

### 流程

1. LLM 發現 conflict → 寫 issue / `.tmp/<conflict>-tradeoff.md`：
   - Rule A 觀點 + 證據
   - Rule B 觀點 + 證據
   - 兩邊各 trade-off
2. User 讀後決定 · 寫 `docs/decisions/<date>-<conflict>.md`
3. LLM 執行決策 · 必要時 update charter / lint config

---

## 3. Escape hatch · 合法 syntax

### Required format

```js
// eslint-disable-next-line <rule-name> -- <reason>
```

### 4 個強制 field

per Codex Round 20 governance finding：

| Field                   | 範例                                                      | 說明                                   |
| ----------------------- | --------------------------------------------------------- | -------------------------------------- |
| **rule name**           | `codebase-rules/no-style-typography`                      | 必 explicit · 不 disable all           |
| **owner**（optional）   | `@user`                                                   | 誰負責這個 escape · 預設 commit author |
| **ticket**（optional）  | `R32` / `bug-fix-2026-05-03`                              | trace 為何例外                         |
| **expires**（optional） | `2026-08-01`                                              | 限期 · 過期 lint flag 變 error         |
| **reason**              | `legacy/2026-05-03` 或 `dynamic font-size from animation` | 必填 · 不寫會被 review 退              |

### 範例

#### 最簡（grandfathered）

```js
// eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
```

#### 完整（新案例 · 有時限）

```js
// eslint-disable-next-line codebase-rules/no-style-typography -- ticket=R32 owner=@user expires=2026-06-30 reason=Framer Motion dynamic font-size · waiting on Phase E primitive component
```

#### Forbidden（會被退）

```js
// eslint-disable-next-line codebase-rules/no-style-typography
// 沒 -- reason

// eslint-disable-next-line
// 沒 rule name · 等於 disable 全部
```

### Expiration 機制（Phase F.5 nightly cron 補）

`scripts/check-eslint-disable-expiry.mjs` (TBD · Phase F)：

1. Scan src/\*_/_.{js,jsx} 找 `eslint-disable-next-line.*expires=YYYY-MM-DD`
2. 過期的 emit warning · CI 報 expired list
3. 連 2 週仍過期 → user 收 alert（per Stop rule)

---

## 4. 規則本身修改 · 14 day review window

### 情境

- 加新 ESLint custom rule
- 移除既有 rule
- 升 warn → error 或 反之
- Charter Section 4-5 phase scope 變更

### 流程

1. 發起人寫 `docs/decisions/YYYY-MM-DD-<rule-change>.md`：
   - 為何要改
   - 影響範圍（grep 多少 callsite · 多少 file）
   - 升降 level（warn / error）
   - rollback plan
2. **14 天 review window** 開始：
   - 第 1-7 天：LLM 跨 session multi-round critique
   - 第 8-14 天：user 看 LLM consensus + 自己判斷
3. User approve → execute（commit + push 規則）
4. 跳過 14 天的合法理由：
   - 修 typo / docs only
   - production hotfix（必同步 user)
   - rollback recent change

### 預設 14 天 vs 一週短窗

選 14 天因 5-6 round 讓 LLM 完整 critique（per audit history · 短於 14 天會 group-think · per R20 sunk-cost finding）。

---

## 5. 違規累積 · auto-escalate

### Trigger

| 訊號                                             | Threshold                          | Action                                        |
| ------------------------------------------------ | ---------------------------------- | --------------------------------------------- |
| 同 PR 用 `git commit --no-verify` bypass         | ≥ 5 次 in 30 days                  | Auto-escalate user · 加進 weekly health alert |
| Expired escape hatch 在 main                     | ≥ 10 lines 過期                    | Block PR · user 必處理                        |
| Lint warning count（charter health-baseline 量） | 連 2 週 > previous month avg + 20% | Stop rule trigger · pause 後續 phase          |
| Test fail rate                                   | > 1% in 7-day window               | Stop rule trigger                             |

### Escalation channel

- LLM 在 session 開頭看到 trigger（讀 `memory/feedback_*.md` 該 update）
- Health weekly cron 出現在 PR 評論
- User 收 GH issue alert（via labels）

### 為何要 escalate · 不只 lint warn

per Codex Round 20 finding：「LLM 把『合規』誤解成『機制過 = 沒事』實際責任鏈不清」。Auto-escalate 是把 mechanical compliance 升 human awareness。

---

## 6. 跟其他 phase 的 banding

| Phase                    | Governance touchpoint                                                |
| ------------------------ | -------------------------------------------------------------------- |
| Phase A typography rule  | Section 3 的 escape hatch syntax 套用這 rule                         |
| Phase B `@ts-check` 擴張 | Section 4 的 14-day window 適用 type strict 化                       |
| Phase C state ownership  | Section 4 的 decision log · `docs/decisions/2026-05-03-state-ownership.md`      |
| Phase D error handling   | Section 5 的 auto-escalate + ErrorBoundary 補                        |
| Phase E useEffect        | Section 4 適用「`react-hooks/exhaustive-deps` warn → error」decision |
| Phase F health dashboard | Section 5 的 auto-escalate · weekly cron                             |
| Phase H infra hardening  | （已 ship · 不適用）                                                 |

---

## 7. 訂正 / 演進機制

這份 governance doc 本身可能過時。修改流程同 Section 4：

1. 發 `docs/decisions/YYYY-MM-DD-governance-revision.md`
2. 14 天 LLM critique + user review
3. Approve → commit + 此 doc 加 changelog

---

## 8. Changelog

### 2026-05-03 · v1 created

- 4 chapter（衝突 / escape / 規則修改 / escalate）
- per Codex Round 20 governance finding（25-round audit）

---

## 9. Related

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md`
- Conventions: `docs/conventions.md`
- Health baseline: `scripts/health-baseline.mjs`
- ESLint rules: `eslint-rules/no-style-typography.js`, `eslint-rules/no-style-spread-in-components.js`
