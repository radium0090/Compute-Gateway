import type { CustomerUserId } from './customer.js';
import type { TenantId } from './api-key.js';

export interface OfficeChatOwner {
  readonly tenantId: TenantId;
  readonly id: CustomerUserId;
}

export interface OfficeChatPreference {
  readonly enabled: boolean;
  readonly generation: string;
}

export interface OfficeSealedChatTurn {
  readonly id: string;
  readonly createdAt: Date;
  readonly sealed: Uint8Array;
}

export interface OfficeChatHistoryRepository {
  preference(owner: OfficeChatOwner): Promise<OfficeChatPreference>;
  setEnabled(owner: OfficeChatOwner, enabled: boolean): Promise<void>;
  read(
    owner: OfficeChatOwner,
    generation: string,
    limit: number,
  ): Promise<readonly OfficeSealedChatTurn[]>;
  append(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    sealed: Uint8Array,
    maxTurns: number,
  ): Promise<boolean>;
  delete(owner: OfficeChatOwner, id?: string): Promise<void>;
  purgeExpired(): Promise<void>;
}
