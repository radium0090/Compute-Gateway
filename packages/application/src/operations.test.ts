import { describe, expect, it, vi } from 'vitest';
import type { OperationsRepository } from '@rax-digital/domain';
import { Operations } from './operations.js';

const actor = { actor: 'operator', request: 'request' };
const msg = {
  kind: 'reply',
  id: 'reply',
  inquiry: 'ticket',
  text: '  Thanks  ',
} as const;
function fixture() {
  const store = {
    report: vi.fn<OperationsRepository['report']>().mockResolvedValue({
      offices: [],
      campaigns: [],
      replies: [],
      events: [],
      ledger: [],
    }),
    reserveReply: vi
      .fn<OperationsRepository['reserveReply']>()
      .mockResolvedValue('hello@example.com'),
    settleReply: vi.fn<OperationsRepository['settleReply']>(),
    placement: vi.fn<OperationsRepository['placement']>(),
    change: vi.fn<OperationsRepository['change']>().mockResolvedValue(true),
  };
  const mail = { reply: vi.fn().mockResolvedValue('accepted') };
  return { store, mail, ops: new Operations(store, mail) };
}
describe('Office operator boundaries', () => {
  it('disables billing and does not reserve when mail is unconfigured', async () => {
    const { store } = fixture();
    const ops = new Operations(store);
    expect(await ops.report()).toMatchObject({
      billing: 'disabled',
      mailEnabled: false,
    });
    expect(await ops.run(actor, msg)).toBe('unavailable');
    expect(store.reserveReply).not.toHaveBeenCalled();
  });
  it('only sends trimmed text to the reserved address, once', async () => {
    const { ops, mail, store } = fixture();
    expect(await ops.run(actor, { ...msg, text: ' ' })).toBe('conflict');
    expect(await ops.run(actor, msg)).toBe('ok');
    expect(mail.reply).toHaveBeenCalledWith(
      'hello@example.com',
      'Thanks',
      'reply',
    );
    expect(store.settleReply).toHaveBeenCalledWith('reply', 'accepted');
    store.reserveReply.mockResolvedValue(null);
    expect(await ops.run(actor, msg)).toBe('conflict');
    expect(mail.reply).toHaveBeenCalledTimes(1);
  });
  it('does not retry an uncertain delivery', async () => {
    const { ops, mail, store } = fixture();
    mail.reply.mockRejectedValue(new Error('timeout'));
    expect(await ops.run(actor, msg)).toBe('unknown');
    expect(store.settleReply).toHaveBeenCalledWith('reply', 'unknown');
    expect(mail.reply).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid ledger movements before writing', async () => {
    const { ops, store } = fixture();
    for (const delta of [-11, 0, 1000000])
      expect(
        await ops.run(actor, {
          kind: 'credits',
          id: 'id',
          tenant: 't',
          expected: 10,
          reason: 'correction',
          delta,
        }),
      ).toBe('conflict');
    expect(store.change).not.toHaveBeenCalled();
  });
  it.each([
    'javascript:alert(0)',
    'https://a:b@host.example',
    'https://a.example:90',
    'http://a.example',
    'not a link',
  ])('blocks %s on both write and display', async (destination) => {
    const { ops, store } = fixture();
    const draft = {
      advertiser: 'Acme',
      headline: 'Sponsor',
      locale: 'ja',
      startsAt: '2026-02-01',
      endsAt: '2026-02-02',
      destination,
    } as const;
    expect(await ops.run(actor, { kind: 'sponsor', id: 'id', draft })).toBe(
      'conflict',
    );
    expect(store.change).not.toHaveBeenCalled();
    store.placement.mockResolvedValue(draft);
    expect(await ops.placement('tenant', 'ja')).toBeNull();
  });
});
