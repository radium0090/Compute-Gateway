# RAX AI Office: First Hosted Pilot

## What exists

The Gateway product site links to a Japanese-language AI Office preview at
`/ai-office`. It is a fictional walkthrough with no model calls, tool grants,
email sends, account creation, or billing. Visitors can separately request
early access via the existing business inquiry workflow.

The [Gateway customer Console](customer-console.md) also has a separate
development-only workspace at `/console/office`. Unlike the public preview,
it executes a real server-side workflow against fixed Japanese and Chinese
fixtures. The Leader admits a run, the draft writer builds a template reply,
and the reviewer validates it before human approval. The default worker uses
rules without live model inference. An optional development-only worker can
draft and review those same fixtures through the existing Gateway.
Approve, return, and cancel never send email.
Console chat and the optional Telegram webhook use the same Leader. They
recognize ordinary Japanese and Chinese requests for two fixtures, progress
questions, and concise or more polite revisions. This is not general-purpose
chat. The server does not save the raw text or send it to a model.

## Rehearse the standard customer trial

In development or test, set `RCG_OFFICE_TRIAL_ENABLED=true` instead of an
invited-tenant UUID. Open Console registration only within this rehearsal.
Register through the product site, verify email, then use **批准 AI Office 试用**
in the Operator Console. The customer signs in and starts their own trial:
seven days and five total execution attempts, including revisions. Opening
the same trial twice does not reset it. Trial users cannot create public
Gateway API keys.

The rehearsal keeps only the trial timestamps, operation IDs, and optional
Telegram binding in PostgreSQL. Quota and the one-to-one Telegram binding
survive restarts; drafts and role progress do not. Expiry, loss of approval,
or unlinking blocks further Telegram access. In staging and production the
standard trial requires an HTTPS Console origin, Redis, a configured Gateway
model alias, and Telegram configuration. Keep the deployment switches disabled
until the signed image passes the launch gate. The regular path does not use
a privileged account or `RCG_OFFICE_PILOT_TENANT_ID`.

Optionally set `RCG_OFFICE_TRIAL_MODEL` to an already configured Gateway alias
authorized by the operator’s Office preset. The internal completion runtime
uses the entitled trial tenant and reuses Gateway coordination and routing;
it cannot be called with a tenant ID through the public API. As with the
development pilot, only fixed fixtures go to models. Without the alias,
the rehearsal uses the fixture worker.

## Run the development pilot

1. Use a local development Gateway with the Console configured and an active
   test customer tenant. Use the existing Console setup and approval process
   in [Customer Console](customer-console.md).
2. Put the test tenant UUID in `RCG_OFFICE_PILOT_TENANT_ID` and restart the
   development process. The setting is rejected in staging and production.
3. Sign in with that tenant's customer account on localhost or HTTPS. From the
   Console, open **RAX AI Office** and pick one of the fixtures.
4. Assign it to the Leader, inspect the draft, then approve it or return it.
   A refresh preserves the latest run while it is still held by the process.

Try `納期の返信案を作ってください` followed by `もう少し丁寧に`, or
`请帮我起草一份中文报价回复` followed by `再简洁一点`. The same task ID
gets a new revision, which invalidates the approval action for the old draft.
Chat can also return the latest progress and draft. Other input receives
guidance rather than being executed as arbitrary instructions.

Session, origin, CSRF, and active entitlement checks apply in the Console.
There is one in-flight run and at most five starts **or revisions** in a
rolling hour for the invited tenant per process. Retrying the same admitted
operation ID within that window does not create another job. This is not a
durable quota or billing control. The web page's chat bubbles are local to the
page; shared state is the job and its current draft, not a full transcript.

Run state, fixtures, and draft replies are not written to PostgreSQL, Redis,
or telemetry. History becomes inaccessible after one hour and is pruned on
the next interaction; shutdown discards it. The on-page progress comes from
worker state. This prototype is not safe to promote into a distributed
production queue without a separate design.

## Run model acceptance without customer content

Keep the fixture worker as the offline baseline. To exercise the model worker
on a development or test instance, set `RCG_OFFICE_PILOT_MODEL` to a configured
public alias and `RCG_OFFICE_PILOT_GATEWAY_KEY` to an operator-provisioned
expiring key belonging to the invited test tenant. Require exactly that alias,
no streaming or tools, concurrency of one, and maximum request/output bounds
of 6,144/256 tokens. Keep the key in the instance's private secret configuration,
never in the browser, Telegram, source control, or chat. The user does not
create or configure this key.

Send both language fixtures, try a revision, and inspect the draft and verdict.
Only repository fixtures, a predefined style, and a generated fixture draft
reach the model. The visitor's raw message does not reach the provider.
If the provider or reviewer fails, do not publish a draft or fall back
silently to the offline worker. Record the alias, attempts, latency, and token
usage as content-free acceptance evidence. Unit tests with an adapter double
are not live-provider acceptance.

## Connect a test Telegram bot

Use an isolated HTTPS trial origin with a separate approved test tenant,
not the production Gateway. In that instance's private runtime configuration:

- Set `RCG_OFFICE_TELEGRAM_USERNAME` to the bot username without the `@`.
- Set `RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET` to an independently generated,
  high-entropy URL-safe value. Do not commit it or copy it into chat.
