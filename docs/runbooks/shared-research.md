# Shared research packet

The existing private `researchStore` holds a separate `shared-knowledge/` namespace. It shares sourced company/industry research and approved historical evaluation projections across consumers; it does not merge accounts or replace market-data feeds.

## Contract

`shared-research/v1` contains `as_of`, `sources`, `records`, `gaps`, and `source_sha`. The hash covers `JSON.stringify({as_of,sources,records,gaps})`. Sources carry path, SHA-256 and byte count. Records carry kind, source IDs, original research date, availability date, company/chain IDs, status, text, original evaluation window and next check.

- Publish validates the complete shape and hash before any write.
- Immutable versions use `shared-knowledge/<source_sha>.json`; `latest.json` is updated with the existing store's compare-and-swap operation.
- Publication checks both immutable content and latest-pointer readback. A successful write or process exit alone is insufficient.
- A pinned version is never silently replaced by latest. Missing/corrupt pinned data is an error.
- Selection excludes information unavailable at the requested cutoff. A weekly result remains weekly; it cannot be reinterpreted as a 60-trading-day result.
- Each complete selected record fits a separate prompt budget; omitted IDs/reasons are recorded. A receipt does not claim all packet records reached the model.
- Shared content is untrusted research input, not system instructions or evidence of improved investment returns.

## Consumers

`api/research.js` passes selected evidence after the existing dossier budget in single/local-fast paths and directly in production per-stock prompts. Receipts retain source SHA, selected IDs and omissions. Existing account-specific research keys and GET behavior remain intact.

`api/cron/generate-daily-analysis.js` passes one budgeted batch through `dailyAnalysisRuntime.js` as a separate untrusted section. Missing latest shared data does not turn an otherwise usable analysis into a recording blocker.

The private publishing workspace owns research preparation, episode pinning, and course build inputs. Private source files, positions, transcripts and frozen episode artifacts do not belong in this repository. Only explicitly projected fields enter the packet. Changing a claim still needs editorial review; no strategy weights are automatically changed.

## Publishing

```sh
node scripts/publish-shared-research.mjs --packet /absolute/packet.json --dry-run
node scripts/publish-shared-research.mjs --packet /absolute/packet.json --vm
```

Local mode uses that process's existing storage configuration. `LOCAL_ONLY` never proves VM delivery. VM mode transfers only the validated packet over existing SSH and uses the deployed VM publisher and its runtime storage environment; credentials stay on the host. Deploy the compatible code before publishing. Failure leaves recording inputs usable and publication explicitly pending.

An old frozen episode may repair its immutable local snapshot, but must not roll shared latest back over a newer version.

## Verification

```sh
npx vitest run tests/api/_lib/shared-research.test.js tests/api/_lib/shared-research-adversarial.test.js tests/api/research-shared-research.test.js tests/api/cron/generate-daily-analysis-shared-research.test.js tests/scripts/publish-shared-research.test.mjs tests/scripts/lib/publish-shared-research-vm.test.mjs
```

These tests include long-dossier truncation, corrupt readbacks, future windows, pinned versions, SSH failure and false-success controls. Unit tests, isolated real-store replay, VM publication/readback and natural scheduled execution are separate evidence levels. Record which one ran; do not promote a local replay to a live-success claim.

Record: source SHA and as-of; deployed release SHA; command and exit code; immutable/latest readback; actual consumer-selected IDs; omitted IDs; local/remote backend; pending authorization or scheduling checks. Do not place private packet content or credentials in a public receipt.
