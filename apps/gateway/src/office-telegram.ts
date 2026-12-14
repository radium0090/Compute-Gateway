import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import type { OfficeLeader } from '@rax-digital/application';

interface PrivateUpdate {
  readonly id: number;
  readonly chat: number;
  readonly sentAt: number;
  readonly text: string;
}

const messageLifetimeMs = 10 * 60 * 1_000;
const linkLifetimeMs = 5 * 60 * 1_000;
const maximumDeliveryIds = 512;

function object(input: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof input === 'object' && input !== null
    ? (input as Readonly<Record<string, unknown>>)
    : undefined;
}

function positiveInteger(input: unknown): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input > 0;
}

export function readOfficeTelegramUpdate(
  input: unknown,
): PrivateUpdate | undefined {
  const update = object(input);
  const message = object(update?.message);
  const chat = object(message?.chat);
  const sender = object(message?.from);
  if (
    !positiveInteger(update?.update_id) ||
    !positiveInteger(chat?.id) ||
    chat.type !== 'private' ||
    sender?.id !== chat.id ||
    sender.is_bot !== false ||
    !positiveInteger(message?.date) ||
    typeof message.text !== 'string' ||
    message.text.length > 2_000
  )
    return undefined;
  return {
    id: update.update_id,
    chat: chat.id,
    sentAt: message.date * 1_000,
    text: message.text,
  };
}

const digest = (input: string): Buffer =>
  createHash('sha256').update(input, 'utf8').digest();

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

type LinkChallenge = {
  readonly expiresAt: number;
} & (
  | { readonly state: 'issued'; readonly nonceHash: Buffer }
  | {
      readonly state: 'claimed';
      readonly chat: number;
      readonly codeHash: Buffer;
      attempts: number;
    }
);

/** Telegram only carries text into the same bounded Office used by the Console. */
export class OfficeTelegram {
  private challenge?: LinkChallenge;
  private binding?: { readonly chat: number };
  private readonly deliveries = new Map<number, number>();
  private readonly webhookHash: Buffer;

  public constructor(
    private readonly options: {
      readonly username: string;
      readonly webhookSecret: string;
      readonly origin: string;
      readonly leader: OfficeLeader;
      readonly hasAccess: () => Promise<boolean>;
      readonly clock?: () => number;
    },
  ) {
    this.webhookHash = digest(options.webhookSecret);
  }

  public verifyWebhook(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.length <= 256 &&
      timingSafeEqual(this.webhookHash, digest(value))
    );
  }

  public status():
    'unlinked' | 'awaiting_telegram' | 'awaiting_console' | 'linked' {
    if (this.binding !== undefined) return 'linked';
    const challenge = this.liveChallenge();
    return challenge === undefined
      ? 'unlinked'
      : challenge.state === 'issued'
        ? 'awaiting_telegram'
        : 'awaiting_console';
  }

  public initiate(): string | undefined {
    if (this.binding !== undefined) return undefined;
    const nonce = randomBytes(32).toString('base64url');
    this.challenge = {
      state: 'issued',
      nonceHash: digest(nonce),
      expiresAt: this.now() + linkLifetimeMs,
    };
    return `https://t.me/${this.options.username}?start=${nonce}`;
  }

  /** A Telegram claim alone cannot read or start workspace tasks. */
  public confirm(code: string): boolean {
    const pending = this.liveChallenge();
    if (pending?.state !== 'claimed') return false;
    pending.attempts += 1;
    if (timingSafeEqual(pending.codeHash, digest(code))) {
      this.binding = { chat: pending.chat };
      delete this.challenge;
      return true;
    }
    if (pending.attempts >= 3) delete this.challenge;
    return false;
  }

  public unlink(): void {
    delete this.binding;
    delete this.challenge;
  }

  public async update(input: unknown) {
    const update = readOfficeTelegramUpdate(input);
    const now = this.now();
    if (
      update === undefined ||
      now - update.sentAt >= messageLifetimeMs ||
      update.sentAt - now > 60_000
    )
      return;
    const nonce = /^\/start ([A-Za-z0-9_-]{43})$/.exec(update.text)?.[1];
    if (nonce !== undefined) {
      if (this.binding !== undefined || !(await this.options.hasAccess()))
        return;
      const pending = this.liveChallenge();
      if (
        pending?.state !== 'issued' ||
        !timingSafeEqual(pending.nonceHash, digest(nonce))
      )
        return;
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      this.challenge = {
        state: 'claimed',
        chat: update.chat,
        codeHash: digest(code),
        attempts: 0,
        expiresAt: pending.expiresAt,
      };
      return this.response(
        update.chat,
        `Console にこの確認コードを入力してください。\n\n验证码 / Verification code: ${code}`,
      );
    }

    const binding = this.binding;
    if (
      binding?.chat !== update.chat ||
      !(await this.options.hasAccess()) ||
      binding !== this.binding
    )
      return;
    if (!this.remember(update.id, update.sentAt + messageLifetimeMs)) return;
    const answer = await this.options.leader.message(randomUUID(), update.text);
    if (
      binding !== this.binding ||
      !(await this.options.hasAccess()) ||
      binding !== this.binding
    )
      return;
    return this.response(update.chat, answer.text, answer.run?.id);
  }

  private response(chat: number, body: string, taskId?: string) {
    return officeTelegramResponse(this.options.origin, chat, body, taskId);
  }

  private liveChallenge(): LinkChallenge | undefined {
    if (this.challenge !== undefined && this.challenge.expiresAt <= this.now())
      delete this.challenge;
    return this.challenge;
  }

  private remember(id: number, expiresAt: number): boolean {
    const now = this.now();
    for (const [seen, expiry] of this.deliveries) {
      if (expiry <= now) this.deliveries.delete(seen);
    }
    if (this.deliveries.has(id) || this.deliveries.size >= maximumDeliveryIds)
      return false;
    this.deliveries.set(id, expiresAt);
    return true;
  }

  private now(): number {
    return this.options.clock?.() ?? Date.now();
  }
}

/** Only first-party task links and escaped message text leave this adapter. */
export function officeTelegramResponse(
  origin: string,
  chat: number,
  body: string,
  taskId?: string,
  standardOffice = false,
) {
  const url = new URL('/console/office', origin);
  if (standardOffice) url.searchParams.set('product', 'office');
  if (taskId !== undefined) url.searchParams.set('run', taskId);
  return {
    method: 'sendMessage',
    chat_id: chat,
    parse_mode: 'HTML',
    text: `<b>RAX AI Office</b>\n\n${escapeHtml(body)}`,
    link_preview_options: { is_disabled: true },
    ...(taskId === undefined
      ? {}
      : {
          reply_markup: {
            inline_keyboard: [
              [{ text: 'Open Office / オフィスを開く', url: url.href }],
            ],
          },
        }),
  };
}
