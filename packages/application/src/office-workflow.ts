import type {
  OfficeStepAction,
  OfficeStepSpec,
  OfficeTaskLease,
  OfficeWorkflowRepository,
} from '@rax-digital/domain';

import type { OfficeTaskCipher } from './office-tasks.js';

const roles = {
  respond: 'leader',
  search_public: 'researcher',
  search_knowledge: 'researcher',
  draft: 'writer',
  review: 'reviewer',
  code: 'engineer',
} satisfies Readonly<Record<OfficeStepAction, OfficeStepSpec['role']>>;

const maxSteps = 6;
const maxParallel = 2;
const maxStepCharacters = 3_000;

export type OfficeWorkflowMode =
  'solo' | 'team' | 'public_research' | 'knowledge' | 'combined' | 'code';
export interface OfficeWorkflowRequest {
  readonly lease: OfficeTaskLease;
  readonly message: string;
  readonly signal: AbortSignal;
}

export interface OfficeStepInput extends OfficeWorkflowRequest {
  readonly step: OfficeStepSpec;
  readonly inputs: readonly {
    readonly position: number;
    readonly text: string;
  }[];
}

export interface OfficeStepExecutor {
  /** Availability is decided by RAX at execution time, not by model output. */
  permits(input: OfficeStepInput): Promise<boolean>;
  execute(input: OfficeStepInput): Promise<string | undefined>;
}

export function officePlan(
  mode: OfficeWorkflowMode,
): readonly OfficeStepSpec[] {
  const row = (
    position: number,
    action: OfficeStepAction,
    after: readonly number[],
  ): OfficeStepSpec => ({ position, action, role: roles[action], after });
  switch (mode) {
    case 'solo':
      return [row(0, 'respond', [])];
    case 'team':
      return [row(0, 'draft', []), row(1, 'review', [0])];
    case 'public_research':
      return [
        row(0, 'search_public', []),
        row(1, 'draft', [0]),
        row(2, 'review', [0, 1]),
      ];
    case 'knowledge':
      return [
        row(0, 'search_knowledge', []),
        row(1, 'draft', [0]),
        row(2, 'review', [0, 1]),
      ];
    case 'combined':
      return [
        row(0, 'search_public', []),
        row(1, 'search_knowledge', []),
        row(2, 'draft', [0, 1]),
        row(3, 'review', [0, 1, 2]),
      ];
    case 'code':
      return [row(0, 'code', []), row(1, 'review', [0])];
  }
}

function validPlan(steps: readonly OfficeStepSpec[]): boolean {
  return (
    steps.length > 0 &&
    steps.length <= maxSteps &&
    steps.every(
      ({ action, role, position, after }, index) =>
        index === position &&
        roles[action] === role &&
        new Set(after).size === after.length &&
        after.every(
          (dependency) =>
            Number.isInteger(dependency) &&
            dependency >= 0 &&
            dependency < position,
        ),
    ) &&
    // All paths must feed the one deliverable. No detached side branches.
    steps
      .slice(0, -1)
      .every(({ position }) =>
        steps.some(({ after }) => after.includes(position)),
      )
  );
}

/** Resume the recorded plan, not a model session. A child result is only
 * available to later steps after being committed under the same live lease. */
export class OfficeWorkflow {
  public constructor(
    private readonly work: OfficeWorkflowRepository,
    private readonly cipher: OfficeTaskCipher,
    private readonly executor: OfficeStepExecutor,
    private readonly propose: (
      request: OfficeWorkflowRequest,
    ) => Promise<readonly OfficeStepSpec[]>,
  ) {}

  public async run(
    request: OfficeWorkflowRequest,
  ): Promise<{ readonly text: string } | undefined> {
    const { lease, signal } = request;
    // AbortSignal can change after any asynchronous boundary.
    const aborted = () => signal.aborted;
    if (aborted()) return undefined;
    let rows = await this.work.read(lease);
    if (!rows) return undefined;
    if (rows.length === 0) {
      const plan = await this.propose(request);
      if (aborted() || !validPlan(plan) || !(await this.work.seed(lease, plan)))
        return undefined;
      rows = await this.work.read(lease);
      if (!rows) return undefined;
    }
    if (!validPlan(rows)) return undefined;
    const resultKey = (position: number) =>
      lease.job.id + ':step:' + String(position);
    for (let round = 0; round <= rows.length; round++) {
      if (aborted() || rows.some((row) => row.status === 'failed'))
        return undefined;
      const completed = rows.filter((row) => row.status === 'completed');
      const final = rows.at(-1);
      if (final?.status === 'completed' && final.result !== null) {
        return {
          text: this.cipher.open(
            lease.job.tenant,
            resultKey(final.position),
            'result',
            final.result,
          ),
        };
      }
      const ready = rows
        .filter(
          (row) =>
            row.status !== 'completed' &&
            row.after.every((position) =>
              completed.some((previous) => previous.position === position),
            ),
        )
        .slice(0, maxParallel);
      if (ready.length === 0) return undefined;
      const advanced = await Promise.all(
        ready.map(async (step) => {
          const inputs = step.after.map((position) => {
            const dependency = completed.find(
              (previous) => previous.position === position,
            );
            if (!dependency?.result)
              throw new Error('Missing Office step output');
            return {
              position,
              text: this.cipher.open(
                lease.job.tenant,
                resultKey(position),
                'result',
                dependency.result,
              ),
            };
          });
          const input = { ...request, step, inputs };
          if (aborted() || !(await this.work.begin(lease, step.position)))
            return false;
          let output: Uint8Array | null = null;
          try {
            if (await this.executor.permits(input)) {
              signal.throwIfAborted();
              const text = (await this.executor.execute(input))?.trim();
              if (text && text.length <= maxStepCharacters)
                output = this.cipher.seal(
                  lease.job.tenant,
                  resultKey(step.position),
                  'result',
                  text,
                );
            }
          } catch {
            // Outputs, prompts and tool responses do not belong in telemetry.
          }
          // Leave running steps reclaimable if the host exited mid-execution.
          if (aborted()) return false;
          return this.work.finish(lease, step.position, output);
        }),
      );
      if (!advanced.every(Boolean)) return undefined;
      rows = await this.work.read(lease);
      if (!rows) return undefined;
    }
    return undefined;
  }
}
