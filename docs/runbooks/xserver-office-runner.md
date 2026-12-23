# Same-host Office Runner on XServer

Keep the existing public Console and Compute Gateway on XServer. A private,
separate Runner is an additional service, not a new Gateway feature flag.
Start with one enrolled Office and one concurrent Runner execution. The
GitHub Actions acceptance process is not suitable as the production service.

## First rollout: background text jobs

1. Release the signed image with the background and workflow flags off.
   Validate the additive schema with a disposable PostgreSQL instance, then
   rehearse a backup restore and the existing XServer rollback procedure.
2. Use the existing enrolled Console tenant and stable, independent task
   encryption key described in the [background task runbook](../office-background-tasks.md).
   Enable background text tasks for that tenant only. Ordinary chat is not
   saved and opting in to a task does not grant tools.
3. Compare a solo translation with a long draft that uses separate writer
   and reviewer steps. Close the browser during work, verify the result
   in Activity, and exercise cancel, retry, and delete. Confirm that only
   one operation is charged and test private Telegram delivery separately.
4. Only expose a capability in Settings when its account-scoped server grant
   is present. Default to disabled on startup or when prerequisites are
   missing. Do not open signup further as part of this rollout.

## Runner promotion gates

- Use a dedicated deployment unit and network with no host ports. Do not
  mount the Docker socket, Gateway secrets, production volumes, database,
  or Redis into the executor. The Runner gets only its own scoped provider
  credential and the approved, read-only snapshot for the current task.
- The Office control plane must be the authority for admission, cancellation,
  user and project scope, resource budget, and revocation. Deliver a
  short-lived credential for one task and an exact project. It must be
  unusable by another tenant and invalid when the lease expires. Recheck
  the grant before exposing a retrieved document or an artifact.
- Confine child execution to a disposable sandbox. A container around the
  adapter, a read-only CLI flag, or an MCP tool annotation does not suffice.
  Require a non-root, capability-dropped, no-new-privileges launcher and deny
  access to the host, internal services and arbitrary network destinations.
  Only the broker and the intended provider may be reachable. Do not weaken
  host AppArmor, seccomp, user namespace restrictions or Docker privileges
  to make one CLI start.
- Check current memory, disk, container limits, and Gateway health immediately
  before starting an acceptance run. Treat a 512 MiB memory cap, 0.75 vCPU,
  a PID limit and concurrency of one as candidates to prove, not an SLA.
  Leave at least 512 MiB of available host memory after accounting for the
  Runner cap. Test both real executors at the cap while measuring Gateway
  readiness and memory pressure. If they cannot run or the existing workload
  degrades, leave the capability disabled. Do not raise limits on the shared
  host until a fresh capacity check meets the reserve.
- Run a scoped knowledge lookup and a separate code review against synthetic
  inputs. Verify evidence, expired and revoked credentials, cancellation,
  redacted diagnostics, and denial of access to other projects or services.
  Only enable the Runner in the Console after the signed workload passes
  these checks. Its first profile gives suggestions; it cannot apply a
  patch, run repository hooks, send email, or write to a production system.

Read-only capacity evidence for the 4 GiB host can be gathered without
touching Docker configuration or credentials:

```sh
nproc
free -m
df -h /
docker version --format '{{.Server.Version}}'
docker info --format 'cgroup={{.CgroupVersion}} security={{json .SecurityOptions}}'
```

This runbook does not install a Runner or enable connectors. Calendar jobs,
user-configurable agent skills, model preferences and writes to Gmail,
Drive, or other accounts need their own authorization and acceptance.
