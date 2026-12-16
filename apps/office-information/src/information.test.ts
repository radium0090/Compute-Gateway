import { describe, expect, it, vi } from 'vitest';

import { runPublicLookup } from './public-lookup.js';
import { fetchWeather } from './weather.js';
import { searchPublicWeb } from './web-search.js';

const signal = new AbortController().signal;
const clock = () => new Date('2026-12-16T14:30:00Z');
const times = [
  '2026-12-16T18:00:00+09:00',
  '2026-12-17T00:00:00+09:00',
  '2026-12-17T06:00:00+09:00',
];
const area = { code: '270000' };
function forecast(issued = '2026-12-16T17:00:00+09:00') {
  return [
    {
      reportDatetime: issued,
      timeSeries: [
        { timeDefines: times, areas: [{ area, weathers: ['くもり', '晴れ'] }] },
        { timeDefines: times, areas: [{ area, pops: ['30', '0', ''] }] },
      ],
    },
  ];
}

describe('read-only Office information tools', () => {
  it('carries Osaka into a today follow-up, but never overrides unsupported explicit locations', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json(forecast())));
    const tools = { signal, fetcher, clock };
    const first = await runPublicLookup(
      {
        name: 'weather_forecast',
        args: { location: 'osaka', day: 'tomorrow' },
      },
      tools,
    );
    if (first.status !== 'ok' || !('areaContext' in first))
      throw new Error('Expected a successful weather lookup');
    const next = { name: 'weather_forecast', args: { day: 'today' } };
    await expect(
      runPublicLookup(next, { ...tools, priorWeather: first.areaContext }),
    ).resolves.toMatchObject({
      status: 'ok',
      forecast: { area: '大阪府', date: '2026-12-16' },
    });
    await expect(runPublicLookup(next, tools)).resolves.toEqual({
      status: 'invalid',
    });
    await expect(
      runPublicLookup(
        {
          name: 'weather_forecast',
          args: { location: 'london', day: 'today' },
        },
        { ...tools, priorWeather: first.areaContext },
      ),
    ).resolves.toEqual({ status: 'invalid' });
    await expect(
      runPublicLookup({ name: 'send_email', args: {} }, tools),
    ).resolves.toEqual({ status: 'invalid' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('uses local Japanese dates and the official area, and never substitutes tomorrow data', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json(forecast())));
    const today = await fetchWeather(
      { location: 'osaka', day: 'today' },
      signal,
      fetcher,
      clock,
    );
    expect(today).toMatchObject({
      status: 'ok',
      forecast: {
        date: '2026-12-16',
        issuedAt: '2026-12-16T17:00:00+09:00',
        conditions: 'くもり',
        rain: [{ startsAt: times[0], percent: 30 }],
        source: {
          url: 'https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=270000',
        },
      },
    });
    const tomorrow = await fetchWeather(
      { location: 'osaka', day: 'tomorrow' },
      signal,
      fetcher,
      clock,
    );
    expect(tomorrow).toMatchObject({
      status: 'ok',
      forecast: {
        date: '2026-12-17',
        conditions: '晴れ',
        rain: [{ startsAt: times[1], percent: 0 }],
      },
    });
    const requestUrl = fetcher.mock.calls[0]?.[0];
    expect(requestUrl instanceof URL ? requestUrl.href : undefined).toBe(
      'https://www.jma.go.jp/bosai/forecast/data/forecast/270000.json',
    );
  });

  it('rejects yesterday, ambiguous/missing data, unknown locations, and pre-cancelled turns', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(forecast('2026-12-15T11:00:00+09:00')),
      )
      .mockResolvedValueOnce(Response.json(forecast()))
      .mockResolvedValueOnce(Response.json({ wrong: 'shape' }));
    const osaka = { location: 'osaka', day: 'today' };
    await expect(fetchWeather(osaka, signal, fetcher, clock)).resolves.toEqual({
      status: 'no_data',
    });
    await expect(
      fetchWeather({ ...osaka, location: 'tokyo' }, signal, fetcher, clock),
    ).resolves.toEqual({ status: 'no_data' });
    await expect(fetchWeather(osaka, signal, fetcher, clock)).resolves.toEqual({
      status: 'no_data',
    });
    await expect(
      fetchWeather(
        { ...osaka, location: 'constructor' },
        signal,
        fetcher,
        clock,
      ),
    ).resolves.toEqual({ status: 'invalid' });
    await expect(
      fetchWeather({ ...osaka, date: '2026-02-02' }, signal, fetcher, clock),
    ).resolves.toEqual({ status: 'invalid' });
    await expect(
      fetchWeather(osaka, AbortSignal.abort(), fetcher, clock),
    ).resolves.toEqual({ status: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('bounds decompressed responses and does not expose transport errors', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json('x'.repeat(100 * 1024)))
      .mockRejectedValueOnce(new Error('response may contain private material'))
      .mockResolvedValueOnce(new Response('not JSON', { status: 200 }));
    for (let count = 0; count < 3; count++) {
      await expect(
        fetchWeather(
          { location: 'osaka', day: 'today' },
          signal,
          fetcher,
          clock,
        ),
      ).resolves.toEqual({ status: 'unavailable' });
    }
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
  });

  it('sends a public query to a fixed search origin and returns only limited source snippets', async () => {
    const valid = (id: number) => ({
      url: 'https://www.jma.go.jp/page-' + String(id),
      title: 'Japanese public forecast',
      description: 'Public data summary',
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        web: {
          results: [
            { ...valid(100), url: 'javascript:alert(1)' },
            { ...valid(100), url: 'https://127.0.0.1/page' },
            {
              ...valid(100),
              url: 'https://credential@outside.example.com/page',
            },
            { ...valid(100), url: 'https://service.internal/page' },
            valid(0),
            valid(0),
            valid(1),
            valid(2),
            valid(3),
            valid(4),
          ],
        },
      }),
    );
    const result = await searchPublicWeb(
      { query: '大阪 天気 市 官方', language: 'ja' },
      { key: 'synthetic-test-key', signal, fetcher },
    );
    expect(result.status).toBe('ok');
    expect(result.status === 'ok' ? result.hits : []).toEqual(
      [0, 1, 2, 3].map((index) => ({
        title: valid(index).title,
        url: valid(index).url,
        snippet: valid(index).description,
      })),
    );
    const url = fetcher.mock.calls[0]?.[0];
    if (!(url instanceof URL)) throw new Error('Expected a typed URL');
    expect(url.origin + url.pathname).toBe(
      'https://api.search.brave.com/res/v1/web/search',
    );
    expect(url.searchParams.get('q')).toBe('大阪 天気 市 官方');
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      redirect: 'error',
      headers: { 'x-subscription-token': 'synthetic-test-key' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not search when disabled or given extra conversation and attachment fields', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const query = { query: 'latest public release', language: 'en' };
    await expect(searchPublicWeb(query, { signal, fetcher })).resolves.toEqual({
      status: 'disabled',
    });
    await expect(
      searchPublicWeb(
        { ...query, attachment: 'fake private data' },
        {
          key: 'synthetic-key',
          signal,
          fetcher,
        },
      ),
    ).resolves.toEqual({ status: 'invalid' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
