import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  OfficeTasks,
  OfficeWorkflow,
  officePlan,
} from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type OfficeTaskNoticeAttempt,
} from '@rax-digital/domain';
import {
  createPostgresPool,
  PostgresOfficeTaskRepository,
  PostgresOfficeRecurrences,
  PostgresOfficeWorkflowRepository,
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

  it('creates a private series and admits a due occurrence only once across workers', async () => {
    await pool.query(
      "UPDATE office_trials SET expires_at=now()+interval '30 days' WHERE tenant_id=$1",
      [owner],
    );
    const make = () =>
      new OfficeTasks(
        owner,
        new PostgresOfficeTaskRepository(pool),
        cipher,
        ({ message }) => Promise.resolve({ text: message }),
        randomUUID,
        undefined,
        undefined,
        new PostgresOfficeRecurrences(pool),
      );
    const a = make(),
      b = make();
    const app = await server(a);
    const headers = { 'x-test-actor': 'owner', 'x-test-csrf': 'ok' };
    const url = base + '/recurrences';
    const payload = {
      operation_id: randomUUID(),
      allow_repeat: true,
      message: 'private synthetic instruction',
      first_at: new Date(Date.now() + 3600000).toISOString(),
      cadence: 'weekly',
      total: 3,
    };
    const post = (changes = {}) =>
      app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...payload, ...changes },
      });
    const due = async (id: string) =>
      pool.query(
        "UPDATE office_recurrences SET first_at=date_trunc('milliseconds',now())-interval '1 minute',next_at=now()-interval '1 minute' WHERE id=$1",
        [id],
      );
    try {
      expect((await post({ allow_repeat: false })).statusCode).toBe(400);
      expect((await post({ total: 5 })).statusCode).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers, 'x-test-actor': 'other' },
            payload,
          })
        ).statusCode,
      ).toBe(404);
      expect((await post()).statusCode).toBe(201);
      expect((await post()).statusCode).toBe(200);
      expect(
        (await post({ message: 'A different instruction' })).statusCode,
      ).toBe(409);
      expect(
        (await post({ message: '  ' + payload.message + '  ' })).statusCode,
      ).toBe(200);
      expect(await a.recurring(key)).toHaveLength(1);
      expect((await app.inject({ url, headers })).body).not.toContain(
        payload.message,
      );
      expect(await b.recurring(customerUserId(randomUUID()))).toEqual([]);
      expect(
        await b.stopRepeating(
          customerUserId(randomUUID()),
          payload.operation_id,
        ),
      ).toBe(false);
      await a.dispatchDue();
      expect(await a.list()).toHaveLength(0);
      await due(payload.operation_id);
      await Promise.all([a.dispatchDue(), b.dispatchDue()]);
      expect(await b.list()).toHaveLength(1);
      const [rule] = await a.recurring(key);
      expect(rule?.remaining).toBe(2);
      expect(Number(rule?.nextAt) - Number(rule?.firstAt)).toBe(7 * 86400000);
      await b.tick(new AbortController().signal);
      const [task] = await a.list();
      expect((await a.get(task?.id ?? ''))?.text).toBe(payload.message);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: url + '/' + payload.operation_id,
            headers,
          })
        ).statusCode,
      ).toBe(204);
      expect((await post()).statusCode).toBe(409);
      const daily = randomUUID();
      expect(
        (await post({ operation_id: daily, cadence: 'daily' })).statusCode,
      ).toBe(201);
      await due(daily);
      await pool.query(
        "UPDATE customer_users SET status='disabled' WHERE id=$1",
        [key],
      );
      await b.dispatchDue();
      expect(await a.list()).toHaveLength(1);
      expect(await b.recurring(key)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ status: 'stopped' }),
          expect.objectContaining({ status: 'cancelled' }),
        ]),
      );
      expect(
        (
          await pool.query(
            'SELECT 1 FROM office_recurrences WHERE tenant_id=$1 AND payload IS NOT NULL',
            [owner],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await app.close();
      await pool.query(
        "UPDATE customer_users SET status='active' WHERE id=$1",
        [key],
      );
      await pool.query(
        'DELETE FROM office_trial_operations WHERE tenant_id=$1',
        [owner],
      );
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

  it('resumes a partially completed team workflow without redoing earlier steps', async () => {
    const jobs = new PostgresOfficeTaskRepository(pool);
    const work = new PostgresOfficeWorkflowRepository(pool);
    const job = randomUUID();
    const signal = new AbortController();
    const calls: string[] = [];
    const plan = vi.fn(() => Promise.resolve(officePlan('combined')));
    const engine = new OfficeWorkflow(
      work,
      cipher,
      {
        permits: () => Promise.resolve(true),
        execute: ({ step, inputs }) => {
          calls.push(step.action);
          if (step.action === 'draft' && !signal.signal.aborted) {
            signal.abort();
            return Promise.resolve(undefined);
          }
          if (step.action === 'draft')
            expect(inputs.map(({ text }) => text)).toEqual([
              'search_public',
              'search_knowledge',
            ]);
          if (step.action === 'review') expect(inputs).toHaveLength(3);
          return Promise.resolve(step.action);
        },
      },
      plan,
    );
    const create = () =>
      new OfficeTasks(
        owner,
        jobs,
        cipher,
        () => Promise.resolve(undefined),
        randomUUID,
        undefined,
        { engine, progress: work },
      );
    const first = create();
    expect(
      await first.enqueue(job, 'Synthetic project request', false),
    ).toMatchObject({ status: 'queued' });
    await expect(first.tick(signal.signal)).rejects.toThrow();
    expect((await work.events(owner, job)).map(({ status }) => status)).toEqual(
      ['completed', 'completed', 'working', 'waiting'],
    );
    expect(await work.events(outsider, job)).toEqual([]);

    await pool.query(
      "UPDATE office_task_jobs SET lease_until=now()-interval '1 second' WHERE tenant_id=$1 AND id=$2",
      [owner, job],
    );
    const reopened = create();
    await reopened.tick(new AbortController().signal);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(calls.slice(2)).toEqual(['draft', 'draft', 'review']);
    const app = await server(reopened);
    try {
      const response = await app.inject({
        url: base + '/' + job,
        headers: { 'x-test-actor': 'owner' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        task: { status: 'completed', tries: 2 },
        steps: [
          { role: 'researcher', status: 'completed', tries: 1 },
          { role: 'researcher', status: 'completed', tries: 1 },
          { role: 'writer', status: 'completed', tries: 2 },
          { role: 'reviewer', status: 'completed', tries: 1 },
        ],
        text: 'review',
      });
      expect(response.body).not.toContain('run_lease_id');
    } finally {
      await app.close();
    }
    const counts = await pool.query<{ count: number }>(
      'SELECT count(*)::int FROM office_trial_operations WHERE tenant_id=$1 AND operation_id=$2',
      [owner, job],
    );
    expect(counts.rows[0]?.count).toBe(1);
    await expect(reopened.remove(job)).resolves.toBe(true);
    expect(await work.events(owner, job)).toEqual([]);
  });

  it('does not upgrade legacy text requests into agent workflows after configuration changes', async () => {
    const jobs = new PostgresOfficeTaskRepository(pool);
    const work = new PostgresOfficeWorkflowRepository(pool);
    const job = randomUUID();
    const text = 'Bounded legacy request';
    expect(
      await jobs.enqueue(
        owner,
        job,
        cipher.seal(owner, job, 'request', text),
        false,
      ),
    ).toMatchObject({ status: 'queued' });
    const workflow = vi.fn();
    const runtime = new OfficeTasks(
      owner,
      jobs,
      cipher,
      ({ message }) => Promise.resolve({ text: message }),
      randomUUID,
      undefined,
      { engine: { run: workflow }, progress: work },
    );
    await runtime.tick(new AbortController().signal);
    expect(workflow).not.toHaveBeenCalled();
    expect(await runtime.get(job)).toMatchObject({ text, steps: [] });
  });
});
