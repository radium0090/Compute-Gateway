# Office Gmail — search preview and optional private alerts

[Google Cloud OAuth 测试客户端配置步骤（中文）](office-google-setup-zh.md)

Office sign-in does not require Google. With text attachments enabled, choose
**Draft reply** in chat to paste a redacted email from any provider. Review
the instruction, then send in chat. The pasted text goes to the model as an
attachment without previous chat turns. Neither side of this exchange is
saved in Office chat history. This does not connect an inbox or deliver mail.

The Gmail connector is off by default. It is **personal**, not shared with a tenant's
Leader, other members, a runner or recurring text tasks. No mail is
sent, edited, marked read or fed to a model.

In Office → Settings → Gmail, confirm the connection, sign in at Google
and return in the same browser. Try a query such as `is:unread newer_than:1d`
or `label:orders`. Up to five results show sender, subject and date as plain
text. The Console clears the preview on reset, navigation or disconnect.
Manual searches do not persist the query or headers. Queries go to Google.

## Operator gates before enabling

1. Apply migrations through 0020 before deploying this version, even if alerts
   are disabled (new Telegram bindings record the confirming member).
   Configure HTTPS Console access and a single
   enrolled Office conversation tenant. Keep this feature off for other
   tenants. The callback requires the original session and an in-memory
   single-use PKCE challenge (10 minutes). Restarting during consent or
   switching replicas requires starting over. Committed grants survive restarts.
2. Use a dedicated Google OAuth web client with the Gmail API enabled and
   register the exact Console origin plus `/console/api/office/gmail/callback`.
   [Query-based search](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list)
   is unavailable under the metadata-only scope. The requested
   [gmail.readonly scope](https://developers.google.com/workspace/gmail/api/auth/scopes)
   is restricted and permits more than this preview uses. Complete privacy,
   Google verification and applicable security reviews before public use.
3. Provision `RCG_OFFICE_GMAIL_CLIENT_ID`, `RCG_OFFICE_GMAIL_CLIENT_SECRET`
   and `RCG_OFFICE_GMAIL_KEY` (independent 32 random bytes, unpadded base64url)
   through protected runtime configuration. Keep secrets separate from database
   backups. Disable request URL, body and outbound query logging on proxies
   and tracing systems. Do not paste credentials into chat or commit them.
4. Only set `RCG_OFFICE_GMAIL_ENABLED=true` for approved testing after
   checking retention, encrypted backups and restore procedures. Test consent,
   denial, search, account isolation, expired trial, unlink and Google-side
   revocation using dedicated accounts. Local fixtures are not live acceptance.

## Access and removal

Under `/console/api/office/gmail`, GET reports whether a local grant is
stored (not whether Google still accepts it). POST `/connect` with
`{"consent":true}` starts consent; GET `/callback` completes it. POST
`/preview` accepts `{"query":"label:orders"}`. DELETE on the base path
disconnects. Mutations require the Console session, Origin and CSRF token.
The callback uses session-bound state and PKCE. Searches require a verified
active account and unexpired trial. Trial expiry stops reads, not deletion.

The grant stores the encrypted refresh credential and attempt metadata.
Pending attempts expire logically and are replaced on retry. The local grant
persists until unlink or account/trial deletion. Unlink deletes locally first,
then attempts Google revocation. If revocation fails, consent is interrupted
or Google access was withdrawn, check the account's third-party permissions
and remove stale access there before reconnecting. Do not restore previously
revoked grants from backups. Disabling the flag stops routes but does **not**
erase grants: disconnect first on planned rollback; retain the key for
controlled cleanup. Do not roll back shared tables or change other services.

## Optional Telegram reminders

The separate `RCG_OFFICE_MAIL_WATCH_ENABLED` switch defaults to false.
Require the Gmail gates above, background tasks, a configured Office Telegram
webhook and the matching bot's protected `RCG_OFFICE_TASK_TELEGRAM_TOKEN`.
Test with a dedicated private chat before activation. Existing tenant-only
links still work for ordinary tasks but cannot receive personal reminders.
The same signed-in member must start and confirm a new binding. There is
one chat and one rule per trial Office. Do not replace a colleague's link.

1. Preview the filter. Choose daily or weekly, set the first local time within
   the next interval and before trial expiry, and explicitly confirm.
   POST `/reminder` takes `query`, `cadence` (daily or weekly), `firstAt`
   (ISO date-time with offset), and `consent: true`. GET on the base path
   shows the owner's rule and last outcome. To change a filter, stop it
   with DELETE `/reminder/:id`, then preview and confirm a new one.
2. Each admitted check costs **one** trial operation including empty or
   failed checks. Runs use fixed 24/168-hour intervals, so wall time may
   change with daylight saving. End at trial expiry or 28 days, whichever
   comes first. An outage of an hour past a due time, lost eligibility,
   exhausted quota or a search error stops the rule. Inspect settings;
   cancel and recreate after addressing the problem.
3. Checks request up to five message IDs, never headers or bodies. A nonempty
   result triggers a generic Telegram message with a fixed Console settings
   link unless the same set matched last time. An empty result resets the
   comparison. This is a change alert, **not** guaranteed new-mail delivery.
   Google and Telegram are contacted separately; only a notification signal
   leaves the service for Telegram. No matching count, filter or mail content
   goes into the message. Dispatch is reserved before sending. Unconfirmed
   delivery is not retried; already dispatched notices cannot be recalled.
4. The rule holds an encrypted filter, keyed result fingerprint, binding,
   schedule and last execution metadata, not message IDs. Stop, unlink
   Telegram or disconnect Gmail to remove the rule; prior charges remain.
   Expired rows are removed by the enabled worker. Stop rules before planned
   rollback: disabling the worker suspends polling and cleanup but does not
   delete data. Never restore revoked rules from a database backup.
