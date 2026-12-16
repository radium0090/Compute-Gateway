import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { tenantId } from '@rax-digital/domain';

import { createOfficeTaskCipher } from './office-task-cipher.js';
import { postOfficeTaskNotice } from './office-task-telegram-send.js';

describe('Office task protection', () => {
  it('authenticates the tenant, task, purpose and encrypted bytes', () => {
    const cipher = createOfficeTaskCipher(
      randomBytes(32).toString('base64url'),
    );
    const owner = tenantId(randomUUID());
    const task = randomUUID();
    const secret = 'sensitive synthetic data';
    const sealed = cipher.seal(owner, task, 'request', secret);
    expect(cipher.open(owner, task, 'request', sealed)).toBe(secret);
    expect(cipher.seal(owner, task, 'request', secret)).not.toEqual(sealed);
    expect(
      cipher.open.bind(cipher, tenantId(randomUUID()), task, 'request', sealed),
    ).toThrow();
    expect(
      cipher.open.bind(cipher, owner, randomUUID(), 'request', sealed),
    ).toThrow();
    expect(cipher.open.bind(cipher, owner, task, 'result', sealed)).toThrow();
    const changed = Buffer.from(sealed);
    changed.writeUInt8(
      (changed[changed.length - 1] ?? 0) ^ 1,
      changed.length - 1,
    );
    expect(cipher.open.bind(cipher, owner, task, 'request', changed)).toThrow();
  });

  it('sends only a generic status to a positive private chat with a Console link', async () => {
    const fakeBotToken = '000000:synthetic_test_token_not_real';
    const link =
      'https://office.example.invalid/console/office?product=office&view=tasks';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true }));
    await expect(
      postOfficeTaskNotice(
        {
          chatId: 123456,
          outcome: 'completed',
          unexpectedText: 'never forwarded',
        },
        fakeBotToken,
        link,
        fetcher,
      ),
    ).resolves.toBe(true);
    const request = fetcher.mock.calls[0];
    expect(request?.[0]).toBe(
      'https://api.telegram.org/bot' + fakeBotToken + '/sendMessage',
    );
    expect(request?.[1]).toMatchObject({ method: 'POST', redirect: 'error' });
    const body = request?.[1]?.body;
    expect(typeof body === 'string' ? body : '').toContain(link);
    expect(typeof body === 'string' ? body : '').not.toContain(
      'never forwarded',
    );
    await expect(
      postOfficeTaskNotice(
        { chatId: -100123, outcome: 'failed' },
        fakeBotToken,
        link,
        fetcher,
      ),
    ).resolves.toBe(false);
    await expect(
      postOfficeTaskNotice(
        { chatId: 123456, outcome: 'failed' },
        fakeBotToken,
        'http://office.example.invalid/console/office?product=office&view=tasks',
        fetcher,
      ),
    ).resolves.toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
