# Architecture Decision Records

ADRs record decisions that materially constrain RAX Compute Gateway architecture or public
behavior. Accepted ADRs are normative and take precedence over general design
documents.

## Index

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-typescript-node-runtime.md) | TypeScript and Node.js gateway runtime | Superseded by 0011 |
| [0002](0002-openai-compatible-api.md) | OpenAI-compatible public API | Accepted |
| [0003](0003-canonical-provider-adapters.md) | Canonical domain and provider adapters | Accepted |
| [0004](0004-deterministic-policy-routing.md) | Deterministic policy routing | Accepted |
| [0005](0005-api-key-and-byok-auth.md) | RAX Compute Gateway keys and centrally managed BYOK | Accepted |
| [0006](0006-postgres-and-optional-redis.md) | PostgreSQL plus optional Redis | Accepted |
| [0007](0007-opentelemetry-observability.md) | OpenTelemetry-first observability | Accepted |
| [0008](0008-stateless-oci-kubernetes-deployment.md) | Stateless OCI/Kubernetes deployment | Accepted |
| [0009](0009-no-content-persistence-by-default.md) | No content persistence by default | Accepted |
| [0010](0010-apache-2-license.md) | Apache-2.0 licensing intent | Accepted |
| [0011](0011-node-24-runtime.md) | Node.js 24 runtime baseline | Accepted |
| [0012](0012-rax-digital-product-identity.md) | RAX Digital product identity and tenant separation | Accepted |
| [0013](0013-admin-control-plane.md) | Embedded administrative control plane | Accepted |
| [0014](0014-github-authenticated-demo-claims.md) | GitHub-authenticated ephemeral demo claims | Accepted |
| [0015](0015-agent-tool-calling-compatibility.md) | Bounded agent tool-calling compatibility | Accepted |
| [0016](0016-hosted-customer-accounts-and-console.md) | Hosted customer accounts and self-service console | Accepted |
| [0017](0017-xserver-single-host-deployment.md) | XServer single-host production deployment | Accepted |
| [0018](0018-opt-in-office-materials.md) | Opt-in Office materials and semantic retrieval | Proposed |
| [0019](0019-office-task-durability.md) | Durable Office tasks without default conversation storage | Proposed |
| [0020](0020-office-isolated-agent-runtime.md) | Office step orchestration and isolated execution | Proposed |

## Format and lifecycle

Each record contains status, date, context, decision, consequences, and rejected
alternatives. Status is one of Proposed, Accepted, Deprecated, or Superseded.
Accepted records are immutable except for typo/link corrections. Change a
decision by adding a new ADR and marking the old one Superseded with a link.

New ADR filenames use the next four-digit number and a short kebab-case title.
Pull requests include implementation and documentation links once available.
