import type { TenantId } from '@rax-digital/domain';
import type { OfficeTrialClaim } from '@rax-digital/domain';

const fixtures = {
  'ja-delivery': {
    label: '日本語 · 納期確認',
    inquiry: '追加注文を検討しています。納期の目安を教えていただけますか？',
    reply:
      'お問い合わせありがとうございます。追加注文の納期を確認し、改めてご連絡いたします。',
    requiredPhrase: '納期を確認',
  },
  'zh-quote': {
    label: '中文 · 报价咨询',
    inquiry: '你好，我们想了解追加采购的报价，可以先帮忙确认吗？',
    reply: '您好，感谢您的咨询。我们会先确认追加采购的报价，再与您联系。',
    requiredPhrase: '确认追加采购的报价',
  },
} as const;

export type OfficeFixtureId = keyof typeof fixtures;
export const officeFixtureIds = ['ja-delivery', 'zh-quote'] as const;
type OfficeFixture = (typeof fixtures)[OfficeFixtureId];
export type OfficeReplyStyle = 'default' | 'concise' | 'polite';
const replyVariants = {
  'ja-delivery': {
    concise: '追加注文の納期を確認し、後ほどご連絡します。',
    polite:
      '追加のご注文をご検討いただき、誠にありがとうございます。納期を確認のうえ、改めてご案内いたします。恐れ入りますが、今しばらくお待ちくださいませ。',
  },
  'zh-quote': {
    concise: '您好，我们会确认追加采购的报价后再联系您。',
    polite:
      '您好，感谢您考虑追加采购。我们会为您确认追加采购的报价，并在核实后第一时间与您联系。感谢您的耐心等待。',
  },
} as const;
export type OfficeAction = 'approve' | 'return' | 'cancel';
export const officeActions = ['approve', 'return', 'cancel'] as const;

type RunState =
  | {
      readonly status:
        'drafting' | 'reviewing' | 'failed' | 'cancelled' | 'limit_reached';
    }
  | {
      readonly status: 'awaiting_approval' | 'approved' | 'returned';
      readonly draft: string;
    };

export type OfficeRun = {
  readonly id: string;
  readonly fixture: OfficeFixtureId;
  readonly startedAt: number;
  readonly revision: number;
  readonly stages: readonly ('leader' | 'draft' | 'review')[];
} & RunState;

type OfficeResult =
  | { readonly ok: true; readonly run: OfficeRun }
  | {
      readonly ok: false;
      readonly reason: 'busy' | 'limit' | 'not_found' | 'conflict';
    };

/** The internal worker accepts only repository-owned fixtures; it has no tools. */
export interface OfficePilotWorker {
  readonly mode?: 'gateway_model';
  draft(
    fixture: OfficeFixture,
    signal: AbortSignal,
    style: OfficeReplyStyle,
    id: OfficeFixtureId,
  ): Promise<string>;
  review(
    fixture: OfficeFixture,
    draft: string,
    signal: AbortSignal,
  ): Promise<boolean>;
}

const fixtureWorker: OfficePilotWorker = {
  draft: (fixture, signal, style, id) => {
    signal.throwIfAborted();
    return Promise.resolve(
      style === 'default' ? fixture.reply : replyVariants[id][style],
    );
  },
  review: (fixture, draft, signal) => {
    signal.throwIfAborted();
    return Promise.resolve(
      draft.includes(fixture.requiredPhrase) && !/\p{N}/u.test(draft),
    );
  },
};

const windowMs = 60 * 60 * 1_000;
const maximumRuns = 5;
const fixtureDeadlineMs = 8_000;
// Hosted drafting and review are separate model calls. Bound the whole job,
// but don't make it share the much shorter chat acknowledgement window.
const hostedModelDeadlineMs = 45_000;
const maximumDraftLength = 800;

/** One invited tenant, one in-flight operation, and a bounded in-memory history. */
export class OfficePilot {
  private readonly runs = new Map<string, OfficeRun>();
  private readonly operations = new Map<
    string,
    {
      readonly runId: string;
      readonly fixture: OfficeFixtureId;
      readonly style: OfficeReplyStyle;
      readonly at: number;
    }
  >();
  private active?: {
    readonly id: string;
    readonly abort: AbortController;
    readonly done: Promise<void>;
  };
  private closed = false;

