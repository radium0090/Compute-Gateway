import { describe, expect, it, vi } from 'vitest';
import { tenantId } from '@rax-digital/domain';

import { OfficeGroundedAnswers } from './office-grounded-answer.js';
import {
  OfficeEmbeddingUnavailable,
  type OfficeSemanticService,
} from './office-semantic.js';
import type { OfficeTrialService } from './office-trial.js';

const tenant = tenantId('00000000-0000-4000-8000-000000000001');
const operation = '00000000-0000-4000-8000-000000000002';
const hit = {
  id: 'fixture-document',
  title: '経費.txt',
  line: 3,
  excerpt: '出張費の規則\n領収書の原本を会計担当に提出してください。',
};
const question = '立て替えた場合、支払いを証明する書類は誰に渡す？';
const answer = JSON.stringify({
  statements: [
    {
      text: '領収書の原本は会計担当に提出します。',
      source: 1,
      quote: '領収書の原本を会計担当に提出',
    },
  ],
});

function fixture(output = answer) {
  const ask = vi.fn<OfficeSemanticService['ask']>(() => Promise.resolve([hit]));
  const citationsCurrent = vi.fn<OfficeSemanticService['citationsCurrent']>(
    () => Promise.resolve(true),
  );
  const claim = vi.fn<OfficeTrialService['claim']>(() =>
    Promise.resolve('admitted'),
  );
  const status = vi.fn<OfficeTrialService['status']>(() =>
    Promise.resolve({
      status: 'active',
      expiresAt: new Date('2099-01-01'),
      remaining: 2,
      operationLimit: 5,
      usedOperations: 3,
    }),
  );
  const complete = vi.fn<
    ConstructorParameters<typeof OfficeGroundedAnswers>[2]
  >(() => Promise.resolve(output));
  return {
    ask,
    citationsCurrent,
    claim,
    status,
    complete,
    service: new OfficeGroundedAnswers(
      { ask, citationsCurrent },
      { claim, status },
      complete,
    ),
  };
}

describe('Office answers grounded in authorized excerpts', () => {
  it('can fall back after embedding failure without spending an attempt or creating an answer', async () => {
    const { service, ask, claim, complete } = fixture();
    ask.mockRejectedValueOnce(new OfficeEmbeddingUnavailable('rate_limit'));
    expect(await service.answer(tenant, operation, question)).toEqual({
      status: 'embedding_unavailable',
      reason: 'rate_limit',
    });
    expect(claim).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    ask.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(service.answer(tenant, operation, question)).rejects.toThrow(
      'database unavailable',
    );
    expect(claim).not.toHaveBeenCalled();
  });
  it('spends one admitted attempt and attaches the server-resolved file, quote and exact line', async () => {
    const { service, claim, complete } = fixture();
    expect(await service.answer(tenant, operation, question)).toEqual({
      status: 'answered',
      statements: [
        {
          text: '領収書の原本は会計担当に提出します。',
          source: { ...hit, line: 4, excerpt: '領収書の原本を会計担当に提出' },
        },
      ],
    });
    expect(claim).toHaveBeenCalledExactlyOnceWith(tenant, operation);
    expect(complete).toHaveBeenCalledExactlyOnceWith(
      tenant,
      [
        expect.objectContaining({ role: 'system' }),
        {
          role: 'user',
          content: JSON.stringify({
            question,
            excerpts: [{ source: 1, text: hit.excerpt }],
          }),
        },
      ],
      expect.any(AbortSignal),
    );
  });

  it.each([
    '{"statements":[{"text":"根拠がありません", "source":7,"quote":"会計担当に提出"}]}',
    '{"statements":[{"text":"間違った根拠", "source":1,"quote":"架空の見積金額"}]}',
    'fabricated unstructured output',
  ])(
    'does not display model output when its citation is invalid',
    async (output) => {
      expect(
        await fixture(output).service.answer(tenant, operation, question),
      ).toEqual({ status: 'unsupported' });
    },
  );

  it('does not call the answer model with no evidence or a duplicate claim', async () => {
    const { service, ask, claim, complete, status } = fixture();
    ask.mockResolvedValueOnce([]);
    expect(await service.answer(tenant, operation, question)).toEqual({
      status: 'insufficient',
    });
    expect(claim).not.toHaveBeenCalled();
    claim.mockResolvedValueOnce('duplicate');
    expect(await service.answer(tenant, operation, question)).toEqual({
      status: 'duplicate',
    });
    status.mockResolvedValueOnce({
      status: 'active',
      expiresAt: new Date('2099-01-01'),
      remaining: 0,
      operationLimit: 5,
      usedOperations: 5,
    });
    expect(await service.answer(tenant, operation, question)).toEqual({
      status: 'exhausted',
    });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(complete).not.toHaveBeenCalled();
  });

  it('fails closed on revocation before egress and during the completion call', async () => {
    const before = fixture();
    before.citationsCurrent
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    expect(await before.service.answer(tenant, operation, question)).toEqual({
      status: 'revoked',
    });
    expect(before.complete).not.toHaveBeenCalled();
    const during = fixture();
    during.citationsCurrent
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    expect(await during.service.answer(tenant, operation, question)).toEqual({
      status: 'revoked',
    });
    expect(during.complete).toHaveBeenCalledOnce();
  });
});
