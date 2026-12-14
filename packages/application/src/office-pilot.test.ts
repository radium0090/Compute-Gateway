import { describe, expect, it, vi } from 'vitest';

import { tenantId } from '@rax-digital/domain';

import { OfficeLeader } from './office-leader.js';
import { OfficePilot, type OfficePilotWorker } from './office-pilot.js';

const tenant = tenantId('00000000-0000-4000-8000-000000000001');
const other = tenantId('00000000-0000-4000-8000-000000000002');
const permitted = () => Promise.resolve(true);

describe('OfficePilot', () => {
  it('requires both an invitation and active tenant entitlement', async () => {
    const lookup = vi.fn(() => Promise.resolve(false));
    const office = new OfficePilot(tenant, lookup);
    await expect(office.canAccess(other)).resolves.toBe(false);
    expect(lookup).not.toHaveBeenCalled();
    await expect(office.canAccess(tenant)).resolves.toBe(false);
    lookup.mockResolvedValue(true);
    await expect(office.canAccess(tenant)).resolves.toBe(true);
    await office.close();
    await expect(office.canAccess(tenant)).resolves.toBe(false);
  });

  it('executes the fixture through the three roles and records one human decision', async () => {
    const office = new OfficePilot(tenant, permitted);
    expect(office.start('operation-a', 'ja-delivery')).toMatchObject({
      ok: true,
      run: { status: 'drafting', stages: ['leader'] },
    });
    await vi.waitFor(() => {
      expect(office.workspace().runs[0]).toMatchObject({
        status: 'awaiting_approval',
        stages: ['leader', 'draft', 'review'],
      });
    });
    const drafted = office.workspace().runs[0];
    expect(drafted && 'draft' in drafted ? drafted.draft : null).toContain(
      '納期を確認',
    );
    const approved = office.decide('operation-a', 'approve');
    expect(approved).toMatchObject({ ok: true, run: { status: 'approved' } });
    expect(office.decide('operation-a', 'approve')).toEqual(approved);
    expect(office.decide('operation-a', 'return')).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(office.start('operation-a', 'ja-delivery')).toEqual(approved);
    expect(office.start('operation-a', 'zh-quote')).toEqual({
      ok: false,
      reason: 'conflict',
    });
    expect(office.workspace().remaining).toBe(4);
    await office.close();
    expect(office.workspace().runs).toEqual([]);
  });

  it('shows real review progress, does not run duplicates, and aborts an active run', async () => {
    const entered = Promise.withResolvers<boolean>();
    const review = vi.fn<OfficePilotWorker['review']>(
      (_fixture, _draft, signal) => {
        entered.resolve(true);
        return new Promise<boolean>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              resolve(true);
            },
            { once: true },
          );
        });
      },
    );
    const office = new OfficePilot(tenant, permitted, Date.now, {
      draft: () => Promise.resolve('draft'),
      review,
    });
    office.start('operation-a', 'zh-quote');
    await entered.promise;
    expect(office.workspace().runs[0]).toMatchObject({
      status: 'reviewing',
      stages: ['leader', 'draft'],
    });
    expect(office.start('operation-b', 'ja-delivery')).toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(office.start('operation-a', 'zh-quote')).toMatchObject({
      ok: true,
      run: { status: 'reviewing' },
    });
    expect(office.decide('operation-a', 'approve')).toEqual({
      ok: false,
      reason: 'conflict',
    });
    const cancelled = office.decide('operation-a', 'cancel');
    expect(cancelled).toMatchObject({ ok: true, run: { status: 'cancelled' } });
    expect(office.decide('operation-a', 'cancel')).toEqual(cancelled);
    expect(review.mock.calls[0]?.[2].aborted).toBe(true);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    expect(office.workspace().runs[0]?.status).toBe('cancelled');
    expect(office.workspace().runs[0]).not.toHaveProperty('draft');
    expect(review).toHaveBeenCalledOnce();
    await office.close();
  });

  it('acknowledges a hosted chat before the model completes and preserves the same reviewable run', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const pendingDraft = Promise.withResolvers<string>();
    const review = vi.fn(() => Promise.resolve(true));
    const office = new OfficePilot(tenant, permitted, Date.now, {
      mode: 'gateway_model',
      draft: () => pendingDraft.promise,
      review,
    });
    const leader = new OfficeLeader(office, 1_000);
    const id = 'model-operation';
    try {
      const submitted = leader.message(id, '納期の返信案を作ってください。');
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(submitted).resolves.toMatchObject({
        run: { id, status: 'drafting' },
      });
      expect(timeout).toHaveBeenCalledWith(45_000);
      await vi.advanceTimersByTimeAsync(8_500);
      const retry = leader.message(id, '納期の返信案を作ってください。');
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(retry).resolves.toMatchObject({
        run: { id, status: 'drafting' },
      });
      expect(office.workspace().runs).toHaveLength(1);
      pendingDraft.resolve('納期を確認し、ご連絡いたします。');
      await expect(office.settled(id)).resolves.toMatchObject({
        id,
        status: 'awaiting_approval',
      });
      await expect(
        leader.message('status-check', '下書きを見せてください。'),
      ).resolves.toMatchObject({
        run: {
          id,
          status: 'awaiting_approval',
          draft: '納期を確認し、ご連絡いたします。',
        },
      });
      expect(review).toHaveBeenCalledOnce();
    } finally {
      pendingDraft.resolve('');
      await office.close();
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('limits runs, expires history, and supports a human return without sending', async () => {
    let now = 0;
    const office = new OfficePilot(tenant, permitted, () => now);
    for (let index = 0; index < 5; index += 1) {
      const id = String(index);
      expect(office.start(id, 'zh-quote').ok).toBe(true);
      await vi.waitFor(() => {
        expect(office.workspace().runs[0]?.status).toBe('awaiting_approval');
      });
      const returned = office.decide(id, 'return');
      expect(returned).toMatchObject({
        ok: true,
        run: { status: 'returned' },
      });
      expect(
        returned.ok && 'draft' in returned.run ? returned.run.draft : null,
      ).toContain('报价');
    }
    expect(office.start('sixth', 'ja-delivery')).toEqual({
      ok: false,
      reason: 'limit',
    });
    now = 60 * 60 * 1_000;
    expect(office.workspace()).toMatchObject({ remaining: 5, runs: [] });
    expect(office.decide('0', 'return')).toEqual({
      ok: false,
      reason: 'not_found',
    });
    await office.close();
  });

  it('does not expose a rejected draft or a worker exception', async () => {
    const office = new OfficePilot(tenant, permitted, Date.now, {
      draft: () => Promise.resolve('unapproved text'),
      review: () => Promise.resolve(false),
    });
    office.start('operation-a', 'ja-delivery');
    await vi.waitFor(() => {
      expect(office.workspace().runs[0]?.status).toBe('failed');
    });
    expect(office.workspace().runs[0]).not.toHaveProperty('draft');
    await office.close();

    const failure = new OfficePilot(tenant, permitted, Date.now, {
      draft: () => Promise.reject(new Error('private worker error')),
      review: vi.fn(),
    });
    failure.start('operation-b', 'ja-delivery');
    await vi.waitFor(() => {
      expect(failure.workspace().runs[0]?.status).toBe('failed');
    });
    expect(JSON.stringify(failure.workspace())).not.toContain(
      'private worker error',
    );
    await failure.close();
  });
});
