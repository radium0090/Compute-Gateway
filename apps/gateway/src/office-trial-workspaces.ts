import {
  OfficeLeader,
  OfficePilot,
  type OfficeTrialService,
  type OfficeTrialState,
  type OfficePilotWorker,
} from '@rax-digital/application';
import type { TenantId } from '@rax-digital/domain';

interface TrialWorkspace {
  readonly pilot: OfficePilot;
  readonly leader: OfficeLeader;
  touchedAt: number;
}

const workspaceLimit = 32;
const idleMs = 60 * 60 * 1_000;

/** Ephemeral workspace contents are isolated; the trial allowance is durable. */
export class OfficeTrialWorkspaces {
  private readonly workspaces = new Map<TenantId, TrialWorkspace>();
  private closing = false;

  public constructor(
    private readonly trials: OfficeTrialService,
    private readonly clock = Date.now,
    private readonly worker?: (tenant: TenantId) => OfficePilotWorker,
  ) {}

  public status(tenant: TenantId): Promise<OfficeTrialState> {
    return this.trials.status(tenant);
  }

  public open(tenant: TenantId): Promise<OfficeTrialState> {
    return this.trials.open(tenant);
  }

  /** Called only after the server resolves an active customer's trial. */
  public async workspace(
    tenant: TenantId,
  ): Promise<TrialWorkspace | undefined> {
    const now = this.clock();
    for (const [key, entry] of this.workspaces) {
      if (now - entry.touchedAt >= idleMs) {
        this.workspaces.delete(key);
        await entry.pilot.close();
      }
    }
    if (this.closing) return undefined;
    const cached = this.workspaces.get(tenant);
    if (cached !== undefined) {
      cached.touchedAt = now;
      return cached;
    }
    if (this.workspaces.size >= workspaceLimit) return undefined;
    const pilot = new OfficePilot(
      tenant,
      async () => (await this.status(tenant)).status === 'active',
      this.clock,
      this.worker?.(tenant),
      (operationId) => this.trials.claim(tenant, operationId),
    );
    const workspace = {
      pilot,
      leader: new OfficeLeader(pilot),
      touchedAt: now,
    };
    this.workspaces.set(tenant, workspace);
    return workspace;
  }

  public async close(): Promise<void> {
    this.closing = true;
    const entries = [...this.workspaces.values()];
    this.workspaces.clear();
    await Promise.all(entries.map((entry) => entry.pilot.close()));
  }
}
