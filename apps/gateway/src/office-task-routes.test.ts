import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { OfficeTasks } from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type OfficeTaskJob,
  type OfficeTaskRepository,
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
