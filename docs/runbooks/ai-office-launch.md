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

## Promotion gate

Promote only from a protected green main commit, using one signed immutable
image and the [XServer rollout runbook](xserver-bootstrap.md). Verify readiness
and the Console lifecycle, plus the enabled OpenAI, Claude, and Gemini
scenarios on the same image before a public DNS cutover. No release step may
modify, restart, or route traffic away from the co-located AI Office.

If any gate fails, keep the customer registration switch and DNS unchanged.
A working marketing page or a fixed-fixture demonstration is not evidence
that the customer service is ready.
