# ADR 0019: Durable Office tasks without default conversation storage

- Status: Proposed
- Date: 2026-12-16

## Context

A customer needs to recover Office task status after closing or reloading the
Console or restarting the single-host Gateway. The present fixture runtime
keeps runs and drafts in memory. The [data-plane retention policy](0009-no-content-persistence-by-default.md)
does not permit automatically saving chat conversations or provider outputs.

## Decision

Separate the durable task envelope from customer content. PostgreSQL may
persist a tenant-scoped job ID, worker lease, status, retry count, retention
deadline, and reference to a repository-owned fixture. Use the same trial
row lock for admission and insert the charge and task in one transaction.
Keep one bounded recovery attempt after a lease expires; stale workers must
not publish a result. A recovery attempt uses its original admission and
must not be counted as a second customer operation.

Explicitly distinguish a terminal job status from a saved result.
The first repository stores metadata only. For real tasks and result
retrieval, add an explicit user-facing save/retention choice, per-tenant
access checks, encrypted retained data, a bounded expiry, and a deletion path.
Do not implicitly turn chat, group messages, attachments, provider replies,
or the task worker's transient input into retained workspace material.

## Consequences

- First slice: migration, atomic admission, lease recovery, and tenant
  isolation. No production worker or change to existing Console/Telegram
  behavior in this slice.
- Metadata reads hide expired tasks; the production worker rollout must
  schedule physical removal of expired job rows without refunding or deleting
  the independent usage ledger.
- Later worker integrations must not interpret files or stored prompts as
  authorization for external writes. Provider requests may be retried after a
  process crash, but external writes require their own idempotency contract.

## Alternatives rejected

- Persist the entire chat: too much tenant content for task recovery.
- Persist process-local timers in Redis only: they do not establish the
  transaction boundary for charge, job creation, and replay.
