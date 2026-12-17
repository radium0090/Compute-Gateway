#!/usr/bin/env bash
# Use a local terminal. Do not run this helper in GitHub Actions or a recorded session.
set -euo pipefail
if [[ ! -t 0 || ! -t 1 || "${GITHUB_ACTIONS:-}" == true ]]; then
  printf '%s\n' 'Use a private local terminal.' >&2
  exit 1
fi
read -r -s -p 'Paste the dedicated test Bot Token (hidden): ' RCG_TEST_TELEGRAM_BOT_TOKEN
printf '\n'
export RCG_TEST_TELEGRAM_BOT_TOKEN
exec node "$(dirname -- "${BASH_SOURCE[0]}")/identify-office-runner-telegram.mjs" "$@"
