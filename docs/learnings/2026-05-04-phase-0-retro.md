# Phase 0 Retrospective · 2026-05-04 · God-file decomposition complete

**Charter**: [docs/audits/2026-05-03-codebase-rules-charter.md](../audits/2026-05-03-codebase-rules-charter.md)
**Composite health**: 5.51 → **6.64** (per `node scripts/health-baseline.mjs`)

## Outcome

✅ **All 5 god-files decomposed** in ~2 days of execution (vs charter estimate 4d).

| Panel            | Phase | Start | End  | Reduction  | Sub-files       | Codex score  |
| ---------------- | ----- | ----- | ---- | ---------- | --------------- | ------------ |
| DailyReportPanel | 0.2   | 3092  | 608  | -80.3%     | 17 + 11 helpers | LGTM         |
| NewsPanel        | 0.3   | 3220  | 156  | -95.2%     | 11 + 22 helpers | 9.8/10/9.6   |
| HoldingsPanel    | 0.4   | 1420  | 299  | -78.9%     | 5               | 9.99/10      |
| WatchlistPanel   | 0.5   | 1284  | 279  | -78.3%     | 4 + 1 lib       | **10/10/10** |
| EventsPanel      | 0.6   | 1260  | 201  | -84.0%     | 6 + 1 lib       | **10/10/10** |
| **Total**        |       | 10276 | 1543 | **-85.0%** |                 |              |

(Numbers re-verified via `wc -l` 2026-05-04 — supersedes earlier rough counts. Codex review b052163 caught off-by-one drift in retro v1.)

## What worked

1. **Round-based extraction with per-commit Codex review** (升級自 per-phase)
   - 每個 round 平均 -200 to -400 lines · isolated revertable commit
   - R1 review immediately catches drift (e.g. orphan helper `getEventTypeMeta` in Phase 0.6)
   - Earlier feedback loop = earlier fix = each round stays clean

2. **Mutual QA loop pattern** (now codified as `~/.claude/skills/mutual-qa-loop/SKILL.md`)
   - Claude works · Codex reviews · iterate until 10/10/10 · NEVER ask user between rounds
   - User threshold raised 9.95 → **10.0** (「必須要打到十分為止」)
   - iter1 → iter2 cadence proved fast enough that hitting 10/10/10 is realistic per phase

3. **Backward-compat re-exports preserved every round**
   - Tests + index.js consumers never broke during decomposition
   - When iter1 review flagged "panel re-export expands public API", clean fix was to move the
     re-export ownership to `events/index.js` — not to break consumers

4. **Source drift prevention via 5-gate pattern** (per memory `feedback_root_cause_repeated_source_drift.md`)
   - Read full source before any extraction · grep external import surface
   - Fixed the recurring "silent drift via paraphrase" failure mode

## What I'd do differently

1. **Extract lib helpers in R1, not last**
   - Phase 0.4/0.5/0.6 all started with helper extraction in R1 — this was correct
   - Earlier phases that mixed helpers and components in same round had higher review-flag count

2. **Codex review per-commit, not per-phase**
   - Phase 0.5 batched R1-R3 review caught a HIGH bug (row key/index instability) that should
     have been caught after R1
   - Phase 0.6 strict per-commit cadence (with R2-R5 cumulative tail review) was much cleaner

3. **Don't be afraid to iter1 cleanup**
   - Phase 0.6 iter1 fixed 3 review issues (re-export bleed · @ts-check parity · mixed concerns)
     in a single follow-up commit — landed 10/10/10 with no further iterations
   - Past phases that resisted iter1 cleanup ended up with leftover technical debt

## Cycle pattern (1st? 2nd? 3rd?)

This is the **1st time** the charter pattern was executed end-to-end. Prior decomp work was
ad-hoc and partial (e.g. earlier NewsPanel splits in Q1 left helpers tangled). This is the
first phase where:

- Every god-file ended under 700 lines
- Every sub-file has `@ts-check`
- Public API surface is owned by one `index.js` per folder (not bled across panels)
- Health-baseline script runs deterministically before/after each phase

## Prevention added

1. **Skill**: `~/.claude/skills/mutual-qa-loop/SKILL.md` — Claude+Codex loop SOP, no more
   re-explaining the pattern each session
