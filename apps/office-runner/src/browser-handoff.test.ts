import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customerUserId, tenantId } from '@rax-digital/domain';
import {
  createBrowserHandoff,
  type BrowserReadGrant,
  type BrowserReadPort,
} from './browser-handoff.js';
import { createOfficeMcpSession } from './office-tools.js';

const grant: BrowserReadGrant = {
  tenant: tenantId('51286b45-a276-4c05-a90e-ed9f4a5ab4e3'),
  owner: customerUserId('c0f939bd-8fcb-4c28-a755-7a4f0539069e'),
  task: 'orders',
  step: 0,
  lease: 'attempt-one',
  target: 'https://store.example/orders',
  field: 'order-summary',
  expiresAt: 600_000,
};
function setup(overrides: Partial<BrowserReadGrant> = {}) {
  const revocation = new AbortController();
  const allowed = vi.fn().mockResolvedValue(true);
  const close = vi.fn<BrowserReadPort['close']>().mockResolvedValue(undefined);
  const readSummary = vi
    .fn<BrowserReadPort['readSummary']>()
    .mockResolvedValue({ url: grant.target, text: ' 3 new orders ' });
  const handoff = createBrowserHandoff(
    { ...grant, ...overrides },
    {
      now: () => Date.now(),
      browser: { pin: () => true, close, readSummary },
      allowed,
      revoked: revocation.signal,
    },
  );
  return { ...handoff, revocation, allowed, closeBrowser: close, readSummary };
}

describe('One-use Browser Agent handoff', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());
  it('does not start a browser read on a cancelled tool request', async () => {
    const s = setup();
    s.confirm(grant);
    expect(await s.read(AbortSignal.abort())).toEqual({ status: 'denied' });
    expect(s.readSummary).not.toHaveBeenCalled();
    expect(s.closeBrowser).toHaveBeenCalledOnce();
  });
  it.each(['lease', 'revocation'])(
    'blocks a browser tool on %s mismatch',
    async (kind) => {
      const s = setup();
      s.confirm(grant);
      const [incoming, outgoing] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'test-worker', version: '0.1.0' });
      let allowed = true;
      const server = createOfficeMcpSession({
        binding: {
          ...grant,
          role: 'researcher',
          browser: {
            ...grant,
            lease: kind === 'lease' ? 'other' : grant.lease,
          },
        },
        now: () => 0,
        allowed: () => Promise.resolve(allowed),
        browserWorker: s.worker,
      });
      s.readSummary.mockImplementation(() => {
        allowed = false;
        return Promise.resolve({ url: grant.target, text: 'never disclose' });
      });
      try {
        await server.connect(outgoing);
        await client.connect(incoming);
        const result = await client.callTool({ name: 'read_browser_summary' });
        expect(result).toMatchObject({ isError: true });
        expect(JSON.stringify(result)).not.toContain('never disclose');
        expect(s.readSummary).toHaveBeenCalledTimes(kind === 'lease' ? 0 : 1);
      } finally {
        await client.close();
        await server.close();
      }
      expect(s.closeBrowser).toHaveBeenCalledOnce();
    },
  );
  it('requires the authenticated owner, exact step and lease before any observation', async () => {
    const session = setup();
    for (const change of [
      { tenant: tenantId('81286b45-a276-4c05-a90e-ed9f4a5ab4e3') },
      { owner: customerUserId('a0f939bd-8fcb-4c28-a755-7a4f0539069e') },
      { task: 'other' },
      { step: 1 },
      { lease: 'retry' },
      { target: grant.target + '/other' },
      { field: 'inventory-summary' as const },
      { expiresAt: 700_000 },
    ])
      expect(session.confirm({ ...grant, ...change })).toBe(false);
    expect(await session.read()).toEqual({ status: 'waiting_for_owner' });
    expect(session.readSummary).not.toHaveBeenCalled();
    expect(session.confirm(grant)).toBe(true);
    expect(session.confirm(grant)).toBe(false);
    const first = session.read();
    expect(await session.read()).toEqual({ status: 'denied' });
    expect(await first).toEqual({
      status: 'completed',
      evidence: { kind: 'untrusted_text', text: '3 new orders' },
    });
    expect(session.readSummary).toHaveBeenCalledOnce();
    expect(session.allowed).toHaveBeenCalledTimes(2);
    expect(session.closeBrowser).toHaveBeenCalledOnce();
    expect(await session.read()).toEqual({ status: 'denied' });
  });

  it.each([
    'http://store.example/orders',
    'https://store.example/orders?code=private',
    'https://name@store.example/orders',
    'https://store.example/orders#secret',
    'not a URL',
  ])('rejects unsupported destinations before handoff: %s', async (target) => {
    const session = setup({ target });
    expect(session.confirm({ ...grant, target })).toBe(false);
    expect(await session.read()).toEqual({ status: 'denied' });
    await session.close();
    expect(session.closeBrowser).toHaveBeenCalledOnce();
  });

  it('disposes unattended sign-in and expires earlier grants', async () => {
    const a = setup(),
      b = setup({ expiresAt: 50 });
    await vi.advanceTimersByTimeAsync(50);
    expect(b.closeBrowser).toHaveBeenCalledOnce();
    expect(a.closeBrowser).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(299950);
    expect(a.closeBrowser).toHaveBeenCalledOnce();
    expect(a.confirm(grant)).toBe(false);
    expect(a.readSummary).not.toHaveBeenCalled();
  });

  it('rejects policy changes before reading and before disclosing', async () => {
    for (const initial of [false, true]) {
      const s = setup();
      s.confirm(grant);
      s.allowed.mockResolvedValueOnce(initial).mockResolvedValueOnce(false);
      expect(await s.read()).toEqual({ status: 'denied' });
      expect(s.readSummary).toHaveBeenCalledTimes(initial ? 1 : 0);
      expect(s.closeBrowser).toHaveBeenCalledOnce();
    }
  });

  it('drops a late result even if the reader ignored cancellation', async () => {
    const s = setup();
    s.confirm(grant);
    s.readSummary.mockImplementation(() => {
      s.revocation.abort();
      return Promise.resolve({ url: grant.target, text: 'private' });
    });
    expect(await s.read()).toEqual({ status: 'denied' });
    expect(s.closeBrowser).toHaveBeenCalledOnce();
  });

  it('rejects redirected reads, invalid text and driver errors without leaking data', async () => {
    for (const result of [
      null,
      { url: grant.target + '/login', text: 'private' },
      { url: grant.target, text: '日'.repeat(684) },
      { url: grant.target, text: 'abc\u202e' },
      { url: grant.target, text: ' ' },
    ]) {
      const s = setup();
      s.confirm(grant);
      s.readSummary.mockResolvedValue(result);
      expect(await s.read()).toEqual({
        status: result?.url === grant.target ? 'unavailable' : 'denied',
      });
    }
    const failed = setup();
    failed.confirm(grant);
    failed.readSummary.mockRejectedValue(new Error('private'));
    expect(await failed.read()).toEqual({ status: 'unavailable' });
    expect(failed.closeBrowser).toHaveBeenCalledOnce();
    const stuck = setup();
    stuck.confirm(grant);
    stuck.closeBrowser.mockRejectedValue(new Error('private'));
    expect(await stuck.read()).toEqual({ status: 'unavailable' });
  });
});
