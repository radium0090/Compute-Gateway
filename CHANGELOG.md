# Changelog

All notable changes to RAX Compute Gateway are documented in this file. The project follows
Semantic Versioning and keeps release dates in UTC.

## Unreleased

## 0.5.5 - 2027-01-01

- Draft values for a simple signed-in web form via the desktop Chrome
  extension. Review field labels, edit the proposal and approve filling.
  Eligible native submissions require a second, explicit confirmation.
  Reinstall the unpacked extension and refresh Console. Sites may autosave
  when filled; use only with trusted, non-sensitive forms.
- Explain oversized pastes in the Console language. Exercise all three
  languages in Chromium. No additional Chrome permissions, database
  migrations, hosted runner, API changes or production services.

## 0.5.4 - 2027-01-01

- Choose an editable summary, action list, reply draft or translation for
  shared web text in Office, or use a custom instruction. Edits survive
  switching tasks within the same dialog and clear when the dialog closes.
- Update the optional Chrome extension to reject malformed or expired
  transfers, prevent overlapping reads and recognize grouped one-time-code
  fields. Reload the updated unpacked extension and refresh Console.
- Update build and compatibility-test dependencies. No new extension
  permissions, production services, database migrations or API changes.

## 0.5.3 - 2026-12-30

- Give Office members with text attachments a read-only browser task in the
  authenticated composer. Review web text before sending one isolated turn
  to Leader. An optional Chrome extension transfers text from a signed-in
  HTTPS tab to one waiting RAX Console. No extension is required for paste.
- Add separate offline Runner handoff tests. Hosted browser execution remains
  disabled. No schema migrations or new VPS services are required.

## 0.5.2 - 2026-12-29

- Draft a reply in Office chat from pasted email text without connecting
  a mailbox. This uses the existing temporary attachment path.
- Add a separate, opt-in Telegram private chat continuation for a verified
  Office member. Apply migration 0021 before rollout. Disabled by default.
- Schedule bounded daily or weekly text tasks (migration 0018). Repeating
  tasks do not inherit mailbox or other tool permissions.
- Add opt-in Gmail consent and manual search previews for one enrolled
  Office (migration 0019). Disabled by default.
- Add separately authorized daily or weekly Gmail change alerts for a verified
  private Telegram binding. Migration 0020 is required before deploying this
  version. Neither Gmail nor the reminder worker is enabled by default.

## 0.5.1 - 2026-12-27

- Pin messages in opt-in encrypted Office history. Pins expire with the
  original exchange and do not enable collection or extend retention.
- Schedule a saved text task once within 24 hours and manage it from Tasks.
- Surface library access and workspace shortcuts in Office settings. Apply
  migrations 0016 and 0017 before rollout; history and materials remain gated.

## 0.5.0 - 2026-12-26

- Add audited trial adjustments, manual non-cash credits, support replies and
  opt-in sponsored placements to the operator dashboard. No checkout or billing.
- Localize core Office screens, reuse answers and saved results in editable
  follow-ups, and preview the actual room distribution of each plan.
- Apply the additive operations migration before serving the new admin routes.

## 0.4.10 - 2026-12-25

- Preview AI Office plans in Japanese, Chinese and English, compare future
  features and estimate monthly extras in JPY or USD. No checkout, account
  changes, entitlement enforcement or billing is enabled by this preview.

## 0.4.9 - 2026-12-24

- Add private, opt-in Leader chat history with cross-device continuation,
  search and deletion. Existing chat stays ephemeral by default; the
  Telegram history command opens an authenticated Console link.
- Find cited text-library excerpts directly from the Leader composer,
  without sending documents to a model or consuming trial requests.

## 0.4.8 - 2026-12-23

- Show the current account's Office capabilities in Settings. Unsupported
  actions are not offered as connectable tools.
- Add opt-in background text jobs for an enrolled Office, with durable
  progress, cancellation, deletion, and optional private Telegram status
  receipts. An optional text-only workflow can split a request into draft
  and review steps. Ordinary conversation is not retained by default.
- Include the isolated Runner and private knowledge adapters for separate
  acceptance; no general-purpose CLI execution or external account
  integration is enabled by this release.

## 0.4.7 - 2026-12-21

