import type {
  Delivery,
  MutationResult,
  OperationsRepository,
  OperatorCommand,
  OperatorContext,
} from '@rax-digital/domain';
import { officePlans } from './office-pricing.js';
/** A single reply, never an arbitrary recipient, attachment or mailing list. */
export interface InquiryMailer {
  reply(email: string, text: string, id: string): Promise<Delivery>;
}

function validDestination(s: string) {
  try {
    const url = new URL(s);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname.includes('.') &&
      !/[\s\\]/u.test(s)
    );
  } catch {
    return false;
  }
}
/** Commercial features default to off. No payment provider is contacted. */
export class Operations {
  constructor(
    private readonly store: OperationsRepository,
    private readonly mail?: InquiryMailer,
  ) {}
  public async report() {
    return {
      ...(await this.store.report()),
      plans: officePlans,
      mailEnabled: Boolean(this.mail),
      billing: 'disabled' as const,
    };
  }
  public async placement(tenant: string, locale: string) {
    const ad = await this.store.placement(tenant, locale);
    return ad && validDestination(ad.destination) ? ad : null;
  }
  public async run(
    context: OperatorContext,
    command: OperatorCommand,
  ): Promise<MutationResult> {
    if (command.kind === 'reply') {
      if (!this.mail) return 'unavailable';
      const text = command.text.trim();
      if (!text) return 'conflict';
      const email = await this.store.reserveReply(
        context,
        command.id,
        command.inquiry,
      );
      if (!email) return 'conflict';
      let status: Delivery = 'unknown';
      try {
        status = await this.mail.reply(email, text, command.id);
      } catch {
        /* Timeout may mean delivered. Never replay blindly. */
      }
      await this.store.settleReply(command.id, status);
      return status === 'accepted' ? 'ok' : status;
    }
    if (
      command.kind === 'credits' &&
      (!command.delta ||
        (command.delta < 0 && command.reason === 'grant') ||
        command.expected + command.delta < 0 ||
        command.expected + command.delta > 1000000)
    )
      return 'conflict';
    if (command.kind === 'sponsor') {
      const d = command.draft;
      if (
        !validDestination(d.destination) ||
        !d.advertiser.trim() ||
        !d.headline.trim() ||
        !(Date.parse(d.endsAt) > Date.parse(d.startsAt))
      )
        return 'conflict';
    }
    return (await this.store.change(context, command)) ? 'ok' : 'conflict';
  }
}
