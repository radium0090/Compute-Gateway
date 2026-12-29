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

export interface TelegramChatConsent extends OfficeChatOwner {
  readonly grant: string;
  readonly generation: string;
  readonly since: Date;
}
export interface TelegramChatPermissions {
  chatStatus(
    owner: OfficeChatOwner,
  ): Promise<{ personal: boolean; shared: boolean; latest: string | null }>;
  shareChat(owner: OfficeChatOwner, enabled: boolean): Promise<boolean>;
  consent(tenant: TenantId, chat: number): Promise<TelegramChatConsent | null>;
}

export interface OfficeSealedChatTurn {
  readonly pinned: boolean;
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
    filter?: { readonly pinnedOnly?: boolean; readonly id?: string },
  ): Promise<readonly OfficeSealedChatTurn[]>;
  setPinned(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    pinned: boolean,
    limit: number,
  ): Promise<boolean>;
  append(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    sealed: Uint8Array,
    maxTurns: number,
    telegramGrant?: string,
  ): Promise<boolean>;
  delete(owner: OfficeChatOwner, id?: string): Promise<void>;
  purgeExpired(): Promise<void>;
}
