import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  OfficeChatHistory,
  OfficeTelegramChat,
  type OfficeConversation,
} from '@rax-digital/application';
import {
  customerUserId,
  tenantId,
  type OfficeChatHistoryRepository,
  type OfficeSealedChatTurn,
} from '@rax-digital/domain';

import { registerOfficeConversationRoutes } from './office-conversation-routes.js';
import { createOfficeTaskCipher } from './office-task-cipher.js';

const tenant = tenantId(randomUUID());
const owner = {
  tenantId: tenant,
  id: customerUserId(randomUUID()),
  email: 'fixture@example.test',
  displayName: 'Fixture',
};
const base = '/console/api/office/conversation';
const history = base + '/history';
const header = { 'x-fixture': 'in' };
const post = { ...header, 'x-fixture-csrf': 'ok' };

function fixture() {
  let enabled = false;
  let generation = 0;
  let rows: OfficeSealedChatTurn[] = [];
  const repository = {
    preference: vi.fn(() =>
      Promise.resolve({ enabled, generation: String(generation) }),
    ),
    setEnabled: vi.fn<OfficeChatHistoryRepository['setEnabled']>(
      (_owner, next) => {
        enabled = next;
        generation++;
        if (!enabled) rows = [];
        return Promise.resolve();
      },
    ),
    read: vi.fn<OfficeChatHistoryRepository['read']>(
      (_owner, _version, limit, filter) =>
        Promise.resolve(
          rows
            .filter(
              (row) =>
                (!filter?.id || row.id === filter.id) &&
                (!filter?.pinnedOnly || row.pinned),
            )
            .slice(0, limit),
        ),
    ),
    setPinned: vi.fn<OfficeChatHistoryRepository['setPinned']>(
      (_owner, _generation, id, pinned) => {
        rows = rows.map((r) => (r.id === id ? { ...r, pinned } : r));
        return Promise.resolve(true);
      },
    ),
    append: vi.fn<OfficeChatHistoryRepository['append']>(
      (_owner, version, id, sealed) => {
        if (!enabled || version !== String(generation))
          return Promise.resolve(false);
        rows.unshift({
          pinned: false,
          id,
          sealed,
          createdAt: new Date('2026-12-24T00:00:00Z'),
        });
        return Promise.resolve(true);
      },
    ),
    delete: vi.fn<OfficeChatHistoryRepository['delete']>((_owner, id) => {
      generation++;
      rows = id === undefined ? [] : rows.filter((row) => row.id !== id);
      return Promise.resolve();
    }),
    purgeExpired: vi.fn(() => Promise.resolve()),
  };
  const cipher = createOfficeTaskCipher(
    randomBytes(32).toString('base64url'),
    'rax-office-chat',
  );
  const archive = new OfficeChatHistory(repository, cipher, tenant);
  const app = Fastify({
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  const respond = vi.fn<OfficeConversation['respond']>(() =>
    Promise.resolve({
      status: 'answered',
      text: '審査は五営業日です。',
      sources: [{ title: 'Example', url: 'https://example.test/' }],
    }),
  );
  registerOfficeConversationRoutes(
    app,
    { respond },
    (request, reply, mutating) => {
      const key = request.headers['x-fixture'];
      if (
        (key !== 'in' && key !== 'other') ||
        (mutating && request.headers['x-fixture-csrf'] !== 'ok')
      ) {
        reply.code(401).send();
        return Promise.resolve(null);
      }
      return Promise.resolve(
        key === 'in' ? owner : { ...owner, tenantId: tenantId(randomUUID()) },
      );
    },
    undefined,
    archive,
  );
  const send = (message: string, options = {}) =>
    app.inject({
      method: 'POST',
      url: base,
      headers: post,
      payload: { operation_id: randomUUID(), message, ...options },
    });
  return { app, archive, repository, send, respond };
}

describe('Office chat history', () => {
  it('continues a Console draft in private chat and rejects late or revoked context', async () => {
    const { app, archive, repository, send, respond } = fixture();
    const grant = {
      ...owner,
      grant: randomUUID(),
      since: new Date(1000),
      generation: '1',
    };
    const permissions = {
      chatStatus: vi.fn(() =>
        Promise.resolve({ personal: true, shared: true, latest: null }),
      ),
      shareChat: vi.fn(() => Promise.resolve(true)),
      consent: vi.fn(() => Promise.resolve(grant)),
    };
    const chat = new OfficeTelegramChat(permissions, archive, { respond });
    const turn = (message: string, at = 2000) =>
      chat.reply(tenant, 12, at, randomUUID(), message);
    try {
      const other = { ...owner, tenantId: tenantId('other') };
      expect(chat.status(other)).toBeUndefined();
      expect(await chat.set(other, true)).toBe(false);
      expect(await chat.set(owner, true)).toBe(true);
      expect(await chat.status(owner)).toMatchObject({ personal: true });
      expect(await turn('/history')).toBeUndefined();
      expect(await turn('before', 100)).toBeNull();
      expect(await turn('no history')).toBeNull();
      await archive.setEnabled(owner, true);
      await send('请草拟日语说明');
      expect(await turn('礼貌一点')).toBe('審査は五営業日です。');
      const latest = respond.mock.calls.at(-1)?.[0];
      expect(latest?.history[0]?.text).toBe('请草拟日语说明');
      expect(latest?.pinned).toBeUndefined();
      expect(latest?.consoleLookup).toBeUndefined();
      expect((await archive.page(owner)).turns[0]?.message).toBe('礼貌一点');
      respond.mockResolvedValueOnce({ status: 'duplicate' });
      expect(await turn('duplicate')).toBeNull();
      respond.mockResolvedValueOnce({ status: 'exhausted' });
      expect(await turn('quota')).toContain('额度');
      respond.mockResolvedValueOnce({ status: 'model_unavailable' });
      expect(await turn('error')).toContain('暂时');
      repository.append.mockResolvedValueOnce(false);
      expect(await turn('revoked')).toBeNull();
      expect((await archive.page(owner)).turns).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('pins only the signed-in user message, not replies, attachments or arbitrary client notes', async () => {
    const { app, archive, send, respond } = fixture();
    try {
      await archive.setEnabled(owner, true);
      const note = '请优先列出待确认的事项。';
      const id = (await send(note)).json<{ operation_id: string }>()
        .operation_id;
      const url = history + '/' + id + '/pin';
      const pin = (headers: Record<string, string>, pinned: boolean) =>
        app.inject({ method: 'PUT', url, headers, payload: { pinned } });
      expect((await pin(header, true)).statusCode).toBe(401);
      expect(
        (await pin({ ...post, 'x-fixture': 'other' }, true)).statusCode,
      ).toBe(404);
      expect((await pin(post, true)).statusCode).toBe(204);
      expect((await send('test', { pinned: ['forged'] })).statusCode).toBe(400);
      await send('第二次对话');
      expect(respond.mock.calls.at(-1)?.[0].pinned).toEqual([note]);
      await send('读文件', {
        attachment: {
          name: 'a.txt',
          text: 'data',
          allow_model_processing: true,
        },
      });
      expect(respond.mock.calls.at(-1)?.[0].pinned).toBeUndefined();
      expect((await pin(post, false)).statusCode).toBe(204);
      expect((await archive.prepare(owner))?.pinned).toEqual([]);
      const large = await send('长'.repeat(300));
      expect(
        await archive.setPinned(
          owner,
          large.json<{ operation_id: string }>().operation_id,
          true,
        ),
      ).toBe(false);
    } finally {
      await app.close();
    }
  });
  it('starts off, requires explicit authorization, pages and searches opted-in records, and deletes on request', async () => {
    const { app, repository, send, respond } = fixture();
    try {
      expect((await app.inject(history)).statusCode).toBe(401);
      expect(
        (await app.inject({ url: history, headers: { 'x-fixture': 'other' } }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: history,
            headers: header,
            payload: { enabled: true },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: history + '/search',
            headers: header,
            payload: { query: '審査' },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ method: 'DELETE', url: history, headers: header }))
          .statusCode,
      ).toBe(401);
      expect((await send('Ephemeral text')).json()).not.toHaveProperty('saved');
      expect(repository.append).not.toHaveBeenCalled();
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: history,
            headers: post,
            payload: { enabled: true },
          })
        ).statusCode,
      ).toBe(204);
      const sendOne = await send('ＡＢＣの審査はいつ？');
      const { operation_id: id } = sendOne.json<{ operation_id: string }>();
      expect(sendOne.json()).toMatchObject({ saved: true });
      expect((await send('何日？')).json()).toMatchObject({ saved: true });
      expect(respond).toHaveBeenLastCalledWith(
        expect.objectContaining({
          history: [
            { role: 'member', text: 'ＡＢＣの審査はいつ？' },
            { role: 'leader', text: '審査は五営業日です。' },
          ],
        }),
      );
      const results = await app.inject({
        method: 'POST',
        url: history + '/search',
        headers: post,
        payload: { query: 'abc' },
      });
      expect(results.headers['cache-control']).toBe('no-store');
      expect(results.json()).toMatchObject({
        enabled: true,
        more: false,
        turns: [{ id, message: 'ＡＢＣの審査はいつ？' }],
      });
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: history + '/' + id,
            headers: header,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: history + '/' + id,
            headers: post,
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ url: history, headers: header })).body,
      ).not.toContain('ＡＢＣ');
      expect(
        (await app.inject({ method: 'DELETE', url: history, headers: post }))
          .statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ url: history, headers: header })).json(),
      ).toMatchObject({ enabled: true, turns: [] });
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: history,
            headers: post,
            payload: { enabled: false },
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await app.inject({ url: history, headers: header })).json(),
      ).toMatchObject({ enabled: false });
    } finally {
      await app.close();
    }
  });

  it('rejects scope mismatches and does not write oversized responses or attachment turns', async () => {
    const { app, archive, repository, send, respond } = fixture();
    try {
      await expect(
        archive.prepare({ ...owner, tenantId: tenantId(randomUUID()) }),
      ).rejects.toThrow('not enrolled');
      await archive.setEnabled(owner, true);
      respond.mockResolvedValueOnce({
        status: 'answered',
        text: 'x'.repeat(33000),
      });
      expect((await send('large reply')).json()).toMatchObject({
        saved: false,
      });
      const attachment = {
        name: 'manual.txt',
        text: 'private',
        allow_model_processing: true,
      };
      expect(
        (await send('read this', { attachment })).json(),
      ).not.toHaveProperty('saved');
      expect(repository.append).not.toHaveBeenCalled();
      await archive.purgeExpired();
      expect(repository.purgeExpired).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});
