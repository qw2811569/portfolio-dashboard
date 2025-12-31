# PR Description

<!-- 1-3 sentences. What changed and why. -->

## Authorized scope

<!-- Required by scripts/check-pr-scope.mjs. Every touched repo file must match
     one bullet. Prefer exact repo-relative files; focused globs must be anchored
     below a real surface. `src/`, `src/**`, `api/**`, and `**/*` are rejected. -->

- `path/to/file` — why this file belongs in this PR

## Backlog impact（per docs/audits/2026-07-project-backlog/）

<!-- Which bug-sweep findings does this PR close? Flip them to [CLOSED] in
     worklist-full.md in THIS PR. Unrelated PR → write `Backlog-IDs: none`. -->

- **Backlog-IDs:** <!-- e.g. A-#19, B-#20, Z-#183 · or `none` -->
- [ ] Closed findings flipped to `[CLOSED]` in `docs/audits/2026-07-project-backlog/worklist-full.md`
- [ ] `npm run backlog:check` passes（wired into verify:local:static）

## Charter checklist（per docs/audits/2026-05-03-codebase-rules-charter.md）

### Phase A · Typography

- [ ] No new inline `style.{fontSize,fontWeight,lineHeight,letterSpacing,borderRadius,boxShadow}` (use class `display-headline` / `display-section` / `display-soft` / `display-xl` / `hero-num` / etc.)
- [ ] No `style.spread` in `src/components/` (or escape with `// eslint-disable-next-line codebase-rules/no-style-spread-in-components -- reason ...`)

### Phase C · State ownership（per docs/decisions/2026-05-03-state-ownership.md）

- [ ] No file mixes 3 state sources (useState + useContext + store) without escape comment
- [ ] If new state added: declare owner type below
  - [ ] Component-local（useState）
  - [ ] Page-level（useContext）
  - [ ] Cross-page（src/stores/）

### Phase E · Hooks discipline

- [ ] All `react-hooks/exhaustive-deps` disable lines include `-- reason` per governance

### Phase H · Color / data fetch

- [ ] No raw hex literals (use `C.*` token from `src/theme.js`)
- [ ] No `fetch(` directly in `src/components/` (use `src/hooks/api/use*.js` or `src/lib/dataAdapters/`)

### Governance（per docs/decisions/2026-05-03-code-rules-governance.md）

- [ ] All `eslint-disable-next-line` comments include `-- reason` (no bare disables)
- [ ] No `git commit --no-verify` used (or escalation reason listed below)

### Tests / verification

- [ ] `npm run lint` reports 0 errors
- [ ] `npm run typecheck:js-critical` passes
- [ ] `npm run verify:local:tests` passes (or document expected failures)
- [ ] If UI changed: live browse tested at http://127.0.0.1:3002 OR http://34.80.207.76/

### Design fidelity（UI PR 必勾 · per docs/decisions/2026-06-11-design-fidelity-gate.md）

- [ ] Read `docs/design-handoff/2026-06-09設計交接檔/project/v2/<PAGE>-DESIGN-LOCK.md`
- [ ] Quote the relevant 視覺契約 段落 in PR body (no paraphrase — original text)
- [ ] `tests/design-fidelity/<page>.test.jsx` 綠
- [ ] PR body 附 shipped screenshot vs design PNG 並列對比

## Health snapshot（optional · for big PRs）

```
node scripts/health-baseline.mjs
# composite score · 9 metric breakdown
```

## Related

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md`
- Conventions: `docs/conventions.md`
- Governance: `docs/decisions/2026-05-03-code-rules-governance.md`
