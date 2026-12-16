import { describe, expect, it, vi } from 'vitest';

import { createOfficeInformationWorker } from './office-information-worker.js';

const weather = {
  name: 'weather_forecast' as const,
  args: { location: 'osaka' as const, day: 'today' as const },
};
const signal = new AbortController().signal;

describe('Office information worker boundary', () => {
  it('returns a plain-text answer with the verified source, and rejects foreign or missing evidence', async () => {
    const forecast = {
      area: '大阪府',
      date: '2026-12-16',
      issuedAt: '2026-12-16T17:00:00+09:00',
      conditions: 'くもり',
      rain: [{ startsAt: '2026-12-16T18:00:00+09:00', percent: 30 }],
      source: {
        title: '気象庁',
        url: 'https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=270000',
      },
    };
    const run = vi
      .fn()
      .mockResolvedValueOnce({ status: 'ok', forecast })
      .mockResolvedValueOnce({
        status: 'ok',
        forecast: {
          ...forecast,
          source: {
            ...forecast.source,
            url: 'https://other.example.com/bosai/forecast/',
          },
        },
      })
      .mockRejectedValueOnce(new Error('do not expose this'));
    const worker = createOfficeInformationWorker(undefined, run);
    const reply = await worker.lookup(weather, 'zh-hans', signal);
    expect(reply.text).toContain('大阪府 · 2026-12-16');
    expect(reply.text).toContain('18:00 — 30%');
    expect(reply.sources).toEqual([forecast.source]);
    const unexpected = await worker.lookup(weather, 'zh-hans', signal);
    const outage = await worker.lookup(weather, 'zh-hans', signal);
    expect(unexpected.sources).toBeUndefined();
    expect(outage).toEqual(unexpected);
    expect(outage.text).toContain('没能核实');
  });

  it('denies web search without its separately configured credential', async () => {
    const run = vi.fn();
    const worker = createOfficeInformationWorker(undefined, run);
    await worker.lookup(
      { name: 'web_search', args: { language: 'en', query: 'public release' } },
      'en',
      signal,
    );
    expect(run).not.toHaveBeenCalled();
  });
});
