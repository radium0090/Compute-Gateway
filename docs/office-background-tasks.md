# Office background tasks (development preview)

One enrolled Console tenant can opt in to **ページを閉じても続ける** for a
standalone text request. The browser receives HTTP 202 after the encrypted
task and quota charge are committed, not after the answer is computed.
The user can close the browser, later open **作業履歴**, and check progress,
download the result, cancel active work, or delete the task. Input is cleared
at termination; stored results are available for up to seven days. Ordinary
chat is ephemeral unless the Console customer opts into
[separate history storage](adr/0021-private-office-chat-history.md). Earlier
conversation turns, attachments, live tools, and externally visible actions
are not part of this background profile.

## One-time start time

For a tenant with background tasks and `scheduling_enabled`, choose **作業オプション**
→ **ページを閉じても続ける** → **開始日時を指定する**. Review the local
time and timezone before confirming. The Console converts the time to UTC
and posts an optional `scheduled_at` ISO timestamp ending in Z to
`/console/api/office/tasks`. Omit it for immediate work. This is a not-before
time, not an exact delivery promise. This does not grant mailbox or tool access.

- The database checks that the time is within the next 24 hours and more
  than one minute before trial expiry. One operation is consumed at booking.
  Cancellation and deletion do not refund it. Retry the original ID and time
  to recover the receipt without another charge. Do not change the timestamp.
- Scheduled jobs count toward the four pending jobs. The normal worker checks
  entitlement again when claiming a due task. It may be delayed while offline
  or ineligible. The seven-day retention clock starts at booking, not execution.
  Telegram completion alerts are opt-in; no reminder is sent at booking.
- Apply migration 0017 before activating the new binary. Older workers do
  not select the scheduled state; on rollback newly booked tasks wait for
  a compatible version. Leave the migration intact.

## Recurring text instructions (development)

Apply migration 0018 before using an enrolled Office with
`background_tasks.recurrence_enabled`. Open **Tasks → Recurring tasks**.
This is a separate instruction with explicit storage and quota consent. A
normal chat or a one-time reservation can never create a series. Series
do not grant mailbox, attachment, Telegram, tool or history access.

- Schedule 2–28 daily or 2–4 weekly occurrences. The first must be within
  one interval and the last more than one minute before trial expiry. A
  seven-day trial cannot fit two weekly runs. Local start times convert
  to fixed UTC intervals (24 or 168 hours); daylight saving can change
  local display. Four active and 32 unexpired records per Office maximum.
  The Console previews the allowed run count and first/last local times;
  quota is checked at admission, not reserved by this preview.
- Retry a creation with the same operation ID only for the same active rule
  and trimmed instruction. A changed instruction returns HTTP 409, never
  overwrites the earlier rule and does not create a second series.
- The creator can list or stop their own rules. Each **admitted** occurrence
  consumes one request and produces a separate ordinary seven-day Office
  job, visible to the same enrolled workspace. Cancellation stops future
  admissions only. Use Tasks to cancel or delete individual jobs.
- Do not backfill after an outage of an hour or more. The rule stops
  on revoked access, exhausted quota or unreadable instruction. A full
  queue defers admission within that hour. Admission, quota accounting
  and advancing the schedule share one database transaction.
- The encrypted instruction is cleared on stop or final admission.
  Remaining rows expire within one day of the last scheduled run or at the
  original trial deadline, whichever comes first. Cleanup runs in bounded
  batches. Keep the worker off during restore and expire or reconcile
  restored schedules before enabling it. An older worker ignores the table.

## Enable and verify

- For the first hosted release, keep the task flag off during migration and
  health checks. Enable only the enrolled tenant after the signed rollout,
  retention and restore gates pass. This flag does not install a Runner or
  grant access to uploaded materials.
- Keep the approved Console trial and its single
  `RCG_OFFICE_CONVERSATION_TENANT_ID` binding.
- Set `RCG_OFFICE_BACKGROUND_TASKS_ENABLED=true` after applying migration 0009.
  Use a stable, independent 32-byte key in unpadded base64url
  (`RCG_OFFICE_TASK_KEY`), stored in the production secret file. It must not
  be printed, checked into Git, or shared in chat. Replacing it without
  re-encrypting active rows makes their saved text unreadable.
- Optional private alerts: independently configure
  `RCG_OFFICE_TASK_TELEGRAM_TOKEN` for the **same bot already bound to the
  Office**, via the hosting operator's secret-entry path. This does not
  replace or reconfigure the webhook. The user must have a verified
  private chat binding and select the per-task alert checkbox.
- Work can finish before a notification is delivered. Telegram is not the
  delivery system of record: only generic completion/failure status and a
  Console link are sent; the Console displays delivery receipts or an
  unconfirmed marker. Gaps are not retried automatically.

## Acceptance

1. Enqueue a synthetic request, close the tab immediately after the receipt,
   then sign in and retrieve or download the result.
2. Kill the worker after claiming a leased request. A different process can
   resume after the lease expires, independently of the original request.
   One job may make a second **read-only model attempt**, but it consumes
   only its original trial operation. A stale executor cannot publish a result.
3. Try another tenant, repeat the same request ID, cancel work and delete the
   result. No second charge, cross-tenant read or stale completion is allowed.
4. Link the private Telegram bot, opt in to a synthetic job notification,
   verify no content is in the alert, then unlink and verify the next alert
   cannot use the old binding. A real Telegram acceptance needs a configured
   bot token; CI uses an injected transport.

See the [durability and retention proposal](adr/0019-office-task-durability.md).
The [custom group connector](office-leader-group-api.md) is a separate
synchronous contract. Group events cannot enqueue or fetch these tasks.
