# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root (does not exist yet — see below).
- **`docs/decisions/`** — **this repo's ADR equivalent.** Read the decisions that touch the area you're about to work in; `docs/decisions/index.md` is the index. There is no `docs/adr/` directory here.
- **`docs/NOW.md`** — current sprint snapshot, for "what is in flight right now".

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo. The one deviation from the stock layout is the ADR directory:

```
/
├── CONTEXT.md          ← glossary; not created yet, /domain-modeling makes it
├── docs/
│   ├── decisions/      ← ADRs live HERE (not docs/adr/)
│   │   ├── index.md    ← the index; CI fails if a decision is missing from it
│   │   └── 2026-07-25-claude-md-three-layer-slim.md
│   └── NOW.md
└── src/
```

### Writing a new decision

Decisions are named `docs/decisions/YYYY-MM-DD-<topic>.md`, and **must be added to `docs/decisions/index.md`** — `npm run check:decisions-indexed` (part of `verify:local:static`) fails the build otherwise.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `CONTEXT.md`. Don't drift to synonyms the glossary explicitly avoids.

Until `CONTEXT.md` exists, the closest thing this repo has is the naming rule in CLAUDE.md「專案 gotcha」: the product is 「持倉看板」 and the LLM panel is 「Agent Bridge」 — never "dashboard" / "portfolio dashboard" / "VM dashboard".

If the concept you need isn't in the glossary yet, that's a signal — either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing decision, surface it explicitly rather than silently overriding:

> _Contradicts `docs/decisions/2026-06-14-post-close-data-freshness-contract.md` — but worth reopening because…_

本專案規則更嚴：推翻既有 decision 要另寫一份「推翻」decision 說明理由，不能就地改掉舊的（CLAUDE.md「情境觸發 · 開新討論前」）。
