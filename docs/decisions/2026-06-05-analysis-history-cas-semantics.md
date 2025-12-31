# Analysis history CAS is preflight-only; truly simultaneous remote writers can both pass

## Context

Analysis history index writes use local version tokens and an optional
`remoteCas` preflight check before writing the remote index object.

The remote check reads the current remote payload, derives a version token, and
compares it with the writer's expected token.

That check catches stale writers when the remote state has already changed.

It is not an atomic remote compare-and-swap.

Two truly simultaneous writers can both read the same remote version, both pass
the preflight, and then race on the remote write.

## Decision

This is acceptable for analysis history today.

The current producer model is a single VM cron path, with no intentional
multi-region or multi-VM concurrent producers.

The CAS layer still protects the common retry case where a second write is
visible before the first writer retries.

Date-delete retries recompute their target set from the latest visible index
before the successful commit, so same-date records visible on retry are swept.

## Not acceptable when

This would not be sufficient for multi-region writers.

This would not be sufficient for multiple VM cron workers writing the same
analysis history index at the same time.

It also would not be sufficient for user-triggered producers that can overlap
cron writes without a single-writer coordinator.

## Future mitigation

If analysis history gains real concurrent remote writers, add an
application-level remote lock before index mutation.

Acceptable lock shapes include a file lock for a single shared filesystem, or a
Redis `SET NX` lock with expiry for distributed workers.

The lock must cover read, derive-next-index, write-index, and related object
mutation/rollback steps.