  public constructor(
    private readonly invitedTenant: TenantId,
    private readonly isActiveTenant: (tenant: TenantId) => Promise<boolean>,
    private readonly clock = Date.now,
    private readonly worker = fixtureWorker,
    private readonly admit?: (operationId: string) => Promise<OfficeTrialClaim>,
  ) {}

  public isInvited(tenant: TenantId): boolean {
    return tenant === this.invitedTenant;
  }

  public async canAccess(tenant: TenantId): Promise<boolean> {
    return (
      !this.closed &&
      this.isInvited(tenant) &&
      (await this.isActiveTenant(tenant))
    );
  }

  public async invitedTenantIsActive(): Promise<boolean> {
    return this.canAccess(this.invitedTenant);
  }

  /** Metadata and results are visible only after the Console entitlement check. */
  public workspace() {
    this.prune(this.clock());
    return {
      execution_mode: this.worker.mode ?? 'fixture',
      fixtures: officeFixtureIds.map((id) => ({
        id,
        label: fixtures[id].label,
        inquiry: fixtures[id].inquiry,
      })),
      runs: [...this.runs.values()].reverse(),
      remaining: maximumRuns - this.operations.size,
    };
  }

  /** An operation ID is replay-safe for the same fixture throughout the retention window. */
  public start(id: string, fixture: OfficeFixtureId): OfficeResult {
    return this.enqueue(id, id, fixture, 'default');
  }

  /** Revise the active conversation's draft without changing its task ID. */
  public revise(
    operationId: string,
    style: Exclude<OfficeReplyStyle, 'default'>,
    taskId?: string,
  ): OfficeResult {
    this.prune(this.clock());
    const prior = this.operations.get(operationId);
    if (prior !== undefined && taskId !== undefined && prior.runId !== taskId) {
      return { ok: false, reason: 'conflict' };
    }
    const id = prior?.runId ?? taskId;
    const target =
      id === undefined ? this.workspace().runs[0] : this.runs.get(id);
    if (target === undefined) return { ok: false, reason: 'not_found' };
    if (prior === undefined && !('draft' in target))
      return { ok: false, reason: 'conflict' };
    return this.enqueue(operationId, target.id, target.fixture, style);
  }

