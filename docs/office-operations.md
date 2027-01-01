# AI Office operations (v0.5.5)

Use the private operator UI at `/admin/`. Customer credentials do not grant operator access.
Do not expose this route on the public customer origin. The same admin session, password-change
gate, exact Origin and CSRF policies apply to operational changes. The dashboard reports
aggregates, not task bodies, files, chats or Telegram chat IDs.

## Operator checklist

- Review verified accounts and unresolved inquiries first. Check the tenant and expiration
  before changing trial allowance. The new total includes already admitted operations. It
  cannot be below usage or above 999. Reload after conflicts; never blindly replay writes.
- Manual credits are a separate, non-cash ledger. A correction creates a new entry; it
  neither buys access nor replenishes a trial. The forecast uses the selected price book
  and manually entered costs and advertising revenue, not provider invoices. Scale
  excludes ads. No Stripe calls, checkout, charges or automatic deductions.
- Review the inquiry address and text before sending. Replies use the configured mailer
  and only the stored inquiry address. Accepted means provider acceptance, not delivery.
  No message body is stored in receipts. Pending or unknown blocks sending again;
  reconcile with provider logs before any manual recovery. Do not retry a timeout.
- Sponsor drafts are inactive. Check the destination, text, locale and dates before
  enabling. Only active, unexpired Office trials are eligible. Latest start wins.
  Disable to remove from subsequent page loads. There are no ad scripts or tracking pixels.

## Deployment

Apply the additive operations migration before the new routes. Roll back by restoring the
previous signed application image; keep the tables and audit events. Rollback does not
retract sent mail or undo explicit trial edits. Existing Office feature flags are unchanged.

## Private context pins

Only an enrolled user who has opted in to encrypted chat history can pin up to
three of their own short messages (up to 800 serialized UTF-8 bytes each).
Use **Chat history → Pin as context**, or filter **Pinned only** to inspect
or remove them. Pins are reference data, not tool permissions. They are
provided to the ordinary Console chat model, not to group connectors,
attachments, saved tasks, or lookup tools. Unpinning stops preferential reuse,
but the message may still appear as recent context. Delete the exchange
to remove it from the online archive. In-flight requests cannot be recalled.

Migration 0016 adds one flag; no transcript copy, plaintext index, additional
retention or provider access is introduced. The existing 30-day / 200-turn
limits, deletion and opt-out apply to pins. History remains off by default;
follow [the activation checklist](adr/0021-private-office-chat-history.md)
before enabling it on a host.

## Telegram conversation continuation (opt-in preview)

Apply migration 0021 before deploying. Keep `RCG_OFFICE_TELEGRAM_CHAT_ENABLED`
off until the encrypted history rollout gates and private Telegram acceptance
are complete. This is independent of Gmail. It requires the enrolled tenant,
encrypted history and an existing webhook. Re-link legacy tenant-only chats
using the same member for setup and confirmation.

Enable history for that account, then explicitly opt in from Settings →
Telegram. Only new private text messages after consent use the same bounded
Leader. The last three saved exchanges may inform answers sent through
Telegram. No old messages are imported or bulk forwarded. No separate
pinned-note lookup, attachments, Gmail, public search or external actions on
this path. Telegram commands stay separate; /history is still a sign-in link.

Stopping sharing preserves saved turns. Unlinking or opting out of history
revokes the grant. Opting out of history also removes saved turns. Deleting
here cannot erase messages already delivered to Telegram. Before rollback,
stop sharing for enrolled accounts; the deployment flag pauses routing but
does not itself delete consent. Verify revoke during delivery, quota,
deduplication and cross-member isolation with a dedicated test bot.

## Agent capability boundaries

| Capability | Available scope | Next gate |
| --- | --- | --- |
| Conversation and revision | One composer; turn a reply or saved result into an editable follow-up. Nothing is submitted automatically. | Permission-scoped long-term memory and preferences |
| Background work | [Saved, one-time and bounded recurring text tasks](office-background-tasks.md), scoped drafting/review, optional alerts for individual jobs | General task graphs and event triggers |
| Research and knowledge | Feature-gated public lookups, file library, history and retrieval; check tenant and host configuration | Grounded responses with per-source access checks and revocation tests |
| Connected tools | [Personal Gmail preview and optional Telegram change alerts](office-gmail.md), separately gated and off by default | Live OAuth and notification acceptance, per-action approval for writes |
| Desktop browser | [Local, reviewed text and plain form handoff](office-agent-runtime.md); no unattended browsing | Site-specific recipes and richer controls require independent review |

Do not market a general personal computer, arbitrary browser control, continuous email
monitoring or unrestricted multi-agent execution as live features. A passing isolated
runner check does not enable a production tool.
