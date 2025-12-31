# RC1 cross-keyspace integrity — what shipped (F1–F8) and what is deferred (RC1b envelope)

- Date: 2026-07-14
- Branch/PR: `fix/rc1-fetch-timeout-hardening` (#755)
- Process: 3-way root-cause consensus (Codex comprehensive pass → Qwen minimalization → Claude arbitration → Codex sign-off). Review log: `.tmp/rc1-review.md`.
- Related: `docs/decisions/2026-06-05-analysis-history-cas-semantics.md`, `docs/decisions/2026-05-15-snapshot-partial-write-policy.md`, memory `project_gcs_billing_absent_local_migration` (production `STORAGE_PRIMARY=gcs`).

## Decision

Ship the **minimal root-cause fix set F1–F8** in RC1. Defer the **full canonical-generation / lease envelope** (and A8/A9) to a tracked follow-up (**RC1b**). Rationale: F1–F8 close every concrete production (GCS) data-corruption scenario Codex could name; the envelope is a larger reliability refactor whose remaining gaps are Medium/availability-shaped, not silent-corruption-shaped, in the single-writer-per-VM reality.

## Shipped in RC1 (F1–F8)

| Fix      | Bug                                          | Root cause                                                                                        | Mechanism                                                                                                                                                                                                                                      |
| -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 (A2)  | GCS body/token cross-generation pairing      | parallel `getMetadata()`+`download()`                                                             | `readGcsFile` pins the body download to the metadata generation                                                                                                                                                                                |
| F2 (A3)  | write 404 recorded as success                | write 404 normalized to `null`                                                                    | `gcsWrite`/`gcsWriteIfGeneration` throw on a WRITE 404                                                                                                                                                                                         |
| F3 (A1)  | silent CAS downgrade on non-GCS              | `writeToStoreIfVersion` fell back to unconditional write                                          | guarded publish (`requireNativeCas`) fail-closes on non-GCS; production is GCS (atomic)                                                                                                                                                        |
| F4 (A4)  | unorderable overwrite                        | guard only skipped on a finite `nextGen < existingGen`                                            | fail-closed when either generation is invalid/unparseable (create with no existing is still legal)                                                                                                                                             |
| F5 (A5)  | analyst=T10 / target=T9 divergence           | worker ignored the analyst skip; cron/backfill materialized target from a non-accepted raw result | worker gates target on analyst acceptance; **cron AND backfill materialize target from the RE-READ accepted analyst snapshot**, never the raw refresh response; a 200 refresh with no accepted snapshot is counted FAILED (not masked success) |
| F6 (A7)  | hung pipeline poisons the single-flight slot | no pipeline-level deadline; late resolve could still publish                                      | hard-deadline race on the PIPELINE COMPUTE rejects the job (frees single-flight) and gates publish so a late resolve never writes; the fast CAS publish writes themselves are bounded by the GCS SDK timeouts, not this deadline               |
| F7 (A10) | unbounded refresh POST in the cron           | no `AbortSignal` on `fetchAnalystReports`; no overall cron budget; post-fetch work unaccounted    | per-call `AbortSignal.timeout` + overall deadline + a per-stock POST-FETCH RESERVE so the WHOLE per-stock lifecycle (fetch + accepted re-read + target CAS + marker) finishes below systemd 300s, not just the fetch                           |
| F8 (A11) | truncated stream surfaced as complete        | clean EOF without `message_stop` was treated as a normal end                                      | fail-closed truncation guard before `done`                                                                                                                                                                                                     |

## Deferred to RC1b (envelope + remainder)

1. **Canonical generation token (the real envelope).** F5 keeps analyst and target from diverging by materializing target from the _accepted_ analyst snapshot, but the two keyspaces still order via independent `fetchedAt`-derived generations. A single canonical generation (or commit manifest / outbox) shared across both writes would make "the two keyspaces never drift" a _structural_ invariant rather than a convergence-by-re-read property. Two independent CAS writes cannot guarantee a literal atomic cross-keyspace commit.
2. **Shadow-write ordering (review §4/A5 tail).** After the primary CAS, the shadow write is still unconditional; reverse-ordered A/B shadow completions can leave `primary=B, shadow=A`. Shadow is an audit replica, so this is not authority corruption, but the envelope should version the shadow too.
3. **A8 — caller-stable idempotency / requestId.** `submit` mints a server-side UUID; the handler does not generate+reuse a `requestId` or return the `jobId` on the 503 for the caller to resume. On an outcome-unknown transport failure the only recovery is re-POST, which can start a second pipeline if the first already left `inflight`. Medium (real recompute/competing-write/provider cost, low frequency single-user).
4. **A9 — single-flight key breadth.** The key is `code`, but the internal refresh still accepts output-changing inputs (`knownHashes`/`maxItems`/`maxExtract`/`portfolio`). Either narrow the VM contract to `code/name/type` or fold the semantic inputs into a normalized key.
5. **Literal eventual-guarantee wording.** The worker comment's unconditional "convergence GUARANTEED" holds only while storage is healthy; a durable pending marker + bounded materialization-retry (repair from the accepted analyst snapshot, not a full provider re-run) is needed for a literal guarantee after an outage.

> **Now fixed in RC1 (was deferred, then closed after Codex review):** `scripts/backfill-target-prices.mjs` now POSTs `?refresh=1` (persists analyst) and materializes target from the RE-READ accepted snapshot — the same contract as the cron — so backfill is no longer a writer that can materialize from a non-accepted generation.

6. **A7 lease/fencing hardening.** The pipeline deadline frees the single-flight slot and fences late publishes; a fuller bounded lifecycle (active lease, `get()`-time TTL eviction, explicit fencing token) is still worth doing.

## Not doing

- Reverting F3 to a silent/emulated non-GCS CAS — Codex/Qwen rejected read-check-write as "pretending to be CAS." Non-GCS guarded publishes fail closed; dev/migration use `guardStale:false`.
