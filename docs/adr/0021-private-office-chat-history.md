# ADR 0021: Private, opt-in Office chat history

- Status: Proposed

## Decision

The web Console has one Leader entry point and a separate conversation history
screen. There are no customer-managed threads. History is an explicit
per-account choice in the enrolled Office, off by default. The same signed-in
account sees its completed text exchanges on another device. A browser
disconnect doesn't cancel an opted-in model call, but this synchronous path
does not promise durable execution through a process restart or retry.
Continue to use saved jobs for that promise.

Keep at most 200 completed text exchanges per account, for up to 30 days.
At rest, PostgreSQL receives only encrypted payloads and operational metadata.
The authenticated encryption binds the content to the tenant, customer user
and operation. An independently configured key and a distinct encryption
namespace keep chat history separate from saved tasks. New turns use recent
messages from that principal only and the existing bounded model context.
Search is case-insensitive and bounded, decrypts in the application and
does not create a plaintext index or use an embedding provider.

Users can delete one exchange or all history, or turn off saving and delete
the saved records together. An account-level generation serializes deletion
and opt-out with in-flight writers. A call started before a deletion cannot
put its reply into history afterward. A purge loop removes expired online
rows in bounded batches; reads also exclude expired records. Infrastructure
backups are separate and expire under the operator's documented schedule.

Temporary attachments and their answers, material lookups, saved jobs,
ordinary Telegram traffic and group connector requests are not captured.
The separately gated [personal continuation preview](../office-operations.md)
requires an additional explicit grant for future private text exchanges on
a verified member binding. It never forwards an archive; a new answer may
reflect the recent text context. Without that consent, Telegram's
optional `/history` command returns a normal sign-in link only. It uses the
verified private binding but does not trust that tenant binding as proof of
an individual Console user's identity. No session credential crosses into
Telegram. No data-plane change to
[ADR 0009](0009-no-content-persistence-by-default.md).

## Activation and rollback

- Apply migration 0013, keep `RCG_OFFICE_CHAT_HISTORY_ENABLED=false` during
  rollout, and verify the old workflows, both services on the shared host,
  and the deployment rollback path.
- Before activating the feature: record the retention and backup expiration
  terms, verify backup restore **with the independent history key**, and
  test sign-in, opt-in, cross-device read, deletion, tenant separation and
  Telegram link without exposing actual customer content. Use the existing
  scoped Office conversation tenant and a stable 32-byte unpadded base64url
  `RCG_OFFICE_CHAT_HISTORY_KEY`; never reuse the task key. Keep the key out of
  action logs or repo files. Activate separately from materials and Runner.
- To stop collecting, disable the flag. Deployments retaining the key still
  run expiry cleanup with the flag off. Do not remove the key while any
  transcripts must be readable; define recovery and purge procedures before
  hosting. Restores must not silently resurrect previously deleted content.
