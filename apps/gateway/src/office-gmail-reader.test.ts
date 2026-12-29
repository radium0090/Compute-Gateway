import { describe, it, vi, expect } from 'vitest';
import { gmailReader } from './office-gmail-reader.js';

describe('read-only Gmail search', () => {
  const run = (transport: typeof fetch) =>
    gmailReader(transport).preview(
      'synthetic',
      'from:vendor@example.invalid label:受注 & 配送',
      new AbortController().signal,
    );
  it('allows Gmail filters and returns only requested message headers', async () => {
    const call = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ messages: [{ id: 'abc123' }] }))
      .mockResolvedValueOnce(
        Response.json({
          snippet: 'hidden',
          payload: {
            body: 'hidden',
            headers: [
              { name: 'subject', value: 'Order' },
              { name: 'From', value: 'supplier' },
              { name: 'CC', value: 'hidden' },
              { name: 'Date', value: 'Monday' },
            ],
          },
        }),
      );
    expect(await run(call)).toEqual([
      { from: 'supplier', subject: 'Order', date: 'Monday' },
    ]);
    const urls = call.mock.calls.map(([url, opts]) => {
      expect(opts?.redirect).toBe('error');
      expect(opts?.headers).toEqual({ authorization: 'Bearer synthetic' });
      if (!(url instanceof URL)) throw new Error('Expected a URL');
      return url;
    });
    expect(urls[0]?.searchParams.get('q')).toBe(
      'from:vendor@example.invalid label:受注 & 配送',
    );
    expect(urls[0]?.searchParams.get('maxResults')).toBe('5');
    expect(urls[1]?.pathname).toBe('/gmail/v1/users/me/messages/abc123');
    expect(urls[1]?.searchParams.get('format')).toBe('metadata');
    expect(urls[1]?.searchParams.getAll('metadataHeaders')).toEqual([
      'From',
      'Subject',
      'Date',
    ]);
  });
  it('uses one ID-only search for reminders without fetching any headers', async () => {
    const call = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ messages: [{ id: 'a' }, { id: 'b' }] }),
      )
      .mockRejectedValueOnce(new Error('private'));
    const search = () =>
      gmailReader(call).matches(
        'fixture',
        'is:unread',
        new AbortController().signal,
      );
    expect(await search()).toEqual(['a', 'b']);
    expect(call).toHaveBeenCalledTimes(1);
    await expect(search()).rejects.toThrow('Gmail search unavailable');
  });
  it('bounds malformed replies and hides provider errors', async () => {
    const call = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(
        Response.json({ messages: [{ id: '../anything' }] }),
      )
      .mockResolvedValueOnce(
        Response.json({
          messages: Array.from({ length: 6 }, () => ({ id: '1' })),
        }),
      )
      .mockResolvedValueOnce(Response.json({ junk: 'x'.repeat(33000) }))
      .mockResolvedValueOnce(new Response('private', { status: 429 }))
      .mockRejectedValueOnce(new Error('private'));
    expect(await run(call)).toEqual([]);
    for (let i = 0; i < 5; i++)
      await expect(run(call)).rejects.toThrow('Gmail preview unavailable');
    expect(call).toHaveBeenCalledTimes(6);
  });
});
