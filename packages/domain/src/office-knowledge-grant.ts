import type { TenantId } from './api-key.js';
import type { CustomerUserId } from './customer.js';

/** One verified user's read authorization for one project and one leased step. */
export interface OfficeKnowledgeScope {
  readonly tenant: TenantId;
  readonly owner: CustomerUserId;
  readonly task: string;
  readonly step: number;
  readonly project: string;
  readonly expiresAt: Date;
}

export interface OfficeKnowledgeEvidence {
  readonly title: string;
  readonly excerpt: string;
  readonly source: string;
  readonly version: string;
}

export interface OfficeKnowledgeReadScope extends OfficeKnowledgeScope {
  readonly role: 'researcher' | 'engineer';
}

export interface OfficeKnowledgeGrantRepository {
  issue(
    input: OfficeKnowledgeScope & {
      readonly digest: string;
      readonly lease: string;
    },
  ): Promise<boolean>;
  current(digest: string): Promise<OfficeKnowledgeReadScope | null>;
  /** Returns null for an invalid grant or exhausted read budget. */
  search(
    digest: string,
    query: string,
  ): Promise<readonly OfficeKnowledgeEvidence[] | null>;
  revoke(
    tenant: TenantId,
    owner: CustomerUserId,
    digest: string,
  ): Promise<boolean>;
}
