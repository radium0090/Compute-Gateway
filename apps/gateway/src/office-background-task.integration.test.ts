import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { OfficeTasks } from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type OfficeTaskNoticeAttempt,
} from '@rax-digital/domain';
import {
  createPostgresPool,
  PostgresOfficeTaskRepository,
  runMigrations,
} from '@rax-digital/persistence-postgres';

import { createOfficeTaskCipher } from './office-task-cipher.js';
import { registerOfficeTaskRoutes } from './office-task-routes.js';

const databaseUrl = process.env.RCG_TEST_DATABASE_URL;
const integration = databaseUrl === undefined ? describe.skip : describe;

integration('Office Console detached text task', () => {
  const pool = createPostgresPool({
    databaseUrl: databaseUrl ?? 'postgresql://test.invalid/rcg',
    connectTimeoutMs: 5_000,
  });
  const owner = tenantId(randomUUID());
  const outsider = tenantId(randomUUID());
  const cipher = createOfficeTaskCipher(randomBytes(32).toString('base64url'));
  const key = customerUserId(randomUUID());
  const base = '/console/api/office/tasks';

  async function server(tasks: OfficeTasks) {
    const app = Fastify({
      ajv: { customOptions: { removeAdditional: false } },
    });
    registerOfficeTaskRoutes(app, tasks, (request, reply, mutate) => {
      if (
        (mutate && request.headers['x-test-csrf'] !== 'ok') ||
        !request.headers['x-test-actor']
      ) {
        reply.code(401).send();
        return Promise.resolve(null);
      }
      return Promise.resolve({
        id: key,
        email: 'test@example.invalid',
        displayName: 'Test',
        tenantId:
          request.headers['x-test-actor'] === 'owner' ? owner : outsider,
      });
    });
    await app.ready();
    return app;
  }

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    await pool.query(
      "INSERT INTO tenants (id,name,status) VALUES ($1,'background fixture','active')",
      [owner],
    );
    await pool.query(
      "INSERT INTO customer_users (id,tenant_id,email,display_name,password_hash,status,email_verified_at,created_at,updated_at) VALUES ($1,$2,$3,'fixture','scrypt$v=1$N=1$r=1$p=1$fixture$fixture','active',now(),now(),now())",
      [key, owner, owner + '@example.invalid'],
    );
    await pool.query(
      "INSERT INTO customer_tenant_entitlements (tenant_id,status,plan_code,created_at,updated_at) VALUES ($1,'active','office_trial',now(),now())",
      [owner],
    );
    await pool.query(
      "INSERT INTO office_trials (tenant_id,opened_at,expires_at,operation_limit) VALUES ($1,now(),now()+interval '1 day',5)",
      [owner],
    );
    await pool.query(
      'INSERT INTO office_trial_telegram_bindings (tenant_id,chat_id,linked_at) VALUES ($1,2026121701,now())',
      [owner],
    );
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM customer_users WHERE tenant_id = $1', [
        owner,
      ]);
      await pool.query('DELETE FROM tenants WHERE id = $1', [owner]);
    } finally {
      await pool.end();
    }
  });

  it('keeps running after the request closes and resumes after a worker restart without a second charge or notification', async () => {
    const job = randomUUID();
    const headers = { 'x-test-csrf': 'ok', 'x-test-actor': 'owner' };
    const signal = new AbortController();
    const send = vi.fn<(attempt: OfficeTaskNoticeAttempt) => Promise<boolean>>(
      () => Promise.resolve(true),
    );
    const first = new OfficeTasks(
      owner,
      new PostgresOfficeTaskRepository(pool),
      cipher,
      () => {
        signal.abort(); // Simulate a process exit while holding the job, not a browser close.
        return Promise.resolve(undefined);
      },
      randomUUID,
      { send },
    );
    const initialApp = await server(first);
    const message = 'Synthetic draft for tomorrow with no external sends.';
    const used = async () =>
      (
        await pool.query<{ used: number }>(
          'SELECT count(*)::int AS used FROM office_trial_operations WHERE tenant_id = $1',
          [owner],
        )
      ).rows[0]?.used ?? 0;
    const initialCharges = await used();
    const request = {
      operation_id: job,
      message,
      allow_store: true,
      notify_telegram: true,
    };
    try {
      expect(
        (
          await initialApp.inject({
            method: 'POST',
            url: base,
            headers,
            payload: { ...request, allow_store: false },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await initialApp.inject({
            method: 'POST',
            url: base,
            headers: { 'x-test-actor': 'owner' },
            payload: request,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await initialApp.inject({
            method: 'POST',
            url: base,
            headers,
            payload: request,
          })
        ).statusCode,
      ).toBe(202);
    } finally {
      await initialApp.close();
    }
    const before = await pool.query<{ payload: Buffer }>(
      'SELECT payload FROM office_task_jobs WHERE id = $1',
      [job],
    );
    expect(before.rows[0]?.payload).toBeInstanceOf(Buffer);
    expect(before.rows[0]?.payload.includes(Buffer.from(message))).toBe(false);
    await expect(first.tick(signal.signal)).rejects.toThrow();
    await pool.query(
      "UPDATE office_task_jobs SET lease_until = now() - interval '1 second' WHERE tenant_id = $1 AND id = $2",
      [owner, job],
    );
    const second = new OfficeTasks(
      owner,
      new PostgresOfficeTaskRepository(pool),
      cipher,
      (input) => {
        expect(input.message).toBe(message);
        return Promise.resolve({ text: 'Completed synthetic draft.' });
      },
      randomUUID,
      { send },
    );
    await second.tick(new AbortController().signal);
    await second.tick(new AbortController().signal);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toEqual({
      jobId: job,
      chatId: 2026121701,
      outcome: 'completed',
    });

    const reopened = await server(second);
    try {
      expect(
        (
          await reopened.inject({
            url: base + '/' + job,
            headers: { 'x-test-actor': 'other' },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await reopened.inject({ url: base + '/' + job, headers })).json(),
      ).toMatchObject({
        task: { status: 'completed', tries: 2, notification: 'delivered' },
        text: 'Completed synthetic draft.',
      });
      expect(
        (
          await reopened.inject({
            method: 'POST',
            url: base,
            headers,
            payload: request,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await reopened.inject({
            method: 'DELETE',
            url: base + '/' + job,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await reopened.inject({ url: base + '/' + job, headers })).statusCode,
      ).toBe(404);
    } finally {
      await reopened.close();
    }
    expect(await used()).toBe(initialCharges + 1);
  });

  it('sends a failure alert, and does not carry alerts over to a different binding', async () => {
    const repository = new PostgresOfficeTaskRepository(pool);
    const send = vi.fn<(attempt: OfficeTaskNoticeAttempt) => Promise<boolean>>(
      () => Promise.resolve(true),
    );
    const tasks = new OfficeTasks(
      owner,
      repository,
      cipher,
      () => Promise.resolve(undefined),
      randomUUID,
      { send },
    );
    const failed = randomUUID();
    expect(
      await tasks.enqueue(
        failed,
        'A fake task that cannot be completed.',
        true,
      ),
    ).toMatchObject({ status: 'queued' });
    await tasks.tick(new AbortController().signal);
    expect(send.mock.calls[0]?.[0]).toEqual({
      jobId: failed,
      chatId: 2026121701,
      outcome: 'failed',
    });
    expect(await tasks.get(failed)).toMatchObject({
      job: { status: 'failed', notice: 'delivered' },
    });

    const unlinked = randomUUID();
    expect(
      await tasks.enqueue(unlinked, 'Job from the earlier binding.', true),
    ).toMatchObject({ status: 'queued' });
    await pool.query(
      'UPDATE office_trial_telegram_bindings SET chat_id = 2026121702 WHERE tenant_id = $1',
      [owner],
    );
    try {
      await tasks.tick(new AbortController().signal);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await tasks.get(unlinked)).toMatchObject({
        job: { status: 'failed', notice: 'not_confirmed' },
      });
    } finally {
      await pool.query(
        'UPDATE office_trial_telegram_bindings SET chat_id = 2026121701 WHERE tenant_id = $1',
        [owner],
      );
    }
  });
});
