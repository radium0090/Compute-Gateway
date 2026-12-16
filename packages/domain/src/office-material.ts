import type { TenantId } from './api-key.js';

export interface OfficeMaterialLimits {
  readonly maxBytes: number;
  readonly maxFiles: number;
  readonly maxFileBytes: number;
}

export interface OfficeMaterialSummary {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly bytes: number;
  readonly createdAt: Date;
}

export interface OfficeMaterial extends OfficeMaterialSummary {
  readonly content: string;
}

export interface OfficeMaterialRepository {
  list(tenant: TenantId): Promise<readonly OfficeMaterialSummary[]>;
  find(tenant: TenantId, id: string): Promise<OfficeMaterial | null>;
  match(tenant: TenantId, phrase: string): Promise<readonly OfficeMaterial[]>;
  add(
    tenant: TenantId,
    material: OfficeMaterial,
    limits: OfficeMaterialLimits,
  ): Promise<'saved' | 'full' | 'unavailable'>;
  remove(tenant: TenantId, id: string): Promise<boolean>;
}
