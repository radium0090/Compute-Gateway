import type { TenantId } from './api-key.js';
import type { CustomerUserId } from './customer.js';
import type { OfficeTaskKind } from './office-task.js';

export interface OfficeRecurrence {
  readonly id: string;
  readonly cadence: 'daily' | 'weekly';
  readonly firstAt: Date;
  readonly total: number;
}
export interface OfficeRecurrenceState extends OfficeRecurrence {
  readonly nextAt: Date;
  readonly remaining: number;
  readonly status: 'active' | 'finished' | 'cancelled' | 'stopped';
}
export interface OfficeRecurrenceRepository {
  create(
    tenant: TenantId,
    user: CustomerUserId,
    rule: OfficeRecurrence,
    sealed: Uint8Array,
    matchesInstruction: (previous: Uint8Array) => boolean,
  ): Promise<
    | 'created'
    | 'replay'
    | 'conflict'
    | 'invalid_schedule'
    | 'busy'
    | 'unavailable'
  >;
  list(
    tenant: TenantId,
    user: CustomerUserId,
  ): Promise<OfficeRecurrenceState[]>;
  cancel(tenant: TenantId, user: CustomerUserId, id: string): Promise<boolean>;
  dispatch(
    tenant: TenantId,
    kind: OfficeTaskKind,
    prepare: (
      user: string,
      id: string,
      sealed: Uint8Array,
    ) => { id: string; payload: Uint8Array } | null,
  ): Promise<void>;
  purgeExpired(): Promise<void>;
}
