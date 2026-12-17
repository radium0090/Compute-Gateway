import { describe, expect, it, vi } from 'vitest';

import {
  tenantId,
  type OfficeStepRecord,
  type OfficeTaskLease,
  type OfficeWorkflowRepository,
} from '@rax-digital/domain';

import {
  OfficeWorkflow,
  officePlan,
  type OfficeStepInput,
  type OfficeWorkflowMode,
} from './office-workflow.js';

const tenant = tenantId('7a51c094-0fb2-4b6f-8806-70efe6ce1547');
const now = new Date('2026-12-17T03:30:00Z');
const lease: OfficeTaskLease = {
  leaseId: 'first',
  kind: 'leader_workflow',
  job: {
    tenant,
    id: 'job',
    status: 'running',
    notice: 'off',
    attempts: 1,
    createdAt: now,
    updatedAt: now,
    expiresAt: now,
    notify: false,
  },
  payload: new Uint8Array(),
  until: now,
};
const cipher = {
  seal: (_tenant: string, _id: string, _purpose: string, text: string) =>
    new TextEncoder().encode(text),
  open: (_tenant: string, _id: string, _purpose: string, bytes: Uint8Array) =>
    new TextDecoder().decode(bytes),
};

function fixture(mode: OfficeWorkflowMode) {
  let rows: OfficeStepRecord[] = [];
  let owner = lease.leaseId;
  const repo: OfficeWorkflowRepository = {
    read: (active) => Promise.resolve(active.leaseId === owner ? rows : null),
    seed(active, plan) {
      if (owner !== active.leaseId || rows.length)
        return Promise.resolve(false);
      rows = plan.map((step) => ({
        ...step,
        status: 'waiting',
        attempts: 0,
        updatedAt: now,
        result: null,
      }));
      return Promise.resolve(true);
    },
    begin(active, position) {
      const row = rows[position];
      if (owner !== active.leaseId || !row || row.status === 'completed')
        return Promise.resolve(false);
      rows[position] = {
        ...row,
        status: 'working',
        attempts: row.attempts + 1,
      };
      return Promise.resolve(true);
    },
    finish(active, position, result) {
      const row = rows[position];
      if (owner !== active.leaseId || row?.status !== 'working')
        return Promise.resolve(false);
      rows[position] = {
        ...row,
        status: result ? 'completed' : 'failed',
        result,
      };
      return Promise.resolve(true);
    },
    events: () => Promise.resolve(rows),
  };
  const propose = vi.fn(() => Promise.resolve(officePlan(mode)));
  return {
    repo,
    propose,
    moveLease(id: string) {
      owner = id;
    },
  };
}

describe('Office workflow', () => {
  it.each([
    ['solo', ['respond']],
    ['team', ['draft', 'review']],
    ['knowledge', ['search_knowledge', 'draft', 'review']],
    ['code', ['code', 'review']],
  ] as const)(
    'executes the bounded %s plan in dependency order',
    async (mode, expected) => {
      const env = fixture(mode);
      const calls: string[] = [];
      const runner = new OfficeWorkflow(
        env.repo,
        cipher,
        {
          permits: () => Promise.resolve(true),
          execute: ({ step, inputs }) => {
            expect(inputs.map(({ position }) => position)).toEqual(step.after);
            calls.push(step.action);
            return Promise.resolve(step.action);
          },
        },
        env.propose,
      );
      await expect(
        runner.run({
          lease,
          message: 'Request',
          signal: new AbortController().signal,
        }),
      ).resolves.toEqual({ text: expected.at(-1) });
      expect(calls).toEqual(expected);
    },
  );

  it('runs independent retrieval steps in parallel, then hands both results to the writer', async () => {
    const env = fixture('combined');
    const latch = Promise.withResolvers<undefined>();
    const started: string[] = [];
    const runner = new OfficeWorkflow(
      env.repo,
      cipher,
      {
        permits: () => Promise.resolve(true),
        async execute({ step, inputs }) {
          started.push(step.action);
          if (step.action === 'search_public') await latch.promise;
          if (step.action === 'search_knowledge') latch.resolve(undefined);
          if (step.action === 'draft')
            expect(inputs.map(({ text }) => text)).toEqual([
              'search_public',
              'search_knowledge',
            ]);
          return step.action;
        },
      },
      env.propose,
    );
    await expect(
      runner.run({
        lease,
        message: 'Request',
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ text: 'review' });
    expect(started).toEqual([
      'search_public',
      'search_knowledge',
      'draft',
      'review',
    ]);
  });

  it('a recovered lease uses the saved plan and does not repeat completed steps', async () => {
    const env = fixture('team');
    const stop = new AbortController();
    const draft = vi.fn(({ step }: OfficeStepInput) => {
      if (step.action === 'review') stop.abort();
      return Promise.resolve('draft');
    });
    const first = new OfficeWorkflow(
      env.repo,
      cipher,
      { permits: () => Promise.resolve(true), execute: draft },
      env.propose,
    );
    await expect(
      first.run({ lease, message: 'Request', signal: stop.signal }),
    ).resolves.toBeUndefined();
    env.moveLease('second');
    const next = new OfficeWorkflow(
      env.repo,
      cipher,
      {
        permits: () => Promise.resolve(true),
        execute: ({ step, inputs }) => {
          expect(step.action).toBe('review');
          expect(inputs[0]?.text).toBe('draft');
          return Promise.resolve('recovered');
        },
      },
      env.propose,
    );
    await expect(
      next.run({
        lease: { ...lease, leaseId: 'second' },
        message: 'Request',
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual({ text: 'recovered' });
    expect(env.propose).toHaveBeenCalledTimes(1);
  });

  it('does not execute a denied step or a step that depends on it', async () => {
    const env = fixture('public_research');
    const execute = vi.fn();
    const runner = new OfficeWorkflow(
      env.repo,
      cipher,
      { permits: () => Promise.resolve(false), execute },
      env.propose,
    );
    await expect(
      runner.run({
        lease,
        message: 'Request',
        signal: new AbortController().signal,
      }),
    ).resolves.toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
    expect(
      (await env.repo.events(tenant, 'job')).map(({ status }) => status),
    ).toEqual(['failed', 'waiting', 'waiting']);
  });

  it('rejects an invalid (forward or self-dependent) plan before storing or running it', async () => {
    const env = fixture('solo');
    const execute = vi.fn();
    const runner = new OfficeWorkflow(
      env.repo,
      cipher,
      { permits: () => Promise.resolve(true), execute },
      () =>
        Promise.resolve([
          { position: 0, role: 'leader', action: 'respond', after: [0] },
        ]),
    );
    await expect(
      runner.run({
        lease,
        message: 'Request',
        signal: new AbortController().signal,
      }),
    ).resolves.toBeUndefined();
    expect(await env.repo.events(tenant, 'job')).toHaveLength(0);
    expect(execute).not.toHaveBeenCalled();
  });
});
