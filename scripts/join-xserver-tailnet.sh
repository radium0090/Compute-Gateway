#!/usr/bin/env bash
set -Eeuo pipefail
set +x # Do not trace GitHub's OIDC authorization header or JWT.
umask 077

fail() { printf 'XServer Tailnet: %s\n' "$1" >&2; exit 1; }

[[ "${RUNNER_OS:-}" == Linux && "${RUNNER_ARCH:-}" == X64 ]] || fail 'expected the GitHub-hosted Linux X64 runner'
[[ "${RUNNER_TEMP:-}" =~ ^/[A-Za-z0-9._/-]+$ && -d "$RUNNER_TEMP" ]] || fail 'missing runner temporary directory'

work="$RUNNER_TEMP/rcg-xserver-tailnet"
socket="$work/tailscaled.sock"
unit=rcg-xserver-tailnet.service
package=tailscale_1.104.4_amd64
sha256=624ea093d47d62cf56f17b8332d74b8decda4a1faa610ebc60a1de334b2b3dc9
bin="$work/$package/tailscale"

if [[ "${1:-}" == leave ]]; then
  if sudo systemctl is-active --quiet "$unit"; then
    if [[ -S "$socket" && -x "$bin" ]]; then
      sudo "$bin" --socket="$socket" logout >/dev/null 2>&1 || true
    fi
    sudo systemctl stop "$unit"
  fi
  exit 0
fi
[[ "${1:-}" == join ]] || fail 'choose join or leave'

client_id="${XSERVER_TAILSCALE_CLIENT_ID:-}"
audience="${XSERVER_TAILSCALE_AUDIENCE:-}"
request_url="${ACTIONS_ID_TOKEN_REQUEST_URL:-}"
request_token="${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}"
unset ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN
[[ "$client_id" =~ ^[A-Za-z0-9_-]+$ && "$audience" == "api.tailscale.com/$client_id" ]] || fail 'expected the generated Tailscale OIDC audience'
[[ "$request_url" =~ ^https://[a-z0-9.-]+\.actions\.githubusercontent\.com/ ]] || fail 'invalid GitHub OIDC request URL'
[[ "$request_token" =~ ^[A-Za-z0-9._~+/-]+=*$ ]] || fail 'missing GitHub OIDC request credential'
mkdir -m 0700 "$work"

# The vendor Action injects --accept-routes before user arguments. Use the same
# pinned binary directly so the runner never accepts advertised routes or DNS.
archive="$work/tailscale.tgz"
curl -q --fail --silent --show-error --proto '=https' --max-time 90 \
  --output "$archive" "https://pkgs.tailscale.com/stable/$package.tgz"
printf '%s  %s\n' "$sha256" "$archive" | sha256sum --check --status || fail 'Tailscale archive checksum mismatch'
tar -xzf "$archive" --directory "$work" "$package/tailscale" "$package/tailscaled"

oidc_file="$work/id-token"
trap 'rm -f -- "$oidc_file"' EXIT
printf 'header = "Authorization: Bearer %s"\n' "$request_token" | \
  curl -q --config - --get --fail --silent --show-error --proto '=https' --max-time 15 \
    --data-urlencode "audience=$audience" "$request_url" | \
  jq -erj '.value | strings | select(test("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$"))' > "$oidc_file"
unset request_token

sudo systemd-run --quiet --collect --unit="$unit" "$work/$package/tailscaled" \
  --state=mem: --socket="$socket" --tun=tailscale0
for (( attempt=0; attempt<50; attempt++ )); do
  [[ ! -S "$socket" ]] || break
  sleep 0.2
done
[[ -S "$socket" ]] || fail 'the dedicated Tailscale daemon did not start'

# Pass only the path, not the JWT, on the command line. The node requests the
# same ephemeral/preauthorized settings as the pinned upstream action.
sudo "$bin" --socket="$socket" up --timeout=60s \
  --client-id="$client_id?preauthorized=true&ephemeral=true" --id-token="file:$oidc_file" \
  --hostname="rcg-xserver-ci-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}" \
  --advertise-tags=tag:rcg-xserver-ci --accept-routes=false --accept-dns=false --ssh=false --shields-up
sudo "$bin" --socket="$socket" status --json | \
  jq -e '.BackendState == "Running" and .Self.Tags == ["tag:rcg-xserver-ci"]' >/dev/null || fail 'unexpected deployment node identity'
sudo "$bin" --socket="$socket" debug prefs | \
  jq -e '.RouteAll == false and .CorpDNS == false and .RunSSH == false and .ShieldsUp == true' >/dev/null || fail 'unexpected deployment node network settings'
