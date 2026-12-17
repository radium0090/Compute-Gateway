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

Before hosted activation, require a signed release containing the parent
task layer, a dedicated Runner that does not share the customer-facing VPS,
separately approved model and tool credentials, real provider and MCP runs
in the restricted environment, acceptance of storage/retention, and desktop
and mobile browser acceptance. The currently wired Gateway profile is
text-only. The tools and CLI adapters are tested independently until the
task-bound Runner transport and company library authorization are in place.
