import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

import type {
  OfficeTrialBindingRepository,
  CustomerUserId,
  TenantId,
} from '@rax-digital/domain';

import {
  officeTelegramResponse,
  readOfficeTelegramUpdate,
} from './office-telegram.js';
import type { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

type Pending = {
  readonly expiresAt: number;
  readonly member: CustomerUserId | undefined;
} & (
  | { readonly kind: 'link'; readonly nonce: Buffer }
  | {
      readonly kind: 'claim';
      readonly chat: number;
      readonly code: Buffer;
      attempts: number;
    }
);

const fiveMinutes = 5 * 60 * 1_000;
const updateLifetime = 10 * 60 * 1_000;
const digest = (value: string) => createHash('sha256').update(value).digest();

/** The bot maps each verified private chat to one durable trial tenant. */
export class OfficeTrialTelegram {
  private readonly pending = new Map<TenantId, Pending>();
  private readonly linking = new Map<TenantId, Promise<boolean>>();
  private readonly seen = new Map<number, number>();
  private readonly webhookHash: Buffer;

  public constructor(
    private readonly options: {
      readonly username: string;
      readonly webhookSecret: string;
      readonly origin: string;
      readonly workspaces: OfficeTrialWorkspaces;
      readonly bindings: OfficeTrialBindingRepository;
      readonly historyTenant?: TenantId;
      readonly conversation?: import('@rax-digital/application').OfficeTelegramChat;
      readonly clock?: () => number;
    },
  ) {
    this.webhookHash = digest(options.webhookSecret);
  }

  public verifyWebhook(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length <= 256 &&
      timingSafeEqual(digest(value), this.webhookHash)
    );
  }

  public async status(
    tenant: TenantId,
  ): Promise<'unlinked' | 'awaiting_telegram' | 'awaiting_console' | 'linked'> {
    if ((await this.options.bindings.chatForTenant(tenant)) !== null)
      return 'linked';
    this.prune();
    const pending = this.pending.get(tenant);
    return pending?.kind === 'link'
      ? 'awaiting_telegram'
      : pending?.kind === 'claim'
        ? 'awaiting_console'
        : 'unlinked';
  }

  public async initiate(
    tenant: TenantId,
    member?: CustomerUserId,
  ): Promise<string | undefined> {
    if (
      (await this.options.bindings.chatForTenant(tenant)) !== null ||
      this.linking.has(tenant)
    )
      return;
    this.prune();
    if (!this.pending.has(tenant) && this.pending.size >= 32) return;
    const nonce = randomBytes(32).toString('base64url');
    this.pending.set(tenant, {
      kind: 'link',
      member,
      nonce: digest(nonce),
      expiresAt: this.now() + fiveMinutes,
    });
    return `https://t.me/${this.options.username}?start=${nonce}`;
  }

  public async confirm(
    tenant: TenantId,
    code: string,
    confirmedBy?: CustomerUserId,
  ): Promise<boolean> {
    this.prune();
    const pending = this.pending.get(tenant);
    if (pending?.kind !== 'claim' || pending.member !== confirmedBy)
      return false;
    pending.attempts += 1;
    if (!timingSafeEqual(pending.code, digest(code))) {
      if (pending.attempts >= 3) this.pending.delete(tenant);
      return false;
    }
    this.pending.delete(tenant);
    const link = this.options.bindings.link(
      tenant,
      pending.chat,
      new Date(this.now()),
      confirmedBy,
    );
    this.linking.set(tenant, link);
    try {
      return await link;
    } finally {
      this.linking.delete(tenant);
    }
  }

  public async unlink(tenant: TenantId): Promise<void> {
    this.pending.delete(tenant);
    await this.linking.get(tenant)?.catch(() => false);
    await this.options.bindings.unlink(tenant);
  }

  public async update(input: unknown) {
    const update = readOfficeTelegramUpdate(input);
    const now = this.now();
    if (
      update === undefined ||
      now - update.sentAt >= updateLifetime ||
      update.sentAt - now > 60_000
    )
      return;
    const nonce = /^\/start ([A-Za-z0-9_-]{43})$/.exec(update.text)?.[1];
    this.prune();
    if (nonce !== undefined) return this.claimLink(update.chat, nonce);
    const tenant = await this.options.bindings.tenantForChat(update.chat);
    if (
      tenant === null ||
      (await this.options.workspaces.status(tenant)).status !== 'active'
    )
      return;
    if (this.seen.has(update.id) || this.seen.size >= 512) return;
    this.seen.set(update.id, update.sentAt + updateLifetime);
    if (
      update.text.trim() === '/history' &&
      this.options.historyTenant === tenant
    ) {
      if ((await this.options.bindings.tenantForChat(update.chat)) !== tenant)
        return;
      const url = new URL(
        '/console/office?product=office&view=history',
        this.options.origin,
      );
      // The binding proves the trial tenant, not the signed-in Console user.
      // Never include transcript text, a bearer credential, or a user ID.
      return officeTelegramResponse(
        this.options.origin,
        update.chat,
        `Web 版の会話履歴は Console にログインして確認してください。\n${url.href}`,
      );
    }
    const id = this.operationId(tenant, update.chat, update.id);
    const answer = await this.options.conversation?.reply(
      tenant,
      update.chat,
      update.sentAt,
      id,
      update.text,
    );
    if (answer === null) return;
    if (answer !== undefined) {
      const text =
        answer.length > 3900
          ? Array.from(answer).slice(0, 1900).join('') + '…\n/history'
          : answer;
      return officeTelegramResponse(this.options.origin, update.chat, text);
    }
    const workspace = await this.options.workspaces.workspace(tenant);
    if (
      workspace === undefined ||
      (await this.options.bindings.tenantForChat(update.chat)) !== tenant
    )
      return;
    const result = await workspace.leader.message(id, update.text);
    if (
      (await this.options.workspaces.status(tenant)).status !== 'active' ||
      (await this.options.bindings.tenantForChat(update.chat)) !== tenant
    )
      return;
    return officeTelegramResponse(
      this.options.origin,
      update.chat,
      result.text,
      result.run?.id,
      true,
    );
  }

  private async claimLink(chat: number, nonce: string) {
    if ((await this.options.bindings.tenantForChat(chat)) !== null) return;
    const hash = digest(nonce);
    for (const [tenant, pending] of this.pending) {
      if (pending.kind !== 'link' || !timingSafeEqual(pending.nonce, hash))
        continue;
      if (
        (await this.options.workspaces.status(tenant)).status !== 'active' ||
        this.pending.get(tenant) !== pending ||
        pending.expiresAt <= this.now()
      )
        return;
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      this.pending.set(tenant, {
        kind: 'claim',
        member: pending.member,
        chat,
        code: digest(code),
        attempts: 0,
        expiresAt: pending.expiresAt,
      });
      return officeTelegramResponse(
        this.options.origin,
        chat,
        `Console でこのコードを入力してください。\n\n验证码 / Verification code: ${code}`,
      );
    }
    return undefined;
  }

  private operationId(tenant: TenantId, chat: number, update: number): string {
    const raw = createHmac('sha256', this.options.webhookSecret)
      .update(`office-trial:${tenant}:${String(chat)}:${String(update)}`)
      .digest('hex');
    const variant = (8 | (Number.parseInt(raw.slice(16, 17), 16) & 3)).toString(
      16,
    );
    return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-4${raw.slice(13, 16)}-${variant}${raw.slice(17, 20)}-${raw.slice(20, 32)}`;
  }

  private prune(): void {
    const now = this.now();
    for (const [tenant, pending] of this.pending)
      if (pending.expiresAt <= now) this.pending.delete(tenant);
    for (const [id, expiresAt] of this.seen)
      if (expiresAt <= now) this.seen.delete(id);
  }

  private now(): number {
    return this.options.clock?.() ?? Date.now();
  }
}
