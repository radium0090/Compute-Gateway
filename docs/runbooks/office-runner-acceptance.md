# Isolated Office Runner acceptance

No change to the customer-facing XServer, DNS, Bot webhook, or production
database is needed. The current Gateway release must remain unchanged until
this acceptance and the normal signed release checks pass.

## What the operator prepares

1. A disposable Linux VM or approved isolated CI runner. Ubuntu 24.04 amd64,
   2 vCPU, 4 GB RAM, and 25 GB disk is a reasonable test starting point for
   remote-model work, not a production sizing promise. Use key-based SSH or
   a managed private session. Expose no HTTP, PostgreSQL, or Docker ports.
   Ensure outbound access to the two approved model APIs, and to Telegram
   only for the notification check. Provision Node.js 24 and the pinned
   pnpm version, plus the supported Codex and Claude Code binaries.
2. Two operator-managed test project keys with budgets: `CODEX_API_KEY`
   and `ANTHROPIC_API_KEY`. No existing Gateway keys or ChatGPT/Claude web
   sign-ins are required. Enter secrets in the isolated machine's protected
   secret path; do not paste them into chat, shell history, or a PR.
3. A **separate** BotFather test bot and one private chat. The tester sends
   `/start` there. Do not use the existing production bot or change its
   webhook. Use a separate bot to verify exactly two generic messages.
4. A throwaway PostgreSQL database named `rax_runner_acceptance`, reachable
   only on `127.0.0.1`. Use a dedicated role. No real company files or mail
   are copied from production. The acceptance script seeds and removes exact
   synthetic tenants and a company project on its own.

Record the verified host fingerprint, source commit, and both CLI versions
for the report. Checkout the reviewed commit; install using a frozen lockfile.
Use an unprivileged runtime and copy only
`apps/office-runner/fixtures/approved-snapshot/calculator.ts` into its
authorized read-only snapshot. Do not include project hooks, credentials,
or untrusted MCP configuration. The CLI process receives only its own
provider credential plus a short-lived, read-only MCP credential.

## Run and verify

Set these in the isolated test session. Values in angle brackets are examples
of inputs, not instructions to echo or print secrets.

| Input | Value / intent |
| --- | --- |
| `RCG_TEST_DATABASE_URL` | Private DSN whose host is `127.0.0.1` and database is `rax_runner_acceptance` |
| `RCG_CODEX_BINARY`, `RCG_CLAUDE_BINARY` | Absolute paths to operator-approved binaries |
| `RCG_RUNNER_APPROVED_SNAPSHOT` | Absolute read-only path to the synthetic source snapshot |
| `CODEX_API_KEY`, `ANTHROPIC_API_KEY` | One dedicated test secret per provider |
| `RCG_OFFICE_RUNNER_LIVE` | Set to `true` only on the isolated Runner |

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm test:integration apps/office-runner/src/office-knowledge.integration.test.ts
```

The live suite runs four separate provider requests: Codex and Claude Code
each retrieve the synthetic scoped policy and each inspect the read-only code
fixture. The knowledge cases require the correct result and database evidence
of a successful MCP read; a model answering from its own knowledge does not
pass. The same suite tests wrong tenant/project, the persistent lookup budget,
cancellation, revocation after a successful connection, and revocation before
an in-flight response. With no live flag, only the synthetic real-HTTP and
PostgreSQL checks run.

For Telegram set `RCG_OFFICE_TELEGRAM_ACCEPTANCE=true`,
`RCG_TEST_TELEGRAM_BOT_TOKEN`, `RCG_TEST_TELEGRAM_BOT_USERNAME`,
`RCG_TEST_TELEGRAM_CHAT_ID`, and `RCG_TEST_CONSOLE_ORIGIN` to an HTTPS
non-production origin. A placeholder origin is fine for receipt-only smoke;
the real staged task link must also be verified before public launch.

```sh
corepack pnpm exec tsx scripts/verify-office-telegram-acceptance.ts
```

The script checks the Bot identity before sending. Confirm the completion and
failure messages actually arrived in your private chat and contain no draft,
file, key or task payload. Separately the PostgreSQL notification test
rechecks a claimed recipient after unlinking; it must not submit the notice.
A request already accepted by Telegram cannot be recalled; an uncertain
submission is not automatically retried.

The test broker listens on loopback. Hosted activation requires a separate
private HTTPS route, trusted server-side issuance from the confirmed Office
task, network policy for the disposable worker and explicit project-access
policy. It must not be reachable via the production public Caddy configuration.
The Runner must not have a database credential. Review expiry, task
revocation, output/backup retention, rate/cost budgets, and the signed image
before enabling users.

Documentation: [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli),
[Claude Code MCP](https://code.claude.com/docs/en/mcp),
[Telegram Bot API](https://core.telegram.org/bots/api#sendmessage).
