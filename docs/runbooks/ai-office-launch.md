# RAX AI Office: Standard Customer Launch Gate

Launch the product with the same ordinary customer flow for the first customer,
including the RAX Digital owner. Do not share an operator account, bypass
verification, raise limits for the owner, or expose the development-only
tenant allowlist in production. Keep advertisements and checkout out of this
initial workflow.

## DNS ownership and cutover

Check the domain's public NS delegation before changing any records. The
`rax-digital.com` delegation checked on 2026-12-14 uses AWS Route 53. Manage
the approved service records in the active Route 53 hosted zone, not at the
registrar. Leave nameservers, apex, mail, and existing AI Office records
unchanged. Record the previous `api.rax-digital.com` value before touching it,
and do not create or change production addresses until the image passes.

Set the protected environment's `XSERVER_PUBLIC_IPV4` variable to the VPS's
public address (not the guest uplink or Tailnet SSH address) for DNS-only
public verification. `operation=deploy` only stages the public endpoint from
the approved main revision and forces customer registration closed. After an
approved DNS switch, the public verification requires both hostnames to
serve the attested source revision via that expected IPv4 over authenticated
HTTPS, the public Office page to omit the signup link, and the signup API to
explicitly reject registration. A generic failure or the old host's healthy
response is not a pass. Keep registration closed until this check and the
same-image acceptance pass. The separate `launched` verification checks the
Japanese signup page without creating a customer; it does not open signup.

## Product release gates

- Public home and privacy/service pages name the features actually offered.
  A visitor can register, verify their email, sign in to the customer Console,
  and activate the standard bounded Office trial through the same rules as
  any other customer. No provider or Gateway API credential is required from
  the customer.
- Replace the single-process, single-tenant development model with reviewed
  per-tenant provisioning and enforced per-tenant budgets. Prove one customer
  cannot list, revise or approve another customer's draft, including from
  Telegram. Define which job and binding metadata survive a restart.
- Set an explicit retention and deletion contract before processing real
  customer messages. Do not persist model payloads in the Gateway or log
  transcripts. Follow the existing [no-content-persistence ADR](../adr/0009-no-content-persistence-by-default.md).
- Run ordinary Japanese and Chinese jobs through the production-bound
  execution path, including a follow-up revision, a failed job, and a human
  approval. Confirm the feedback is useful, approval does not send email,
  and retries, repeated deliveries, and interruptions cannot duplicate work.
- If Telegram is offered at launch, verify real Bot binding, progress, draft
  delivery and unlinking on HTTPS, using a customer account and the actual
  Telegram app. A local webhook simulation isn't acceptance.

## First-time customer experience gate

- A Japanese-speaking visitor can tell whom AI Office serves, what the trial
  includes, and how to start with one clear primary action. Do not send new
  Office users into developer/API-key onboarding or switch languages
  unexpectedly during registration, verification, and approval.
- On desktop and a narrow mobile browser, a new user can start a sample task,
  change one instruction, find the revised draft, and approve it without
  operator instructions. Keep Telegram optional and keep developer controls
  out of the Office trial's primary navigation.
- Make waiting, approval pending, failed requests, expired links, and exhausted
  credit visibly different, with a clear next action. Show the trial balance
  before work, and make it explicit that draft approval does not send anything.
- Check keyboard navigation, focus after validation errors, readability,
  mobile overflow, and recovery after refreshing or leaving the Console to
  complete Telegram binding. Record actual completion and usability issues;
  successful HTTP responses alone do not pass this gate.

The Office website starts the Office-specific Japanese Console at
`/console/register?product=office`. Verification and password reset email
links retain that context across devices. An Office user lands in the
workspace rather than the API-key dashboard. Keep Telegram optional in the
customer workflow and the Developer Console entry unchanged.

## Promotion gate

Promote only from a protected green main commit, using one signed immutable
image and the [XServer rollout runbook](xserver-bootstrap.md). Verify readiness
and the Console lifecycle, plus the enabled OpenAI, Claude, and Gemini
scenarios on the same image before a public DNS cutover. No release step may
modify, restart, or route traffic away from the co-located AI Office.

