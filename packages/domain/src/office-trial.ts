import type { TenantId } from './api-key.js';
import type { CustomerUserId } from './customer.js';

/** Approval uses the standard verified-customer operator workflow. */
export const officeTrialPlanCode = 'office_trial';

export interface OfficeTrial {
  readonly openedAt: Date;
  readonly expiresAt: Date;
  readonly operationLimit: number;
  readonly usedOperations: number;
}

export type OfficeTrialClaim =
  'admitted' | 'duplicate' | 'unavailable' | 'exhausted';

/** Records quota accounting metadata only, never task messages or drafts. */
export interface OfficeTrialRepository {
  canOpen(tenantId: TenantId): Promise<boolean>;
  find(tenantId: TenantId): Promise<OfficeTrial | null>;
  open(input: {
    readonly tenantId: TenantId;
    readonly now: Date;
    readonly expiresAt: Date;
    readonly operationLimit: number;
  }): Promise<OfficeTrial | null>;
  claim(input: {
    readonly tenantId: TenantId;
    readonly operationId: string;
    readonly now: Date;
  }): Promise<OfficeTrialClaim>;
}

/** One private chat per trial tenant and one trial tenant per private chat. */
export interface OfficeTrialBindingRepository {
  chatForTenant(tenantId: TenantId): Promise<number | null>;
  tenantForChat(chatId: number): Promise<TenantId | null>;
  link(
    tenantId: TenantId,
    chatId: number,
    now: Date,
    confirmedBy?: CustomerUserId,
  ): Promise<boolean>;
  unlink(tenantId: TenantId): Promise<void>;
}
