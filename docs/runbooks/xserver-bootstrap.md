# XServer Production Bootstrap

This runbook prepares the low-cost single-host deployment accepted in ADR 0017.
Run it only on a new Ubuntu 24.04 XServer VPS. The commands assume a dedicated
non-root deployment user named `raxdeploy` and the default deployment root
`/opt/rax-compute-gateway`.

## 1. Provision and network

- Choose Ubuntu 24.04 LTS with at least 4 GiB memory.
- Attach a stable public IPv4 address.
- Permit inbound TCP 22 temporarily from the administrator's fixed IP.
- Permit inbound TCP 80 and TCP/UDP 443 from the Internet.
- Do not expose PostgreSQL 5432, Redis 6379, gateway 8080, or metrics.
- On a shared VPS, identify the IPv4 actually assigned to its public-ingress
  NIC (behind NAT this is not the advertised public IP). If another service
  uses TCP 443 on a different interface, set `RCG_XSERVER_INGRESS_IPV4` to the
  ingress NIC address before enabling the edge. Caddy then publishes only on
  that address. Verify the other service before and after promotion.
- Create DNS `A` records for the API and product-site hostnames after the public
  address is stable.

If Cloudflare proxies the records, start with DNS-only mode until Caddy has
obtained certificates and both hostnames pass the acceptance checks.

## 2. Patch the host and install Docker

Run as the initial sudo-capable Ubuntu user:

```bash
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg unattended-upgrades
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg |
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
. /etc/os-release
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu %s stable\n' \
  "$(dpkg --print-architecture)" "$VERSION_CODENAME" |
  sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
```

Keep unattended security upgrades enabled. Schedule reboots explicitly so a
kernel update does not surprise an evaluation window.

## 3. Create the deployment identity

```bash
sudo adduser --disabled-password --gecos '' raxdeploy
sudo usermod -aG docker raxdeploy
sudo install -d -o raxdeploy -g raxdeploy -m 0750 \
  /opt/rax-compute-gateway \
  /opt/rax-compute-gateway/releases \
  /opt/rax-compute-gateway/shared \
  /home/raxdeploy/.ssh
sudo chmod 0700 /home/raxdeploy/.ssh
```

Generate the GitHub deployment key on an administrator machine, not on the
server. Store the private key only in the protected GitHub environment secret
`XSERVER_SSH_PRIVATE_KEY`. Append the public key to
`/home/raxdeploy/.ssh/authorized_keys`, set ownership to `raxdeploy`, and mode
`0600`.

After GitHub deployment works, restrict SSH by source IP where practical. The
deployment key is a production credential and must be rotated if copied or
exposed.

## 4. Create the runtime environment

Copy `deploy/xserver/runtime.env.example` to:

```text
/opt/rax-compute-gateway/shared/production.env
```

Replace every placeholder on the server and set:

```bash
sudo chown raxdeploy:raxdeploy /opt/rax-compute-gateway/shared/production.env
sudo chmod 0600 /opt/rax-compute-gateway/shared/production.env
```

Generate each password or pepper independently with a cryptographically secure
generator. URL-encode the PostgreSQL password inside `RCG_DATABASE_URL`.
Provider keys and the Resend key belong only in this host file. Never paste
them into a GitHub variable, workflow input, issue, or log.

Keep `RCG_CONSOLE_REGISTRATION_ENABLED=false` for the first deployment. Use a
verified sending domain and exact HTTPS Console origin before enabling it.

The production Compose network uses `10.249.254.0/28`, with Caddy fixed at
`10.249.254.2`. Confirm the subnet does not overlap host routes. Set
`RCG_TRUST_PROXY_CIDRS=10.249.254.2/32` so forwarded addresses are accepted
only from Caddy. Do not use `RCG_TRUST_PROXY=true`.

## 5. Configure GitHub

Create a protected environment named `xserver-production`, restrict it to
`main`, and require a reviewer.

Environment secrets:

- `XSERVER_HOST`: public IP or deployment hostname;
- `XSERVER_SSH_USER`: `raxdeploy`;
- `XSERVER_SSH_PRIVATE_KEY`: the dedicated private key.