  /** Read the latest snapshot after completion or the caller's wait budget. */
  public async settled(
    id: string,
    waitMs?: number,
  ): Promise<OfficeRun | undefined> {
    const active = this.active;
    if (active?.id === id) {
      if (waitMs === undefined) await active.done;
      else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            active.done,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, waitMs);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
    }
    this.prune(this.clock());
    return this.runs.get(id);
  }

  private enqueue(
    operationId: string,
    id: string,
    fixture: OfficeFixtureId,
    style: OfficeReplyStyle,
  ): OfficeResult {
    const startedAt = this.clock();
    this.prune(startedAt);
    if (this.closed) return { ok: false, reason: 'conflict' };
    const prior = this.operations.get(operationId);
    const existing = this.runs.get(id);
    if (prior !== undefined) {
      return prior.runId === id &&
        prior.fixture === fixture &&
        prior.style === style &&
        existing !== undefined
        ? { ok: true, run: existing }
        : { ok: false, reason: 'conflict' };
    }
    if (style === 'default' && existing !== undefined)
      return { ok: false, reason: 'conflict' };
    if (this.active !== undefined) return { ok: false, reason: 'busy' };
    if (this.operations.size >= maximumRuns)
      return { ok: false, reason: 'limit' };

    const run: OfficeRun = {
      id,
      fixture,
      startedAt,
      revision: existing === undefined ? 0 : existing.revision + 1,
      status: 'drafting',
      stages: ['leader'],
    };
    this.operations.set(operationId, {
      runId: id,
      fixture,
      style,
      at: startedAt,
    });
    this.runs.delete(id);
    this.runs.set(id, run);
    const abort = new AbortController();
    const signal = AbortSignal.any([
      abort.signal,
      AbortSignal.timeout(
        this.worker.mode === 'gateway_model'
          ? hostedModelDeadlineMs
          : fixtureDeadlineMs,
      ),
    ]);
    // Start after assigning the operation so cancellation owns the whole lifecycle.
    const done = Promise.resolve()
      .then(() => this.execute(run, signal, style, operationId))
      .finally(() => {
        delete this.active;
      });
    this.active = { id, abort, done };
    return { ok: true, run };
  }

  public decide(id: string, action: OfficeAction, revision = 0): OfficeResult {
    this.prune(this.clock());
    const run = this.runs.get(id);
    if (run === undefined) return { ok: false, reason: 'not_found' };
    if (run.revision !== revision) return { ok: false, reason: 'conflict' };
    const status =
      action === 'approve'
        ? 'approved'
        : action === 'return'
          ? 'returned'
          : 'cancelled';
    if (run.status === status) return { ok: true, run };
    if (action === 'cancel') {
      if (
        (run.status !== 'drafting' && run.status !== 'reviewing') ||
        this.active?.id !== id
      ) {
        return { ok: false, reason: 'conflict' };
      }
      const cancelled = this.update(run, { status: 'cancelled' });
      this.active.abort.abort();
      return { ok: true, run: cancelled };
    }
    if (run.status !== 'awaiting_approval')
      return { ok: false, reason: 'conflict' };
    return {
      ok: true,
      run: this.update(run, {
        status: action === 'approve' ? 'approved' : 'returned',
        draft: run.draft,
      }),
    };
  }

  /** Stop and join the worker before the owning Gateway releases infrastructure. */
  public async close(): Promise<void> {
    this.closed = true;
    this.active?.abort.abort();
    await this.active?.done;
    this.runs.clear();
    this.operations.clear();
  }

  private async execute(
    run: OfficeRun,
    signal: AbortSignal,
    style: OfficeReplyStyle,
    operationId: string,
  ): Promise<void> {
    let current = run;
    try {
      signal.throwIfAborted();
      if (this.admit !== undefined) {
        const admission = await this.admit(operationId);
        signal.throwIfAborted();
        if (admission !== 'admitted') {
          this.update(current, {
            status: admission === 'exhausted' ? 'limit_reached' : 'failed',
          });
          return;
        }
      }
      signal.throwIfAborted();
      const fixture = fixtures[run.fixture];
      const draft = (
        await this.worker.draft(fixture, signal, style, run.fixture)
      ).trim();
      signal.throwIfAborted();
      if (draft.length === 0 || draft.length > maximumDraftLength) {
        this.update(current, { status: 'failed' });
        return;
      }
      current = this.update(current, { status: 'reviewing' }, [
        'leader',
        'draft',
      ]);
      const approved = await this.worker.review(fixture, draft, signal);
      signal.throwIfAborted();
      this.update(
        current,
        approved
          ? { status: 'awaiting_approval', draft }
          : { status: 'failed' },
        ['leader', 'draft', 'review'],
      );
    } catch {
      // Keep only a safe status. Do not include worker errors or rejected drafts.
      if (this.runs.get(run.id)?.status !== 'cancelled')
        this.update(current, { status: 'failed' });
    }
  }

  private update(
    run: OfficeRun,
    state: RunState,
    stages = run.stages,
  ): OfficeRun {
    const next: OfficeRun = {
      id: run.id,
      fixture: run.fixture,
      startedAt: run.startedAt,
      revision: run.revision,
      stages,
      ...state,
    };
    this.runs.set(run.id, next);
    return next;
  }

  private prune(now: number): void {
    for (const [id, operation] of this.operations) {
      if (operation.runId !== this.active?.id && now - operation.at >= windowMs)
        this.operations.delete(id);
    }
    for (const [id, run] of this.runs) {
      if (id !== this.active?.id && now - run.startedAt >= windowMs)
        this.runs.delete(id);
    }
  }
}
