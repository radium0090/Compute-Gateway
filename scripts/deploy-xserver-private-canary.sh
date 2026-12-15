#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

root="${RCG_DEPLOY_PATH:-}"
commit="${RCG_COMMIT_SHA:-}"
source_sha="${RCG_IMAGE_SOURCE_SHA:-}"
image="${RCG_IMAGE_REF:-}"
origin="${RCG_PRIVATE_CANARY_ORIGIN:-}"
fail() { printf 'XServer private canary: %s\n' "$1" >&2; exit 1; }

[[ "$root" =~ ^/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$ ]] || fail 'invalid deploy path'
[[ "$commit" =~ ^[0-9a-f]{40}$ && "$source_sha" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid deployment or signed source commit'
[[ "$image" =~ ^ghcr\.io/radium0090/compute-gateway:(v[0-9]+\.[0-9]+\.[0-9]+)@sha256:[0-9a-f]{64}$ ]] || fail 'provide the immutable image digest used in acceptance'
version="${BASH_REMATCH[1]}"
[[ "$origin" =~ ^https://[a-z0-9][a-z0-9.-]+\.ts\.net:10000$ ]] || fail 'private Console requires a tailnet HTTPS origin on port 10000'
tailnet_name="$(tailscale status --json | jq -er '.Self.DNSName | rtrimstr(".")')"
[[ "$origin" == "https://${tailnet_name}:10000" ]] || fail 'private origin does not match this VPS tailnet identity'
release="${root}/releases/${commit}"
runtime="${root}/shared/production.env"
[[ "$(readlink -f "$release")" == "$release" && -f "${release}/docker-compose.yml" ]] || fail 'reviewed release assets are missing'
command -v python3 >/dev/null || fail 'Python 3 is required for the private rollback checkpoint'
cd "$release"

exec 9>"${root}/shared/.private-canary.lock"
flock -n 9 || fail 'another private canary operation holds the lock'
baseline="$(bash scripts/verify-xserver-host-preflight.sh "$root" "$image" preflight)"
grep -qx 'rollback_baseline=verified_legacy_private' <<<"$baseline" || fail 'this first canary requires the verified legacy private baseline'
bash scripts/xserver-legacy-gateway-rollback.sh check "$root"
[[ -z "$(ss -lntH '( sport = :18194 )')" ]] || fail 'the dedicated local canary port is already in use'
awk '/^MemAvailable:/ {exit !($2 >= 786432)}' /proc/meminfo || fail 'insufficient memory available on the shared VPS'
grep -qx 'RCG_CONSOLE_REGISTRATION_ENABLED=false' "$runtime" || fail 'public registration must stay off in the shared runtime'

if [[ -e .env || -L .env ]]; then
  [[ -L .env && "$(readlink -f .env)" == "$runtime" ]] || fail 'the release runtime link points elsewhere'
else
  ln -s "$runtime" .env
fi

secret_file="${release}/.private-canary-webhook-secret"
if [[ ! -e "$secret_file" && ! -L "$secret_file" ]]; then
  (set -o noclobber; openssl rand -hex 32 > "$secret_file")
fi
[[ -f "$secret_file" && ! -L "$secret_file" && "$(stat -c '%a:%u' "$secret_file")" == "600:$(id -u)" ]] || fail 'private webhook secret has invalid ownership or permissions'
read -r RCG_PRIVATE_CANARY_WEBHOOK_SECRET < "$secret_file"
[[ "$RCG_PRIVATE_CANARY_WEBHOOK_SECRET" =~ ^[a-f0-9]{64}$ ]] || fail 'private webhook secret is malformed'
export RCG_PRIVATE_CANARY_WEBHOOK_SECRET
export RCG_PRIVATE_CANARY_ORIGIN="$origin" RCG_PRIVATE_CANARY_VERSION="$version" RCG_PRIVATE_CANARY_SOURCE_SHA="$source_sha" RCG_IMAGE="$image"

profiles=(-f docker-compose.yml -f deploy/xserver/compose.yaml)
if [[ -f "${root}/shared/compose.shared-host.yaml" ]]; then profiles+=(-f "${root}/shared/compose.shared-host.yaml"); fi
profiles+=(-f deploy/xserver/private-canary.compose.yaml)
compose() { docker compose --project-directory "$release" --env-file "$runtime" "${profiles[@]}" "$@"; }

compose config --no-env-resolution --format json | jq -e --arg image "$image" --arg origin "$origin" '
  .name=="rax-compute-gateway-production" and
  .services.gateway.image==$image and .services.migrate.image==$image and
  (.services.gateway.ports|length)==1 and
  (.services.gateway.ports[0] | .host_ip=="127.0.0.1" and .published=="18194" and .target==8080) and
  ((.services.caddy.ports//[])|length)==0 and
  ((.services.postgres.ports//[])|length)==0 and
  ((.services.redis.ports//[])|length)==0 and
  (.services.gateway.networks|keys)==["default","gateway-egress"] and
  .services.gateway.networks["gateway-egress"].gw_priority==1 and
  .networks["gateway-egress"].driver_opts["com.docker.network.driver.mtu"]=="1400" and
  .services.gateway.environment.RCG_CONSOLE_ORIGIN==$origin and
  .services.gateway.environment.RCG_CONSOLE_REGISTRATION_ENABLED=="true"
' >/dev/null || fail 'resolved canary configuration is not the approved private topology'

compose pull gateway
[[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.version"}}' "$image")" == "${source_sha} ${version}" ]] || fail 'pulled artifact labels differ from the signed release'
compose run --rm --no-deps -T --pull never gateway --check-config </dev/null

retain=(rax-compute-gateway-production-postgres-1 rax-compute-gateway-production-redis-1 rax-compute-gateway-production-caddy-1 rax-compute-gateway-production-otel-collector-1)
retained_before="$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "${retain[@]}")"
# The additive production migration runs with the signed image. It uses the
# existing network and DB without recreating any database or routing service.
compose run --rm --no-deps -T --pull never migrate </dev/null

rollback_failed_activation() {
  local status=$?
  trap - EXIT
  if (( status == 0 )); then return; fi
  if [[ "$(docker inspect --format '{{.Config.Image}}' rax-compute-gateway-production-gateway-1 2>/dev/null || true)" == "$image" ]]; then
    if ! bash scripts/xserver-legacy-gateway-rollback.sh restore "$root"; then
      echo 'Canary failed and automatic return to the private predecessor needs operator attention.' >&2
    fi
  fi
  exit "$status"
}
trap rollback_failed_activation EXIT
compose up --detach --no-deps --no-build --pull never --wait --wait-timeout 120 gateway
curl --fail --silent --show-error --max-time 8 http://127.0.0.1:18194/health/ready | jq -e '.status=="ready"' >/dev/null
curl --fail --silent --show-error --max-time 8 http://127.0.0.1:18194/metrics | awk -v v="$version" -v c="$source_sha" '/^rcg_build_info\{/ && index($0,"version=\""v"\"") && index($0,"commit=\""c"\"") {ok=1} END{exit !ok}'
[[ "$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "${retain[@]}")" == "$retained_before" ]] || fail 'a retained data or routing service changed'
[[ ! -e "${root}/current" && ! -L "${root}/current" ]] || fail 'unexpected managed deployment pointer'
python3 -B scripts/xserver-canary-checkpoint.py record "$root" "$commit" "$image" "$source_sha" "$origin"
trap - EXIT
echo 'private_canary_ready=127.0.0.1:18194; no_public_ports_or_dns_changed'
