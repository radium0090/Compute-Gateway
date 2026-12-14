#!/usr/bin/env bash
set -Eeuo pipefail

root="${1:-}"
image="${2:-}"
operation="${3:-}"
project=rax-compute-gateway-production

fail() {
  printf 'XServer host preflight: %s\n' "$1" >&2
  exit 1
}

[[ "$root" =~ ^/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$ ]] || fail 'invalid deploy path'
[[ "$operation" == preflight || "$operation" == deploy ]] || fail 'invalid operation'
[[ "$image" =~ ^ghcr\.io/radium0090/compute-gateway:v[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$ ]] || fail 'invalid release image'
[[ "$(id -u)" != 0 ]] || fail 'production automation must use the non-root deploy account'
[[ -d "${root}/releases" && -w "${root}/releases" ]] || fail 'releases directory is not writable'
runtime="${root}/shared/production.env"
[[ -f "$runtime" && -r "$runtime" && "$(stat -c %a "$runtime")" == 600 ]] || fail 'shared runtime environment is not readable with mode 0600'
docker compose version >/dev/null
docker info --format '{{.ServerVersion}}' >/dev/null

running_id="$(docker ps -q --filter "label=com.docker.compose.project=${project}" --filter label=com.docker.compose.service=gateway)"
if [[ -z "$running_id" ]]; then
  [[ ! -e "${root}/current" && ! -L "${root}/current" ]] || fail 'recorded Gateway is not running'
  [[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=${project}")" ]] || fail 'production project exists but Gateway is not running'
  echo 'rollback_baseline=fresh_install'
elif [[ -L "${root}/current" ]]; then
  previous="$(readlink -f "${root}/current")"
  working_dir="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$running_id")"
  running_image="$(docker inspect --format '{{.Config.Image}}' "$running_id")"
  [[ "$previous" == "${root}/releases/"* && "$previous" == "$working_dir" ]] || fail 'running Gateway is not the managed current release'
  grep -qxF "RCG_IMAGE=${running_image}" "${previous}/.deployment.env" || fail 'managed rollback image does not match the running Gateway'
  echo 'rollback_baseline=managed'
else
  record=/var/lib/rax-gateway-deploy/private-predecessor.json
  [[ ! -e "${root}/current" && -f "$record" && ! -L "$record" && "$(stat -c '%u:%a' "$record")" == 0:640 ]] || fail 'no trusted legacy private baseline found'
  config_hash="$(sha256sum "$runtime" | awk '{print $1}')"
  jq -e --arg config "$runtime" --arg hash "$config_hash" --arg image "$image" --arg project "$project" '
    .schema_version==1 and .kind=="observed-legacy-private-predecessor" and
    .project==$project and .candidate_image==$image and
    .runtime_env.path==$config and .runtime_env.sha256==$hash and
    (.services|keys)==["caddy","gateway","postgres","redis"]
  ' "$record" >/dev/null || fail 'legacy baseline does not match the current runtime or candidate'

  for service in gateway caddy postgres redis; do
    saved_id="$(jq -er --arg name "$service" '.services[$name].container_id' "$record")"
    [[ "$saved_id" =~ ^[0-9a-f]{64}$ ]] || fail 'invalid container ID in legacy baseline'
    expected_image="$(jq -er --arg name "$service" '.services[$name].image_id' "$record")"
    image_ref="$(jq -er --arg name "$service" '.services[$name].image' "$record")"
    [[ "$(docker inspect --format '{{.State.Running}} {{.Image}}' "$saved_id")" == "true ${expected_image}" ]] || fail "legacy ${service} was replaced or stopped"
    [[ "$(docker image inspect --format '{{.Id}}' "$image_ref")" == "$expected_image" ]] || fail "legacy ${service} image reference no longer points at the old image"
    [[ "$(docker inspect --format '{{json .HostConfig.PortBindings}}' "$saved_id" | jq -c '. // {}')" == '{}' ]] || fail "legacy ${service} is no longer private"
    profiles="$(jq -er --arg name "$service" '.services[$name].profile_checksums[] | [.path,.sha256] | @tsv' "$record")"
    while IFS=$'\t' read -r profile checksum; do
      [[ "$profile" == "${root}/"* && "$checksum" =~ ^[0-9a-f]{64}$ ]] || fail 'invalid profile checksum entry'
      [[ "$(sha256sum "$profile" | awk '{print $1}')" == "$checksum" ]] || fail 'a saved Compose profile changed'
    done <<<"$profiles"
  done
  echo 'rollback_baseline=verified_legacy_private'
  # A true preflight can inspect a legacy baseline without manufacturing a
  # `current` symlink. The regular public deployment must still not adopt it.
  [[ "$operation" == preflight ]] || fail 'first promotion requires the separate legacy takeover procedure'
fi

echo 'ssh_and_docker_access=ok'
echo 'host_preflight=passed; no_release_files_uploaded; no_services_changed'
