# 信任邊界路徑清單（原 `.github/CODEOWNERS` 的意圖）

**日期**：2026-07-29
**狀態**：意圖文件，**沒有任何機器強制**
**上位決議**：[2026-07-29-stale-green-and-declared-but-unwired-controls](./2026-07-29-stale-green-and-declared-but-unwired-controls.md) 的 D1

---

## 為什麼這份在這裡而不在 `.github/CODEOWNERS`

`.github/CODEOWNERS` 已於本日刪除。它自 `8a8639b4`（2026-05-03，Charter Phase G.2）存在，檔頭寫著：

> CODEOWNERS makes this enforceable at GitHub PR level.
> Default · everything needs user review

**兩句都不是真的。** main ruleset 實查（GraphQL）：`requireCodeOwnerReview: false`、`requiredApprovingReviewCount: 0`。那個檔不影響任何 PR。

三方判定不該保留為 advisory：檔案已有 `* @qw2811569`，其餘所有 pattern 指向同一人、語意冗餘；而 `.github/CODEOWNERS` 是 GitHub 有特殊語意的路徑，留著會讓後人以為有人在把關。**意圖清單該放普通文件，不該偽裝成已生效的 GitHub control。**

---

## 清單本身（哪些路徑改動時，owner 應該親自看）

以下是原檔記錄的意圖，**保留其判斷、去掉其偽裝**：

| 路徑                                                                                                                                                                                                                                     | 為什麼是信任邊界                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `docs/decisions/` `docs/specs/` `docs/audits/` `docs/conventions.md`                                                                                                                                                                     | 決議／規格／稽核／慣例——改這些等於改規則本身                                          |
| `eslint-rules/` `eslint.config.js`                                                                                                                                                                                                       | lint 規則是自動化把關的來源，改它等於改所有 gate 的判準                               |
| `scripts/check-*.mjs`                                                                                                                                                                                                                    | 所有自訂 gate。**gate 與它自己的測試被同批改弱**是本 repo 記錄過的攻擊面（見下方 S2） |
| `scripts/health-baseline.mjs`                                                                                                                                                                                                            | 健康基線，漂了不會有人發現                                                            |
| `scripts/check-global-tap-target-inventory.mjs` 及其測試／fixtures（`tests/scripts/check-global-tap-target-inventory.test.js`、`tests/e2e/fixtures/global-tap-target-inventory.json`、`tests/e2e/fixtures/tap-target-retirements.json`） | tap-target ratchet 的 inventory 與退休清單——把項目移出清單就能讓 gate 靜默通過        |
| `.github/workflows/`                                                                                                                                                                                                                     | CI 本身                                                                               |
| `CLAUDE.md`                                                                                                                                                                                                                              | auto-load 的規則索引                                                                  |

---

## 重建 GitHub 強制的條件（三者同批，缺一不可）

不要只做其中一項就宣稱恢復了保護：

1. **獨立身分** — AI agent 用另一個具 write 權限的 machine-user 開 PR。GitHub 明文：PR author 不能核准自己的 PR，所以只要 agent 與 owner 同帳號，打開 `requireCodeOwnerReview` 只會讓所有 PR 卡死，逼人每次按 bypass。
2. **受信的 review 執行面** — review 程式必須住在 PR 改不到的地方；若只是同一批 AI 在 repo 內自動按 approve，只得到帳號分離、沒有獨立判斷。
3. **ruleset enforcement** — `requireCodeOwnerReview: true` 真的打開，且 owner 不在該規則的 bypass list。

**只有第 3 項而沒有前兩項 = 所有 PR 卡死。只有前兩項而沒有第 3 項 = 現在這個狀態（宣告存在、沒接電）。**

---

## 現況的誠實描述

目前這些路徑**沒有任何機器把關**。唯一實際運作的相關 gate 是 `scripts/check-pr-scope.mjs`——它要求 PR body 明文宣告每一個被動到的檔案，讓範圍外的改動無法靜默夾帶。那道 gate 擋的是「沒宣告」，不是「不該改」。

`check-pr-scope.mjs` 的 KNOWN GAP S2/S3 原本寫「靠 branch-protection/CODEOWNERS 把關」，同日一併改寫為 **UNMITIGATED**（見上位決議）。
