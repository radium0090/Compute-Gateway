#!/usr/bin/env bash
set -Eeuo pipefail

required_environment=(
  RCG_COMMIT_SHA
  RCG_DEPLOY_PATH
  RCG_API_HOST
  RCG_SITE_HOST
  RCG_IMAGE_REF
  RCG_IMAGE_SOURCE_SHA
)
for name in "${required_environment[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing XServer deployment variable: ${name}" >&2
    exit 1
  fi
done

if [[ ! "$RCG_COMMIT_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'RCG_COMMIT_SHA must be a full lowercase Git SHA.' >&2
  exit 1
fi
if [[ ! "$RCG_IMAGE_REF" =~ ^ghcr\.io/radium0090/compute-gateway:(v[0-9]+\.[0-9]+\.[0-9]+)@sha256:[0-9a-f]{64}$ ]]; then
  echo 'RCG_IMAGE_REF must identify an immutable RAX release image.' >&2
  exit 1
fi
release_version="${BASH_REMATCH[1]}"
if [[ ! "$RCG_IMAGE_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo 'RCG_IMAGE_SOURCE_SHA must identify the verified release commit.' >&2
  exit 1
fi
if [[ ! "$RCG_DEPLOY_PATH" =~ ^/opt/[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$ ]]; then
  echo 'RCG_DEPLOY_PATH must be a normalized path below /opt.' >&2
  exit 1
fi
for host in "$RCG_API_HOST" "$RCG_SITE_HOST"; do
  if [[ ! "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]; then
    echo 'XServer public hosts must be normalized DNS names.' >&2
    exit 1
  fi
done

for command in curl docker jq python3 ip ss; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "Required XServer command is unavailable: ${command}" >&2
    exit 1
  fi
done

release_root="${RCG_DEPLOY_PATH}/releases/${RCG_COMMIT_SHA}"
shared_root="${RCG_DEPLOY_PATH}/shared"
runtime_environment="${shared_root}/production.env"
deployment_record="${shared_root}/production-deployment.env"
release_environment="${release_root}/.deployment.env"
shared_host_override="${shared_root}/compose.shared-host.yaml"
if [[ ! -f "${release_root}/docker-compose.yml" ]]; then
  echo 'The uploaded release is incomplete.' >&2
  exit 1
fi
if [[ ! -f "$runtime_environment" ]]; then
  echo "Create ${runtime_environment} before the first deployment." >&2
  exit 1
fi
if [[ "$(stat -c '%a' "$runtime_environment")" != 600 ]]; then
  echo 'The production environment file must have mode 0600.' >&2
  exit 1
fi

previous_release=''
verification_phase=staged
public_signup=false
previous_ingress=''
if [[ -L "${RCG_DEPLOY_PATH}/current" ]]; then
  previous_release="$(readlink -f "${RCG_DEPLOY_PATH}/current")"
fi
running_gateway="$(docker ps -q \
  --filter label=com.docker.compose.project=rax-compute-gateway-production \
  --filter label=com.docker.compose.service=gateway)"
if [[ -n "$running_gateway" ]]; then
  running_release="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$running_gateway")"
  if [[ -z "$previous_release" || "$running_release" != "$previous_release" || ! -f "${previous_release}/.deployment.env" ]]; then
    echo 'An existing XServer deployment has no managed rollback record. Preserve its actual Compose profiles and establish a rollback baseline before promotion.' >&2
    exit 1
  fi
  running_signup="$(docker inspect --format '{{range .Config.Env}}{{if eq (index (split . "=") 0) "RCG_CONSOLE_REGISTRATION_ENABLED"}}{{println .}}{{end}}{{end}}' "$running_gateway")"
  previous_env="${previous_release}/.deployment.env"
  if grep -qxF 'RCG_XSERVER_PUBLIC_SIGNUP=true' "$previous_env"; then
    if [[ "$running_signup" != RCG_CONSOLE_REGISTRATION_ENABLED=true ]] ||
       ! grep -qxF 'RCG_XSERVER_PUBLIC_OFFICE=true' "$previous_env" ||
       [[ "$previous_release" == "$release_root" ]]; then
      echo 'Public upgrades require a matching managed Office release and a distinct target directory.' >&2
      exit 1
    fi
    previous_ingress="$(sed -n 's/^RCG_XSERVER_INGRESS_IPV4=//p' "$previous_env")"
    if [[ ! "$previous_ingress" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo 'The existing public listener must identify a single IPv4 address.' >&2
      exit 1
    fi
    # A public image/edge update does not change Compose topology or model policy.
    for profile in docker-compose.yml deploy/xserver/compose.yaml \
        deploy/xserver/public-office.compose.yaml \
        deploy/compose/rax-compute-gateway.yaml deploy/compose/otel-collector.yaml; do
      if ! cmp -s "${previous_release}/${profile}" "${release_root}/${profile}"; then
        echo "Managed public image upgrades require an unchanged profile: ${profile}" >&2
        exit 1
      fi
    done
    verification_phase=launched
    public_signup=true
  elif [[ -n "$running_signup" && "$running_signup" != RCG_CONSOLE_REGISTRATION_ENABLED=false ]] ||
       grep -qxF 'RCG_XSERVER_PUBLIC_OFFICE=true' "$previous_env"; then
    echo 'Refusing to disable a live signup or Office configuration not recorded as launched.' >&2
    exit 1
  fi
fi

if [[ "$previous_release" == "$release_root" ]] &&
   ! grep -qxF "RCG_IMAGE=${RCG_IMAGE_REF}" "$release_environment"; then
  echo 'Refusing to overwrite the running release rollback image. Use a distinct reviewed deploy commit.' >&2
  exit 1
fi

ln -sfn "$runtime_environment" "${release_root}/.env"
selected_image="$RCG_IMAGE_REF"
umask 077
if [[ "$verification_phase" == launched ]]; then
  previous_secret="${previous_release}/.private-canary-webhook-secret"
  release_secret="${release_root}/.private-canary-webhook-secret"
  if [[ ! -f "$previous_secret" || -L "$previous_secret" || -L "$release_secret" ||
        "$(stat -c '%a:%u' "$previous_secret")" != "600:$(id -u)" ]] ||
     ! grep -qxE '[a-f0-9]{64}' "$previous_secret"; then
    echo 'Refusing to replace an unverified Office webhook configuration.' >&2
    exit 1
  fi
  install -m 0600 "$previous_secret" "$release_secret"
fi
{
  printf 'RCG_IMAGE=%s\nRCG_IMAGE_SOURCE_SHA=%s\nRCG_XSERVER_PUBLIC_SIGNUP=%s\n' \
    "$selected_image" "$RCG_IMAGE_SOURCE_SHA" "$public_signup"
  if [[ "$verification_phase" == launched ]]; then
    printf 'RCG_XSERVER_PUBLIC_OFFICE=true\nRCG_XSERVER_INGRESS_IPV4=%s\n' "$previous_ingress"
  fi
} >"$release_environment"

compose_at() (
  local dir="$1"
  local release_env="$2"
  shift 2
  local profiles=(--file "${dir}/docker-compose.yml" --file "${dir}/deploy/xserver/compose.yaml")
  if [[ -f "$shared_host_override" ]]; then
    profiles+=(--file "$shared_host_override")
  fi
  unset RCG_XSERVER_OFFICE_WEBHOOK_SECRET
  if grep -qxF 'RCG_XSERVER_PUBLIC_OFFICE=true' "$release_env"; then
    local webhook_file="${dir}/.private-canary-webhook-secret"
    [[ -f "$webhook_file" && ! -L "$webhook_file" && "$(stat -c '%a:%u' "$webhook_file")" == "600:$(id -u)" ]] || return 1
    read -r RCG_XSERVER_OFFICE_WEBHOOK_SECRET < "$webhook_file"
    [[ "$RCG_XSERVER_OFFICE_WEBHOOK_SECRET" =~ ^[a-f0-9]{64}$ ]] || return 1
    export RCG_XSERVER_OFFICE_WEBHOOK_SECRET
    profiles+=(--file "${dir}/deploy/xserver/public-office.compose.yaml")
  fi
  env -u RCG_IMAGE_SOURCE_SHA -u RCG_XSERVER_PUBLIC_SIGNUP -u RCG_XSERVER_INGRESS_IPV4 docker compose \
    --project-directory "$dir" \
    --env-file "$runtime_environment" \
    --env-file "$release_env" \
    "${profiles[@]}" \
    "$@"
)

compose() {
  compose_at "$release_root" "$release_environment" "$@"
}

rollback_on_error() {
  local status=$?
  trap - EXIT
  if (( status == 0 )); then
    return
  fi
  local previous_release_environment="${previous_release}/.deployment.env"
  local scope=()
  if [[ "$verification_phase" == launched ]]; then
    scope=(--no-deps gateway caddy)
  fi
  if [[ -n "$previous_release" && -f "${previous_release}/docker-compose.yml" && -f "$previous_release_environment" ]]; then
    compose_at "$previous_release" "$previous_release_environment" \
      up --detach --no-build --pull never --wait --wait-timeout 240 "${scope[@]}" ||
      echo 'Could not restore the previous managed release; operator attention is required.' >&2
  fi
  compose logs --tail 120 gateway caddy >&2 || true
  exit "$status"
}
if ! compose config --no-env-resolution --format json | jq -e --arg image "$selected_image" \
    --arg source "$RCG_IMAGE_SOURCE_SHA" --arg signup "$public_signup" '
  .name == "rax-compute-gateway-production" and
  .services.gateway.image == $image and .services.migrate.image == $image and
  .services.gateway.environment.RCG_CONSOLE_REGISTRATION_ENABLED == $signup and
  ($signup == "false" or (
    .services.gateway.environment.RCG_OFFICE_TRIAL_ENABLED == "true" and
    (.services.gateway.environment.RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET | test("^[a-f0-9]{64}$"))
  )) and
  .services.caddy.environment.RCG_XSERVER_RELEASE_SOURCE_SHA == $source
' >/dev/null; then
  echo 'The resolved public profile does not preserve the expected signup and Office settings.' >&2
  exit 1
fi

# Resolve publication exactly as Compose will apply it. Never let a wildcard
# listener win a race against an existing Tailscale or co-hosted service.
ingress_ip="$(compose config --no-env-resolution --format json |
  jq -ce '.services.caddy.ports' |
  python3 -B "${release_root}/scripts/verify-xserver-public-ingress.py")"
if [[ "$verification_phase" == launched && "$ingress_ip" != "$previous_ingress" ]]; then
  echo 'A managed public upgrade cannot move the listener.' >&2
  exit 1
fi

compose pull gateway
if [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$selected_image")" != "$RCG_IMAGE_SOURCE_SHA" ]] ||
   [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$selected_image")" != "$release_version" ]]; then
  echo 'Pulled image labels do not match the verified release revision and version.' >&2
  exit 1
fi

compose run --rm --no-deps -T --pull never gateway --check-config </dev/null

if [[ "$verification_phase" == launched ]]; then
  # Migrations must remain compatible with the preceding image so the running
  # Gateway can serve during migration and can be restored without data loss.
  # The migration CLI validates shared production.env but does not get the
  # gateway-only Office model or Telegram profile. Disable these dependent
  # features only for the one-shot migration, never for the live Gateway.
  compose run --rm --no-deps -T --pull never \
    -e RCG_OFFICE_MAIL_WATCH_ENABLED=false \
    -e RCG_OFFICE_GMAIL_ENABLED=false \
    -e RCG_OFFICE_CONVERSATION_ENABLED=false \
    -e RCG_OFFICE_TELEGRAM_CHAT_ENABLED=false \
    -e RCG_OFFICE_CHAT_HISTORY_ENABLED=false \
    -e RCG_OFFICE_BACKGROUND_TASKS_ENABLED=false \
    -e RCG_OFFICE_WORKFLOW_ENABLED=false \
    migrate </dev/null
fi

# A failed read-only check must not restart the previous deployment. Arm
# rollback only once the production project may actually be changed.
trap rollback_on_error EXIT
if [[ "$verification_phase" == launched ]]; then
  compose up --detach --no-deps --no-build --pull never --wait --wait-timeout 300 gateway caddy
else
  compose up --detach --no-build --wait --wait-timeout 300
fi
expected_image_id="$(docker image inspect --format '{{.Id}}' "$selected_image")"
if [[ "$(docker inspect --format '{{.Config.Image}} {{.Image}} {{.State.Health.Status}}' rax-compute-gateway-production-gateway-1)" != "${selected_image} ${expected_image_id} healthy" ]]; then
  echo 'The public Gateway is not healthy on the verified immutable image.' >&2
  exit 1
fi

if [[ "$(compose port --protocol tcp caddy 80)" != "${ingress_ip}:80" ||
      "$(compose port --protocol tcp caddy 443)" != "${ingress_ip}:443" ]]; then
  echo 'Caddy did not publish HTTP and HTTPS on the verified XServer interface.' >&2
  exit 1
fi

for host in "$RCG_API_HOST" "$RCG_SITE_HOST"; do
  ready=false
  for _ in $(seq 1 60); do
    if curl --fail --silent --show-error --max-time 10 \
      --resolve "${host}:443:${ingress_ip}" "https://${host}/" >/dev/null; then
      ready=true
      break
    fi
    sleep 2
  done
  if [[ "$ready" != true ]]; then
    echo "HTTPS did not become ready for ${host}." >&2
    exit 1
  fi
done
curl --fail --silent --show-error --max-time 10 \
  --resolve "${RCG_API_HOST}:443:${ingress_ip}" \
  "https://${RCG_API_HOST}/health/ready" >/dev/null

if [[ "$verification_phase" == launched ]]; then
  signup_status="$(curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' \
    --resolve "${RCG_SITE_HOST}:443:${ingress_ip}" "https://${RCG_SITE_HOST}/console/register?product=office")"
  if [[ "$signup_status" != 200 ]]; then
    echo 'Signup is not available on the upgraded release.' >&2
    exit 1
  fi
fi

ln -sfn "$release_root" "${RCG_DEPLOY_PATH}/current"
umask 077
{
  echo "RCG_COMMIT_SHA=${RCG_COMMIT_SHA}"
  echo "RCG_IMAGE_SOURCE_SHA=${RCG_IMAGE_SOURCE_SHA}"
  echo "RCG_API_HOST=${RCG_API_HOST}"
  echo "RCG_SITE_HOST=${RCG_SITE_HOST}"
  echo "DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} >"$deployment_record"

trap - EXIT
echo "deployed_commit=${RCG_COMMIT_SHA}"
echo "api_host=${RCG_API_HOST}"
echo "site_host=${RCG_SITE_HOST}"
echo 'health_ready=ok'
echo "public_verification_phase=${verification_phase}"
echo 'xserver_deployment=ok'
