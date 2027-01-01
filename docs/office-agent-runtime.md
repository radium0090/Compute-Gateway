# Office Agent runtime

This work is stacked on the durable text-task preview (PR #120). No Office
features are enabled by adding this code. In the same Console conversation,
customers can choose whether to save one request and let it run after closing
the browser. Ordinary chat is not saved by default.

## Execution boundaries

- PostgreSQL owns parent admission and charge, dependency order, per-step
  attempts, the active lease, and encrypted output. Each saved task pins its
  profile when it is admitted. Enabling the team profile cannot turn a queued
  legacy text job into an agent run. At most two independent ready steps run
  concurrently. Recover completed dependencies from storage, never from a
  provider conversation ID. Cancellation or expiry prevents stale writes.
- The preview Gateway profile chooses a solo answer or a writer and reviewer
  chain. A model can suggest a text route but cannot enable tools. Progress
  cards and Pixel Agents use recorded worker states. This is not a general
  sandbox, text workflow approvals do not authorize sending, and final text is
  not evidence of any external action.
- The separately built Runner package implements a bounded Codex and Claude
  Code CLI adapter and SDK-based read-only MCP session. These are not loaded
  by the public Gateway. The adapter returns a patch proposal or review; it
  does not apply a patch, run commands from the workspace, or push. A real
  hosted Runner needs a disposable execution boundary, an approved immutable
  source snapshot without repo-supplied agent hooks/config, provider access,
  a task-scoped server-side credential, and a network allowlist. Subprocess
  flags alone are not a tenant sandbox.
- The MCP session checks the bound task before and after each read, and never
  accepts a caller-supplied tenant or library. The public tool accepts only
  the approved public query. Knowledge tool access must resolve the current
  tenant, user and library policy in the Office control plane. Neither CLI
  receives database credentials. No mail, posting, production changes, or
  arbitrary connector installation are permitted by this profile.

## Evaluating third-party capabilities

Choose the dependency that supplies the missing capability:

- **Procedure** (e.g. review a quote): prefer a reviewed
  [Agent Skill](https://agentskills.io/specification). Read its instructions,
  references and bundled scripts before use. Import instructions alone when
  no execution is needed. Treat requested tools as requirements, never grants.
- **External data** (e.g. a shared document): prefer a maintained connector
  through the existing task-scoped MCP boundary. Use a vendor SDK behind
  an adapter when it offers narrower permissions or better control over data.
- **Execution** (e.g. generating a report): reuse a licensed library or a
  bounded Runner adapter. Do not load third-party scripts into the Gateway
  or install packages from a chat message at runtime.

Pin the reviewed revision and check commercial hosting and redistribution
rights for the specific files. Test with synthetic inputs: normal completion,
wrong tenant, revocation during a read, timeout, and retry without duplicate
charges or writes. Disable the integration if access cannot be verified.
An upstream update requires another review. These are integration checks,
not a general-purpose skill installer or additional production permissions.

## Signed-in web tasks in Console (v0.5.5)

This is a user-initiated session, not unattended browser control. Members with
temporary text attachments can use **Browser** in chat, paste a passage or
install the optional desktop Chrome extension. The extension targets only
the hosted RAX Office Console. Self-hosted users can paste text.

1. From the signed-in Console, choose Browser → Setup and permissions. Download
   the ZIP from the same site, extract it and inspect the files. To load a
   trusted build on your own computer, open `chrome://extensions`, enable
   Developer mode and select **Load unpacked** on the extracted directory.
   Reload the Console. This is manual distribution, not a Chrome Web Store listing;
   updates require reinstalling a trusted build. Remove it when not in use.
2. Open Browser, then sign in yourself on a different HTTPS tab in the same
   window. Select text and invoke the extension. Visible text mode is optional
   and approximate. Check for sensitive information and redact before sharing.
   Form values, URLs, cookies, credentials and screenshots are not requested.
3. Transfer once within five minutes. Review again in Console. Choose a summary,
   action list, reply draft, translation into the Console language, or a custom
   task. Switching tasks keeps your changes until you close the dialog. A
   message already in the composer starts as a custom task.
4. Add to chat, then explicitly send to the AI provider. The 6 KiB text limit,
   active trial, remaining quota, account authorization and CSRF checks still
   apply. One sent turn uses one request. This temporary attachment turn is
   excluded from Office history, scheduled tasks and web search. No external
   navigation, writing, posting or mailbox access is granted to Leader.

### Filling a plain web form (desktop Chrome extension 0.5.5)

Instead of sharing text, open Browser in Console, then open the extension
on a trusted HTTPS site where you have already signed in. Choose **Fill a
form**. Leave the popup open throughout. Closing it discards pending actions
but cannot undo a charge, filled text or a submission.

- Review labels, enter instructions and request a draft. Only the labels
  and instructions are shared with the model via one authenticated temporary
  attachment turn. No saved history, page body, URL or cookies are sent to
  the model by the extension. Labels themselves can be sensitive. Never
  use for payments, sign-in, secrets or confidential information.
- Review and edit values. Confirm filling separately: **a website can observe
  or autosave text immediately**. Only a single plain, initially empty form
  with up to eight named text inputs or textareas is supported. Hidden fields,
  frames, complex editors and custom widgets may prevent use.
- For eligible same-origin POST forms with one supported submit button,
  review the destination and values, check the confirmation box, then
  explicitly confirm once. The extension requests native submission; the
  site's scripts, redirects and final outcome remain under its control.
  Check the original site before retrying. Other forms require manual completion.
- The extension pins the exact document, form and controls, rechecks the
  Console receipt and consumes each approval once within the original five
  minutes. Model text is never treated as executable instructions.
  This is not general navigation, background automation or a hosted browser.
  Rollback: remove the unpacked extension and reload the previous trusted ZIP;
  an older Console cannot issue a form receipt.

For Chromium tests use `corepack pnpm --filter @rax-digital/office-runner exec playwright-core install chromium --no-shell`
then `corepack pnpm browser:check`. The test
checks Japanese (default), Chinese and English, each with its own disposable
profile and synthetic pages intercepted before navigation.

## Separate hosted browser handoff prototype (not enabled or deployed)

For a hands-on **local fixture only**, install the locked dev dependencies
with Node 24, then run `corepack pnpm browser:preview` from the repo root.
Open the printed loopback URL (default `http://127.0.0.1:43817/`). Chrome
is required unless `RCG_BROWSER_BINARY` points to a compatible Chromium.
Select orders or inventory, simulate the owner's sign-in, then cancel or
grant a single read. This exercise uses a scripted MCP client, not an LLM.
Only the fixture owner's UI receives synthetic page images. Store requests
are intercepted. No credentials or real site URLs are accepted. Stop with
Ctrl+C. Do not publish or tunnel this single-user local fixture.

After building the Runner, run
`node apps/office-runner/fixtures/browser-preview/check.mjs` to exercise the
desktop and mobile layouts, consent, stale authorization after reload, and
cancellation on a separate local port. No production configuration is needed.

The Runner has an offline, read-only prototype for two synthetic site recipes:
order count and inventory status. A human controls sign-in. A trusted control
plane must derive the authenticated owner and match the exact approved Office,
task, lease, step, HTTPS URL, field and expiry. Never accept an actor object
directly from a page or model. A retry requires a new handoff. Results are untrusted text, not tool
instructions. No browser state is written to the task database.

The prototype pins the tab at handoff, before any asynchronous permission
checks. Even a reload of the same URL invalidates it. In the isolated MCP
session, pass the matching task binding and only the worker handle, never
the confirmation method. The zero-argument `read_browser_summary` is hidden
before consent and after consumption. The browser session cannot also call
public or library search. Check policy again after reading and discard late
results on cancellation or revocation. This is a capability boundary, not
a general browser or a guarantee against disclosure via other processes.

Set `RCG_BROWSER_BINARY` to a local Chrome or Chromium executable and run
`corepack pnpm exec vitest run --config vitest.integration.config.ts apps/office-runner/src/browser-handoff.integration.test.ts`.
This uses a disposable browser with intercepted fixture requests, not a
personal profile. Without the executable these tests are skipped.

Do not use this with customer accounts. The prototype has no hosted browser
service, real site recipes, Console takeover channel or production task wiring.
URL validation is not a network sandbox. Before rollout require a disposable
isolated process per task, network egress policy blocking private destinations
and unapproved redirects, authenticated owner-only sign-in with observation
paused, atomic lease consumption, and enforced process cleanup on timeout,
revocation or worker loss. Never record sign-in screens or credentials.
Do not grant arbitrary navigation, submission, downloads or writes.

## Verification matrix

| Scenario | What must be true |
| --- | --- |
| Quick translation | Leader handles it alone; no external tool or extra Agent. |
| Long-form draft | Writer and reviewer are distinct steps; the reviewer sees the versioned draft. |
| Parallel research | Two authorized reads can start independently; writing waits for both; neither gets repeated after a restart. |
| Code proposal | Both CLI output formats are normalized; errors or incomplete exits are never treated as successful artifacts. |
| Permission and retries | Revocation blocks later calls, foreign task IDs cannot read output, and replay does not charge twice. |
| Console | One composer, inline progress, small-screen layout, no false “working” motion; results can still be opened in Activity. |

Run `pnpm test:coverage` for unit and protocol checks. The
`RCG_TEST_DATABASE_URL` integration suite exercises live PostgreSQL with
synthetic roles and data. For a real Chromium layout and interaction smoke,
set `RCG_BROWSER_BINARY` to a local browser and run
`node scripts/verify-office-workflow-ui.mjs`. Its HTTP fixture only listens
on loopback and does not reach the hosted service.

A private MCP handler now connects an individual Runner grant to a PostgreSQL
project. The public Gateway is still text-only. Follow the
[isolated Runner acceptance runbook](runbooks/office-runner-acceptance.md)
for real CLI/Telegram runs and the remaining service activation checks.
Never publish the acceptance listener or connect it to a production database.

For a single VPS, follow the [XServer release gates](runbooks/xserver-office-runner.md).
