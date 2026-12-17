# ADR 0020: Office step orchestration and isolated execution

- Status: Proposed

## Context

The public Compute Gateway routes model requests but cannot run tools under
[ADR 0015](0015-agent-tool-calling-compatibility.md). The single saved-text job
in [ADR 0019](0019-office-task-durability.md) can survive interruption, but
cannot coordinate roles and handoffs. AI Office needs progress that reflects
real work without requiring the model or a browser to own task state.

## Decision

Extend only the Office control plane with durable step graphs. Reuse the
parent task's admission, expiry, cancellation and lease. Pin the execution
profile at admission. Store small intermediate artifacts encrypted, with
identity bound to tenant, job and step. Record completed steps before making
dependants ready and never rerun completed steps on recovery. Do not save
ordinary chat or raw executor logs.

Roles are assignments to allowed capabilities, not permanent provider sessions.
Role and policy determine which executor is available. Only a trusted,
separately operated Runner may start an external CLI. Model output, a CLI's
session ID, or an MCP tool declaration cannot authorize a tool. Check read
scope and expiry for each call and recheck before returning private results.
User-visible actions outside Office remain out of scope for the first release.

The initial Gateway preview runs solo and team text tasks. The read-only
Runner and tool adapters must pass separate deploy and integration acceptance
before they are connected to the hosted control plane. The public Gateway API
and model failover contracts do not change. The default VPS does not acquire
an arbitrary command or agent-execution service.

See the [Office runtime verification matrix](../office-agent-runtime.md).
