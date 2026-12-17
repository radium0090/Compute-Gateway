# Manual Office Runner acceptance on GitHub Actions

This is a synthetic acceptance check, not a deployment. It uses an ephemeral
GitHub-hosted Ubuntu runner, a disposable PostgreSQL service and a fixed
[Office Runner preview commit](https://github.com/radium0090/Compute-Gateway/tree/687111d0d5bf9132a2f644efc621b6d80b010e9d).
No SSH, production environment, XServer, Route 53, or production Gateway
credential is used. The company knowledge fixture and the code snapshot are
synthetic. The CLI packages are version- and hash-pinned, and are obtained
without exposing provider credentials or running package install scripts.
The Codex CLI and its Code Mode host are installed side by side from the same
verified archive. Only the scoped knowledge namespace is made directly
callable, and only when the task has a knowledge grant. The knowledge tool is
advertised as read-only; the broker still checks the grant, project and read
budget on the server. Codex remains non-interactive in its read-only sandbox.
On GitHub-hosted Ubuntu 24.04, the Codex workflow installs system Bubblewrap
and loads Ubuntu's scoped `bwrap-userns-restrict` profile before exposing any
test credential. It does not disable the global user namespace restriction.

## Set up the protected test environment

In the repository, go to **Settings → Environments → New environment**.
Name it `office-runner-acceptance`. Set deployment branches to **Selected
branches and tags** with just the `main` branch rule. Set a required reviewer.
Keep these values out of repository-wide secrets, PRs, workflow inputs and job
summaries. Model and Telegram secrets reach separate execution steps.

| Where | Name | Value |
| --- | --- | --- |
| Environment secret | `CODEX_API_KEY` | Budget-limited OpenAI test API key |
| Environment secret | `ANTHROPIC_API_KEY` | Budget-limited Anthropic test API key |
| Environment secret | `RCG_TEST_TELEGRAM_BOT_TOKEN` | Token from the separate test bot |
| Environment secret | `RCG_TEST_TELEGRAM_CHAT_ID` | Numeric private recipient chat, not a bot ID |
| Environment variable | `RCG_TEST_TELEGRAM_BOT_USERNAME` | Username found after `t.me/`, without `@` |

Do not configure a webhook on that test bot for this check. Do not modify or
reuse the production bot.

## Get your private Telegram chat ID

Run from a **private local terminal**, not GitHub Actions or a recorded shell:

```sh
bash scripts/identify-office-runner-telegram.sh
```

The token entry is hidden. Confirm the displayed `@username`, send the exact
one-time message shown by the tool to that bot in a **private chat**, and press
Enter. The helper filters for this exact challenge and prints only the bot
username and one matching positive numeric chat ID. It does not change
webhooks or advance the Telegram update offset. The display name and the bot
username are not replacements for this ID. Enter the ID as the environment
secret listed above; do not paste it in Actions logs. The helper checks for a
configured webhook before requesting the challenge. A failed attempt prints a
short reason code without any upstream request or token information. Re-run the
helper to get a new challenge; do not reuse a challenge from a previous attempt.
If delivery repeatedly fails, run the same command with `--diagnose` to see
only safe update counts, without IDs, message text, or tokens. Send a fresh
`/start` directly to the test bot before running diagnostics if necessary.

Alternatively, from the same account in **Telegram Desktop → Settings →
Advanced → Export Telegram data**, export account information only as JSON.
Use `personal_information.user_id` from the resulting `result.json`: a
user's private Bot API dialog ID is the same numeric ID. Do not share the
exported file. The account must still open the test bot and start the chat
before the bot can send it a notification.

## Run

GitHub registers the manual workflow only after this workflow file reaches the
default branch. The registration PR does not enable any Gateway feature or
deploy any image. After review and merge, open **Actions → Office Runner
Acceptance → Run workflow**, select `main`, choose a check set, and approve
the environment job:

- **all**: local isolation/permission checks, four real CLI requests, then the
  two Telegram notifications.
- **models**: local isolation/permission checks and real CLI requests only.
- **codex**: rerun only the real Codex scoped knowledge and code proposal cases.
  The job does not install Claude Code or pass any Anthropic or Telegram
  credentials. Failures report whether the fixture marker and broker read
  were seen and counts of CLI event types, never model or tool text.
- **codex-code**: rerun only the Codex read-only code proposal. Skips the
  knowledge case, Claude Code, and Telegram.
- **telegram**: test bot identity and two private notifications only.
  Failures report the check stage and, if available, a numeric HTTP status,
  never the upstream body, token, or chat ID.

The CLI scenarios are Codex and Claude Code, each doing a scoped company
knowledge retrieval and a separate read-only code proposal. The model check
requires the actual MCP read and the synthetic source marker. The integration
suite also checks cross-project and cross-tenant isolation, cancellation, and
revocation. An API response does not confirm phone delivery: inspect the two
status-only messages in the bot's private chat. The link in this receipt smoke
is deliberately a non-production placeholder. Do not treat a green run as
authorization to enable production or as acceptance of a live Console link.

References: [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments),
[manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow),
[Telegram getUpdates](https://core.telegram.org/bots/api#getupdates),
[Telegram data export](https://core.telegram.org/import-export), and
[private dialog IDs](https://core.telegram.org/api/bots/ids#user-ids).
