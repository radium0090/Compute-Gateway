import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { OfficeTasks } from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type OfficeTaskJob,
  type OfficeRecurrenceRepository,
  type OfficeTaskRepository,
  type OfficeWorkflowRepository,
} from '@rax-digital/domain';

import { createOfficeTaskCipher } from './office-task-cipher.js';
import {
  attachOfficeTaskLoop,
  registerOfficeTaskRoutes,
} from './office-task-routes.js';

const base = '/console/api/office/tasks';
const tenant = tenantId('580cb146-705b-461c-87a8-294cc3ff42cc');
const jobId = 'ea072e37-ad55-4ae4-90b6-34edf47e3722';
const actor = {
  id: customerUserId('3070caf6-8fd2-4d10-b869-491a13b7cad2'),
  tenantId: tenant,
  email: 'fixture@example.invalid',
  displayName: 'Fixture',
};
const at = new Date('2026-12-17T00:00:00Z');
const job: OfficeTaskJob = {
  id: jobId,
  tenant,
  status: 'queued',
  attempts: 0,
  notify: false,
  notice: 'off',
  createdAt: at,
  updatedAt: at,
  expiresAt: new Date('2026-12-24T00:00:00Z'),
};

function fixtures(withNotifier = false) {
  const cipher = createOfficeTaskCipher(randomBytes(32).toString('base64url'));
  const repository = {
    enqueue: vi
      .fn<OfficeTaskRepository['enqueue']>()
      .mockResolvedValue({ status: 'queued', job }),
    get: vi.fn<OfficeTaskRepository['get']>().mockResolvedValue(null),
    list: vi.fn<OfficeTaskRepository['list']>().mockResolvedValue([job]),
    claim: vi.fn<OfficeTaskRepository['claim']>().mockResolvedValue(null),
    finish: vi.fn<OfficeTaskRepository['finish']>().mockResolvedValue(true),
    cancel: vi.fn<OfficeTaskRepository['cancel']>().mockResolvedValue(true),
    remove: vi.fn<OfficeTaskRepository['remove']>().mockResolvedValue(true),
    purgeExpired: vi
      .fn<OfficeTaskRepository['purgeExpired']>()
      .mockResolvedValue(undefined),
    claimNotice: vi
      .fn<OfficeTaskRepository['claimNotice']>()
      .mockResolvedValue(null),
    noticeCurrent: vi
      .fn<OfficeTaskRepository['noticeCurrent']>()
      .mockResolvedValue(true),
    finishNotice: vi
      .fn<OfficeTaskRepository['finishNotice']>()
      .mockResolvedValue(undefined),
  };
  const execute = vi
    .fn<ConstructorParameters<typeof OfficeTasks>[3]>()
    .mockResolvedValue({ text: 'A test result.' });
  const send = vi
    .fn<NonNullable<ConstructorParameters<typeof OfficeTasks>[5]>['send']>()
    .mockResolvedValue(false);
  const tasks = new OfficeTasks(
    tenant,
    repository,
    cipher,
    execute,
    randomUUID,
    withNotifier ? { send } : undefined,
  );
  return { tasks, repository, cipher, execute, send };
}