- Render a scripted, labeled AI Office walkthrough with the original Pixel
  Agents map, characters and motion. Pause, replay, or inspect each stage
  without account access; the demo never loads tenant data.
- Refine the Office Console workroom without changing customer flows, animate
  the Gateway routing simulation, and route managed access to a consultation.

## 0.4.6 - 2026-12-21

- Clarify the two product paths on the public site: the Compute Gateway for
  integrations and the AI Office for people and teams.
- Refresh the Japanese Office landing page with clearer trial and Console
  entry points, a labeled interactive demo, and separate guidance for
  individual evaluation and business inquiries. Billing remains unavailable,
  and registration continues to follow the existing deployment gate.

## 0.4.5 - 2026-12-16

- Add an opt-in read-only information worker for the enrolled Office Console
  tenant. It supplies cited Osaka and metro Tokyo forecasts and resolves a
  short date-only follow-up without switching to model speculation.
- Include optional, explicitly requested public web search. A separate search
  credential is required; the hosted rollout does not enable paid searches.
  Public API behavior, external writes, and default retention are unchanged.

## 0.4.4 - 2026-12-16

- Use one Leader composer for questions, drafts, and revisions with inline
  task confirmation. Put chat first on mobile while keeping Pixel Agents.
- Make the private admin customer list searchable, filterable, and easier to
  approve on a narrow screen.
- Permit explicit per-tenant Office trial grants up to 999 operations without
  changing the five-operation default, existing usage, or expiration.

## 0.4.3 - 2026-12-16

- Separate the Office workroom and Leader chat from the Settings, Usage,
  and Materials views. Display the actual Office allowance and expiry.
- Render the Office with the original Pixel Agents canvas, renderer and
  bundled art, synchronized to the RAX workspace without terminal access.
- Add bounded, opt-in solo Leader conversation in the Console and a
  one-room custom chat connector. Keep the existing Telegram workflow
  unchanged. The hosted rollout enables Console conversation for one
  explicitly approved tenant; the group connector remains disabled.
- Support explicitly sent, single-turn text attachments in Leader
  conversations and browser downloads of attachments, replies and drafts.
- Add an explicit single-tenant activation path for hosted text materials
  and semantic retrieval. Hosted materials remain off by default.

## 0.4.2 - 2026-12-16

### Changed

- Refresh the AI Office product page and help users find their office, Leader chat,
  and Telegram settings in the Console.
- Include the development/test knowledge-base preview and additive database
  migrations. Customer uploads, semantic search, and generated answers with
  citations are not enabled on the hosted service.

## 0.4.1 - 2026-12-15

### Added

- Add a Japanese RAX AI Office product preview at `/ai-office`, with a
  simulated setup, assignment, and approval walkthrough and an early-access
  inquiry form. Managed Gateway access links now lead to inquiries while
  self-service registration remains subject to operator controls.
- Add an opt-in, development-only AI Office workflow for one approved tenant,
  with fixed inquiry fixtures, bounded runs, and human approval without email.
- Add shared Console and private Telegram Leader chat for the synthetic pilot,
  with two-step binding, delivery deduplication, and revision-safe approvals.
- Add opt-in model drafting and review through the existing Gateway for
  synthetic Office acceptance, with an expiring key scoped to one test tenant
  and one alias.
- Rehearse the standard verified-account Office trial in development/test,
  with an operator approval preset, durable quotas, and one-to-one Telegram
  bindings. The production registration gate remains unchanged.
- Provide a Japanese Office signup, verification, and recovery path separate
  from developer API-key management. Hosted trial configuration fails closed
  unless HTTPS, Redis, a model alias, and Telegram are configured.

### Fixed

- Preserve Gemini's streamed tool-call completion when its `STOP` arrives in a
  separate event, including a terminal event without content.
- Refresh the pinned Distroless Node.js 24 runtime image for Debian glibc and
  OpenSSL security updates.
- Route the Compose OpenAI aliases to GPT-5.6 Terra and use its required
  no-reasoning setting only for Chat Completions requests that use tools.
- Preserve room for visible output on bounded Gemini Flash requests without
  changing the requested model, output cap, or fallback policy.
- Acknowledge hosted Office jobs quickly while drafting and review run under a
  separate bounded deadline. Allow enough model output for a review verdict,
  and do not offer a draft for approval when the reviewer gives no verdict.

## 0.3.1 - 2026-10-26

