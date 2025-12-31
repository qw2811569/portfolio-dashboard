# Learning Log SOP

**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase F.4
**Status**: 🟢 active
**Created**: 2026-05-03

---

## 1. Why this folder exists

per Codex Round 20 finding #5 + Round 18 5-Whys：

- Codebase 規則漂移 5-6 次 cycle 沒 learning loop · 每次 audit 從零開始
- 沒紀錄「上次為何 drift / fix 後為何又 drift」 · 預防失敗 pattern 沒沉澱

`docs/learnings/` 是**事後紀錄** · 跟 `docs/decisions/` 不同：

- decisions: 拍板「要做 X」前的紀錄（pre-action）
- learnings: 「做完 X 後發現 Y」的反思（post-action）

---

## 2. 何時 append learning

每次發生以下情境必 append：

| Trigger                      | 範例                                                    |
| ---------------------------- | ------------------------------------------------------- |
| Deep-scan / audit 完成       | bug 找到 root cause · 記下「為何 LLM 漏掉」             |
| Phase rollback               | Phase 0.2 god-file decomp 38 test fail · 記下避免再犯   |
| Stop rule triggered          | per `docs/decisions/2026-05-03-stop-rule.md` 觸發 PAUSE |
| Cross-session 發現重複 cycle | 第 N 次同類 bug · 紀錄「N-1 次都沒擋住」                |
| Production bug               | UI / data / state · root cause 找完寫 lesson            |

---

## 3. File naming

```
docs/learnings/YYYY-MM-DD-<topic>.md
```

`<topic>` 寫得 file name 一看就知是哪題：

- `2026-05-03-phase-0.2-DailyReportPanel-rollback.md` ✅
- `2026-05-15-hero-font-still-drifted-week3.md` ✅（具體 trigger）
- `2026-05-20-bug-fix.md` ❌（太籠統）

---

## 4. Template

```markdown
# Lesson · YYYY-MM-DD · <topic>

## Trigger

為何這次 deep-scan / audit / rollback / stop-rule fire？
（具體事件 · 不要籠統）

## Finding

真正 root cause（不只症狀）：

- 列 evidence file:line
- LLM / user 哪個 step 出錯

## Cycle pattern

是 1st / 2nd / 3rd 次同型？如果 ≥ 2 次：

- 上一次 file path: `docs/learnings/<earlier-date>-<earlier-topic>.md`
- 為何上次 prevention 沒擋住？

## Prevention added

- 改 charter 哪 section
- 加什麼 ESLint rule
- 加什麼 CI gate
- 改什麼 docs

## Estimated next-occurrence

- 預估下次同型 cycle 何時（如永不 = perfect prevention）
- 衡量方式（grep 哪 metric / health score 哪 dimension）
```

---

## 5. Monthly sync workflow（Claude · 每月 1 號 first session）

per Charter Section 8 · 把 `docs/learnings/*.md` 主 takeaway 沉澱進 `memory/feedback_*.md`（auto-load 進 LLM session）：

### Step 1 · 列上月 learnings

```bash
ls docs/learnings/$(date -v-1m +%Y-%m)*.md
```

### Step 2 · 萃取 ≥ 3 重複 pattern

讀每個 learning · 找 pattern：

- 多次同 root cause？（e.g. LLM 一次性大 batch decomposition 漏 helper · 已 happen 1 次 · 紀錄為 trend）
- 同 solution mechanism？（e.g. ESLint custom rule 殺 bypass · 已用 1 次 · 之後可重複）

### Step 3 · Update `memory/feedback_*.md`

新加 / update memory file：

- 新題：寫 `memory/feedback_<topic>.md` + add row 到 `memory/MEMORY.md` index
- 既有題：append 段到既有 file（用 `## YYYY-MM update` heading）

### Step 4 · Commit

```
chore(memory): monthly learning sync (YYYY-MM)
- N learnings processed
- M memory files updated
```

---

## 6. Stop rule integration

`docs/learnings/` count 是 stop rule trigger 2（per `docs/decisions/2026-05-03-stop-rule.md`）：

- 30 天 ≥ 6 條 → trigger PAUSE
- 統計：`ls docs/learnings/2026-*.md | grep -E "$(date -v-30d +%Y-%m)|$(date +%Y-%m)" | wc -l`

如果 trigger 量爆：

- 不是「learning log 寫太勤」
- 是「真有 cycle drift」 · 該 PAUSE 重診斷

---

## 7. 跟既有 audit / decision 不重複

| 類型     | 路徑                   | 用途                 | 例                              |
| -------- | ---------------------- | -------------------- | ------------------------------- |
| Audit    | `docs/audits/`         | 找問題報告 · 多 lens | charter v1 自己                 |
| Decision | `docs/decisions/`      | 拍板 · pre-action    | stop rule / governance          |
| Spec     | `docs/specs/`          | implement contract   | panel-decomposition-charter     |
| Learning | `docs/learnings/`      | post-action 反思     | phase-0.2-rollback              |
| Memory   | `memory/feedback_*.md` | auto-load · LLM 行為 | feedback_codex_root_cause_first |

---

## 8. Existing learnings

- `2026-05-03-phase-0.2-DailyReportPanel-rollback.md` · Phase 0 第一次 god-file decomp 失敗紀錄
