import type { TenantId } from './api-key.js';

export type OfficeTaskStatus =
  'scheduled' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type OfficeTaskNotice =
  'off' | 'pending' | 'attempted' | 'delivered' | 'not_confirmed';
export type OfficeTaskKind = 'leader_text' | 'leader_workflow';

export interface OfficeTaskJob {
  readonly tenant: TenantId;
  readonly id: string;
  readonly status: OfficeTaskStatus;
  readonly notify: boolean;
  readonly notice: OfficeTaskNotice;
  readonly attempts: number;
  readonly createdAt: Date;
  readonly scheduledAt?: Date;
  readonly updatedAt: Date;
  readonly expiresAt: Date;
}

export type OfficeTaskAdmission =
  | { readonly status: 'queued' | 'replay'; readonly job: OfficeTaskJob }
  | {
      readonly status:
        | 'conflict'
        | 'invalid_schedule'
        | 'unavailable'
        | 'exhausted'
        | 'busy'
        | 'notification_unavailable';
    };

export interface OfficeTaskLease {
  readonly job: OfficeTaskJob;
  readonly kind: OfficeTaskKind;
  readonly payload: Uint8Array;
  readonly leaseId: string;
  readonly until: Date;
}

export type OfficeTaskFinish =
  | { readonly status: 'completed'; readonly result: Uint8Array }
  | { readonly status: 'failed' };

export interface OfficeTaskRecord {
  readonly job: OfficeTaskJob;
  readonly result: Uint8Array | null;
}

export interface OfficeTaskNoticeAttempt {
  readonly jobId: string;
  readonly chatId: number;
  readonly outcome: 'completed' | 'failed';
}

/** One admission and charge, a bounded execution lease, and replay-safe job state. */
export interface OfficeTaskRepository {
  enqueue(
    tenant: TenantId,
    id: string,
    payload: Uint8Array,
    notify: boolean,
    kind?: OfficeTaskKind,
    scheduledAt?: Date,
  ): Promise<OfficeTaskAdmission>;
  get(tenant: TenantId, id: string): Promise<OfficeTaskRecord | null>;
  list(tenant: TenantId): Promise<readonly OfficeTaskJob[]>;
  claim(tenant: TenantId, leaseId: string): Promise<OfficeTaskLease | null>;
  finish(lease: OfficeTaskLease, outcome: OfficeTaskFinish): Promise<boolean>;
  cancel(tenant: TenantId, id: string): Promise<boolean>;
  remove(tenant: TenantId, id: string): Promise<boolean>;
  purgeExpired(): Promise<void>;
  claimNotice(tenant: TenantId): Promise<OfficeTaskNoticeAttempt | null>;
  noticeCurrent(
    tenant: TenantId,
    attempt: OfficeTaskNoticeAttempt,
  ): Promise<boolean>;
  finishNotice(tenant: TenantId, id: string, delivered: boolean): Promise<void>;
}
