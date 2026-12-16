import type {
  OfficeTrialClaim,
  OfficeTrialRepository,
  TenantId,
} from '@rax-digital/domain';

export type OfficeTrialState =
  | { readonly status: 'unavailable' | 'eligible' }
  | {
      readonly status: 'active' | 'expired';
      readonly expiresAt: Date;
      readonly remaining: number;
      readonly operationLimit: number;
      readonly usedOperations: number;
    };

const trialDurationMs = 7 * 24 * 60 * 60 * 1_000;
const trialOperations = 5;

/** An operator-approved, verified customer can start the same bounded trial. */
export class OfficeTrialService {
  public constructor(
    private readonly trials: OfficeTrialRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  public async status(tenantId: TenantId): Promise<OfficeTrialState> {
    const trial = await this.trials.find(tenantId);
    if (trial === null)
      return {
        status: (await this.trials.canOpen(tenantId))
          ? 'eligible'
          : 'unavailable',
      };
    return this.snapshot(trial);
  }

  public async open(tenantId: TenantId): Promise<OfficeTrialState> {
    const now = this.clock();
    const trial = await this.trials.open({
      tenantId,
      now,
      expiresAt: new Date(now.getTime() + trialDurationMs),
      operationLimit: trialOperations,
    });
    return trial === null ? { status: 'unavailable' } : this.snapshot(trial);
  }

  public async claim(
    tenantId: TenantId,
    operationId: string,
  ): Promise<OfficeTrialClaim> {
    return this.trials.claim({ tenantId, operationId, now: this.clock() });
  }

  private snapshot(
    trial: NonNullable<Awaited<ReturnType<OfficeTrialRepository['find']>>>,
  ): OfficeTrialState {
    const expired = trial.expiresAt <= this.clock();
    return {
      status: expired ? 'expired' : 'active',
      expiresAt: trial.expiresAt,
      operationLimit: trial.operationLimit,
      usedOperations: trial.usedOperations,
      remaining: expired
        ? 0
        : Math.max(0, trial.operationLimit - trial.usedOperations),
    };
  }
}
