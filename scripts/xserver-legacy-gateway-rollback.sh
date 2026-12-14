#!/usr/bin/env bash
set -Eeuo pipefail

operation="${1:-}"
root="${2:-}"
record=/var/lib/rax-gateway-deploy/private-predecessor.json
project=rax-compute-gateway-production

fail() {
  printf 'XServer legacy Gateway rollback: %s\n' "$1" >&2
  exit 1
}

[[ "$operation" == check || "$operation" == restore ]] || fail 'choose check or restore'
[[ "$root" =~ ^/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$ ]] || fail 'invalid deploy path'
[[ ! -e "${root}/current" && ! -L "${root}/current" ]] || fail 'the deployment already has a managed current release'
[[ -f "$record" && ! -L "$record" && "$(stat -c '%u:%a' "$record")" == 0:640 ]] || fail 'no trusted legacy predecessor record'
runtime="${root}/shared/production.env"
[[ -f "$runtime" && "$(stat -c %a "$runtime")" == 600 ]] || fail 'private runtime configuration is unavailable'

config_hash="$(sha256sum "$runtime" | awk '{print $1}')"
jq -e --arg project "$project" --arg env "$runtime" --arg hash "$config_hash" '
  .schema_version==1 and .kind=="observed-legacy-private-predecessor" and
  .project==$project and .runtime_env.path==$env and .runtime_env.sha256==$hash
' "$record" >/dev/null || fail 'legacy predecessor does not match the current runtime'

legacy_dir="$(jq -er .services.gateway.working_dir "$record")"
legacy_image="$(jq -er .services.gateway.image "$record")"
legacy_id="$(jq -er .services.gateway.image_id "$record")"
candidate_image="$(jq -er .candidate_image "$record")"
[[ "$legacy_dir" == "${root}/releases/"* && "$legacy_dir" == "$(readlink -f "$legacy_dir")" ]] || fail 'invalid predecessor directory'
[[ "$(readlink -f "$legacy_dir/.env")" == "$runtime" ]] || fail 'the predecessor runtime link changed'
[[ "$legacy_id" =~ ^sha256:[0-9a-f]{64}$ && "$(docker image inspect --format '{{.Id}}' "$legacy_image")" == "$legacy_id" ]] || fail 'old Gateway image is not available locally'
[[ "$candidate_image" =~ ^ghcr\.io/radium0090/compute-gateway:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$ ]] || fail 'invalid candidate image in predecessor record'

profile_rows="$(jq -er '.services.gateway.profile_checksums[] | [.path,.sha256] | @tsv' "$record")"
profiles=()
while IFS=$'\t' read -r profile expected; do
  [[ "$profile" == "${root}/"* && "$profile" == "$(readlink -f "$profile")" ]] || fail 'invalid old Compose file'
  [[ "$expected" =~ ^[0-9a-f]{64}$ && "$(sha256sum "$profile" | awk '{print $1}')" == "$expected" ]] || fail 'old Compose configuration changed'
  profiles+=(-f "$profile")
done <<<"$profile_rows"

legacy_compose() (
  cd "$legacy_dir"
  env -i PATH="$PATH" HOME="$HOME" RCG_IMAGE="$legacy_image" docker compose \
    --project-directory "$legacy_dir" --env-file "$runtime" "${profiles[@]}" "$@"
)

legacy_compose config --no-env-resolution --format json | jq -e --arg project "$project" --arg image "$legacy_image" '
  .name==$project and .services.gateway.image==$image and
  ((.services.gateway.ports//[])|length)==0 and ((.services.caddy.ports//[])|length)==0
' >/dev/null || fail 'old Gateway configuration no longer renders as private'

if [[ "$operation" == check ]]; then
  echo 'legacy_gateway_rollback=verified_private_config; no_services_changed'
  exit 0
fi

# An explicit restore applies only to the currently running private canary.
# The old PSQL/Redis and Caddy must still be the same containers.
retained=()
for service in postgres redis caddy; do
  old_id="$(jq -er --arg name "$service" '.services[$name].container_id' "$record")"
  [[ "$old_id" =~ ^[a-f0-9]{64}$ ]] || fail 'invalid retained service ID'
  [[ "$(docker inspect --format '{{.Id}} {{.State.Running}}' "${project}-${service}-1")" == "${old_id} true" ]] || fail "${service} is not the retained legacy service"
  retained+=("${project}-${service}-1")
done
retained_before="$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "${retained[@]}")"
gateway="${project}-gateway-1"
[[ "$(docker inspect --format '{{.Config.Image}}' "$gateway")" == "$candidate_image" ]] || fail 'running Gateway is not the recorded private candidate'
docker inspect --format '{{json .HostConfig.PortBindings}}' "$gateway" | jq -e '
  .=={"8080/tcp":[{"HostIp":"127.0.0.1","HostPort":"18194"}]}
' >/dev/null || fail 'the running candidate is not bound to the operator-only port'

legacy_compose up --detach --no-deps --no-build --pull never --wait --wait-timeout 120 gateway
[[ "$(docker inspect --format '{{.Image}} {{.State.Health.Status}}' "$gateway")" == "${legacy_id} healthy" ]] || fail 'legacy Gateway did not return to a healthy state'
docker inspect --format '{{json .HostConfig.PortBindings}}' "$gateway" | jq -e '(.//{})=={}' >/dev/null || fail 'legacy Gateway exposed a host port'
[[ "$(docker inspect --format '{{.Id}} {{.State.StartedAt}}' "${retained[@]}")" == "$retained_before" ]] || fail 'a retained service changed during rollback'
echo 'legacy_gateway_rollback=restored; retained_services_unchanged'
