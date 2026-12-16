import { describe, expect, it, vi } from 'vitest';

import {
  CreateChatCompletionService,
  OfficeLeader,
  OfficePilot,
} from '@rax-digital/application';
import {
  apiKeyHash,
  apiKeyId,
  apiKeyPublicId,
  tenantId,
  type ApiKey,
  type ClientAuthenticator,
  type ProviderAdapter,
  type ProviderCallResult,
} from '@rax-digital/domain';

import {
  createOfficeModelWorker,
  createOfficeTrialAuthenticator,
} from './office-model-worker.js';

const invited = tenantId('invited-fixture');
const model = 'rax/fast';
const approved = '追加注文の納期を確認し、ご連絡いたします。';
const key: ApiKey = {
  id: apiKeyId('local-key'),
  publicId: apiKeyPublicId('local-key-public'),
  keyHash: apiKeyHash('0'.repeat(64)),
  tenantId: invited,
  name: 'Local Office execution',
  environment: 'test',
  status: 'active',
  createdAt: new Date('2026-12-01'),
  expiresAt: new Date('2027-01-01'),
  policy: {
    allowedModelPatterns: [model],
    allowStreaming: false,
    allowTools: false,
    requestsPerMinute: 30,
    maxConcurrentRequests: 1,
    maxRequestTokens: 6_144,
    maxOutputTokens: 256,
  },
};

function providerResult(content: string): ProviderCallResult {
  return {
    ok: true,
    response: {
      content,
      finishReason: 'stop',
      usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25 },
    },
  };
}

function fixture(apiKey = key) {
  const authenticate = vi
    .fn<ClientAuthenticator['authenticate']>()
    .mockResolvedValue({ authenticated: true, apiKey });
  const authenticator = { authenticate };
  const execute = vi
    .fn<ProviderAdapter['createChatCompletion']>()
    .mockResolvedValueOnce(providerResult(approved))
    .mockResolvedValue(providerResult('APPROVE'));
  const provider: ProviderAdapter = {
    id: 'test-provider',
    capabilities: () => ({
      chat: true,
      systemMessages: true,
      streaming: false,
      tools: false,
      jsonObject: false,
      jsonSchema: false,
    }),
    createChatCompletion: execute,
    streamChatCompletion: vi.fn(),
  };
  const route = {
    providerRef: provider.id,
    provider: 'openai',
    providerModel: 'fixture-model',
  } as const;
  const completions = new CreateChatCompletionService(
    authenticator,
    { resolve: () => ({ ok: true, route }) },
    new Map([[provider.id, provider]]),
  );
  const pilot = new OfficePilot(
    invited,
    () => Promise.resolve(true),
    Date.now,
    createOfficeModelWorker({
      tenant: invited,
      credential: 'fake-local-credential',
      model,
      authenticator,
      completions,
    }),
  );
  return { pilot, execute, leader: new OfficeLeader(pilot) };
}

describe('Office Gateway model worker', () => {
  it('only projects an active approved trial to a private admission subject with bounded policy', async () => {
    const tenant = '00000000-0000-4000-8000-000000000654';
    let enabled = false;
    const authorizer = createOfficeTrialAuthenticator({
      trials: {
        status: () =>
          Promise.resolve(
            enabled
              ? {
                  status: 'active',
                  expiresAt: new Date('2027-01-01'),
                  remaining: 0,
                  operationLimit: 5,
                  usedOperations: 5,
                }
              : { status: 'eligible' },
          ),
      },
      customers: {
        findEntitlements: () =>
          Promise.resolve({
            tenantId: tenantId(tenant),
            status: 'active',
            planCode: 'office_trial',
            policy: {
              ...key.policy,
              allowStreaming: true,
              allowTools: true,
              maxConcurrentRequests: 10,
            },
            maxActiveApiKeys: 1,
            keyTtlDays: 7,
            createdAt: new Date('2026-12-01'),
            updatedAt: new Date('2026-12-01'),
          }),
      },
      model,
      environment: 'test',
    });
    await expect(authorizer.authenticate(tenant)).resolves.toEqual({
      authenticated: false,
    });
    enabled = true;
    await expect(authorizer.authenticate('not-a-tenant')).resolves.toEqual({
      authenticated: false,
    });
    await expect(authorizer.authenticate(tenant)).resolves.toMatchObject({
      authenticated: true,
      apiKey: {
        tenantId: tenant,
        policy: {
          allowedModelPatterns: [model],
          allowTools: false,
          allowStreaming: false,
          maxConcurrentRequests: 1,
        },
      },
    });
  });
  it('drafts and reviews through Gateway without forwarding the chat message', async () => {
    const { leader, pilot, execute } = fixture();
    try {
      const result = await leader.message(
        'new-job',
        '納期の返信案を作って。秘密テストマーカー',
      );
      expect(result.run).toMatchObject({
        status: 'awaiting_approval',
        draft: approved,
      });
      expect(pilot.workspace().execution_mode).toBe('gateway_model');
      expect(execute).toHaveBeenCalledTimes(2);
      const requests = execute.mock.calls.map(([request]) => request);
      expect(requests.map((request) => request.maxTokens)).toEqual([256, 64]);
      expect(requests.every((request) => request.tools === undefined)).toBe(
        true,
      );
      expect(JSON.stringify(requests)).not.toContain('秘密テストマーカー');
    } finally {
      await pilot.close();
    }
  });

  it.each([
    ['cross-tenant', { ...key, tenantId: tenantId('other-tenant') }],
    [
      'wildcard',
      { ...key, policy: { ...key.policy, allowedModelPatterns: ['rax/*'] } },
    ],
    ['unbounded', { ...key, expiresAt: null }],
    ['tool-capable', { ...key, policy: { ...key.policy, allowTools: true } }],
  ])('does not dispatch a %s credential', async (_name, candidate) => {
    const { pilot, leader, execute } = fixture(candidate);
    try {
      const result = await leader.message('blocked', '納期の返信案を作って');
      expect(result.run).toMatchObject({ status: 'failed' });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await pilot.close();
    }
  });

  it('does not publish a model draft rejected by the reviewer', async () => {
    const { leader, pilot, execute } = fixture();
    try {
      execute.mockResolvedValue(providerResult('NOT_APPROVED'));
      const result = await leader.message('rejected', '納期の返信案を作って');
      expect(result.run).toMatchObject({ status: 'failed' });
      expect(result.run).not.toHaveProperty('draft');
      expect(result.text).not.toContain(approved);
    } finally {
      await pilot.close();
    }
  });

  it('does not publish a draft when the reviewer exhausts its output budget', async () => {
    const { leader, pilot, execute } = fixture();
    try {
      execute.mockResolvedValueOnce({
        ok: true,
        response: {
          content: '',
          finishReason: 'length',
          usage: { promptTokens: 20, completionTokens: 64, totalTokens: 84 },
        },
      });
      const result = await leader.message('no-verdict', '納期の返信案を作って');
      expect(execute).toHaveBeenCalledTimes(2);
      expect(result.run).toMatchObject({ status: 'failed' });
      expect(result.run).not.toHaveProperty('draft');
    } finally {
      await pilot.close();
    }
  });
});
