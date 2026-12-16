import type { TenantId } from './api-key.js';

export const officeSemanticDistanceLimit = 0.58;

export interface OfficePassage {
  readonly line: number;
  readonly text: string;
}

export interface OfficeIndexedPassage extends OfficePassage {
  readonly embedding: readonly number[];
}

export interface OfficeSemanticHit {
  readonly id: string;
  readonly title: string;
  readonly line: number;
  readonly excerpt: string;
}

export interface OfficeSemanticIndex {
  ready(): Promise<boolean>;
  indexed(tenant: TenantId, profile: string): Promise<readonly string[]>;
  enabled(tenant: TenantId): Promise<readonly string[]>;
  reserve(input: {
    readonly tenant: TenantId;
    readonly id: string;
    readonly intent: string;
    readonly profile: string;
    readonly maximumFiles: number;
  }): Promise<'reserved' | 'indexed' | 'busy' | 'full' | 'missing'>;
  finish(input: {
    readonly tenant: TenantId;
    readonly id: string;
    readonly intent: string;
    readonly passages: readonly OfficeIndexedPassage[];
  }): Promise<boolean>;
  abandon(tenant: TenantId, id: string, intent: string): Promise<void>;
  remove(tenant: TenantId, id: string): Promise<boolean>;
  search(
    tenant: TenantId,
    profile: string,
    embedding: readonly number[],
  ): Promise<readonly OfficeSemanticHit[]>;
}
