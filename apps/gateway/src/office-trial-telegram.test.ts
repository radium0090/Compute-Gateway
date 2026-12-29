import { describe, expect, it } from 'vitest';

import { OfficeTrialService } from '@rax-digital/application';
import {
  tenantId,
  customerUserId,
  type CustomerUserId,
  type OfficeTrial,
  type OfficeTrialBindingRepository,
  type OfficeTrialRepository,
  type TenantId,
} from '@rax-digital/domain';

import { OfficeTrialTelegram } from './office-trial-telegram.js';
import { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const first = tenantId('fixture-tenant-one');
const second = tenantId('fixture-tenant-two');
const secret = 'local-webhook-unit-test-secret-not-a-bot-token';

function fixture(historyTenant?: TenantId) {
  let now = 1_800_000_000_000;
  const state = new Map<TenantId, OfficeTrial>();
  const operations = new Map<TenantId, Set<string>>();
  const eligible = new Set<TenantId>([first, second]);
  const bindings = new Map<TenantId, number>();
  const trials: OfficeTrialRepository = {
    canOpen: (tenant) => Promise.resolve(eligible.has(tenant)),
    find: (tenant) =>
      Promise.resolve(
        eligible.has(tenant) ? (state.get(tenant) ?? null) : null,
      ),
    open: ({ tenantId: tenant, now: openedAt, expiresAt, operationLimit }) => {
      if (!eligible.has(tenant)) return Promise.resolve(null);
      const trial = state.get(tenant) ?? {
        openedAt,
        expiresAt,
        operationLimit,
        usedOperations: 0,
      };
      state.set(tenant, trial);
      return Promise.resolve(trial);
    },
    claim: ({ tenantId: tenant, operationId, now: at }) => {
      const trial = state.get(tenant);
      if (
        !eligible.has(tenant) ||
        trial === undefined ||
        trial.expiresAt <= at
      ) {
        return Promise.resolve('unavailable');
      }
      const admitted = operations.get(tenant) ?? new Set<string>();
      if (admitted.has(operationId)) return Promise.resolve('duplicate');
      if (trial.usedOperations >= trial.operationLimit)
        return Promise.resolve('exhausted');
      admitted.add(operationId);
      operations.set(tenant, admitted);
      state.set(tenant, { ...trial, usedOperations: trial.usedOperations + 1 });
      return Promise.resolve('admitted');
    },
  };
  function tenantForChat(chat: number): TenantId | null {
    for (const [tenant, address] of bindings)
      if (address === chat) return tenant;
    return null;
  }
  const repository: OfficeTrialBindingRepository = {
    chatForTenant: (tenant) => Promise.resolve(bindings.get(tenant) ?? null),
    tenantForChat: (chat) => Promise.resolve(tenantForChat(chat)),
    link: (tenant, chat) => {
      if (bindings.has(tenant) || tenantForChat(chat) !== null)
        return Promise.resolve(false);
      bindings.set(tenant, chat);
      return Promise.resolve(true);
    },
    unlink: (tenant) => {
      bindings.delete(tenant);
      return Promise.resolve();
    },
  };
  const workspaces = new OfficeTrialWorkspaces(
    new OfficeTrialService(trials, () => new Date(now)),
    () => now,
  );
  const telegram = new OfficeTrialTelegram({
    username: 'ExampleTrialBot',
    webhookSecret: secret,
    origin: 'https://office.example.test',
    workspaces,
    bindings: repository,
    ...(historyTenant === undefined ? {} : { historyTenant }),
    clock: () => now,
  });
  let nextId = 10;
  const update = (chat: number, text: string) => ({
    update_id: nextId++,
    message: {
      date: Math.floor(now / 1_000),
      from: { id: chat, is_bot: false },
      chat: { type: 'private', id: chat },
      text,
    },
  });
  async function codeFor(
    tenant: TenantId,
    chat: number,
    member?: CustomerUserId,
  ) {
    const link = await telegram.initiate(tenant, member);
    if (link === undefined) throw new Error('Expected a pending trial link');
    const challenge = new URL(link).searchParams.get('start') ?? '';
    const reply = await telegram.update(update(chat, `/start ${challenge}`));
    const code = /\d{6}/u.exec(reply?.text ?? '')?.[0];
    if (code === undefined) throw new Error('Expected a verification code');
    return code;
  }
  return {
    eligible,
    workspaces,
    telegram,
    update,
    codeFor,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('standard Office trial Telegram', () => {
  it('only the member who started the link may confirm a private chat', async () => {
    const { telegram, codeFor, workspaces } = fixture();
    try {
      await workspaces.open(first);
      const member = customerUserId('00000000-0000-4000-8000-000000000001');
      const code = await codeFor(first, 42, member);
      expect(
        await telegram.confirm(
          first,
          code,
          customerUserId('00000000-0000-4000-8000-000000000002'),
        ),
      ).toBe(false);
      expect(await telegram.confirm(first, code, member)).toBe(true);
    } finally {
      await workspaces.close();
    }
  });
  it('links to the authenticated history screen without sharing old messages or using quota', async () => {
    const { workspaces, telegram, update, codeFor } = fixture(first);
    try {
      await workspaces.open(first);
      await workspaces.open(second);
      await expect(
        telegram.update(update(42, '/history')),
      ).resolves.toBeUndefined();
      await telegram.confirm(first, await codeFor(first, 42));
      await telegram.confirm(second, await codeFor(second, 57));
      const reply = await telegram.update(update(42, '/history'));
      expect(reply?.text).toBe(
        '<b>RAX AI Office</b>\n\nWeb 版の会話履歴は Console にログインして確認してください。\nhttps://office.example.test/console/office?product=office&amp;view=history',
      );
      await expect(workspaces.status(first)).resolves.toMatchObject({
        remaining: 5,
      });
      expect(
        (await telegram.update(update(57, '/history')))?.text,
      ).not.toContain('view=history');
      await telegram.unlink(first);
      await expect(
        telegram.update(update(42, '/history')),
      ).resolves.toBeUndefined();
    } finally {
      await workspaces.close();
    }
  });

  it('uses the confirmed tenant for a draft and rejects replays, suspension and unlinking', async () => {
    const { eligible, workspaces, telegram, update, codeFor } = fixture();
    try {
      expect(telegram.verifyWebhook(secret)).toBe(true);
      expect(telegram.verifyWebhook(['not a single header'])).toBe(false);
      expect(telegram.verifyWebhook('incorrect')).toBe(false);
      await expect(workspaces.status(first)).resolves.toEqual({
        status: 'eligible',
      });
      await expect(workspaces.open(first)).resolves.toMatchObject({
        status: 'active',
        remaining: 5,
      });
      await expect(workspaces.open(second)).resolves.toMatchObject({
        status: 'active',
        remaining: 5,
      });
      const code = await codeFor(first, 42);
      await expect(telegram.status(first)).resolves.toBe('awaiting_console');
      await expect(telegram.confirm(second, code)).resolves.toBe(false);
      await expect(telegram.confirm(first, code)).resolves.toBe(true);
      await expect(telegram.initiate(first)).resolves.toBeUndefined();
      const input = update(42, '納期の返信案を作って');
      await expect(telegram.update(input)).resolves.toMatchObject({
        method: 'sendMessage',
        chat_id: 42,
      });
      await expect(telegram.update(input)).resolves.toBeUndefined();
      await expect(workspaces.status(first)).resolves.toMatchObject({
        remaining: 4,
      });
      await expect(workspaces.status(second)).resolves.toMatchObject({
        remaining: 5,
      });
      eligible.delete(first);
      await expect(
        telegram.update(update(42, 'もう少し丁寧に')),
      ).resolves.toBeUndefined();
      eligible.add(first);
      await telegram.unlink(first);
      await expect(telegram.status(first)).resolves.toBe('unlinked');
      await expect(
        telegram.update(update(42, 'もう少し丁寧に')),
      ).resolves.toBeUndefined();
    } finally {
      await workspaces.close();
    }
  });

  it('expires a pending code, blocks repeated wrong codes and rejects stale updates', async () => {
    const { workspaces, telegram, update, codeFor, advance } = fixture();
    try {
      await workspaces.open(first);
      const code = await codeFor(first, 42);
      const wrong = code === '111111' ? '222222' : '111111';
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(telegram.confirm(first, wrong)).resolves.toBe(false);
      }
      await expect(telegram.confirm(first, code)).resolves.toBe(false);
      const laterCode = await codeFor(first, 42);
      const stale = update(42, '納期の返信案を作って');
      advance(10 * 60 * 1_000);
      await expect(telegram.confirm(first, laterCode)).resolves.toBe(false);
      await expect(telegram.update(stale)).resolves.toBeUndefined();
      await expect(telegram.status(first)).resolves.toBe('unlinked');
      await expect(workspaces.status(first)).resolves.toMatchObject({
        remaining: 5,
      });
    } finally {
      await workspaces.close();
    }
  });
});
