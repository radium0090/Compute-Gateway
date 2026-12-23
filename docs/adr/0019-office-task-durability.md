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
persist a tenant-scoped job ID, worker lease, status, retry count, and retention
deadline. Use the same trial row lock for admission and insert the charge and
task in one transaction. A specifically opted-in saved-text task may include
an encrypted input and result; ordinary conversation and connector messages
never enter this table.
Keep one bounded recovery attempt after a lease expires; stale workers must
not publish a result. A recovery attempt uses its original admission and
must not be counted as a second customer operation.

Require a per-message user-facing save choice. Seal the request and result
with an independent AES-GCM key and authenticate tenant, task and purpose.
Clear the input at termination, purge online rows after seven days, and
provide a deletion action that cannot refund a prior charge. The enrolled
tenant's authenticated Console is the source of truth. Do not use prior chat
history, attachments, connected accounts, or write-capable tools in the
first background text profile. Infrastructure backups have their own
retention schedule and are not the online deletion mechanism.

Telegram notification is a separate, per-task opt-in. Reserve one attempt
before network I/O, recheck that the original verified private-chat binding
is still current, and send only a generic status with an authenticated
Console link. Telegram does not document an idempotency key for
[sendMessage](https://core.telegram.org/bots/api#sendmessage); an uncertain
result is visible as unconfirmed in the Console and is not retried. This
avoids duplicate notifications at the cost of occasional missed messages.

## Consequences

- First slice: one enrolled Console tenant, standalone text jobs, bounded
  queue and recovery, one optional Telegram completion/failure alert. The
  runtime is off by default. Existing Telegram webhook commands are unchanged.
- Metadata reads hide expired tasks. The worker physically removes expired
  online rows in bounded batches without deleting the independent usage ledger.
- Later worker integrations must not interpret files or stored prompts as
  authorization for external writes. Provider requests may be retried after a
  process crash, but external writes require their own idempotency contract.

## Alternatives rejected

- Persist the entire chat: too much tenant content for task recovery.
- Persist process-local timers in Redis only: they do not establish the
  transaction boundary for charge, job creation, and replay.
