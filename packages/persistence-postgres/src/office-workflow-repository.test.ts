import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { tenantId, type OfficeTaskLease } from '@rax-digital/domain';

import { PostgresOfficeWorkflowRepository } from './office-workflow-repository.js';

const tenant = tenantId('7a7d088c-803d-4c92-b453-51d345c68930');
const at = new Date('2026-12-17T03:30:00Z');
const lease: OfficeTaskLease = {
  kind: 'leader_workflow',
  leaseId: 'test-lease',
  payload: new Uint8Array(),
  until: at,
  job: {
    tenant,
    id: 'job',
    status: 'running',
    notify: false,
    notice: 'off',
    attempts: 1,
    createdAt: at,
    updatedAt: at,
    expiresAt: at,
  },
};
const step = {
  position: 0,
  role: 'leader',
  action: 'respond',
  dependencies: [],
  status: 'completed',
  attempts: 1,
  updated_at: at,
  result: Buffer.from('ciphertext'),
};

describe('Office workflow repository boundaries', () => {
  it('distinguishes a revoked lease from an empty journal and only exposes ciphertext to a lease', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ position: null }] })
      .mockResolvedValue({ rows: [step] });
    const repo = new PostgresOfficeWorkflowRepository({
      query,
    } as unknown as Pool);
    await expect(repo.read(lease)).resolves.toBeNull();
    await expect(repo.read(lease)).resolves.toEqual([]);
    await expect(repo.read(lease)).resolves.toMatchObject([
      { result: step.result },
    ]);
    await expect(repo.events(tenant, 'job')).resolves.toEqual([
      {
        position: 0,
        role: 'leader',
        action: 'respond',
        after: [],
        status: 'completed',
        attempts: 1,
        updatedAt: at,
      },
    ]);
    expect(query.mock.calls[0]?.[1]).toEqual([
      tenant,
      'job',
      'test-lease',
      'office_trial',
    ]);
    expect(query.mock.calls[3]?.[1]).toEqual([tenant, 'job']);
  });

  it('fences inserts and updates and returns false when none was committed', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 0 });
    const repo = new PostgresOfficeWorkflowRepository({
      query,
    } as unknown as Pool);
    await expect(
      repo.seed(lease, [
        { position: 0, role: 'leader', action: 'respond', after: [] },
      ]),
    ).resolves.toBe(true);
    await expect(repo.begin(lease, 0)).resolves.toBe(true);
    await expect(repo.finish(lease, 0, null)).resolves.toBe(false);
    for (const call of query.mock.calls) {
      expect(call[0]).toContain('FOR UPDATE OF j');
      expect(call[1]).toEqual(
        expect.arrayContaining([tenant, 'job', 'test-lease', 'office_trial']),
      );
    }
  });
});
