import { describe, expect, it, vi } from 'vitest';

import {
  OfficeEmbeddingClient,
  splitOfficeText,
} from './office-semantic-adapters.js';

const config = {
  url: 'https://embed.example.test/v1/embeddings',
  key: 'synthetic',
  model: 'fixture-v1',
  dimensions: 2,
};

describe('Office semantic adapters', () => {
  it('keeps original line references for Japanese material with CRLFs', async () => {
    const first = '最初の記載。'.repeat(166);
    const text = `${first}\r\n\r\n出張費の領収書を提出してください。`;
    const results = await splitOfficeText(text);
    const last = results.find((item) => item.text.startsWith('出張費'));
    expect(last).toMatchObject({
      line: 3,
      text: '出張費の領収書を提出してください。',
    });
  });

  it('rejects redirects, reorders provider vectors, and versions by model without using the secret', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
        }),
      ),
    );
    const client = new OfficeEmbeddingClient(config, fetcher);
    expect(await client.embed(['文書 A', '文書 B'])).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      config.url,
      expect.objectContaining({ redirect: 'error', method: 'POST' }),
    );
    expect(
      new OfficeEmbeddingClient({ ...config, key: 'different' }).profile,
    ).toBe(client.profile);
    expect(
      new OfficeEmbeddingClient({ ...config, model: 'fixture-v2' }).profile,
    ).not.toBe(client.profile);
  });

  it('rejects a provider result with duplicate indices', async () => {
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          data: [
            { index: 0, embedding: [1, 0] },
            { index: 0, embedding: [0, 1] },
          ],
        }),
      ),
    );
    await expect(
      new OfficeEmbeddingClient(config, fetcher).embed(['a', 'b']),
    ).rejects.toThrow('Invalid Office embedding vector');
  });

  it.each([
    [401, 'provider_rejected'],
    [429, 'rate_limit'],
    [503, 'provider_unavailable'],
  ])(
    'labels upstream %i without exposing the body or making another call',
    async (status, reason) => {
      const fetcher = vi.fn<typeof fetch>(() =>
        Promise.resolve(new Response('opaque provider payload', { status })),
      );
      await expect(
        new OfficeEmbeddingClient(config, fetcher).embed(['phrase']),
      ).rejects.toMatchObject({
        name: 'OfficeEmbeddingUnavailable',
        reason,
        message: 'Office embeddings are unavailable',
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[0]).toBe(config.url);
    },
  );

  it('labels network failures and malformed responses', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('opaque connection details'))
      .mockResolvedValueOnce(new Response('{malformed'));
    const client = new OfficeEmbeddingClient(config, fetcher);
    await expect(client.embed(['phrase'])).rejects.toMatchObject({
      reason: 'connection',
    });
    await expect(client.embed(['phrase'])).rejects.toMatchObject({
      reason: 'invalid_response',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
