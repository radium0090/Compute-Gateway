import type {
  OfficeChatOwner,
  TelegramChatPermissions,
  TenantId,
} from '@rax-digital/domain';
import type { OfficeChatHistory } from './office-chat-history.js';
import type { OfficeConversation } from './office-conversation.js';

/** The private webhook never supplies a user ID, context, tool grants or message roles. */
export class OfficeTelegramChat {
  constructor(
    private readonly permissions: TelegramChatPermissions,
    private readonly history: OfficeChatHistory,
    private readonly conversation: Pick<OfficeConversation, 'respond'>,
  ) {}
  get tenant() {
    return this.history.tenant;
  }
  status(owner: OfficeChatOwner) {
    if (owner.tenantId !== this.tenant) return undefined;
    return this.permissions.chatStatus(owner);
  }
  set(owner: OfficeChatOwner, enabled: boolean) {
    if (owner.tenantId !== this.tenant) return false;
    return this.permissions.shareChat(owner, enabled);
  }
  /** undefined preserves the original trial workflow. null drops a stale delivery. */
  async reply(
    tenant: TenantId,
    chat: number,
    sentAt: number,
    operationId: string,
    message: string,
  ): Promise<string | null | undefined> {
    if (tenant !== this.tenant || message.trim().startsWith('/'))
      return undefined;
    const owner = await this.permissions.consent(tenant, chat);
    if (!owner) return undefined;
    if (sentAt < owner.since.getTime()) return null;
    const current = async () => {
      const grant = await this.permissions.consent(tenant, chat);
      return (
        grant?.grant === owner.grant &&
        grant.id === owner.id &&
        grant.generation === owner.generation
      );
    };
    const context = await this.history.prepare(owner, false);
    if (context?.generation !== owner.generation || !(await current()))
      return null;
    const answer = await this.conversation.respond({
      tenant,
      operationId,
      message,
      history: context.history,
      signal: AbortSignal.timeout(20000),
    });
    if (answer.status === 'duplicate' || !(await current())) return null;
    if (answer.status === 'exhausted')
      return '利用枠に達しました。 / 已达到试用额度。';
    if (answer.status !== 'answered')
      return '回答できませんでした。 / 暂时无法回复。';
    if (
      !(await this.history.save(
        owner,
        owner.generation,
        operationId,
        message,
        answer,
        owner.grant,
      )) ||
      !(await current())
    )
      return null;
    return answer.text;
  }
}
