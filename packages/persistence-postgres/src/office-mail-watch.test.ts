import type { Pool } from 'pg';
import { it, expect, vi, describe } from 'vitest';
import { tenantId, customerUserId } from '@rax-digital/domain';
import { PostgresMailWatches } from './office-mail-watch.js';

describe('mail admission transaction failures', () => {
  const tenant = tenantId('fixture');
  const owner = {
    tenantId: tenant,
    userId: customerUserId('00000000-0000-4000-8000-000000000001'),
  };
  function fixture(valid: boolean) {
    const release = vi.fn();
    const query = vi.fn((statement: string) => {
      if (statement.includes('FOR UPDATE OF w'))
        return Promise.resolve({ rows: [{ valid, chat: '64' }] });
      if (statement.includes('SELECT o.operation_limit'))
        return Promise.resolve({ rows: [{ operation_limit: 5 }] });
      if (statement.includes('SET run_id='))
        return Promise.reject(new Error('could not advance cursor'));
      return Promise.resolve({ rows: [], rowCount: 1 });
    });
    const client = { query, release };
    const pool = {
      connect: () => Promise.resolve(client),
      query,
    } as unknown as Pool;
    return { store: new PostgresMailWatches(pool), query, release };
  }
  it('rolls back the operation charge if cursor advancement fails', async () => {
    const { store, query, release } = fixture(true);
    await expect(store.claim(tenant, 'run')).rejects.toThrow(
      'could not advance',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO office_trial_operations'),
      [tenant, 'run', 5],
    );
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledOnce();
  });
  it('stops an ineligible watch before charging and handles deleted records', async () => {
    const { store, query, release } = fixture(false);
    expect(await store.claim(tenant, 'run')).toBeNull();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('SET outcome='),
      [tenant, 'stopped'],
    );
    expect(query).toHaveBeenLastCalledWith('COMMIT');
    expect(release).toHaveBeenCalledOnce();
    expect(await store.status(owner)).toEqual({ linked: false, watch: null });
    await store.cancel(owner, 'removed');
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('DELETE FROM office_mail_watches'),
      [tenant, owner.userId, 'removed'],
    );
  });
});
