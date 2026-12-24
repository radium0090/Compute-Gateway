# Customer Console

The hosted customer Console is the browser control plane accepted in ADR 0016.
It is separate from the operator-only `/admin` console and does not change the
public `/v1` data-plane contract.

## Lifecycle

1. A visitor submits `/console/register` with a work email and password.
2. The gateway creates a pending customer user, a disabled tenant, and bounded
   private-beta entitlements. No provider access is granted at this point.
3. The visitor verifies the email address using a one-time link.
4. An operator reviews the request in `/admin/` and either activates a bounded
   entitlement profile or leaves the account pending.
5. An active customer signs in, creates a tenant-scoped API key, and sees the
   credential once. Only a hash is persisted.
6. The customer can list and revoke their own keys. Provider credentials remain
   operator-managed and are never exposed in either console.

Registration and email verification are intentionally not equivalent to
service approval. This prevents an unreviewed account from creating provider
spend.

## Product entry points

- `/` is the developer-facing Compute Gateway website. Its managed-beta
  links lead to an inquiry, not public account creation.
- `/ai-office` is the Japanese-language RAX AI Office preview. The setup,
  task assignment, and approval walkthrough uses fictional data and does not
  create accounts, invoke providers, connect tools, or send messages. Its
  separate contact form reuses the existing same-origin inquiry endpoint, with
  an `[AI Office]` prefix so operators can identify these requests.
- `/console/office` is a separate development-only workspace for one approved
  test tenant, not a public feature. It is absent unless explicitly enabled.

See the [AI Office pilot scope](ai-office-pilot.md) for the distinction between
the website preview and the hosted workflow. The development pilot supports
basic Leader chat and optional Telegram binding with fixed Japanese and
Chinese samples. Neither is enabled for production.

See [AI Office product UX acceptance](ai-office-product-ux.md) for the next
customer experience. It describes release criteria, not current features.

If an active Office trial has the materials library explicitly enabled,
**資料を調べる** in the Leader composer searches that tenant’s stored documents
for terms from a question (up to 120 characters). It returns up to three
original excerpts with file names and line numbers. Opening a source checks
library access again. It does not send the phrase or documents to a model,
consume a trial request, or save the lookup as chat history or a task. This
is keyword lookup, not semantic retrieval or a model-generated summary.

An enrolled Office can expose **会話履歴** separately from the main Leader
screen. A customer must turn on saving before ordinary text exchanges are
encrypted and stored. History can be searched or deleted across devices. It
does not retain attachments or add chat content to the Gateway data plane.
See [private chat history](adr/0021-private-office-chat-history.md) and the
[planned binary file formats](office-library-file-formats.md).

## Runtime configuration

Enable the Console only when all of these values are available:

```dotenv
RCG_CONSOLE_ENABLED=true
RCG_CONSOLE_ORIGIN=https://gateway.example.com
RCG_CONSOLE_SESSION_PEPPER=<independent-random-secret>
RCG_CONSOLE_SESSION_TTL_MS=28800000
RCG_CONSOLE_REGISTRATION_ENABLED=false
RCG_CONSOLE_MAIL_FROM='RAX Compute Gateway <console@example.com>'
RCG_CONSOLE_RESEND_API_KEY=<resend-api-key>
```

`RCG_CONSOLE_ORIGIN` is an exact origin, not a URL prefix. Production requires
HTTPS. The Console session pepper must be independent of API-key, admin, and
demo peppers. The current transactional-email adapter uses Resend and fails
closed when delivery is unavailable.

Keep public registration disabled until the sending domain is verified and the
complete lifecycle below has passed on the deployed host.

## Operator approval

The customer-account screen in `/admin/` lists pending and active accounts.
Activation publishes a bounded entitlement set including:

- allowed public model patterns;
- streaming and function-tool permissions;
- request, concurrency, input-token, and output-token ceilings;
- maximum active API keys and key lifetime.

Suspension prevents new self-service access. Operators should also revoke
existing keys when an immediate credential shutdown is required.

## Production acceptance check

Use a dedicated test address and low provider limits.

1. Register and confirm that no key can be created before approval.
2. Verify the email and confirm that the one-time link cannot be replayed.
3. Activate the account in `/admin/` with a minimal entitlement profile.
4. Sign in, create one API key, call `/v1/chat/completions`, and revoke the key.
5. Confirm the revoked key returns `401` and no credential appears in logs.
6. Request a password reset, complete it once, and confirm old sessions fail.
7. Suspend the account and verify customer mutations fail closed.
8. Submit a business inquiry and move it through the operator workflow.

Do not use real customer prompts, credentials, or personal data in deployment
evidence. The Console API is an internal control-plane contract and is excluded
from the public OpenAPI/SDK surface.

## Deferred capabilities

The first hosted release does not include automated subscription billing,
provider-key self-service, MFA, organization invitations, or multi-role teams.
Those require separate product and security decisions. Until billing is added,
the service is a manually approved private beta.

## AI Office workspace

For the AI Office product, the workroom and Leader chat are separate from
Settings, Usage, and the opt-in Materials library. The Usage view shows
remaining Office attempts, used/total attempts, and expiry; it is not a
paid credit wallet. See the [group chat connector](office-leader-group-api.md)
and [Pixel Agents integration plan](office-pixel-agents-integration.md).

Standard trials still start with five operations. An explicitly authorized
database operator may set a larger total for one active tenant (maximum 999);
this is not exposed to customers or through a new admin form. A grant does not
erase admitted operations, extend the trial, or enable billing or tools.

The workroom has one conversation composer. Free-form questions, drafts, and
follow-up edits are messages to the same Leader, not separate modes. Confirm
structured sample tasks with the explicit buttons on their progress card;
those controls do not send any external message. Samples are also available
under Settings. On narrow screens, chat comes first and the pixel office is
one link away on the same page.

The Materials library is for reusable knowledge. Upload UTF-8 TXT, Markdown,
CSV, TSV, or JSON, optionally label it with a project, then search, preview,
download, or delete it. Keyword search stays local. Where semantic search is
available, the customer must separately opt in to indexing each document.

In regular Leader conversation, the attachment button accepts one UTF-8 text
file up to 6 KiB for the current message. Selecting a file does not send it.
Sending the message forwards the selected file to the answer model; the
Gateway does not store or index it, and the attachment turn is not included
in later model context. The tab can download a copy of the original file,
the Leader's plain-text reply, or an Office draft without another model call.
To keep the file as reusable knowledge, upload it separately in Materials.
PDF, office documents, images, and audio are not accepted by this flow.

Hosted free-form conversation is initially restricted to the operator-enrolled
tenant. This switch does not enable the Materials library, the group connector,
or subscription billing.
