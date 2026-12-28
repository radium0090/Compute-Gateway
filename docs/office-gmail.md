# Office Gmail — manual search preview

Off by default. This connector is **personal**, not shared with a tenant's
Leader, other members, Telegram, a runner or a recurring task. No mail is
sent, edited, marked read or fed to a model.

In Office → Settings → Gmail, confirm the connection, sign in at Google
and return in the same browser. Try a query such as `is:unread newer_than:1d`
or `label:orders`. Up to five results show sender, subject and date as plain
text. The Console clears the preview on reset, navigation or disconnect.
The gateway does not persist the query or headers. Queries go to Google.

## Operator gates before enabling

1. Apply migrations through 0019. Configure HTTPS Console access and a single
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

Only the encrypted refresh credential and attempt metadata are stored.
Pending attempts expire logically and are replaced on retry. The local grant
persists until unlink or account/trial deletion. Unlink deletes locally first,
then attempts Google revocation. If revocation fails, consent is interrupted
or Google access was withdrawn, check the account's third-party permissions
and remove stale access there before reconnecting. Do not restore previously
revoked grants from backups. Disabling the flag stops routes but does **not**
erase grants: disconnect first on planned rollback; retain the key for
controlled cleanup. Do not roll back shared tables or change other services.
