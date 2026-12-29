import { randomUUID, randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { OfficeMailWatches, OfficeGmail } from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type MailWatch,
  type MailWatchStore,
} from '@rax-digital/domain';
import { createOfficeTaskCipher } from './office-task-cipher.js';
import { registerOfficeGmail } from './office-gmail-routes.js';
import { createMailNotifier } from './office-task-telegram.js';
import { postOfficeTaskNotice } from './office-task-telegram-send.js';

const base = '/console/api/office/gmail';
const request = {
  method: 'POST' as const,
  url: base + '/reminder',
  payload: {
    firstAt: '2030-02-02T09:00:00Z',
    query: 'label:orders',
    cadence: 'daily',
    consent: true,
  },
};

function fixture() {
  const owner = {
    userId: customerUserId(randomUUID()),
    tenantId: tenantId(randomUUID()),
    sessionHash: randomUUID(),
  };
  const cipher = createOfficeTaskCipher(
    randomBytes(32).toString('base64url'),
    'rax-office-mail-watch',
  );
  const grant = { attempt: randomUUID(), sealed: new Uint8Array() };
  const matches = vi.fn<() => Promise<string[]>>().mockResolvedValue(['first']);
  const mail = new OfficeGmail(
    owner.tenantId,
    {
      read: () => Promise.resolve(grant),
      active: () => Promise.resolve(true),
      begin: vi.fn(),
      commit: vi.fn(),
      remove: vi.fn(),
    },
    { seal: vi.fn(), open: () => 'fixture' },
    {
      refresh: () => Promise.resolve('access'),
      begin: vi.fn(),
      complete: vi.fn(),
      cancelPending: vi.fn(),
      revoke: vi.fn(),
    },
    { matches, preview: vi.fn() },
    vi.fn(),
  );
  const notify = vi.fn(() => Promise.resolve(true));
  let rule: MailWatch | null = null;
  let fingerprint: string | null = null;
  const current = vi.fn(() => Promise.resolve(true));
  const store: MailWatchStore = {
    status: () => Promise.resolve({ linked: true, watch: rule }),
    schedule: (_owner, value) => {
      if (rule) return Promise.resolve(false);
      rule = {
        ...value,
        outcome: 'scheduled',
        checkedAt: null,
        expiresAt: new Date('2030-02-05'),
      };
      return Promise.resolve(true);
    },
    cancel: (_owner, id) => {
      if (rule?.id === id) rule = null;
      return Promise.resolve();
    },
    current,
    claim: (_tenant, runId) =>
      Promise.resolve(
        rule
          ? {
              ...owner,
              ...rule,
              runId,
              fingerprint,
              attempt: grant.attempt,
              chatId: 12345,
            }
          : null,
      ),
    record: (_check, outcome, value) => {
      fingerprint = value;
      if (rule) rule = { ...rule, outcome };
      return Promise.resolve(true);
    },
  };
  const watch = new OfficeMailWatches(
    mail,
    store,
    cipher,
    randomUUID,
    (s) => s,
    notify,
  );
  const run = () => watch.tick(new AbortController().signal);
  const create = () =>
    watch.create(owner, { ...request.payload, cadence: 'daily' });
  const status = async () => (await watch.status(owner)).rule?.outcome;
  return { owner, watch, mail, current, notify, matches, run, create, status };
}

describe('Personal mail reminders', () => {
  it('recovers the polling loop after a store error and stops it when the gateway closes', async () => {
    const f = fixture();
    const tick = vi
      .spyOn(f.watch, 'tick')
      .mockRejectedValueOnce(new Error('private'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const app = Fastify();
    registerOfficeGmail(app, f.mail, () => Promise.resolve(f.owner), f.watch);
    try {
      await app.ready();
      await vi.advanceTimersByTimeAsync(60000);
      expect(tick).toHaveBeenCalledTimes(2);
      await app.close();
      await vi.advanceTimersByTimeAsync(60000);
      expect(tick).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('requires explicit consent; returns a scoped rule, never the sealed data or chat ID', async () => {
    const f = fixture();
    const app = Fastify();
    registerOfficeGmail(app, f.mail, () => Promise.resolve(f.owner), f.watch);
    try {
      expect(
        (
          await app.inject({
            ...request,
            payload: { ...request.payload, consent: false },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            ...request,
            payload: { ...request.payload, cadence: 'hourly' },
          })
        ).statusCode,
      ).toBe(400);
      const res = await app.inject(request);
      expect(res.statusCode).toBe(201);
      const { rule } = res.json<{ rule: { id: string } }>();
      expect(rule).toMatchObject({
        cadence: 'daily',
        query: request.payload.query,
        outcome: 'scheduled',
      });
      expect(rule).not.toHaveProperty('payload');
      expect(rule).not.toHaveProperty('chatId');
      expect((await app.inject(request)).statusCode).toBe(409);
      expect((await app.inject({ url: base })).json()).toEqual({
        connected: true,
        reminder: { linked: true, rule },
      });
      expect(
        (
          await app.inject({
            url: request.url + '/' + rule.id,
            method: 'DELETE',
          })
        ).statusCode,
      ).toBe(204);
      expect(await f.status()).toBeUndefined();
    } finally {
      await app.close();
    }
  });
  it('does not notify on empty or unchanged results, including ambiguous delivery', async () => {
    const f = fixture();
    await f.create();
    f.matches
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['one', 'two'])
      .mockResolvedValueOnce(['two', 'one']);
    await f.run();
    expect(await f.status()).toBe('empty');
    f.notify.mockResolvedValueOnce(false);
    await f.run();
    expect(await f.status()).toBe('unconfirmed');
    await f.run();
    expect(await f.status()).toBe('unchanged');
    expect(f.notify).toHaveBeenCalledTimes(1);
    await f.run();
    expect(await f.status()).toBe('sent');
    expect(f.notify).toHaveBeenLastCalledWith(12345, expect.any(AbortSignal));
  });
  it('stops before reading on revocation or a failed refresh/search', async () => {
    const f = fixture();
    await f.create();
    f.current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await f.run();
    expect(f.matches).not.toHaveBeenCalled();
    f.matches.mockRejectedValueOnce(new Error('private'));
    await f.run();
    expect(await f.status()).toBe('failed');
    expect(f.notify).not.toHaveBeenCalled();
    await expect(
      f.watch.status({ ...f.owner, tenantId: tenantId(randomUUID()) }),
    ).rejects.toThrow();
  });
  it('restricts the Telegram notice to the authenticated settings link and static text', async () => {
    const origin = 'https://office.example.invalid';
    const token = '000000:synthetic_test_token_not_real';
    const notifier = createMailNotifier(origin, token);
    expect(await notifier(12345, AbortSignal.abort())).toBe(false);
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true }));
    const input = { chatId: 12345, outcome: 'mail', query: 'private-filter' };
    const url = origin + '/console/office?product=office&view=';
    expect(
      await postOfficeTaskNotice(input, token, url + 'tasks', transport),
    ).toBe(false);
    expect(
      await postOfficeTaskNotice(input, token, url + 'settings', transport),
    ).toBe(true);
    expect(transport.mock.calls[0]?.[1]?.body).not.toContain(input.query);
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
