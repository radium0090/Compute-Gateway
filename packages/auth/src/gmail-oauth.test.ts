import { createHash, randomUUID } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { customerUserId, tenantId } from '@rax-digital/domain';
import { GmailOAuthClient } from './gmail-oauth.js';

const origin = 'https://console.example.invalid';
const scope = 'https://www.googleapis.com/auth/gmail.readonly';
const options = {
  consoleOrigin: origin,
  clientId: 'test-client',
  clientSecret: randomUUID(),
};
const actor = {
  tenantId: tenantId(randomUUID()),
  userId: customerUserId(randomUUID()),
  sessionHash: randomUUID(),
};
function fixture() {
  const fetchImpl = vi.fn<typeof fetch>();
  const client = new GmailOAuthClient({ ...options, fetchImpl });
  const start = () => new URL(client.begin(actor)).searchParams;
  return { client, fetchImpl, start };
}
describe('Gmail read-only OAuth', () => {
  it('only exchanges a matching PKCE challenge once and revokes via the request body', async () => {
    const { client, start, fetchImpl } = fixture();
    const params = start();
    expect(params.get('scope')).toBe(scope);
    expect(params.get('redirect_uri')).toBe(
      origin + '/console/api/office/gmail/callback',
    );
    expect(params.has('client_secret')).toBe(false);
    expect(params.get('access_type')).toBe('offline');
    expect(params.get('code_challenge_method')).toBe('S256');
    const state = params.get('state') ?? '';
    const refresh = randomUUID(),
      access = randomUUID();
    const grant = { scope, token_type: 'Bearer', access_token: access };
    fetchImpl
      .mockResolvedValueOnce(
        Response.json({ ...grant, refresh_token: refresh }),
      )
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(new Response(null));
    const code = randomUUID();
    const pending = client.complete(actor, state, code);
    await expect(client.complete(actor, state, code)).rejects.toThrow();
    expect(await pending).toBe(refresh);
    const req = fetchImpl.mock.calls[0]?.[1];
    expect(req?.redirect).toBe('error');
    if (!(req?.body instanceof URLSearchParams))
      throw new Error('Expected a form');
    const verifier = req.body.get('code_verifier') ?? '';
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      params.get('code_challenge'),
    );
    expect(await client.refresh(refresh)).toBe(access);
    expect(await client.revoke(actor, refresh)).toBe(true);
    expect(fetchImpl.mock.calls[2]?.[0]).toBe(
      'https://oauth2.googleapis.com/revoke',
    );
    const revokeBody = fetchImpl.mock.calls[2]?.[1]?.body;
    expect(
      revokeBody instanceof URLSearchParams && revokeBody.get('token'),
    ).toBe(refresh);
  });
  it('rejects account substitution, denial, replay, stale tabs and expiry before calling Google', async () => {
    const { client, start, fetchImpl } = fixture();
    const old = start().get('state') ?? '';
    const state = start().get('state') ?? '';
    await expect(client.complete(actor, old, 'unused')).rejects.toThrow();
    for (const change of [
      { tenantId: tenantId(randomUUID()) },
      { userId: customerUserId(randomUUID()) },
      { sessionHash: randomUUID() },
    ])
      await expect(
        client.complete({ ...actor, ...change }, state, 'unused'),
      ).rejects.toThrow();
    await expect(client.complete(actor, state, undefined)).rejects.toThrow();
    await expect(client.complete(actor, state, 'unused')).rejects.toThrow();
    vi.useFakeTimers();
    try {
      const stale = start().get('state') ?? '';
      vi.advanceTimersByTime(600000);
      await expect(client.complete(actor, stale, 'unused')).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('drops a late exchange even if revocation fails and the transport ignores abort', async () => {
    const { client, start, fetchImpl } = fixture();
    const response = Promise.withResolvers<Response>();
    fetchImpl
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const state = start().get('state') ?? '';
    const pending = client.complete(actor, state, randomUUID());
    const signal = fetchImpl.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    expect(await client.revoke(actor, randomUUID())).toBe(false);
    expect(signal?.aborted).toBe(true);
    response.resolve(
      Response.json({
        access_token: randomUUID(),
        refresh_token: randomUUID(),
        token_type: 'Bearer',
        scope,
      }),
    );
    await expect(pending).rejects.toThrow('Invalid Gmail authorization');
    await expect(client.complete(actor, state, randomUUID())).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('supersedes stale devices without cancelling a different account or tenant', async () => {
    const { client, start, fetchImpl } = fixture();
    const stale = start().get('state') ?? '';
    const newDevice = { ...actor, sessionHash: randomUUID() };
    const current =
      new URL(client.begin(newDevice)).searchParams.get('state') ?? '';
    client.cancelPending({ ...actor, tenantId: tenantId(randomUUID()) });
    client.cancelPending({ ...actor, userId: customerUserId(randomUUID()) });
    await expect(client.complete(actor, stale, randomUUID())).rejects.toThrow();
    await expect(
      client.complete(actor, current, randomUUID()),
    ).rejects.toThrow();
    const refresh = randomUUID();
    fetchImpl.mockResolvedValueOnce(
      Response.json({
        access_token: randomUUID(),
        refresh_token: refresh,
        token_type: 'Bearer',
        scope,
      }),
    );
    expect(await client.complete(newDevice, current, randomUUID())).toBe(
      refresh,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects unexpected scopes, missing refresh grants and sensitive provider errors', async () => {
    const { client, start, fetchImpl } = fixture();
    const grant = { access_token: randomUUID(), token_type: 'Bearer', scope };
    fetchImpl
      .mockResolvedValueOnce(
        Response.json({
          ...grant,
          scope: scope + ' https://www.googleapis.com/auth/gmail.send',
        }),
      )
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(
        new Response(options.clientSecret, { status: 400 }),
      )
      .mockRejectedValueOnce(new Error(options.clientSecret))
      .mockRejectedValueOnce(new Error(options.clientSecret));
    for (const message of [
      'Gmail authorization failed',
      'Gmail offline consent required',
      'Gmail authorization failed',
      'Gmail authorization failed',
    ])
      await expect(
        client.complete(actor, start().get('state') ?? '', randomUUID()),
      ).rejects.toThrow(message);
    expect(await client.revoke(actor, randomUUID())).toBe(false);
    expect(
      () =>
        new GmailOAuthClient({
          ...options,
          consoleOrigin: 'http://example.invalid',
        }),
    ).toThrow();
  });
});
