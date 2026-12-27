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
  const scheduled = tenantId(randomUUID());

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    for (const tenant of [owner, other, scheduled]) {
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
        'DELETE FROM customer_users WHERE tenant_id IN ($1,$2,$3)',
        [owner, other, scheduled],
      );
      await pool.query('DELETE FROM tenants WHERE id IN ($1,$2,$3)', [
        owner,
        other,
        scheduled,
      ]);
    } finally {
      await Promise.all([pool.end(), workerPool.end()]);
    }
  });

  it('holds scheduled jobs across workers, respects revocation, and never charges twice', async () => {
    await pool.query(
      'UPDATE office_trials SET operation_limit=3 WHERE tenant_id=$1',
      [scheduled],
    );
    const payload = Buffer.alloc(40, 3);
    const id = randomUUID();
    const runAt = new Date(Date.now() + 600000);
    const book = (key: string, at: Date) =>
      first.enqueue(scheduled, key, payload, false, 'leader_workflow', at);
    for (const offset of [-60000, 3600000, 90000000]) {
      expect(await book(randomUUID(), new Date(Date.now() + offset))).toEqual({
        status: 'invalid_schedule',
      });
    }
    expect(await book(id, runAt)).toMatchObject({
      status: 'queued',
      job: { status: 'scheduled', scheduledAt: runAt },
    });
    expect(await book(id, runAt)).toMatchObject({ status: 'replay' });
    expect(await first.enqueue(scheduled, id, payload, false)).toEqual({
      status: 'conflict',
    });
    expect(await second.claim(scheduled, randomUUID())).toBeNull();
    expect(await second.cancel(other, id)).toBe(false);
    const cancelled = randomUUID();
    await book(cancelled, runAt);
    expect(await second.cancel(scheduled, cancelled)).toBe(true);
    const immediate = randomUUID();
    expect(
      await first.enqueue(scheduled, immediate, payload, false),
    ).toMatchObject({ status: 'queued' });
    expect((await second.claim(scheduled, randomUUID()))?.job.id).toBe(
      immediate,
    );
    expect(await first.cancel(scheduled, immediate)).toBe(true);
    expect(await book(randomUUID(), runAt)).toEqual({ status: 'exhausted' });
    // Advance only this fixture past its due time; no timer or wall-clock sleeps.
    await pool.query(
      `UPDATE office_task_jobs SET created_at=now()-interval '2 hours',
      scheduled_at=now()-interval '1 minute' WHERE tenant_id=$1 AND scheduled_at IS NOT NULL`,
      [scheduled],
    );
    await pool.query("UPDATE tenants SET status='disabled' WHERE id=$1", [
      scheduled,
    ]);
    expect(await second.claim(scheduled, randomUUID())).toBeNull();
    await pool.query("UPDATE tenants SET status='active' WHERE id=$1", [
      scheduled,
    ]);
    const leases = await Promise.all([
      first.claim(scheduled, randomUUID()),
      second.claim(scheduled, randomUUID()),
    ]);
    expect(leases.filter(Boolean)).toMatchObject([
      { kind: 'leader_workflow', job: { id, status: 'running', attempts: 1 } },
    ]);
    expect((await first.get(scheduled, cancelled))?.job.status).toBe(
      'cancelled',
    );
  });

  it('charges once, resumes a stranded lease, and rejects cross-tenant and stale-worker writes', async () => {
    const id = randomUUID();
    const sealed = Buffer.alloc(40, 1);
    const result = Buffer.alloc(48, 2);
    await pool.query(
      'INSERT INTO office_trial_telegram_bindings (tenant_id,chat_id,linked_at) VALUES ($1,20261217,now())',
      [owner],
    );
    const firstTwo = await Promise.all([
      first.enqueue(owner, id, sealed, true),
      second.enqueue(owner, id, sealed, true),
    ]);
    expect(firstTwo.map(({ status }) => status).sort()).toEqual([
      'queued',
      'replay',
    ]);
    expect(
      await first.enqueue(owner, id, Buffer.alloc(40, 3), false),
    ).toMatchObject({
      status: 'replay',
      job: { notify: true },
    });
    expect(await first.enqueue(owner, randomUUID(), sealed, false)).toEqual({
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
    expect(
      await first.finish(expiredWorker, { status: 'completed', result }),
    ).toBe(false);
    expect(
      await second.finish(takingOver, { status: 'completed', result }),
    ).toBe(true);
    expect(await first.get(owner, id)).toMatchObject({
      job: { status: 'completed', attempts: 2, notice: 'pending' },
      result,
    });
    expect(await second.claim(owner, randomUUID())).toBeNull();
    const notices = await Promise.all([
      first.claimNotice(owner),
      second.claimNotice(owner),
      second.claimNotice(other),
    ]);
    expect(notices.filter(Boolean)).toEqual([
      { jobId: id, chatId: 20261217, outcome: 'completed' },
    ]);
    await first.finishNotice(owner, id, true);
    expect(await second.claimNotice(owner)).toBeNull();
    expect(await first.get(owner, id)).toMatchObject({
      job: { notice: 'delivered' },
    });
    expect(await first.remove(other, id)).toBe(false);
    expect(await first.remove(owner, id)).toBe(true);
    expect(await first.enqueue(owner, id, sealed, false)).toEqual({
      status: 'conflict',
    });
  });

  it('invalidates a previously claimed Telegram destination immediately on unlink', async () => {
    const jobId = randomUUID();
    await pool.query(
      'INSERT INTO office_trial_telegram_bindings (tenant_id,chat_id,linked_at) VALUES($1,20261218,now())',
      [other],
    );
    await expect(
      first.enqueue(other, jobId, Buffer.alloc(40, 4), true),
    ).resolves.toMatchObject({ status: 'queued' });
    const lease = await first.claim(other, randomUUID());
    if (!lease) throw new Error('Missing acceptance lease');
    expect(await first.finish(lease, { status: 'failed' })).toBe(true);
    const notice = await first.claimNotice(other);
    if (!notice) throw new Error('Missing claimed notification');
    await expect(second.noticeCurrent(other, notice)).resolves.toBe(true);
    await pool.query(
      'DELETE FROM office_trial_telegram_bindings WHERE tenant_id=$1',
      [other],
    );
    await expect(second.noticeCurrent(other, notice)).resolves.toBe(false);
    await first.finishNotice(other, jobId, false);
    await expect(first.claimNotice(other)).resolves.toBeNull();
    await expect(first.get(other, jobId)).resolves.toMatchObject({
      job: { notice: 'not_confirmed' },
    });
  });
});
