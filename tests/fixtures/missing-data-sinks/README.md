# Fixed discovery inputs

The four `src/**/*.txt` blobs are verbatim `git show <commit>:<path>` exports.
`provenance.json` records their full immutable commit, original paths and SHA-256.
They are data, not importable application modules. The test supplies only these
four files to the TypeScript source program and retains the six hand-written
expected strings. Missing dependencies remain UNRESOLVED, never approved debt.
Vendoring avoids requiring historical Git objects in shallow CI checkouts.

`schedule-sources.mjs` writes a fixed, synthetic deployment/action fixture into a
private temporary root. It never reads the current installer's TIMERS, units or
AccuracyGateBlock. The token API and real daily resolver remain separate API
contract tests; live source inventory belongs to the manual diagnostic report.
