import type { TenantId } from './api-key.js';
import type { CustomerUserId } from './customer.js';

/** Mailbox permissions are personal even within a shared tenant. */
export interface GmailOwner {
  readonly tenantId: TenantId;
  readonly userId: CustomerUserId;
}
export interface GmailGrant {
  readonly attempt: string;
  readonly sealed: Uint8Array;
}

/** Only authenticated ciphertext and opaque consent identifiers reach storage. */
export interface GmailGrantStore {
  begin(owner: GmailOwner, attempt: string): Promise<boolean>;
  commit(owner: GmailOwner, grant: GmailGrant): Promise<boolean>;
  read(owner: GmailOwner): Promise<GmailGrant | null>;
  active(owner: GmailOwner, attempt: string): Promise<boolean>;
  remove(owner: GmailOwner): Promise<GmailGrant | null>;
}
