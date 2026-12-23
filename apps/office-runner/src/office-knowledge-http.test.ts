import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  customerUserId,
  tenantId,
  type OfficeKnowledgeGrantRepository,
  type OfficeKnowledgeReadScope,
} from '@rax-digital/domain';

import {
  createOfficeKnowledgeHandler,
  issueOfficeKnowledgeCredential,
  officeKnowledgeCredential,
} from './office-knowledge-http.js';

const endpoint = 'http://127.0.0.1:45988/internal/office-knowledge';
const credential = 'd'.repeat(42) + 'A';
const binding: OfficeKnowledgeReadScope = {
  tenant: tenantId('51286b45-a276-4c05-a90e-ed9f4a5ab4e3'),
  owner: customerUserId('c0f939bd-8fcb-4c28-a755-7a4f0539069e'),
  task: 'test-task',
  step: 0,
  project: 'acceptance-library',
  role: 'engineer',
  expiresAt: new Date(Date.now() + 60_000),
};

function store() {
  return {
    issue: vi
      .fn<OfficeKnowledgeGrantRepository['issue']>()
      .mockResolvedValue(true),
    current: vi
      .fn<OfficeKnowledgeGrantRepository['current']>()
      .mockResolvedValue(binding),
    search: vi
      .fn<OfficeKnowledgeGrantRepository['search']>()
      .mockResolvedValue([
        {
          title: 'Synthetic procedures',
          excerpt: 'Safe fixture result',
          source: 'document-one',
          version: 'one',
        },
      ]),
    revoke: vi.fn<OfficeKnowledgeGrantRepository['revoke']>(),
  };
}

function call(method: string, params?: Record<string, unknown>) {
  return new Request(endpoint, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + credential,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
}

describe('Office private MCP HTTP controls', () => {
  it('issues a random credential without persisting it or reusing a failed issuance', async () => {
    const grants = store();
    const approved = await issueOfficeKnowledgeCredential(grants, {
      ...binding,
      lease: 'live-lease',
    });
    if (!approved) throw new Error('Expected an issued credential');
    expect(approved.credential).toMatch(officeKnowledgeCredential);
    expect(approved.fingerprint).toBe(
      createHash('sha256').update(approved.credential).digest('hex'),
    );
    expect(JSON.stringify(grants.issue.mock.calls)).not.toContain(
      approved.credential,
    );
    grants.issue.mockResolvedValueOnce(false);
    await expect(
      issueOfficeKnowledgeCredential(grants, { ...binding, lease: 'another' }),
    ).resolves.toBeUndefined();
  });

  it('checks method, origin and credentials before touching any authorization or company data', async () => {
    const grants = store();
    const handle = createOfficeKnowledgeHandler({ endpoint, grants });
    await expect(
      handle(new Request(endpoint + '?unexpected=1')),
    ).resolves.toHaveProperty('status', 404);
    await expect(
      handle(
        new Request(endpoint, {
          headers: { origin: 'https://untrusted.invalid' },
        }),
      ),
    ).resolves.toHaveProperty('status', 403);
    await expect(handle(new Request(endpoint))).resolves.toHaveProperty(
      'status',
      405,
    );
    await expect(
      handle(new Request(endpoint, { method: 'POST' })),
    ).resolves.toHaveProperty('status', 401);
    expect(grants.current).not.toHaveBeenCalled();
    expect(grants.search).not.toHaveBeenCalled();
  });

  it('forwards only the credential digest and the authorized query through MCP', async () => {
    const grants = store();
    const handle = createOfficeKnowledgeHandler({ endpoint, grants });
    const response = await handle(
      call('tools/call', {
        name: 'search_knowledge',
        arguments: { query: 'returns' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('Safe fixture result');
    const fingerprint = createHash('sha256').update(credential).digest('hex');
    expect(grants.search).toHaveBeenCalledWith(fingerprint, 'returns');
    expect(JSON.stringify(grants.current.mock.calls)).not.toContain(credential);
  });

  it('returns no error details after a store failure and rejects a revoked credential', async () => {
    const grants = store();
    const handle = createOfficeKnowledgeHandler({ endpoint, grants });
    grants.current.mockRejectedValueOnce(new Error('private database error'));
    const fail = await handle(call('tools/list'));
    expect(fail.status).toBe(503);
    expect(await fail.text()).toBe('');
    grants.current.mockResolvedValueOnce(null);
    await expect(handle(call('tools/list'))).resolves.toHaveProperty(
      'status',
      401,
    );
  });
});
