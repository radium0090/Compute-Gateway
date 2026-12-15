#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() { printf 'XServer SSH transport: %s\n' "$1" >&2; exit 1; }

operation="${1:-}"
transport="${XSERVER_SSH_TRANSPORT:-}"
host="${XSERVER_HOST:-}"
user="${XSERVER_SSH_USER:-}"
endpoint="${XSERVER_TAILNET_IP:-}"
[[ "$operation" == validate || "$operation" == configure ]] || fail 'choose validate or configure'
[[ "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || fail 'invalid pinned SSH host name'
[[ "$user" =~ ^[a-z_][a-z0-9_-]{0,31}$ && "$user" != root ]] || fail 'expected a non-root deployment account'

[[ "$transport" == tailnet ]] || fail 'private SSH requires explicit Tailnet opt-in; public SSH is not a fallback'
[[ "$endpoint" =~ ^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$ ]] || fail 'expected an IPv4 address in the Tailscale range'
(( BASH_REMATCH[2] <= 255 && BASH_REMATCH[3] <= 255 )) || fail 'invalid tailnet IPv4 address'
[[ -n "${XSERVER_TAILSCALE_CLIENT_ID:-}" && -n "${XSERVER_TAILSCALE_AUDIENCE:-}" ]] || fail 'tailnet transport requires both OIDC settings'

[[ "$operation" == configure ]] || exit 0
[[ -n "${SSH_PRIVATE_KEY:-}" && -n "${SSH_HOST_KEY:-}" ]] || fail 'missing SSH identity or pinned host key'
ip -j -4 route get "$endpoint" | jq -e --arg end "$endpoint" \
  'length == 1 and .[0].dst == $end and .[0].dev == "tailscale0"' >/dev/null || fail 'the selected VPS address does not route via tailscale0'

directory="${2:-${HOME}/.ssh}"
[[ "$directory" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail 'invalid local SSH configuration directory'
install -d -m 0700 "$directory"
printf '%s\n' "$SSH_PRIVATE_KEY" > "${directory}/xserver_deploy"
printf '%s\n' "$SSH_HOST_KEY" > "${directory}/xserver_known_hosts"
ssh-keygen -y -f "${directory}/xserver_deploy" >/dev/null
ssh-keygen -F "$host" -f "${directory}/xserver_known_hosts" >/dev/null || fail 'known_hosts does not contain the original verified host key alias'

# The address can change to a private IP. The trusted identity must not.
{
  printf 'Host rax-xserver-target\n'
  printf '  HostName %s\n  HostKeyAlias %s\n  User %s\n' "$endpoint" "$host" "$user"
  printf '  Port 22\n  AddressFamily inet\n  BindInterface tailscale0\n'
  printf '  IdentityFile %s/xserver_deploy\n' "$directory"
  printf '  UserKnownHostsFile %s/xserver_known_hosts\n' "$directory"
  printf '  GlobalKnownHostsFile /dev/null\n'
  printf '  BatchMode yes\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n  ConnectTimeout 10\n'
  printf '  UpdateHostKeys no\n  ProxyCommand none\n  ProxyJump none\n  ClearAllForwardings yes\n'
} > "${directory}/xserver_config"
