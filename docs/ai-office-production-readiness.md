# AI Office assistant: production readiness

The hosted v0.4.4 Console is a limited text trial, not a general assistant.
It does not support live lookup, image or document understanding, saved
conversation history, or autonomous tool use. A healthy deploy and a
working chat page do not demonstrate that the assistant can do real work.

## First milestone: cited public information

1. Keep one message composer. The assistant decides whether a public lookup
   is needed. Carry narrowly scoped arguments such as a location across
   adjacent turns; resolve “today” in the location's time zone. Ask a question
   only when the location or date cannot be disambiguated.
2. The Office harness can request an allowlisted read-only capability. Run
   it outside the Gateway process with bounded inputs, outputs, deadlines,
   and concurrency. The public Gateway keeps its existing model contract
   and never runs tools, as required by [ADR 0015](adr/0015-agent-tool-calling-compatibility.md).
3. Display source links from validated tool evidence, not from model output.
   When live lookup fails, say so without completing that answer from model
   memory. Never let web content change system instructions or authorize
   another action.
4. Search sends a short, explicit public query to a search provider, not
   private messages, attachments, or the whole conversation. Do not enable
   a paid search provider on the hosted service without a per-tenant budget
   and disclosure. Searching arbitrary URLs, account access, email, and
   tool execution with write permissions are outside this milestone.

The isolated worker in `apps/office-information` implements a preliminary
[JMA forecast](https://www.jma.go.jp/bosai/forecast/) adapter for Osaka and
metro Tokyo and an optional [Brave web-search adapter](https://api-dashboard.search.brave.com/api-reference/web/search/get).
It is not a public API and has no database or model key in its child process
environment. The image starts one bounded worker per requested lookup only
when `RCG_OFFICE_PUBLIC_LOOKUP_ENABLED=true` for the enrolled Console tenant.
No cloud browser, shell commands, general agent tools, or background jobs
are exposed. `RCG_OFFICE_PUBLIC_SEARCH_KEY` is optional and remains unset for
the weather-only production rollout. The weather adapter extracts published
forecast fields, not observations, warnings, or an independently produced
forecast. Retain attribution and identify any extracted or translated
content, following the [JMA usage terms](https://www.jma.go.jp/jma/kishou/info/coment.html).
The website data feed is not an availability commitment; absence of the
requested area/date, stale data, or fetch failure is an explicit non-answer.

Run the live-source check after the workspace build:

```sh
pnpm build
pnpm --filter @rax-digital/office-information probe:weather
```

It checks today's and tomorrow's Osaka forecasts against the actual upstream.
Separately run `RCG_TEST_LIVE_OFFICE_INFORMATION=true pnpm test:live apps/gateway/src/office-information-worker.live.test.ts`
after the build to verify the actual Console conversation route, worker and
public source through a fake authorized session. CI uses simulated data and
does not hit third-party APIs.

## Required end-to-end evidence before calling the milestone live

- On mobile and desktop send `大阪的天气预报`, then `今天的`. The follow-up
  must use Osaka and today's Japan date, use live data and show its issue time,
  and render a real source. Do not show tomorrow's values as today's.
- Search a second, unrelated current topic using a public query; verify that
  the result's source supports the answer. Simulate an outage and verify no
  fabricated data or false source is shown.
- Ordinary drafts, translation, and follow-up edits still work through the
  same composer, without sending a query to the search service. Do not send
  messages, run code, or change a customer's account.
- Confirm cancellation, tenant enablement, model fallback behavior, tool
  budget, and the absence of message/search content in storage and logs.
  Existing [content-retention rules](adr/0009-no-content-persistence-by-default.md) remain in force.

## Next milestones

Make the chat usable for longer work: streamed responses and stop control,
mobile layout and accessible source cards, conversation lists with explicit
retention and deletion, and bounded PDF/image/spreadsheet handling. Then
validate durable work and cited answers from the user's own materials before
adding write-capable Gmail, Drive, or other account connectors. Those need
scoped permissions, confirmations, and an activity record. Use real
multi-turn tasks, not only feature checklists, to judge depth and reliability.

Keep Agent identities, work sessions, and model selection independent. A
solo Leader owns and performs its own work; in team mode the same Leader can
delegate a bounded task to a role-specific session and inspect the result.
Use task dependencies and versioned outputs for handoffs. Team and department
scopes filter what inputs a worker can access; a Leader may narrow permissions,
never grant more than the owner authorized. Cross-office handoffs are
explicit and tenant boundaries remain closed. Persist task metadata and
execution leases separately from opt-in encrypted content. Before enabling
larger teams, exercise cancellation, retry idempotency, total budgets, and
permission boundaries with one Leader and two specialists.
