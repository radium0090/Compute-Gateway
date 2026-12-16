import { describe, expect, it, vi } from 'vitest';

import { probeOfficeRag } from './office-rag-probe.js';

const basis = Array.from({ length: 6 }, (_, row) =>
  Array.from({ length: 6 }, (_, col) => Number(row === col)),
);

describe('synthetic Office semantic provider probe', () => {
  it('checks Japanese and Chinese paraphrases and rejects unrelated queries', async () => {
    const embed = vi.fn(() =>
      Promise.resolve([...basis.slice(0, 4), ...basis]),
    );
    const report = await probeOfficeRag({ dimensions: 6, embed });
    expect(embed).toHaveBeenCalledOnce();
    expect(report.passed).toBe(true);
    expect(report.cases.map(({ actual }) => actual)).toEqual([
      'ja-expenses',
      'ja-leave',
      'zh-orders',
      'zh-assets',
      null,
      null,
    ]);
  });

  it('does not pass an output just because a provider returned a vector', async () => {
    const embed = vi.fn(() =>
      Promise.resolve(Array.from({ length: 10 }, () => [1, 0])),
    );
    const report = await probeOfficeRag({ dimensions: 2, embed });
    expect(report.passed).toBe(false);
    expect(
      report.cases.find(({ case: name }) => name === 'ja-irrelevant')?.passed,
    ).toBe(false);
  });
});
