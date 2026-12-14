#!/usr/bin/env bash
set -Eeuo pipefail

required_environment=(RCG_API_HOST RCG_SITE_HOST RCG_IMAGE_SOURCE_SHA RCG_XSERVER_PUBLIC_IPV4)
for name in "${required_environment[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing XServer verification variable: ${name}" >&2
    exit 1
  fi
done

phase="${1:-staged}"
if [[ "$phase" != staged && "$phase" != launched ]]; then
  echo 'Choose staged or launched public verification.' >&2
  exit 1
fi
if [[ ! "$RCG_IMAGE_SOURCE_SHA" =~ ^[0-9a-f]{40}$ || "$RCG_API_HOST" == "$RCG_SITE_HOST" ]]; then
  echo 'Expected an immutable release source and distinct public hostnames.' >&2
  exit 1
fi
if [[ ! "$RCG_XSERVER_PUBLIC_IPV4" =~ ^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$ ]]; then
  echo 'Expected the XServer public IPv4, not a hostname or guest address.' >&2
  exit 1
fi
IFS=. read -r -a octets <<< "$RCG_XSERVER_PUBLIC_IPV4"
for octet in "${octets[@]}"; do
  if (( octet > 255 )); then
    echo 'The XServer public IPv4 has an invalid octet.' >&2
    exit 1
  fi
done

for host in "$RCG_API_HOST" "$RCG_SITE_HOST"; do
  if [[ ! "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]; then
    echo 'XServer verification hosts must be normalized DNS names.' >&2
    exit 1
  fi
done
for tool in curl jq; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "$tool is required for XServer public verification." >&2
    exit 1
  fi
done

verification_directory="$(mktemp -d)"
cleanup_verification() {
  rm -r -- "$verification_directory"
}
trap cleanup_verification EXIT

response_headers=''
response_body=''
fetch() {
  local label="$1"
  local url="$2"
  local expected_status="$3"
  shift 3
  local safe_label="${label//[^a-zA-Z0-9_-]/_}"
  response_headers="${verification_directory}/${safe_label}.headers"
  response_body="${verification_directory}/${safe_label}.body"
  local transfer actual_status actual_ip
  local retries=0
  if (( $# == 0 )); then retries=2; fi
  transfer="$(
    curl -q --noproxy '*' --proto '=https' --silent --show-error \
      --max-time 20 \
      --retry "$retries" --retry-delay 1 \
      --dump-header "$response_headers" \
      --output "$response_body" \
      --write-out '%{http_code} %{remote_ip}' \
      "$@" \
      "$url"
  )"
  read -r actual_status actual_ip <<< "$transfer"
  if [[ "$actual_ip" != "$RCG_XSERVER_PUBLIC_IPV4" ]]; then
    echo "${label} did not resolve to the expected XServer public address." >&2
    exit 1
  fi
  if [[ "$actual_status" != "$expected_status" ]]; then
    echo "${label} returned HTTP ${actual_status}; expected ${expected_status}." >&2
    exit 1
  fi
  if ! grep -Eiq -- "^x-rax-release-source:[[:blank:]]*${RCG_IMAGE_SOURCE_SHA}[[:space:]]*$" "$response_headers"; then
    echo "${label} was not served by the expected signed release source." >&2
    exit 1
  fi
}

require_body_text() {
  local label="$1"
  local expected="$2"
  if ! grep -Fq -- "$expected" "$response_body"; then
    echo "${label} response did not contain the expected marker." >&2
    exit 1
  fi
}

require_header() {
  local label="$1"
  local header_pattern="$2"
  if ! grep -Eiq -- "$header_pattern" "$response_headers"; then
    echo "${label} response is missing a required security header." >&2
    exit 1
  fi
}

site_origin="https://${RCG_SITE_HOST}"
api_origin="https://${RCG_API_HOST}"

fetch product_site "${site_origin}/" 200
require_body_text product_site 'id="failover-lab"'
require_header product_site '^strict-transport-security:[[:space:]]*max-age=31536000'
require_header product_site '^x-content-type-options:[[:space:]]*nosniff'
require_header product_site '^content-security-policy:'

fetch office_preview "${site_origin}/ai-office" 200
require_body_text office_preview 'id="office-preview"'
require_header office_preview '^content-security-policy:'
office_signup='href="/console/register?product=office"'
if [[ "$phase" == staged ]]; then
  if grep -Fq -- "$office_signup" "$response_body"; then
    echo 'The staged AI Office page unexpectedly offers public registration.' >&2
    exit 1
  fi
else
  require_body_text office_preview "$office_signup"
fi
fetch office_preview_css "${site_origin}/site/ai-office.css" 200
require_header office_preview_css '^content-type:[[:space:]]*text/css'

fetch customer_console "${site_origin}/console/login" 200
require_body_text customer_console 'Customer Console'
require_header customer_console '^cache-control:[[:space:]]*no-store'
require_header customer_console '^content-security-policy:'

if [[ "$phase" == staged ]]; then
  # The blank display name passes the signed image's HTTP schema but fails
  # its domain validation before any lookup, writes or delivery if signup is
  # accidentally open. A generic 503 is not evidence of a closed signup gate.
  fetch registration_closed "${site_origin}/console/api/register?product=office" 503 \
    --header "Origin: ${site_origin}" --header 'Content-Type: application/json' \
    --data '{"email":"signup-probe@example.invalid","display_name":" ","organization_name":"XServer stage probe","password":"synthetic-fixture-only","accepted_terms":true}'
  if ! jq -e '.error.code == "registration_closed"' "$response_body" >/dev/null; then
    echo 'The registration API did not return the explicit closed-registration status.' >&2
    exit 1
  fi
else
  # A separate ordinary-customer test still proves registration and mail.
  fetch office_signup "${site_origin}/console/register?product=office" 200
  require_body_text office_signup 'lang="ja" data-product="office"'
  require_header office_signup '^cache-control:[[:space:]]*no-store'
  fetch office_entry "${site_origin}/console/office-entry.js" 200
  require_header office_entry '^content-type:[[:space:]]*(text|application)/javascript'
fi

fetch telegram_webhook_guard "${site_origin}/hooks/office/telegram" 401 \
  --header 'Content-Type: application/json' --data '{"update_id":0}'

fetch privacy_notice "${site_origin}/legal/privacy" 200
require_body_text privacy_notice 'Privacy notice'
fetch service_notice "${site_origin}/legal/service" 200
require_body_text service_notice 'Service notice'

fetch liveness "${api_origin}/health/live" 200
require_body_text liveness '"status":"ok"'
fetch readiness "${api_origin}/health/ready" 200
require_body_text readiness '"status":"ready"'

fetch hidden_metrics "${api_origin}/metrics" 404
fetch unknown_site_path "${site_origin}/this-path-must-not-exist" 404

echo "api_host=${RCG_API_HOST}"
echo "site_host=${RCG_SITE_HOST}"
echo "xserver_public_verification=${phase}; source=${RCG_IMAGE_SOURCE_SHA}"
