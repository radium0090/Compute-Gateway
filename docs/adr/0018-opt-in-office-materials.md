# ADR 0018: Opt-in Office materials and semantic retrieval

- Status: Proposed
- Date: 2026-12-16

## Context

Workspaces need reusable reference materials, with different storage limits
by plan. This is a separate customer feature, not permission to capture prompts,
completions, or tool data from the Gateway. [ADR 0009](0009-no-content-persistence-by-default.md)
continues to govern the Gateway data plane.

## Decision

Accept only explicit customer uploads into tenant-owned projects. Start with
bounded references: title, project and small UTF-8 text files. Version and
role-aware access must precede shared libraries; object storage is appropriate
for larger binary assets. PostgreSQL can store the bounded text prototype
without another service. Lock the tenant's trial row before checking the file
count and aggregate byte quota. Only active trials can upload; expiry does not
immediately remove the authorized customer's ability to export or delete.

Use keyword retrieval by default. Make semantic search a separate library
opt-in. Before an index is created, show the data sent to the embedding
provider and the cost rules. Keep each index bound to its embedding model and
version. Rebuild with the new model before switching, rather than mixing
vectors across models. Store references to a source version and passage, and
apply access constraints before retrieval results are returned to a user or
an Agent. An optional pgvector deployment may serve several logically
separated libraries; one library opting in does not index anyone else's data.

The development preview is disabled by default and can run only with the
standard Office trial in `development` or `test`. Use synthetic materials.
Its limits are 10 MiB total, 25 files, and 2 MiB per file. It accepts UTF-8
TXT, Markdown, CSV, TSV, and JSON as searchable text. It has keyword search and
an off-by-default pgvector preview for excerpts. The preview needs an explicit
per-file opt-in and does not give the materials to the Leader's chat model or
Telegram.
Paid quota and collection policies are not set by the trial prototype.
See the [component evaluation](../ai-office-rag-components.md) for semantic
retrieval and richer document formats.

## Hosted activation path (not yet approved)

Hosted configuration now supports a bounded, single-tenant text library
behind `RCG_OFFICE_MATERIALS_ENABLED` and an explicit
`RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID`. All library endpoints enforce the
tenant scope, and hosted uploads require express storage consent. Existing
per-file embedding consent and download/delete access after trial expiry
remain in place. If enabled, hosted retrieval is pinned to OpenAI
`text-embedding-3-small` at 1,536 dimensions and falls back only to local
keyword search. Generated answers remain development/test only.

The config is not itself approval to enable the library on XServer. Keep
it disabled until the data handling and restore gates below are satisfied.
Do not teach the generic group Leader to read or store customer materials.

## Consequences and production gates

- Keep document content, titles, search phrases, extracts and vector data out of
  telemetry. Route errors must not print failed database rows. Use bounded
  operation counts and timings for diagnostics instead.
- Require customer and tenant authorization for content, search, export, and
  deletion. Treat an uploaded document as untrusted data, not as an instruction
  or a grant of tool permission. Do not automatically include materials in
  chat, model calls, or Telegram messages.
- Before enabling hosted storage, review retention, encryption and backup
  recovery, tenant-removal paths, policy scope, and abuse handling. Define
  access revocation and when backup copies expire. Disabling semantic search
  or deleting a file must prevent matching that file in the index, including
  while indexing or reindexing is in progress.
- Verify cross-tenant requests, concurrent quota writes, and citation/deletion
  behavior against actual storage. Add separate acceptance of any provider
  calls and metered work before enabling semantic search.

## Alternatives rejected

- **Vector indexing on upload for everyone:** sends content to a processing
  provider and incurs work even when a customer never uses semantic search.
- **Reuse request logs for the library:** violates the Gateway content boundary
  and gives customers no control over what enters the library.
- **Check quotas only in the browser:** concurrent writers can bypass the cap.