- The operator who controls the bot uses its Bot Token to register
  `POST https://<trial-host>/hooks/office/telegram` via
  [setWebhook](https://core.telegram.org/bots/api#setwebhook), with the same
  secret, `allowed_updates=["message"]`, and `max_connections=1`.
  The Gateway does not store or need the Bot Token. Telegram executes the
  formatted `sendMessage` response; a successful webhook response does not
  independently prove delivery. Always verify in the actual private chat.
- In the Console, generate the bot link and open it in Telegram. Enter the
  six-digit code shown by the bot back in the Console. A claimed link alone
  cannot read or start tasks. The link expires in five minutes; three failed
  code attempts invalidate it. The standard trial binding survives restart;
  the legacy single-tenant pilot binding does not.

Do not paste real customer messages into this pilot. User-controlled content,
attachments, model inference, durable bindings, and automated sending need
separate acceptance. If a Telegram response is missed, the user can ask for
the latest draft again or check the Console; the server does not retry outbound
messages or generate a second draft from a duplicate delivery.

## First owner acceptance, before a wider launch

1. Open the site on an isolated trial URL and submit an early-access inquiry
   using a dedicated test address.
2. Test account registration, email verification, and manual activation. If
   registration needs to be enabled for the rehearsal, restrict access at the
   trial edge or time-box it on the isolated instance; leave public production
   registration unchanged.
3. Enter the Office without provisioning a Gateway API key. Link the Telegram
   test bot, assign the Japanese fixture in one channel, change the tone in
   the other, and read the revised draft in both. Repeat with the Chinese
   fixture, and confirm the console's approval never sends an email.
4. Verify unlinking, quota, expiry, and that the co-hosted AI Office and the
   existing Gateway were not changed. Roll out beyond the owner only after
   real model quality, isolation, and data handling are accepted.

The first owner trial has no live advertising.

For the public service, follow the [standard launch checklist](runbooks/ai-office-launch.md).
The owner signs up through the same flow and receives the same access and caps
as any other eligible user. The development tenant invitation is not a
production onboarding mechanism.

## First hosted workflow target

Target a small business that handles Japanese and Chinese inbound inquiries.
Use one office, one template, and three roles: Leader, draft writer, reviewer.
Start with synthetic inquiries. Give the operator a way to approve or return a
draft without sending it; outbound email and mailbox connectors are out of
scope for the first pilot.

## Customer channels

**Telegram is the recommended day-to-day channel.** After joining an approved
Office, the customer links a Telegram account from the Console once. They can
then open a private chat with the RAX AI Office bot, speak to the Leader in
natural language, ask for progress or a revision, and take the result back to
their work. Group chats, broadcasts, and other chat platforms are out of scope
for this pilot.

**The Console is the setup and management surface, with a basic chat fallback.**
It offers a plain text composer and a readable conversation with the Leader,
plus the workspace, job status, draft review, and Telegram link/unlink controls.
It does not need a rich-text editor, group chat, or individual chats for each
agent. In both channels, the Leader can return formatted answers (paragraphs,
lists, and safe links) and a task link. Telegram can render short drafts
directly; users can open the Console for a long draft or to record a decision.

Both channels use the same tenant-scoped task, conversation state and budget.
They do not require a user-managed Gateway API key. A Telegram identity does
not grant Console access or provider spend by itself. First link it to a signed-in
approved account with a single-use, expiring link; check the current binding
and entitlement on every message, and stop new events immediately on unlink.
Verify the webhook secret and deduplicate delivery before dispatching a job.
The bot can post updates only in that linked private conversation.

Human approval of a draft is recorded in the authenticated Console. It never
sends an email. Copy the result to use it, or ask the Leader to revise that
same draft. Direct approval in Telegram and external send permissions are
not part of the first pilot.

## Customer acceptance

| What the customer does | What the pilot must demonstrate |
| --- | --- |
| Links Telegram from the Console without installing server software or configuring keys | One approved Office is bound to a private Telegram chat. Expired or reused links cannot bind another account. |
| Gives the Leader a synthetic inquiry in Telegram, using ordinary language | The Leader creates a bounded job and reports real execution progress. The same task is visible in the Console. |
| Asks for a revision or checks status from either channel | The Leader understands the reference and works on the same task, gated by the same usage budget. |
| Reviews a suggested reply | Telegram shows a readable result and a safe task link; the Console shows the draft with approve / return actions. Neither action sends an email. |
| Switches to the basic Console chat or unlinks Telegram | The same Office works via the Console. A detached Telegram chat can no longer read or start tasks. |
| Stops a run or encounters a duplicate delivery | Cancellation and the usage ceiling take effect; redelivery does not duplicate work or spend. |

## Gates before adding live customer data or payments

- Decide the execution and data boundary before building the runtime. The
  Gateway's default prohibition on storing model request content remains in
  force. Separately define what Office stores for jobs, drafts, approvals, who
  can read it, when it expires, and how a customer can delete it. Explain
  that Telegram is a separate service and that unlinking does not delete
  messages already delivered there.
- Verify tenant isolation for job creation, progress, output, and approval.
  Keep connector access off until permissions, revocation, and audit behavior
  have dedicated tests.
- Verify the bounded Gateway execution worker against the same two fixtures
  using live credentials in an isolated environment. Keep the fixture worker
  as an offline acceptance baseline.
- Measure first-run completion time, draft acceptance, repeat usage, and
  per-tenant model cost. USD 29/month is a pricing hypothesis, not a public
  offer or an unlimited usage promise. Billing remains out of scope until a
  separate payment decision is accepted.
