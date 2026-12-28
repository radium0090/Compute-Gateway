import type {
  CustomerUserId,
  OfficeRecurrence,
  OfficeRecurrenceRepository,
  OfficeTaskFinish,
  OfficeTaskNoticeAttempt,
  OfficeTaskRepository,
  OfficeWorkflowRepository,
  TenantId,
} from '@rax-digital/domain';

import type { OfficeWorkflow } from './office-workflow.js';

type Purpose = 'request' | 'result';
export interface OfficeTaskCipher {
  seal(
    tenant: TenantId,
    id: string,
    purpose: Purpose,
    text: string,
  ): Uint8Array;
  open(
    tenant: TenantId,
    id: string,
    purpose: Purpose,
    sealed: Uint8Array,
  ): string;
}

type Execute = (input: {
  tenant: TenantId;
  operationId: string;
  message: string;
  signal: AbortSignal;
}) => Promise<{ readonly text: string } | undefined>;

export interface OfficeTaskNotifier {
  send(attempt: OfficeTaskNoticeAttempt, signal: AbortSignal): Promise<boolean>;
}

/**
 * A single enrolled Office. Queue contents are opt-in, expire after seven days
 * and are cryptographically bound to a task. No shell, external writes or
 * implicit conversation history are part of this text-work profile.
 */
export class OfficeTasks {
  private active:
    { readonly id: string; readonly abort: AbortController } | undefined;

  public constructor(
    public readonly tenant: TenantId,
    private readonly jobs: OfficeTaskRepository,
    private readonly cipher: OfficeTaskCipher,
    private readonly execute: Execute,
    private readonly createLeaseId: () => string,
    private readonly notifier?: OfficeTaskNotifier,
    private readonly workflow?: {
      readonly engine: Pick<OfficeWorkflow, 'run'>;
      readonly progress: Pick<OfficeWorkflowRepository, 'events'>;
    },
    private readonly rules?: OfficeRecurrenceRepository,
  ) {}

  public canRepeat() {
    return Boolean(this.rules);
  }
  public async repeat(
    user: CustomerUserId,
    rule: OfficeRecurrence,
    message: string,
  ) {
    if (!this.rules) return 'unavailable' as const;
    const text = message.trim();
    if (
      !text ||
      text.length > 2000 ||
      !Number.isFinite(rule.firstAt.getTime()) ||
      !Number.isInteger(rule.total) ||
      rule.total < 2 ||
      rule.total > (rule.cadence === 'weekly' ? 4 : 28)
    )
      return 'invalid_schedule' as const;
    const binding = 'series:' + user + ':' + rule.id;
    const payload = this.cipher.seal(this.tenant, binding, 'request', text);
    // Sealing is randomized. Compare inside the application only on a retry,
    // without storing a searchable plaintext fingerprint in PostgreSQL.
    return this.rules.create(this.tenant, user, rule, payload, (previous) => {
      try {
        return (
          this.cipher.open(this.tenant, binding, 'request', previous) === text
        );
      } catch {
        return false;
      }
    });
  }
  public async recurring(user: CustomerUserId) {
    return this.rules?.list(this.tenant, user) ?? [];
  }
  public async stopRepeating(user: CustomerUserId, id: string) {
    return this.rules?.cancel(this.tenant, user, id) ?? false;
  }

  public async dispatchDue() {
    await this.rules?.dispatch(
      this.tenant,
      this.workflow ? 'leader_workflow' : 'leader_text',
      (user, rule, payload) => {
        // Never reuse a rule ciphertext for a differently scoped execution.
        try {
          const text = this.cipher.open(
            this.tenant,
            'series:' + user + ':' + rule,
            'request',
            payload,
          );
          const id = this.createLeaseId();
          return {
            id,
            payload: this.cipher.seal(this.tenant, id, 'request', text),
          };
        } catch {
          return null;
        }
      },
    );
  }

  public canNotify(): boolean {
    return this.notifier !== undefined;
  }

  public hasWorkflow(): boolean {
    return this.workflow !== undefined;
  }

