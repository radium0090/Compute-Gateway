import { describe, expect, it } from 'vitest';

import { OfficeLeader, OfficePilot } from '@rax-digital/application';
import { tenantId } from '@rax-digital/domain';

import { OfficeTelegram } from './office-telegram.js';

function fixture() {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const pilot = new OfficePilot(
    tenantId('local-tenant'),
    () => Promise.resolve(true),
    clock,
  );
  const telegram = new OfficeTelegram({
    username: 'TestOfficeBot',
    webhookSecret: 'fake-secret-used-only-in-telegram-unit-tests',
    origin: 'https://gateway.example.test',
    leader: new OfficeLeader(pilot),
    hasAccess: () => pilot.invitedTenantIsActive(),
    clock,
  });
  const claim = async (url: string | undefined, date = now) =>
    telegram.update({
      update_id: 1,
      message: {
        date: Math.floor(date / 1_000),
        from: { id: 20, is_bot: false },
        chat: { type: 'private', id: 20 },
        text: `/start ${url === undefined ? '' : (new URL(url).searchParams.get('start') ?? '')}`,
      },
    });
  return {
    telegram,
    pilot,
    claim,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('Office Telegram binding', () => {
  it('does not claim an expired link or an old webhook delivery', async () => {
    const { telegram, pilot, claim, advance } = fixture();
    const stale = telegram.initiate();
    advance(5 * 60 * 1_000);
    expect(await claim(stale)).toBeUndefined();
    expect(telegram.status()).toBe('unlinked');
    expect(await claim(telegram.initiate(), 1_799_900_000_000)).toBeUndefined();
    expect(telegram.status()).toBe('awaiting_telegram');
    await pilot.close();
  });

  it('invalidates the confirmation after three wrong attempts', async () => {
    const { telegram, pilot, claim } = fixture();
    const response = await claim(telegram.initiate());
    const valid = /\d{6}/u.exec(response?.text ?? '')?.[0];
    if (valid === undefined) throw new Error('Expected a confirmation code');
    const invalid = valid === '123456' ? '654321' : '123456';
    expect(telegram.confirm(invalid)).toBe(false);
    expect(telegram.confirm(invalid)).toBe(false);
    expect(telegram.confirm(invalid)).toBe(false);
    expect(telegram.confirm(valid)).toBe(false);
    expect(telegram.status()).toBe('unlinked');
    await pilot.close();
  });
});
