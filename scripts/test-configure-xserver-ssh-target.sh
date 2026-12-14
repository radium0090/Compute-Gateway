#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
target="${script_dir}/configure-xserver-ssh-target.sh"
fixture="$(mktemp -d)"
cleanup() {
  local file
  for file in fixture fixture.pub xserver_deploy xserver_known_hosts xserver_config; do
    if [[ -f "${fixture}/${file}" ]]; then unlink "${fixture}/${file}"; fi
  done
  rmdir "$fixture"
}
trap cleanup EXIT

export XSERVER_HOST=192.0.2.10 XSERVER_SSH_USER=raxdeploy
export XSERVER_SSH_TRANSPORT=direct XSERVER_TAILNET_IP= XSERVER_TAILSCALE_CLIENT_ID= XSERVER_TAILSCALE_AUDIENCE=
ssh-keygen -q -t ed25519 -N '' -f "${fixture}/fixture"
export SSH_PRIVATE_KEY="$(<"${fixture}/fixture")"
export SSH_HOST_KEY="${XSERVER_HOST} $(<"${fixture}/fixture.pub")"

assert_route() {
  local expected="$1" config
  bash "$target" configure "$fixture"
  config="$(ssh -G -F "${fixture}/xserver_config" rax-xserver-target 2>/dev/null)"
  grep -qxF "hostname ${expected}" <<<"$config"
  grep -qxF "hostkeyalias ${XSERVER_HOST}" <<<"$config"
  grep -qxF 'user raxdeploy' <<<"$config"
  grep -qxF 'stricthostkeychecking true' <<<"$config"
  grep -qxF 'identitiesonly yes' <<<"$config"
}

assert_route 192.0.2.10
export XSERVER_SSH_TRANSPORT=tailnet XSERVER_TAILNET_IP=100.115.55.18
if bash "$target" validate >/dev/null 2>&1; then
  echo 'Invalid: missing OIDC settings accepted.' >&2
  exit 1
fi
export XSERVER_TAILSCALE_CLIENT_ID=synthetic-client-id XSERVER_TAILSCALE_AUDIENCE=synthetic-audience
assert_route 100.115.55.18
for wrong_ip in 100.128.0.1 100.64.256.1 192.0.2.10; do
  if XSERVER_TAILNET_IP="$wrong_ip" bash "$target" validate >/dev/null 2>&1; then
    echo 'Invalid: a non-Tailnet endpoint was accepted.' >&2
    exit 1
  fi
done
if SSH_HOST_KEY="192.0.2.99 $(<"${fixture}/fixture.pub")" bash "$target" configure "$fixture" >/dev/null 2>&1; then
  echo 'Invalid: an unrelated public host pin was accepted.' >&2
  exit 1
fi
echo 'XServer SSH transport tests passed'
