# Isolated XServer Office acceptance

This is operator tooling, not a change to the signed image or production
project. Do not run the production deployment script to rehearse the trial.
Do not reuse the production database, Redis, Compose project, or named
volumes. Never build images on the shared XServer.

## Before creating anything

1. Obtain the completed protected Release run. Check the signature and
   provenance of the exact digest from protected main. Use the same
   `ghcr.io/radium0090/compute-gateway:<tag>@sha256:…` reference for this
   rehearsal and promotion. Set `release_tag`, `digest` (including `sha256:`),
   and `tagged_commit` from the protected release output, then set
   `image_ref="ghcr.io/radium0090/compute-gateway:${release_tag}@${digest}"`.
   Do not substitute a PR image, a mutable tag, or evidence from an older
   digest. If code changes, use a new signed release; never move an old tag.
   Scope the provenance verification to the release workflow, signed tag
   reference, and tagged commit, not just the repository name:

   ```bash
   gh attestation verify "oci://ghcr.io/radium0090/compute-gateway@${digest}" \
     --repo radium0090/Compute-Gateway \
     --signer-workflow radium0090/Compute-Gateway/.github/workflows/release.yml \
     --source-ref "refs/tags/${release_tag}" --source-digest "$tagged_commit" \
     --deny-self-hosted-runners
   ```
2. Record service health, available memory, swap activity and disk capacity
   on XServer. Stop before creation if there is not at least 1 GiB available,
   the host is actively swapping, or the dedicated loopback ports are busy.
   For this flow the ports are `18192` and `18193`. Do not touch port 3456 or
   the existing Tailscale 443 configuration.
3. Confirm the tailnet supports two unused, dedicated listeners on this node:
   tailnet-only HTTPS Serve on `10000` for the Console, and Funnel HTTPS on
   `8443` for the Telegram callback. Funnel must point only at the callback
   edge, which denies all other paths. Stop if enabling it requires editing
   the shared tailnet policy, or if either port is already configured. Do not
   reset the node's existing Serve/Funnel configuration.
   [Tailscale Funnel behavior](https://tailscale.com/docs/features/tailscale-funnel)
4. Prepare a dedicated test inbox, separate trial credentials, and a new
   webhook secret. The Telegram Bot Token stays with the bot owner; the
   Gateway does not need it. Use only fictional Japanese and Chinese
   inquiries. Do not use production customer content.

## Acceptance setup and checks

- Supply the verified `RCG_ACCEPT_IMAGE`, the Gateway policy from the signed
  commit, and separately generated acceptance database credentials. Set
  `RCG_ACCEPT_RUNTIME_ENV` to a private mode-0600 staging environment file.
  Permit registration only there. Set both admin and Console origin to the
  dedicated private HTTPS origin, enable the bounded Office trial with the
  tested model alias, and provide the test Bot username and webhook secret.
- Start `office-acceptance.compose.yaml` with its own project. Confirm healthy
  PostgreSQL, Redis, migration, and candidate gateway. Recheck existing AI
  Office and production Gateway. Verify the public callback edge returns
  no Office pages, admin pages, or API responses; unsigned webhook requests
  must fail. Publish only that edge through temporary Funnel.
- Confirm the acceptance Gateway uses the declared 1400-MTU egress bridge
  for upstream TLS. Leave PostgreSQL, Redis, and the webhook edge on their
  original project network. On an existing rehearsal, recreate only the
  isolated Gateway if it predates the egress bridge; do not recreate the
  default network or take down any other project. A successful HTTPS request
  from the host does not verify container egress.
- Once the callback URL is reachable, let the bot owner locally register it
  using [Telegram setWebhook](https://core.telegram.org/bots/api#setwebhook).
  Restrict updates to messages. Do not log or paste the Bot Token or the
  webhook secret. Do not accept a successful registration API call as proof of
  message delivery.
- Register and read the verification email through the dedicated inbox, open
  the private Console, approve the test tenant, and start the trial. Verify
  actual Japanese and Chinese draft generation, Telegram assignment and
  revision, identical draft IDs across surfaces, and approval without a send.
  The hosted leader can acknowledge an in-progress job before the draft is
  ready. Follow the run in the Console, or ask the linked bot for the draft;
  an acknowledgement alone does not pass. Verify a delayed job can finish,
  is bounded, and does not get admitted again when the same request is retried.
  Exercise quotas, rejected stale approvals and unlinking. Verify OpenAI,
  Claude and Gemini normal, text-stream and tool-stream requests with
  short synthetic prompts using authorized acceptance keys on the same digest.
- For the provider matrix, enable metrics in the isolated runtime only and
  let `RCG_SERVICE_VERSION` and `RCG_COMMIT_SHA` come from the image. Verify
  Docker is running the pulled image from the signed digest before probing.
  Use the acceptance database to mint a short-lived key limited to the
  three tested aliases, at most 256 output tokens, and streaming. Forward the
  host's `127.0.0.1:18192` to the same port on the operator machine over
  host-key-verified SSH; bind the local end to loopback. In a separate Bash
  shell:

  ```bash
  read -rsp 'Isolated acceptance Gateway key: ' office_smoke_key
  printf '\n'
  printf '%s\n' "$office_smoke_key" |
    node scripts/verify-xserver-office-providers.mjs "$image_ref" "$tagged_commit"
  unset office_smoke_key
  ```

  Revoke the acceptance key when done. This command checks the Gateway's
  reported tag and commit before sending any completions; it does not replace
  the signature and running digest verification above. All nine probes must pass
  without fallback, validates stream termination and tool arguments, and
  reports only status and upstream identity. Its offline parser tests run
  with `node --test scripts/verify-xserver-office-providers.test.mjs`.
- Record the complete digest, environment, verifications, fallback outcomes and
  unchanged AI Office status without raw email links, contents or credentials.
  A failed or skipped required check blocks promotion.

## Finish the rehearsal

Remove only the specific temporary endpoints created for this rehearsal and
stop only the `rax-office-acceptance` Compose project. Keep its evidence
separate from production; never use a node-wide reset or a global Docker
cleanup. The DNS and public registration gate remains closed until the
[production launch checklist](ai-office-launch.md) passes.
