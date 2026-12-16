import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tenantId } from '@rax-digital/domain';

import { runMigrations } from './migrations.js';
import { PostgresOfficeTaskRepository } from './office-task-repository.js';
import { createPostgresPool } from './postgres.js';

const databaseUrl = process.env.RCG_TEST_DATABASE_URL;
const describePg = databaseUrl === undefined ? describe.skip : describe;

describePg('durable Office task metadata', () => {
  const options = {
    databaseUrl: databaseUrl ?? 'postgresql://fixture.invalid/rcg',
    connectTimeoutMs: 5_000,
  };
  const pool = createPostgresPool(options);
  const workerPool = createPostgresPool(options);
  const first = new PostgresOfficeTaskRepository(pool);
  const second = new PostgresOfficeTaskRepository(workerPool);
  const owner = tenantId(randomUUID());
  const other = tenantId(randomUUID());

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    for (const tenant of [owner, other]) {
      await pool.query(
        `INSERT INTO tenants (id, name, status) VALUES ($1, 'task fixture', 'active')`,
        [tenant],
      );
      await pool.query(
        `INSERT INTO customer_users (id, tenant_id, email, display_name, password_hash, status, email_verified_at, created_at, updated_at)
           VALUES ($1,$2,$3,'Test user','scrypt$v=1$N=1$r=1$p=1$fixture$fixture','active',now(),now(),now())`,
        [randomUUID(), tenant, `${tenant}@example.invalid`],
      );
      await pool.query(
        `INSERT INTO customer_tenant_entitlements (tenant_id,status,plan_code,created_at,updated_at)
           VALUES ($1,'active','office_trial',now(),now())`,
        [tenant],
      );
      await pool.query(
        `INSERT INTO office_trials (tenant_id,opened_at,expires_at,operation_limit)
           VALUES ($1,now(),now()+interval '1 hour',1)`,
        [tenant],
      );
    }
  });

  afterAll(async () => {
    try {
      await pool.query(
        'DELETE FROM customer_users WHERE tenant_id IN ($1,$2)',
        [owner, other],
      );
      await pool.query('DELETE FROM tenants WHERE id IN ($1,$2)', [
        owner,
        other,
      ]);
    } finally {
      await Promise.all([pool.end(), workerPool.end()]);
    }
  });

  it('charges once, resumes a stranded lease, and rejects cross-tenant and stale-worker writes', async () => {
    const id = randomUUID();
    const firstTwo = await Promise.all([
      first.enqueue(owner, id, 'ja-delivery'),
      second.enqueue(owner, id, 'ja-delivery'),
    ]);
    expect(firstTwo.map(({ status }) => status).sort()).toEqual([
      'queued',
      'replay',
    ]);
    expect(await first.enqueue(owner, id, 'zh-quote')).toEqual({
      status: 'conflict',
    });
    expect(await first.enqueue(owner, randomUUID(), 'ja-delivery')).toEqual({
      status: 'exhausted',
    });
    expect(await second.get(other, id)).toBeNull();
    expect(await second.cancel(other, id)).toBe(false);

    const expiredWorker = await first.claim(owner, randomUUID());
    if (expiredWorker === null) throw new Error('Expected first worker lease');
    expect(expiredWorker.job.attempts).toBe(1);
    expect(await second.claim(owner, randomUUID())).toBeNull();
    await pool.query(
      `UPDATE office_task_jobs SET lease_until = now() - interval '1 second'
         WHERE tenant_id = $1 AND id = $2`,
      [owner, id],
    );
    const takingOver = await second.claim(owner, randomUUID());
    if (takingOver === null) throw new Error('Expected recovery lease');
    expect(takingOver.job.attempts).toBe(2);
    expect(await first.finish(expiredWorker, 'completed')).toBe(false);
    expect(await second.finish(takingOver, 'completed')).toBe(true);
    expect(await first.get(owner, id)).toMatchObject({
      status: 'completed',
      attempts: 2,
    });
    expect(await second.claim(owner, randomUUID())).toBeNull();
  });
});