Environment variables:

- `XSERVER_DEPLOY_PATH`: `/opt/rax-compute-gateway`;
- `XSERVER_SSH_HOST_KEY`: the complete, independently verified `known_hosts`
  line from `ssh-keyscan`;
- `RCG_API_HOST`: for example `api.rax-digital.com`;
- `RCG_SITE_HOST`: for example `gateway.rax-digital.com`.

Verify the SSH host-key fingerprint through the XServer console before saving
it. Do not trust an unverified network scan by itself. The workflow enforces
strict host-key checking, uses only the dedicated deployment identity, and
rejects non-normalized paths below `/opt`.

### Optional private SSH transport

If GitHub-hosted runners cannot reach the public SSH endpoint, keep the
firewall restricted. Use a short-lived federated identity on Tailscale,
not a long-lived Tailnet auth key. Before enabling it, have the Tailnet
operator verify the effective policy (including existing wildcard grants).
The dedicated `tag:rcg-xserver-ci` must be permitted only to this VPS's
Tailnet IPv4 address on TCP port 22. Do not re-tag the existing VPS, broaden
other access rules, or change AI Office access to make the workflow pass.

Scope the federated identity to `https://token.actions.githubusercontent.com`,
subject `repo:radium0090/Compute-Gateway:environment:xserver-production`,
Auth Keys Write, and only `tag:rcg-xserver-ci`. It must not match a different
repository, environment, or wildcard. In the protected GitHub environment,
configure `XSERVER_TAILNET_IP`, `XSERVER_TAILSCALE_CLIENT_ID`, and
`XSERVER_TAILSCALE_AUDIENCE`, then set `XSERVER_SSH_TRANSPORT=tailnet` as the
final opt-in. Leave the independently verified public host identity and
`XSERVER_SSH_HOST_KEY` unchanged: SSH uses the original pin even when the
connection uses a private address. The runner does not accept Tailnet DNS
or advertised subnet routes. Partial Tailnet configuration fails closed
instead of falling back to the public IP. Start with `operation=preflight`.

## 6. First deployment

Merge a fully green pull request to `main`, copy its full 40-character commit
SHA, and dispatch `XServer production deploy` with `operation=preflight` to
check runner-to-VPS SSH, runtime file permissions, Docker access, and the
rollback baseline without uploading the release or changing services. Use
`operation=deploy` only after acceptance and an approved takeover. Supply
the exact signed `image_ref` (`ghcr.io/radium0090/compute-gateway:vX.Y.Z@sha256:…`)
used in acceptance. For a rehearsal before deployment, use the
[Office acceptance runbook](xserver-office-acceptance.md). The production
workflow will neither accept a tag alone nor build an image on the VPS.

For an agent pilot, save the
[offline failover report](agent-failover-report.md) from that commit's CI run
before dispatching. It is a regression baseline, not evidence that the
VPS, production credentials or upstream models are working.

The workflow checks the signed tag and release workflow provenance before SSH,
and rejects a deployment commit that changes the release provider policy or
database migrations. It uploads the archive, pulls the verified image for both
Gateway and migrations, validates the runtime configuration, starts the stack,
and verifies both HTTPS hosts plus readiness. Each release records its exact
image reference in a non-secret `.deployment.env` file so an automatic rollback
restores the previous application image instead of reusing the failed one. A
second verification runs from the GitHub-hosted runner and proves that public
DNS, TLS, the product site, the AI Office preview and its stylesheet, Console,
legal pages, security headers, and health routes work from outside the VPS
while `/metrics` remains unavailable.

This workflow refuses to take over a running Gateway that has no managed
`current/.deployment.env` record. For an existing manually started private
deployment, first identify the active Compose files from container labels,
preserve its exact image and runtime config, back up PostgreSQL, and record a
rollback that restores its **private** ingress and resource limits. Do not point
`current` at an arbitrary source directory to bypass this safeguard. A shared
host resource override named `shared/compose.shared-host.yaml`, when present,
is included on deploy and managed rollback. Keep it free of credential values
and do not use it to publish additional ports.