2. **Memory upgrade**: `feedback_iterate_to_perfect_no_ask.md` 2026-05-04 二次升級 entry
   (per-commit review · threshold 10.0)
3. **Charter Phase 0 marked DONE**: prevents re-dispatching the same work

## Estimated next-occurrence

**Next decomposition cycle**: when any single file in `src/components/` exceeds 800 lines
again. Per Phase F (health weekly cron + nightly full-scan), the metric is now monitored
automatically — first growth incident should surface in `weekly-health.yml` output.

If `panelLines.<X>.jsx > 800` for 2 consecutive weeks → trigger Phase 0.x decomposition
(same SOP as 0.2-0.6).

## Phase 0 close-out checklist

- [x] 0.1: charter + health-baseline.mjs (commit e87c554)
- [x] 0.2: DailyReportPanel (R1-R22 · 22 commits)
- [x] 0.3: NewsPanel (10 rounds · 10+ commits)
- [x] 0.4: HoldingsPanel (5 rounds · 5 commits · LGTM 9.99)
- [x] 0.5: WatchlistPanel (4 rounds + iter · LGTM 10/10/10)
- [x] 0.6: EventsPanel (5 rounds + iter · LGTM 10/10/10)
- [x] 0.7.1: this retro + INDEX update
- [x] 0.7.2: health baseline diff (5.51 → 6.64 = +20%)
- [x] 0.7.4: rm `.tmp/code-rules-audit/discussion.md` (file was untracked — `.tmp/` is gitignored — so removal does not appear in `git log -p`. Verified absent post-cleanup via `ls`.)

## Codex review participation per phase (transparency)

| Phase | Round-by-round Codex review          | Notes                                                                        |
| ----- | ------------------------------------ | ---------------------------------------------------------------------------- |
| 0.2   | ad-hoc                               | early phases batched review                                                  |
| 0.3   | per-phase (post R10)                 | 9.8/10/9.6                                                                   |
| 0.4   | per-phase (post R5)                  | 9.99/10 — Claude solo on R3-R5 backfill review                               |
| 0.5   | per-phase (R1-R3 batched + R4 alone) | iter1 9.94/9.82/9.88 → iter2 10/10/10 LGTM                                   |
| 0.6   | **per-commit + cumulative**          | R1 reviewed alone · R2-R5 cumulative (iter1 9.55/9.20/9.75) → iter2 LGTM     |
| 0.7   | **post-commit補派**                  | b052163 Claude solo at first → Codex補派 8.8/9.0/8.3 → iter1 fix this commit |

Trend: per-commit cadence catches drift earliest. Phase 0.7 lapse (solo commit) was caught
within minutes by user (「Codex有做嗎」) and補 dispatched immediately.

## Revert-impact floor (post-b052163 baseline)

If commit `b052163` is reverted alone:

- `typecheck:full` errors will rebound from **646 → ~1492** (pre-B.6/B.8 baseline)
- `@ts-check` coverage on `src/components/{reports,holdings,watchlist,events}` drops back to 33-50%
- `tsconfig.checkjs.full.json` loses jsx flag → ~6 cascade errors return per page file
- Phase 0.7 retro doc removed; charter status reverts to "Phase 0.6 done · 0.7 pending"

Do not revert without re-running `npm run typecheck:full | grep -c "error TS"` to confirm
the rebound is bounded by 1492 (not larger from drift).

## Pending (not blocking Phase 0 close)

These belong to later phases (B / C / F) per charter — Phase 0 itself is fully closed:

- **B.6**: ✅ `@ts-check` parity 100% on reports/holdings/watchlist/events folders. JSDoc
  props annotation deferred to next round (this is Codex review b052163 §2.2 follow-up).
- **B.8**: jsx gate integrated · 646 errors remain · further reduction (target: ~500) is
  next round (see typecheck-baseline.md for hot-spot list).
- **C.4**: state ownership codemod — 0 mixed-source violations today per
  `docs/learnings/2026-05-03-state-ownership-audit.md`; rule is dormant deterrent. C.4
  scope (codemod) is technically a no-op. Tier 1 moves (AppOverlay / DashboardPanel) are
  separate work, not C.4.
- **F.2**: GitHub Actions PR required checks (needs UI admin · workflow files ready)
