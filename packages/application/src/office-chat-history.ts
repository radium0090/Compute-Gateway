import type {
  OfficeChatHistoryRepository,
  OfficeChatOwner,
  OfficeSealedChatTurn,
  TenantId,
} from '@rax-digital/domain';

import type { OfficePublicReply } from './office-public-information.js';
import type { OfficeTaskCipher } from './office-tasks.js';
import { hasOfficeTextControls } from './office-text.js';

export const officeChatRetention = { turns: 200, days: 30, page: 12 } as const;
const maxPins = 3;
// Fit all pins into the existing context budget without silently truncating text.
function canPin(message: string) {
  return (
    !hasOfficeTextControls(message) &&
    new TextEncoder().encode(JSON.stringify(message)).length <= 800
  );
}

interface Transcript {
  message: string;
  answer: string;
  sources?: OfficePublicReply['sources'];
}

/** Distinct from Gateway content, group connectors, and background jobs. */
export class OfficeChatHistory {
  public constructor(
    private readonly repository: OfficeChatHistoryRepository,
    private readonly cipher: OfficeTaskCipher,
    public readonly tenant: TenantId,
  ) {}

  private assertScope(owner: OfficeChatOwner) {
    if (owner.tenantId !== this.tenant)
      throw new Error('Office history is not enrolled');
  }

  private binding(owner: OfficeChatOwner, id: string) {
    return JSON.stringify(['console-chat', owner.id, id]);
  }

  private decode(owner: OfficeChatOwner, row: OfficeSealedChatTurn) {
    const plain = this.cipher.open(
      owner.tenantId,
      this.binding(owner, row.id),
      'result',
      row.sealed,
    );
    const content = JSON.parse(plain) as Transcript;
    return {
      ...content,
      id: row.id,
      created_at: row.createdAt.toISOString(),
      pinned: row.pinned,
      can_pin: canPin(content.message),
    };
  }

  public async setPinned(owner: OfficeChatOwner, id: string, pinned: boolean) {
    this.assertScope(owner);
    const state = await this.repository.preference(owner);
    if (!state.enabled) return false;
    if (pinned) {
      const [row] = await this.repository.read(owner, state.generation, 1, {
        id,
      });
      if (!row || !this.decode(owner, row).can_pin) return false;
    }
    return this.repository.setPinned(
      owner,
      state.generation,
      id,
      pinned,
      maxPins,
    );
  }

  public async prepare(owner: OfficeChatOwner, includePins = true) {
    this.assertScope(owner);
    const state = await this.repository.preference(owner);
    if (!state.enabled) return undefined;
    const [rows, notes] = await Promise.all([
      this.repository.read(owner, state.generation, 3),
      includePins
        ? this.repository.read(owner, state.generation, maxPins, {
            pinnedOnly: true,
          })
        : [],
    ]);
    return {
      pinned: notes.map((row) => this.decode(owner, row).message),
      generation: state.generation,
      history: [...rows].reverse().flatMap((row) => {
        const { message, answer } = this.decode(owner, row);
        return [
          { role: 'member' as const, text: message },
          { role: 'leader' as const, text: answer.slice(0, 2000) },
        ];
      }),
    };
  }

  public async save(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    message: string,
    reply: OfficePublicReply,
    telegramGrant?: string,
  ) {
    this.assertScope(owner);
    const sealed = this.cipher.seal(
      owner.tenantId,
      this.binding(owner, id),
      'result',
      JSON.stringify({
        message,
        answer: reply.text,
        ...(reply.sources ? { sources: reply.sources } : {}),
      }),
    );
    if (sealed.byteLength > 32_768) return false;
    return this.repository.append(
      owner,
      generation,
      id,
      sealed,
      officeChatRetention.turns,
      telegramGrant,
    );
  }

  public async page(
    owner: OfficeChatOwner,
    query = '',
    offset = 0,
    pinnedOnly = false,
  ) {
    this.assertScope(owner);
    const { enabled, generation } = await this.repository.preference(owner);
    const phrase = query.trim().normalize('NFKC').toLowerCase();
    // The cap keeps decryption/search bounded; the query and searchable
    // contents never enter SQL, audit logs or an external index.
    const rows = enabled
      ? await this.repository.read(
          owner,
          generation,
          phrase
            ? officeChatRetention.turns
            : offset + officeChatRetention.page + 1,
          { pinnedOnly },
        )
      : [];
    const hits = rows
      .map((row) => this.decode(owner, row))
      .filter(
        (turn) =>
          !phrase ||
          [turn.message, turn.answer].some((value) =>
            value.normalize('NFKC').toLowerCase().includes(phrase),
          ),
      );
    return {
      enabled,
      turns: hits.slice(offset, offset + officeChatRetention.page),
      more: hits.length > offset + officeChatRetention.page,
      retention: officeChatRetention,
    };
  }

  public setEnabled(owner: OfficeChatOwner, enabled: boolean) {
    this.assertScope(owner);
    return this.repository.setEnabled(owner, enabled);
  }

  public delete(owner: OfficeChatOwner, id?: string) {
    this.assertScope(owner);
    return this.repository.delete(owner, id);
  }

  public purgeExpired() {
    return this.repository.purgeExpired();
  }
}