describe('Office saved task endpoints and worker', () => {
  it('requires separate repeat consent, checks the owner and seals each occurrence independently', async () => {
    const { repository, cipher, execute } = fixtures();
    const create = vi
      .fn<OfficeRecurrenceRepository['create']>()
      .mockResolvedValue('created');
    const cancel = vi
      .fn<OfficeRecurrenceRepository['cancel']>()
      .mockResolvedValue(true);
    const list = vi
      .fn<OfficeRecurrenceRepository['list']>()
      .mockResolvedValue([]);
    const purgeExpired = vi.fn<OfficeRecurrenceRepository['purgeExpired']>();
    const tasks = new OfficeTasks(
      tenant,
      repository,
      cipher,
      execute,
      randomUUID,
      undefined,
      undefined,
      {
        create,
        cancel,
        list,
        purgeExpired,
        dispatch: (_tenant, _kind, prepare) => {
          const sealed = create.mock.calls[0]?.[3];
          if (!sealed) throw new Error('missing sealed template');
          expect(prepare(randomUUID(), jobId, sealed)).toBeNull();
          const occurrence = prepare(actor.id, jobId, sealed);
          if (!occurrence) throw new Error('no occurrence');
          expect(
            cipher.open(tenant, occurrence.id, 'request', occurrence.payload),
          ).toBe('Private daily prompt');
          expect(() =>
            cipher.open(tenant, jobId, 'request', occurrence.payload),
          ).toThrow();
          return Promise.resolve();
        },
      },
    );
    const app = Fastify({
      ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    });
    registerOfficeTaskRoutes(app, tasks, (request, reply, mutation) => {
      if (mutation && !request.headers['x-test-csrf']) {
        reply.code(403).send();
        return Promise.resolve(null);
      }
      return Promise.resolve(
        request.headers['x-other']
          ? { ...actor, tenantId: tenantId(randomUUID()) }
          : actor,
      );
    });
    const url = base + '/recurrences';
    const headers = { 'x-test-csrf': 'ok' };
    const payload = {
      operation_id: jobId,
      message: 'Private daily prompt',
      first_at: at.toISOString(),
      allow_repeat: true,
      total: 2,
      cadence: 'daily',
    };
    const post = (changes = {}) =>
      app.inject({
        url,
        method: 'POST',
        headers,
        payload: { ...payload, ...changes },
      });
    try {
      expect(
        (await app.inject({ url, headers: { 'x-other': '1' } })).statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ url, method: 'POST', payload })).statusCode,
      ).toBe(403);
      for (const invalid of [
        { allow_repeat: false },
        { total: 29 },
        { total: 5, cadence: 'weekly' },
        { message: ' ' },
        { notify_telegram: true },
        { first_at: '2028-03-01T00:00:00' },
      ])
        expect((await post(invalid)).statusCode).toBe(400);
      expect(create).not.toHaveBeenCalled();
      expect((await post()).statusCode).toBe(201);
      const first = create.mock.calls[0];
      if (!first) throw new Error('missing rule');
      expect(first[4](first[3])).toBe(true);
      expect(first[4](new Uint8Array())).toBe(false);
      create.mockResolvedValueOnce('busy');
      expect((await post()).statusCode).toBe(429);
      expect((await app.inject({ url })).json()).toEqual({ rules: [] });
      expect(list).toHaveBeenCalledWith(tenant, actor.id);
      await tasks.dispatchDue();
      expect(
        (
          await app.inject({
            url: url + '/' + jobId,
            method: 'DELETE',
            headers,
          })
        ).statusCode,
      ).toBe(204);
      expect(cancel).toHaveBeenCalledWith(tenant, actor.id, jobId);
      await tasks.purgeExpired();
      expect(purgeExpired).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
  it('does not send if the verified direct-chat binding was revoked after the notification was claimed', async () => {
    const { tasks, repository, send } = fixtures(true);
    repository.claimNotice.mockResolvedValueOnce({
      jobId,
      chatId: 123456,
      outcome: 'completed',
    });
    repository.noticeCurrent.mockResolvedValueOnce(false);
    await tasks.tick(new AbortController().signal);
    expect(send).not.toHaveBeenCalled();
    expect(repository.finishNotice).toHaveBeenCalledWith(tenant, jobId, false);
  });

  it('records the selected workflow profile and exposes only scoped progress', async () => {
    const { repository, cipher, execute } = fixtures();
    const events = vi
      .fn<OfficeWorkflowRepository['events']>()
      .mockResolvedValue([
        {
          position: 0,
          role: 'writer',
          action: 'draft',
          after: [],
          status: 'working',
          attempts: 1,
          updatedAt: at,
        },
      ]);
    const engine = vi
      .fn<
        NonNullable<
          ConstructorParameters<typeof OfficeTasks>[6]
        >['engine']['run']
      >()
      .mockResolvedValue({ text: 'Reviewed synthetic note.' });
    const tasks = new OfficeTasks(
      tenant,
      repository,
      cipher,
      execute,
      randomUUID,
      undefined,
      { engine: { run: engine }, progress: { events } },
    );
    expect(tasks.hasWorkflow()).toBe(true);
    await tasks.enqueue(jobId, 'Draft a note', false);
    expect(repository.enqueue.mock.calls[0]?.[4]).toBe('leader_workflow');
    repository.claim.mockResolvedValueOnce({
      job,
      leaseId: randomUUID(),
      kind: 'leader_workflow',
      until: new Date(at.getTime() + 60_000),
      payload: cipher.seal(tenant, jobId, 'request', 'Draft a note'),
    });
    await tasks.tick(new AbortController().signal);
    expect(engine.mock.calls[0]?.[0].message).toBe('Draft a note');
    expect(execute).not.toHaveBeenCalled();
    repository.get.mockResolvedValueOnce({
      job: { ...job, status: 'running' },
      result: null,
    });
    const app = Fastify();
    registerOfficeTaskRoutes(app, tasks, () => Promise.resolve(actor));
    try {
      const res = await app.inject({ url: base + '/' + jobId });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        steps: [
          {
            position: 0,
            role: 'writer',
            action: 'draft',
            status: 'working',
            tries: 1,
          },
        ],
      });
      expect(res.body).not.toContain('Draft a note');
      expect(events).toHaveBeenCalledWith(tenant, jobId);
    } finally {
      await app.close();
    }
  });

  it('requires an unambiguous UTC instant and returns the persisted schedule', async () => {
    const { tasks, repository } = fixtures();
    const app = Fastify({
      ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    });
    registerOfficeTaskRoutes(app, tasks, () => Promise.resolve(actor));
    const post = (value: string) =>
      app.inject({
        method: 'POST',
        url: base,
        payload: {
          operation_id: jobId,
          message: 'Scheduled report',
          allow_store: true,
          scheduled_at: value,
        },
      });
    try {
      for (const time of [
        'tomorrow',
        '2027-02-30T13:00:00Z',
        '2027-02-01T13:00:00',
      ])
        expect((await post(time)).statusCode).toBe(400);
      expect(repository.enqueue).not.toHaveBeenCalled();
      repository.enqueue.mockResolvedValueOnce({ status: 'invalid_schedule' });
      expect((await post(at.toISOString())).statusCode).toBe(400);
      repository.enqueue.mockResolvedValueOnce({
        status: 'queued',
        job: { ...job, status: 'scheduled', scheduledAt: at },
      });
      const saved = await post(at.toISOString());
      expect(saved.statusCode).toBe(202);
      expect(saved.json()).toMatchObject({
        task: { status: 'scheduled', scheduled_at: at.toISOString() },
      });
      expect(repository.enqueue.mock.calls.at(-1)?.[5]).toEqual(at);
      expect(saved.body).not.toContain('Scheduled report');
    } finally {
      await app.close();
    }
  });

  it('scopes reads and mutations, returns only task metadata, and honors consent', async () => {
    const { tasks, cipher, repository } = fixtures();
    const app = Fastify();
    registerOfficeTaskRoutes(app, tasks, (request, reply, mutation) => {
      if (
        !request.headers['x-actor'] ||
        (mutation && !request.headers['x-test-csrf'])
      ) {
        reply.code(401).send();
        return Promise.resolve(null);
      }
      return Promise.resolve(
        request.headers['x-actor'] === 'owner'
          ? actor
          : { ...actor, tenantId: tenantId(randomUUID()) },
      );
    });
    const auth = { 'x-actor': 'owner', 'x-test-csrf': 'ok' };
    const payload = {
      operation_id: jobId,
      message: '   synthetic report   ',
      allow_store: true,
    };
    try {
      expect((await app.inject({ url: base })).statusCode).toBe(401);
      expect(
        (await app.inject({ url: base, headers: { 'x-actor': 'other' } }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: base,
            headers: auth,
            payload: { ...payload, allow_store: false },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: base,
            headers: auth,
            payload: { ...payload, message: '  ' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: base,
            headers: auth,
            payload: { ...payload, notify_telegram: true },
          })
        ).statusCode,
      ).toBe(409);
      const accepted = await app.inject({
        method: 'POST',
        url: base,
        headers: auth,
        payload,
      });
      expect(accepted.statusCode).toBe(202);
      expect(accepted.headers['cache-control']).toBe('no-store');
      expect(accepted.json()).toMatchObject({
        task: { id: jobId, status: 'queued' },
      });
      expect(accepted.body).not.toContain('synthetic report');
      const sealed = repository.enqueue.mock.calls[0]?.[2];
      expect(sealed && cipher.open(tenant, jobId, 'request', sealed)).toBe(
        'synthetic report',
      );
      expect(
        (await app.inject({ url: base, headers: auth })).json(),
      ).toMatchObject({ tasks: [{ id: jobId }] });
      expect(
        (await app.inject({ url: base + '/' + jobId, headers: auth }))
          .statusCode,
      ).toBe(404);
      repository.get.mockResolvedValueOnce({
        job: { ...job, status: 'completed' },
        result: cipher.seal(tenant, jobId, 'result', 'Saved.'),
      });
      expect(
        (await app.inject({ url: base + '/' + jobId, headers: auth })).json(),
      ).toMatchObject({ text: 'Saved.' });
      expect(
        (
          await app.inject({
            method: 'POST',
            url: base + '/' + jobId + '/cancel',
            headers: auth,
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: base + '/' + jobId,
            headers: auth,
          })
        ).statusCode,
      ).toBe(204);
    } finally {
      await app.close();
    }
  });

  it('claims once, encrypts its answer, and marks an uncertain notification without retrying it', async () => {
    const { tasks, repository, cipher, execute, send } = fixtures(true);
    repository.claim.mockResolvedValueOnce({
      job,
      leaseId: randomUUID(),
      kind: 'leader_text',
      until: new Date(at.getTime() + 60_000),
      payload: cipher.seal(tenant, jobId, 'request', 'Original prompt'),
    });
    repository.claimNotice.mockResolvedValueOnce({
      jobId,
      chatId: 123456,
      outcome: 'completed',
    });
    const neverStarted = AbortSignal.abort();
    await tasks.tick(neverStarted);
    expect(repository.claim).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    await tasks.tick(signal);
    await tasks.tick(signal);
    expect(execute.mock.calls[0]?.[0].message).toBe('Original prompt');
    const outcome = repository.finish.mock.calls[0]?.[1];
    expect(outcome?.status).toBe('completed');
    if (outcome?.status === 'completed')
      expect(cipher.open(tenant, jobId, 'result', outcome.result)).toBe(
        'A test result.',
      );
    expect(repository.finish).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(repository.finishNotice).toHaveBeenCalledWith(tenant, jobId, false);
  });

  it('owns the poll and cleanup loop, and stops after server shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { tasks, repository } = fixtures();
    const app = Fastify();
    attachOfficeTaskLoop(app, tasks);
    try {
      await app.ready();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(repository.claim).toHaveBeenCalledTimes(2);
      expect(repository.purgeExpired).toHaveBeenCalledTimes(1);
      await app.close();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(repository.claim).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  });
});
