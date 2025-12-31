# Decision · Deep Multi-LLM Consensus Protocol (準則)

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§R2–R4、R6、depth test 與適用範圍的固定 sequential／shared doc／逐 agent sign-off；R5 的 10/10/10 門。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

**Date**: 2026-06-13
**Status**: Active · supersedes the ad-hoc "Shared Doc Append" cadence for any _design / planning / architecture_ discussion (the append mechanic stays; the process around it deepens).
**Trigger**: User 2026-06-13「之前對談的方式好像不夠深度…你優化與他們溝通的辦法成為準則」after the chips comprehensive-wiring rounds (R18–R27).

---

## The flaw we are fixing (evidence)

The old cadence was **hub-and-spoke parallel monologue**: Claude writes a proposal → each agent appends one round independently → Claude reconciles divergent takes. Observed failure modes across R18–R27 of `.tmp/chips-next-plan/discussion.md`:

1. **Agents never cross-examine each other.** Codex R26 and Qwen R27 both reviewed _Claude's_ W1 design but never read or rebutted _each other_. They produced overlapping + complementary must-fix lists that **Claude had to merge** — the convergence happened in Claude's head, not on the record. Disagreements (Codex R23 "build the shared cube first" vs Qwen R24 "premature abstraction") were never settled _between them_; Claude just picked.
2. **Staleness from missing ground truth.** Read-only agents can't `git log`, so R19/R20/R23/R24 all re-proposed _already-merged_ work (Phase 2 gate #456, PR-A asOf #457) as "P0 todo." Nobody handed them current state.
3. **One-shot, no iteration to convergence.** Each dispatch = one round per agent. No "you said X, I disagree because Y, here's the test that settles it" loop.
4. **"Consensus" was Claude's reconciliation, not the agents' agreement.** No round ever ended with all three explicitly signing the _same_ plan.
5. **Some rounds pattern-matched to a template** ("NOT LGTM + N attack vectors") instead of engaging the specific tradeoff.

This is shallower than a real debate. The fix is to force cross-examination → explicit shared sign-off.

---

## The protocol (6 rules + the depth test)

### R1 · Ground-truth packet (防 staleness)

Every dispatch brief opens with a **STATE** block, because agents are read-only and cannot see git history:

- current branch + HEAD sha
- merged PRs = what is **DONE** (not "planned"), one line each
- what is already implemented + grep-verified (file:line), so nobody re-proposes it
- live VM / runtime facts if relevant

If an agent still re-proposes merged work, the brief lacked a STATE block — fix the brief, not the agent.

### R2 · Sequential cross-examination, not parallel append (防 hub-and-spoke)

Do **not** dispatch both agents on the same brief in parallel for a design round. Chain them:

1. **Agent A** reviews the proposal (file:line).
2. **Agent B** reads A's round **and must explicitly AGREE / DISAGREE with each of A's material points** (with file:line), then adds its own. B may not start fresh.
3. **Claude** drafts a _candidate consensus plan_ citing both.
4. **Final sign-off round**: each agent posts an explicit verdict on the candidate (see R4).

Every round after the first MUST reference prior rounds by number and engage them. A round that ignores the others is rejected and re-run.

### R3 · Disagreement → focused duel round (防 unresolved divergence)

When A and B disagree on a specific decision, Claude does **not** silently pick. Dispatch a tight round:

> "Decision D — A argues P (evidence X), B argues Q (evidence Y). Each: defend or concede, and name the concrete test/observation that would settle it."

Iterate until they converge, or the tradeoff is explicit and Claude arbitrates **on the record with a written reason**. A coin-flip reconciliation in Claude's head is not allowed.

### R4 · Explicit consensus gate (防「Claude 自己拼」)

A plan is **locked only when every agent posts a literal sign-off**:

> "I sign off on the plan in Round N as written, including decisions X / Y / Z. Remaining reservations: none / [list]."

No sign-off → not consensus → keep iterating. A plan with an unsigned (or reserved-with-blocker) agent is **not** ready to dispatch for build.

### R5 · Specificity + adversarial contract

- Every claim needs **file:line**.
- Every blocker / "NOT LGTM" needs a **concrete production-breakage scenario** (what input → what breaks), never a generic category.
- Agents must **challenge the brief's premises** — the brief is Claude's hypothesis, not ground truth.
- Forbidden: vague "add more tests / consider edge cases" without naming the specific test/case.
- Mutual-QA scoring stays at **10/10/10 to LGTM** (per existing rule); R1 of any review must first list ≥3 production-breakage scenarios before scoring.

### R6 · Append-reliability + role clarity

- Agents MUST `cat >>` (or Edit-append) their round into the shared doc. **Verify the append landed after each dispatch**; if it only hit stdout (Qwen did this once), recover from the log and re-instruct. A round that isn't in the doc didn't happen.
- Roles: **Codex** = architecture / feasibility / impl-reality (it caught `fetchPriceHistory` unreachable-in-cron + merge-clobbers-focusSeries + global-vs-portfolio-universe). **Qwen** = hostile QA / honesty / narrative / breadth. **Gemini** = blind-spot / competitive when breadth is needed. **Claude** = ground-truth keeper + synthesizer + on-record arbiter.

### The depth test (run before dispatching any build)

A discussion is **too shallow — iterate** if ANY holds:

- (a) an agent re-proposed already-merged work,
- (b) two agents' takes never reference each other,
- (c) "consensus" is Claude's reconciliation rather than explicit per-agent sign-off,
- (d) a blocker lacks a concrete breakage scenario,
- (e) a live disagreement was closed by Claude without a written reason or a settling test.

---

## What this costs / when to skip

- Full protocol (R1–R6) applies to **design / architecture / work-order** discussions and to **PR reviews that gate a merge**.
- Trivial mechanical changes (a rename, a one-line fix, a doc typo) do **not** need cross-examination — a single reviewer or none is fine.
- The sequential chain costs more wall-clock than parallel. That is the point: depth over speed for decisions that set direction or gate a merge.

Cross-refs: extends `docs/decisions/2026-04-16-naming…`-style decision discipline; complements memory `feedback_two_llm_review_optimization`, `feedback_three_way_mutual_qa_required`, `feedback_mutual_qa_must_hit_10`, `feedback_qwen_3line_lgtm_is_fake_review`, `feedback_codex_pushback_round_value`.
