import { describe, expect, it } from 'vitest';

import { ResendCustomerMailer } from './customer-mailer.js';

describe('ResendCustomerMailer', () => {
  it('sends a plain-text inquiry reply with a stable receipt and one recipient', async () => {
    const sent: RequestInit[] = [];
    const mailer = new ResendCustomerMailer({
      apiKey: 'test-only',
      from: 'support@example.com',
      origin: 'https://example.com',
      fetch: (_url, init) => {
        if (init) sent.push(init);
        return Promise.resolve(new Response(null, { status: 202 }));
      },
    });
    expect(
      await mailer.reply('one@example.com,two@example.com', 'Hi', 'abc'),
    ).toBe('failed');
    expect(await mailer.reply('one@example.com', 'Hi', 'abc')).toBe('accepted');
    expect(sent).toHaveLength(1);
    expect(new Headers(sent[0]?.headers).get('Idempotency-Key')).toBe(
      'inquiry-abc',
    );
    const body = sent[0]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON body');
    expect(JSON.parse(body)).toMatchObject({
      to: ['one@example.com'],
      text: 'Hi',
    });
  });
  it('sends a bounded verification link through the configured sender', async () => {
    const calls: {
      readonly url: string;
      readonly options: RequestInit | undefined;
    }[] = [];
    const request: typeof fetch = (input, options) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      calls.push({ url, options });
      return Promise.resolve(new Response(null, { status: 202 }));
    };
    const mailer = new ResendCustomerMailer({
      apiKey: 'secret-resend-key',
      from: 'RAX <console@example.com>',
      origin: 'https://gateway.example.com',
      fetch: request,
    });
    await mailer.sendEmailVerification({
      email: 'owner@example.com',
      displayName: 'Owner',
      verificationToken: 'token/value',
    });
    expect(calls[0]?.url).toBe('https://api.resend.com/emails');
    expect(calls[0]?.options?.body).toContain(
      'https://gateway.example.com/console/verify?token=token%2Fvalue',
    );
    expect(calls[0]?.options?.body).not.toContain('secret-resend-key');
  });

  it('fails closed when the mail provider rejects delivery', async () => {
    const mailer = new ResendCustomerMailer({
      apiKey: 'secret-resend-key',
      from: 'RAX <console@example.com>',
      origin: 'https://gateway.example.com',
      fetch: () => Promise.resolve(new Response(null, { status: 400 })),
    });
    await expect(
      mailer.sendPasswordReset({
        email: 'owner@example.com',
        displayName: 'Owner',
        resetToken: 'token',
      }),
    ).rejects.toThrow('Transactional email delivery failed');
  });

  it('keeps Office email links and instructions in the Japanese Office flow', async () => {
    const messages: string[] = [];
    const mailer = new ResendCustomerMailer({
      apiKey: 'fake-resend-key',
      from: 'RAX <console@example.com>',
      origin: 'https://gateway.example.com',
      fetch: (_input, options) => {
        if (typeof options?.body !== 'string') {
          throw new TypeError('Expected a JSON request body');
        }
        messages.push(options.body);
        return Promise.resolve(new Response(null, { status: 202 }));
      },
    });
    const owner = {
      email: 'owner@example.com',
      displayName: 'Customer',
      office: true,
    } as const;
    await mailer.sendEmailVerification({
      ...owner,
      verificationToken: 'token/value',
    });
    await mailer.sendPasswordReset({ ...owner, resetToken: 'token/value' });
    expect(messages[0]).toContain(
      '/console/verify?token=token%2Fvalue&product=office',
    );
    expect(messages[0]).toContain('メールアドレスを確認');
    expect(messages[1]).toContain(
      '/console/reset-password?token=token%2Fvalue&product=office',
    );
    expect(messages[1]).toContain('パスワードの再設定');
  });
});
