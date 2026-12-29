import type { GmailOwner } from './office-gmail.js';
import type { TenantId } from './api-key.js';

export type MailCadence = 'daily' | 'weekly';
export type MailOutcome =
  | 'scheduled'
  | 'empty'
  | 'unchanged'
  | 'sent'
  | 'unconfirmed'
  | 'failed'
  | 'stopped'
  | 'exhausted';
export interface MailSchedule {
  id: string;
  cadence: MailCadence;
  nextAt: Date;
  payload: Uint8Array;
}
export interface MailWatch extends MailSchedule {
  outcome: MailOutcome;
  expiresAt: Date;
  checkedAt: Date | null;
}
export interface MailCheck extends GmailOwner {
  id: string;
  runId: string;
  payload: Uint8Array;
  attempt: string;
  fingerprint: string | null;
  chatId: number;
}
export interface MailWatchStore {
  status(
    owner: GmailOwner,
  ): Promise<{ linked: boolean; watch: MailWatch | null }>;
  schedule(owner: GmailOwner, rule: MailSchedule): Promise<boolean>;
  cancel(owner: GmailOwner, id: string): Promise<void>;
  claim(tenant: TenantId, runId: string): Promise<MailCheck | null>;
  current(check: MailCheck): Promise<boolean>;
  record(
    check: MailCheck,
    outcome: MailOutcome,
    fingerprint: string | null,
  ): Promise<boolean>;
}
