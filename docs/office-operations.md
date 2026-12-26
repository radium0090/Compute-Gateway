# AI Office operations (v0.5.0)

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

## Agent capability boundaries

| Capability | Available scope | Next gate |
| --- | --- | --- |
| Conversation and revision | One composer; turn a reply or saved result into an editable follow-up. Nothing is submitted automatically. | Permission-scoped long-term memory and preferences |
| Background work | Explicitly saved tasks, scoped drafting/review, optional Telegram alerts | Durable arbitrary task graphs, scheduling and event triggers |
| Research and knowledge | Feature-gated public lookups, file library, history and retrieval; check tenant and host configuration | Grounded responses with per-source access checks and revocation tests |
| Connected tools | Bounded and separately authorized integrations only | Isolated computer execution, user OAuth, per-action approval and stop controls |

Do not market a general personal computer, arbitrary browser control, continuous email
monitoring or unrestricted multi-agent execution as live features. A passing isolated
runner check does not enable a production tool.
