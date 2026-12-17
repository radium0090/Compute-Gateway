import type { TenantId } from './api-key.js';
import type { OfficeTaskLease } from './office-task.js';

export const officeStepRoles = [
  'leader',
  'researcher',
  'writer',
  'reviewer',
  'engineer',
] as const;
export const officeStepActions = [
  'respond',
  'search_public',
  'search_knowledge',
  'draft',
  'review',
  'code',
] as const;
export type OfficeStepRole = (typeof officeStepRoles)[number];
export type OfficeStepAction = (typeof officeStepActions)[number];

export interface OfficeStepSpec {
  /** Steps are numbered in dependency order. Dependencies must come first. */
  readonly position: number;
  readonly role: OfficeStepRole;
  readonly action: OfficeStepAction;
  readonly after: readonly number[];
}

export interface OfficeStepEvent extends OfficeStepSpec {
  readonly status: 'waiting' | 'working' | 'completed' | 'failed';
  readonly attempts: number;
  readonly updatedAt: Date;
}

export interface OfficeStepRecord extends OfficeStepEvent {
  readonly result: Uint8Array | null;
}

export interface OfficeWorkflowRepository {
  /** Only a current parent lease may see work-in-progress contents or make changes. */
  read(lease: OfficeTaskLease): Promise<readonly OfficeStepRecord[] | null>;
  seed(
    lease: OfficeTaskLease,
    plan: readonly OfficeStepSpec[],
  ): Promise<boolean>;
  begin(lease: OfficeTaskLease, position: number): Promise<boolean>;
  finish(
    lease: OfficeTaskLease,
    position: number,
    result: Uint8Array | null,
  ): Promise<boolean>;
  events(tenant: TenantId, jobId: string): Promise<readonly OfficeStepEvent[]>;
}