For the manually started private deployment, the read-only preflight can
validate an observed, root-owned local predecessor record at
`/var/lib/rax-gateway-deploy/private-predecessor.json`. It binds the actual
running container IDs, image IDs, and profile checksums to the accepted
candidate. A verified legacy predecessor is not a managed `current` release;
the public deploy path still refuses to take over without a separate
approved transition.

### Controlled production verification before DNS

After the protected `preflight` passes, `operation=private-canary` is a
separate approval. It verifies the same signed digest, requires the recorded
legacy private predecessor, and uses the actual production database and
Redis. It applies the signed migration without recreating the datastore or
collector containers, then changes **only** the Gateway container. Caddy
stays private. The Gateway publishes only `127.0.0.1:18194` and points Console
verification links to this VPS's `https://<node>.<tailnet>.ts.net:10000`.
Provide that exact `private_origin` input. Normal registrations are enabled
inside this restricted Console only; the shared production environment
still has public registration disabled. No DNS or production `current`
pointer changes during the canary.

After readiness succeeds, route the private operator entry to the new port;
do not expose that whole port through a public tunnel. A real Telegram
verification must publish only the authenticated webhook handler under
its own ingress. Keep existing AI Office listeners unchanged. Use the
same ordinary-customer path, verified email, and operator approval for the
test tenant. Do not put the BotFather token in Console or in Actions.

If the canary fails after replacement, it attempts to restore only the old
Gateway from the observed private predecessor. To request the same check or
explicit restore from the reviewed release directory, use
`bash scripts/xserver-legacy-gateway-rollback.sh check /opt/rax-compute-gateway`
or replace `check` with `restore` during an approved window. Restore refuses
an unrelated running image, a public Gateway, or changed legacy artifacts.
The signed additive migration is not reversed by restarting the older
Gateway. Database recovery remains a separate, explicit operator action.

## 7. Bootstrap the operator

Open an SSH session to the host and pass a temporary password over standard
input. Do not include it in the command line:

```bash
cd /opt/rax-compute-gateway/current
read -rsp 'Temporary admin password: ' RCG_ADMIN_TEMPORARY_PASSWORD
printf '\n'
printf '%s\n' "$RCG_ADMIN_TEMPORARY_PASSWORD" |
  docker compose --env-file /opt/rax-compute-gateway/shared/production.env \
    -f docker-compose.yml -f deploy/xserver/compose.yaml run --rm -T gateway \
    admins create --email owner@example.com --display-name 'RAX Operator'
unset RCG_ADMIN_TEMPORARY_PASSWORD
```

Sign in through the API host `/admin/` and replace the temporary password
immediately.

## 8. Acceptance and opening registration

Confirm:

- product site, `/health/live`, and `/health/ready` return over HTTPS;
- `/ai-office` is clearly labeled as a simulation and its demo works without
  account creation or upstream requests; a synthetic inquiry reaches the
  existing operator inbox while public registration is still disabled;
- `/metrics` and datastore ports are not public;
- operator login, password change, customer approval, and inquiry workflow;
- customer registration, email verification, reset, key creation, API call,
  key revocation, and suspension using `docs/customer-console.md`;
- normal and streaming calls for every enabled provider alias;
- pilot-specific response and failover checks, with controlled failures
  exercised in an isolated environment rather than on the public service;
- container restart preserves PostgreSQL state and invalidates no valid keys.

Only then change `RCG_CONSOLE_REGISTRATION_ENABLED=true` and redeploy.

Do not treat the VPS region, IP address, or working credentials as permission
to offer an upstream model to a customer. Check each provider's current
eligibility requirements for the customer, their users, and the service
being offered. For Claude, review Anthropic's
[Supported Regions Policy](https://www.anthropic.com/legal/supported-regions)
and [Commercial Terms](https://www.anthropic.com/legal/commercial-terms)
before enabling it for a managed customer. A provider that is not approved
for a pilot must not appear in that pilot's fallback routes.

## 9. Recovery baseline

Before accepting paid customer data, add encrypted off-host PostgreSQL backups
and prove a disposable restore. Until then, take a manual pre-deployment dump
and keep it outside the Docker volume. Record the deployed commit and runtime
configuration version; never store secret values in the record.
