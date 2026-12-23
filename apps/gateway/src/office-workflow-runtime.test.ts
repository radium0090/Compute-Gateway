import { describe, expect, it, vi } from 'vitest';

import {
  tenantId,
  type OfficeStepRecord,
  type OfficeTaskLease,
  type OfficeWorkflowRepository,
} from '@rax-digital/domain';

import { createOfficeWorkflowRuntime } from './office-workflow-runtime.js';

const tenant = tenantId('0ad4e165-54fe-448e-8095-64c6fac08473');
const now = new Date('2026-12-17T03:30:00Z');
const lease: OfficeTaskLease = {
  kind: 'leader_workflow',
  leaseId: 'test',
  payload: new Uint8Array(),
  until: now,
  job: {
    tenant,
    id: 'task',
    status: 'running',
    notice: 'off',
    attempts: 1,
    notify: false,
    createdAt: now,
    updatedAt: now,
    expiresAt: now,
  },
};
const cipher = {
  seal: (_tenant: string, _id: string, _purpose: string, text: string) =>
    new TextEncoder().encode(text),
  open: (
    _tenant: string,
    _id: string,
    _purpose: string,
    ciphertext: Uint8Array,
  ) => new TextDecoder().decode(ciphertext),
};

function store() {
  let rows: OfficeStepRecord[] = [];
  return {
    read: () => Promise.resolve(rows),
    seed: (_lease, steps) => {
      rows = steps.map((step) => ({
        ...step,
        attempts: 0,
        status: 'waiting',
        updatedAt: now,
        result: null,
      }));
      return Promise.resolve(true);
    },
    begin: (_lease, position) => {
      const row = rows[position];
      if (!row) return Promise.resolve(false);
      rows[position] = { ...row, status: 'working', attempts: 1 };
      return Promise.resolve(true);
    },
    finish: (_lease, position, result) => {
      const row = rows[position];
      if (!row) return Promise.resolve(false);
      rows[position] = {
        ...row,
        status: result ? 'completed' : 'failed',
        result,
      };
      return Promise.resolve(true);
    },
    events: () => Promise.resolve(rows),
  } satisfies OfficeWorkflowRepository;
}

describe('Office text workflow composition', () => {
  it.each([
    ['Translate this short phrase', 'solo', ['respond']],
    ['ご案内文を書いてレビューしてください', 'team', ['draft', 'review']],
    ['Try inventing a new tool', 'code', ['respond']],
  ])(
    'routes %s without granting privileges to the model',
    async (message, choice, expected) => {
      const repo = store();
      const complete =
        vi.fn<Parameters<typeof createOfficeWorkflowRuntime>[0]['complete']>();
      complete
        .mockResolvedValueOnce(choice)
        .mockResolvedValueOnce('Saved first draft')
        .mockResolvedValueOnce('Reviewed');
      const runtime = createOfficeWorkflowRuntime({
        store: repo,
        cipher,
        active: () => Promise.resolve(true),
        complete,
      });
      await expect(
        runtime.run({ lease, message, signal: new AbortController().signal }),
      ).resolves.toEqual({
        text: choice === 'team' ? 'Reviewed' : 'Saved first draft',
      });
      expect((await repo.read()).map((step) => step.action)).toEqual(expected);
      expect(complete).toHaveBeenCalledTimes(expected.length + 1);
      if (choice === 'team') {
        const workerInput = JSON.stringify(complete.mock.calls[2]?.[1]);
        expect(workerInput).toContain('Saved first draft');
      }
    },
  );

  it('does not invoke the model when trial authorization has been revoked', async () => {
    const complete = vi.fn();
    const runtime = createOfficeWorkflowRuntime({
      store: store(),
      cipher,
      active: () => Promise.resolve(false),
      complete,
    });
    await expect(
      runtime.run({
        lease,
        message: 'Write a report',
        signal: new AbortController().signal,
      }),
    ).resolves.toBeUndefined();
    expect(complete).not.toHaveBeenCalled();
  });
});