### Changed

- Refreshed the pinned Node.js 24 build image and GitHub Actions used by the
  CI, container, Kubernetes, security, AWS deployment, and release workflows.
- Updated Fastify, Vitest, the administrative rate limiter, PostgreSQL and Redis
  clients, JavaScript and Python OpenAI compatibility clients, and supported
  development tooling to their current compatible releases.
- Pinned patched transitive URI parsing, brace expansion, and gRPC libraries
  after auditing the production dependency graph against current advisories.

### Fixed

- Kept the test toolchain on a matched, security-patched Vitest 4 release
  instead of accepting an incompatible coverage-only major upgrade.
- Updated the OpenAI provider stream regression test for the stricter current
  TypeScript ESLint rule set.
- Corrected the implementation-status snapshot to reflect that the low-cost
  public AWS service is intentionally paused between evaluation windows.

## 0.3.0 - 2026-08-25

### Added

- Bounded OpenAI-compatible function tools, tool choice, assistant tool calls,
  tool-result messages, and streamed indexed tool-call deltas.
- Provider-neutral tool translation for OpenAI, Anthropic, and Gemini.
- `text`, `json_object`, and `json_schema` response-format negotiation through
  explicit model capabilities.
- The capability-safe `rax/agent` alias, per-key Agent tool permission in the
  operator console, protected live-provider tool smoke, and Agent integration
  documentation.

### Security

- Tool definitions, arguments, results, and structured output remain
  non-persistent content and are excluded from logs and telemetry.
- Tool permission remains deny-by-default, and streamed requests never retry or
  fall back after the first tool/text delta is committed.

## 0.2.0 - 2026-08-15

### Added

- A compact, responsive operator console at `/admin/` for service health,
  tenant management, and API Key creation, listing, and revocation.
- PostgreSQL administrator identities, bounded server-side sessions, and
  content-free operator audit events through backward-compatible migration
  `0002`.
- Salted memory-hard administrator password hashing, forced temporary-password
  replacement, account lockout, anonymous login throttling, exact-origin and
  per-session CSRF checks, and hardened host-only cookies.
- An `admins create` operator command that reads the temporary password only
  from standard input.
- A one-command Docker quickstart that generates local gateway secrets,
  provisions a client key, and sends the first provider request.
- An optional GitHub-authenticated `/demo` flow that issues a unique,
  five-minute, tightly scoped API key and ready-to-run `curl` without persisting
  OAuth tokens or plaintext credentials.
- PostgreSQL OAuth-state and pseudonymous claim-ledger tables through migration
  `0003`, with transactional per-account cooldown and global daily claim caps.

### Changed

- API-key request ceilings now use a conservative tokenizer-independent input
  bound, and output ceilings are capped before provider dispatch.
- The low-cost AWS single-host production deployment enables the embedded
  administrative control plane without adding another runtime service.

## 0.1.0 - 2026-08-13

### Changed

- Renamed the platform to RAX Compute Gateway under RAX Digital ownership,
  separating the neutral product identity from customer tenant names.

### Added

- OpenAI-compatible chat completions, streaming, and model listing.
- OpenAI, Anthropic, and Gemini provider adapters with shared conformance tests.
- Deterministic aliases, fallback, bounded retries, deadlines, concurrency
  limits, and circuit state.
- Hashed RAX Compute Gateway API keys, model permissions, and operator key commands.
- PostgreSQL metadata persistence and optional Redis coordination.
- OpenTelemetry metrics, traces, and structured redacted logging.
- Docker Compose, hardened OCI image, Kubernetes manifests, and Helm chart.
- Preview TypeScript and Python SDKs generated from the OpenAPI contract.
- Repeatable release-candidate, security, compatibility, and performance gates.
- An isolated fresh-clone Compose bootstrap smoke test.

### Fixed

- Request deadline, readiness, and client-disconnect handling.
- PostgreSQL API-key round trips and last-used timestamp updates.
- Non-root Kubernetes dependency startup and release-candidate validation.
- Quickstart command sequencing, client-key capture, and release documentation.
- Runtime documentation and configuration that overstated planned cache,
  database, and audit capabilities.
- Admission and active-request metric labels that could mislead operators.
- Runtime and TypeScript SDK packages containing compiled tests or TypeScript
  incremental-build metadata.
