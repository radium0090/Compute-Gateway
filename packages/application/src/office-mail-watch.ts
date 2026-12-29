import type {
  GmailOwner,
  MailWatchStore,
  MailCadence,
} from '@rax-digital/domain';
import type { OfficeGmail } from './office-gmail.js';
import type { OfficeTaskCipher } from './office-tasks.js';

export class OfficeMailWatches {
  constructor(
    private readonly mail: OfficeGmail,
    private readonly store: MailWatchStore,
    private readonly cipher: OfficeTaskCipher,
    private readonly uuid: () => string,
    private readonly fingerprint: (value: string) => string,
    private readonly notify: (
      chatId: number,
      signal: AbortSignal,
    ) => Promise<boolean>,
  ) {}
  private verify(owner: GmailOwner) {
    if (owner.tenantId !== this.mail.tenant)
      throw new Error('Office unavailable');
  }
  async status(owner: GmailOwner) {
    this.verify(owner);
    const { linked, watch } = await this.store.status(owner);
    if (!watch) return { linked, rule: null };
    const { id, cadence, nextAt, expiresAt, outcome, checkedAt } = watch;
    let query: string | null = null;
    try {
      query = this.cipher.open(
        owner.tenantId,
        owner.userId + ':' + id,
        'request',
        watch.payload,
      );
    } catch {
      // A key change must not make a rule impossible to delete.
    }
    return {
      linked,
      rule: {
        id,
        cadence,
        nextAt: nextAt < expiresAt ? nextAt : null,
        expiresAt,
        checkedAt,
        outcome,
        query,
      },
    };
  }
  async create(
    owner: GmailOwner,
    input: {
      query: string;
      cadence: MailCadence;
      firstAt: string;
      consent: boolean;
    },
  ) {
    this.verify(owner);
    const query = input.query.trim();
    const nextAt = new Date(input.firstAt);
    if (
      !input.consent ||
      !query ||
      query.length > 256 ||
      !Number.isFinite(nextAt.getTime())
    )
      return false;
    const id = this.uuid();
    const payload = this.cipher.seal(
      owner.tenantId,
      owner.userId + ':' + id,
      'request',
      query,
    );
    return this.store.schedule(owner, {
      id,
      payload,
      nextAt,
      cadence: input.cadence,
    });
  }
  cancel(owner: GmailOwner, id: string) {
    this.verify(owner);
    return this.store.cancel(owner, id);
  }
  async tick(shutdown: AbortSignal) {
    const cancelled = () => shutdown.aborted;
    if (cancelled()) return;
    const check = await this.store.claim(this.mail.tenant, this.uuid());
    if (!check) return;
    const signal = AbortSignal.any([shutdown, AbortSignal.timeout(18000)]);
    const current = () => this.store.current(check);
    let ids: string[] | null;
    try {
      const query = this.cipher.open(
        check.tenantId,
        check.userId + ':' + check.id,
        'request',
        check.payload,
      );
      ids = await this.mail.matches(
        check,
        query,
        signal,
        check.attempt,
        current,
      );
    } catch {
      // A failed refresh or unreadable rule must not keep consuming trial quota.
      if (!shutdown.aborted) await this.store.record(check, 'failed', null);
      return;
    }
    if (!ids || cancelled()) return;
    if (!ids.length) {
      await this.store.record(check, 'empty', null);
      return;
    }
    const digest = this.fingerprint(JSON.stringify([check.id, ...ids.sort()]));
    if (digest === check.fingerprint) {
      await this.store.record(check, 'unchanged', digest);
      return;
    }
    // Persist before contacting Telegram. Never automatically resend on timeout.
    if (
      !(await this.store.record(check, 'unconfirmed', digest)) ||
      !(await current()) ||
      signal.aborted
    )
      return;
    if (await this.notify(check.chatId, signal))
      await this.store.record(check, 'sent', digest);
  }
}