  public async enqueue(
    id: string,
    message: string,
    notify: boolean,
    scheduledAt?: Date,
  ) {
    const text = message.trim();
    if (!text || text.length > 2_000)
      return { status: 'invalid_request' as const };
    if (notify && !this.canNotify())
      return { status: 'notification_unavailable' as const };
    if (scheduledAt && !Number.isFinite(scheduledAt.getTime()))
      return { status: 'invalid_schedule' as const };
    const payload = this.cipher.seal(this.tenant, id, 'request', text);
    return this.jobs.enqueue(
      this.tenant,
      id,
      payload,
      notify,
      this.workflow ? 'leader_workflow' : 'leader_text',
      scheduledAt,
    );
  }

  public list() {
    return this.jobs.list(this.tenant);
  }

  public async get(id: string) {
    const saved = await this.jobs.get(this.tenant, id);
    if (!saved) return null;
    return {
      job: saved.job,
      ...(this.workflow === undefined
        ? {}
        : { steps: await this.workflow.progress.events(this.tenant, id) }),
      ...(saved.result === null
        ? {}
        : { text: this.cipher.open(this.tenant, id, 'result', saved.result) }),
    };
  }

  public async cancel(id: string): Promise<boolean> {
    const changed = await this.jobs.cancel(this.tenant, id);
    if (changed && this.active?.id === id) this.active.abort.abort();
    return changed;
  }

  public async remove(id: string): Promise<boolean> {
    const deleted = await this.jobs.remove(this.tenant, id);
    if (deleted && this.active?.id === id) this.active.abort.abort();
    return deleted;
  }

  public async purgeExpired(): Promise<void> {
    await this.jobs.purgeExpired();
    await this.rules?.purgeExpired();
  }

  /** Run one bounded execution and at most one notification per tick. */
  public async tick(lifecycle: AbortSignal): Promise<void> {
    if (lifecycle.aborted) return;
    await this.executeNext(lifecycle);
    if (!this.notifier) return;
    lifecycle.throwIfAborted();
    const attempt = await this.jobs.claimNotice(this.tenant);
    if (attempt === null) return;
    let delivered = false;
    try {
      lifecycle.throwIfAborted();
      if (await this.jobs.noticeCurrent(this.tenant, attempt)) {
        lifecycle.throwIfAborted();
        delivered = await this.notifier.send(attempt, lifecycle);
      }
    } finally {
      await this.jobs.finishNotice(this.tenant, attempt.jobId, delivered);
    }
  }

  private async executeNext(lifecycle: AbortSignal): Promise<void> {
    const lease = await this.jobs.claim(this.tenant, this.createLeaseId());
    if (lease === null || lifecycle.aborted) return;
    const abort = new AbortController();
    const id = lease.job.id;
    this.active = { id, abort };
    let outcome: OfficeTaskFinish = { status: 'failed' };
    const signal = AbortSignal.any([
      lifecycle,
      abort.signal,
      AbortSignal.timeout(lease.kind === 'leader_workflow' ? 45_000 : 30_000),
    ]);
    try {
      const message = this.cipher.open(
        this.tenant,
        id,
        'request',
        lease.payload,
      );
      const result =
        lease.kind === 'leader_text'
          ? await this.execute({
              tenant: this.tenant,
              operationId: id,
              message,
              signal,
            })
          : await this.workflow?.engine.run({ lease, message, signal });
      if (!signal.aborted && result?.text && result.text.length <= 7_000) {
        outcome = {
          status: 'completed',
          result: this.cipher.seal(this.tenant, id, 'result', result.text),
        };
      }
    } catch {
      // Never log customer text, model output, or a raw connector error.
    } finally {
      this.active = undefined;
    }
    // A shutdown leaves the lease recoverable. A user cancel/delete already
    // invalidates it in the database, including when the request ran elsewhere.
    if (!abort.signal.aborted) {
      lifecycle.throwIfAborted();
      await this.jobs.finish(lease, outcome);
    }
  }
}
