import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  OfficeChatHistory,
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
      (_owner, _version, limit) => Promise.resolve(rows.slice(0, limit)),
    ),
    append: vi.fn<OfficeChatHistoryRepository['append']>(
      (_owner, version, id, sealed) => {
        if (!enabled || version !== String(generation))
          return Promise.resolve(false);
        rows.unshift({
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
  const app = Fastify();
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