If any gate fails, keep the customer registration switch and DNS unchanged.
A working marketing page or a fixed-fixture demonstration is not evidence
that the customer service is ready.

The private-canary activation records a mode-0600 rollback checkpoint in its
reviewed release directory. It ties the signed digest and source SHA to the
running private Gateway, unchanged data and routing service identities, and
checksums of the Compose and protected runtime inputs. It contains neither
provider keys nor the Telegram webhook secret. Before a planned handover,
rerun `scripts/xserver-canary-checkpoint.py check` with the same deployment
root, deploy commit, image reference, source commit, and private origin as
the protected canary run. Any change blocks use of that checkpoint: don't
overwrite it or try to recreate it from a public deployment. This verifies
the pre-promotion baseline, not the live provider and product checks, and
does not authorize a public deployment.

### First public stage, with signup closed

Once **all** the real acceptance checks pass on the signed production canary,
the server operator can approve a specific first public stage. Record a JSON
index at `/var/lib/rax-gateway-deploy/first-public-approval.json` with root
ownership and mode `0640`, readable by the deploy account. Use `schema: 1`,
`environment: "xserver-production"`, and the exact `commit` (reviewed deploy
commit), `source` (attested source commit), and `image` (tag and immutable
digest) used in the canary. The `evidence` object must have references for
`ordinary_customer_trial`, `resend_delivery_and_verification`, `desktop`,
`mobile`, `web_leader`, `telegram_leader`, `openai`, `claude`, `gemini`, and
`cohosted_ai_office`. Values are short internal evidence paths or IDs, not
secrets or user data. The file is an operator attestation linking real checks;
fixtures or green code review checks are not valid evidence for these gates.

In the protected GitHub environment, set `XSERVER_INGRESS_IPV4` to the verified
guest uplink IPv4. Dispatch `first-public-stage` for that same canary commit,
digest, and private origin. It validates the acceptance index, immutable image,
rollback checkpoint, guest bind and both Compose models before any restart.
Only Gateway and Caddy can be recreated; the co-hosted AI Office, data stores,
and collector must retain their identities and start times. The operation
keeps signup closed and does not modify DNS or claim public HTTPS is ready.

After the approved DNS change, dispatch `first-public-verify` to check the
expected source, public address, TLS, site, and closed-registration response
from the public runner. If local staging fails, it automatically closes public
Caddy first and restores the same signed private Gateway. If the external
verification fails, restore the recorded service DNS values and use
`first-public-rollback` with the original inputs to return the VPS to private.
An interrupted runner may leave the durable stage journal armed; use the
protected rollback instead of rerunning or deleting the journal. These three
operations do not create a managed `current` pointer or open customer signup.

### Open registration after the public check

The public stage keeps the accepted Office model and webhook secret, while
leaving signup off. Keep the temporary Telegram ingress until the public
handover is confirmed. In an interactive SSH session as the deployment user,
run the reviewed helper to move only this bot's webhook from the known
canary ingress to the verified product host:

```bash
python3 -B scripts/configure-xserver-telegram-webhook.py --image "$IMAGE" --public-stage
```

Enter the BotFather token only in the hidden terminal prompt. The helper
checks the signed release marker, private metrics, a rejected unsigned
request and an authenticated no-op update before accepting the token. It
refuses unknown existing webhooks, preserves queued messages, and records
only the public callback, release, and stage identity. Confirm an actual
Telegram chat task on the new callback before proceeding. If rolling the
public stage back to private, use `--return-private` on the restored release
with its previous dedicated Telegram ingress still in place.

Dispatch the separately approved `first-public-launch` operation for that
exact stage. The protected runner first verifies public HTTPS and closed
signup. The VPS then checks the same acceptance record and the public
Telegram confirmation, verifies that signup is the **only** Compose
difference, and recreates only Gateway. The runner verifies the Japanese
signup page and protects the Telegram endpoint from unsigned requests, then
records the release as managed. A failure closes signup again without
restarting Caddy or the co-hosted AI Office; if it cannot safely restore the
closed config, it stops only the recognized Gateway. If the runner loses its
connection before confirming, run `first-public-cancel-launch` rather than
forcing a managed pointer. Once the release is confirmed, an ordinary new
user still needs to verify the actual public signup and trial experience.
