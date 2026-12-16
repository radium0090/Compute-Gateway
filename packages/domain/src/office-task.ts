import type { TenantId } from './api-key.js';

/** First durable worker can re-create its input from repository-owned fixtures. */
export type OfficeTaskFixture = 'ja-delivery' | 'zh-quote';
export type OfficeTaskStatus =
  'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface OfficeTaskJob {
  readonly tenant: TenantId;
  readonly id: string;
  readonly fixture: OfficeTaskFixture;
  readonly status: OfficeTaskStatus;
  readonly attempts: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly expiresAt: Date;
}

export type OfficeTaskAdmission =
  | { readonly status: 'queued' | 'replay'; readonly job: OfficeTaskJob }
  | { readonly status: 'conflict' | 'unavailable' | 'exhausted' };

export interface OfficeTaskLease {
  readonly job: OfficeTaskJob;
  readonly leaseId: string;
  readonly until: Date;
}

/** One admission and charge, a bounded execution lease, and replay-safe job state. */
export interface OfficeTaskRepository {
  enqueue(
    tenant: TenantId,
    id: string,
    fixture: OfficeTaskFixture,
  ): Promise<OfficeTaskAdmission>;
  get(tenant: TenantId, id: string): Promise<OfficeTaskJob | null>;
  claim(tenant: TenantId, leaseId: string): Promise<OfficeTaskLease | null>;
  finish(
    lease: OfficeTaskLease,
    status: 'completed' | 'failed',
  ): Promise<boolean>;
  cancel(tenant: TenantId, id: string): Promise<boolean>;
}
