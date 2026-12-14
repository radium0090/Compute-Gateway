#!/usr/bin/env bash
set -Eeuo pipefail

readonly repo='radium0090/Compute-Gateway'
readonly image_repo='ghcr.io/radium0090/compute-gateway'

fail() {
  printf 'XServer release verification: %s\n' "$1" >&2
  exit 1
}

image_ref="${1:-}"
deploy_commit="${2:-}"
if [[ ! "$image_ref" =~ ^ghcr\.io/radium0090/compute-gateway:(v[0-9]+\.[0-9]+\.[0-9]+)@(sha256:[0-9a-f]{64})$ ]]; then
  fail 'provide an immutable GHCR release image by tag and digest'
fi
tag="${BASH_REMATCH[1]}"
digest="${BASH_REMATCH[2]}"
[[ "$deploy_commit" =~ ^[0-9a-f]{40}$ ]] || fail 'provide the full deploy commit SHA'
[[ "$(git rev-parse HEAD)" == "$deploy_commit" ]] || fail 'checked-out deploy commit does not match'
git merge-base --is-ancestor "$deploy_commit" refs/remotes/origin/main || fail 'deploy commit is not on main'

if ! tag_object="$(git rev-parse --verify "refs/tags/${tag}^{tag}")"; then
  fail 'image tag does not identify an annotated release tag'
fi
source_commit="$(git rev-parse --verify "refs/tags/${tag}^{commit}")"
[[ "$source_commit" =~ ^[0-9a-f]{40}$ ]] || fail 'invalid release commit'
git merge-base --is-ancestor "$source_commit" "$deploy_commit" || fail 'release commit is not an ancestor of the deploy commit'

if ! git diff --quiet "$source_commit" "$deploy_commit" -- deploy/compose/rax-compute-gateway.yaml db/migrations; then
  fail 'runtime provider policy or migrations differ from the signed release'
fi

expected_tag="$(gh api "repos/${repo}/git/ref/tags/${tag}" --jq 'select(.object.type == "tag") | .object.sha')"
[[ "$tag_object" == "$expected_tag" ]] || fail 'local tag does not match the upstream release tag'
verified_commit="$(gh api "repos/${repo}/git/tags/${tag_object}" --jq 'select(.verification.verified == true and .object.type == "commit") | .object.sha')"
[[ "$source_commit" == "$verified_commit" ]] || fail 'upstream release tag signature or commit could not be verified'

# Verify the signed provenance for this manifest, not for the mutable tag.
gh attestation verify "oci://${image_repo}@${digest}" \
  --repo "$repo" \
  --signer-workflow "${repo}/.github/workflows/release.yml" \
  --source-ref "refs/tags/${tag}" \
  --source-digest "$source_commit" \
  --deny-self-hosted-runners >&2

# The workflow captures only this SHA; diagnostics must stay on stderr.
printf '%s\n' "$source_commit"
