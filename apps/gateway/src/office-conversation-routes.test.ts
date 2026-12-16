import { createHash } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import type { OfficeConversation } from '@rax-digital/application';
import { customerUserId, tenantId } from '@rax-digital/domain';

import { registerOfficeConversationRoutes } from './office-conversation-routes.js';

const connectorKey = 'x'.repeat(43);
const tenant = tenantId('eed40f9a-5108-421f-83f3-b2895e198de8');
const payload = {
  event_id: 'msg-1',
  thread_id: 'thread-1',
  room_id: 'room-1',
  mentioned: true,
  message: '请整理上一个讨论的待办',
  history: [{ role: 'member', text: '明天确认交期。' }],
};
const attachment = {
  name: '手順.md',
  text: '在出货前核对订购单。',
  allow_model_processing: true,
};
const consolePayload = {
  operation_id: '8a20be2c-31bd-46c2-bb05-b632baefb367',
  message: '请总结附件',
};

function setup() {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  const seen = new Set<string>();
  const respond = vi.fn<OfficeConversation['respond']>(({ operationId }) => {
    if (seen.has(operationId)) return Promise.resolve({ status: 'duplicate' });
    seen.add(operationId);
    return Promise.resolve({ status: 'answered', text: '明天确认交期。' });
  });
  registerOfficeConversationRoutes(
    app,
    { respond },
    (request, reply, mutating) => {
      if (mutating && request.headers['x-fixture-csrf'] === 'ok') {
        return Promise.resolve({
          id: customerUserId('ba235eeb-f512-4a0e-9f92-ee782bb64221'),
          tenantId: tenant,
          email: 'customer@example.invalid',
          displayName: 'Test customer',
        });
      }
      reply.code(401).send();
      return Promise.resolve(null);
    },
    {
      tenantId: tenant,
      roomId: 'room-1',
      keyHash: createHash('sha256').update(connectorKey).digest('hex'),
    },
  );
  const send = (body: unknown, credential = connectorKey) =>
    app.inject({
      method: 'POST',
      url: '/hooks/office/leader/v1/messages',
      headers: { authorization: `Bearer ${credential}` },
      payload: body as Record<string, unknown>,
    });
  return { app, respond, send };
}

describe('Office Leader conversation channels', () => {
  it('authorizes one room and ignores events that do not address the Leader', async () => {
    const { app, respond, send } = setup();
    try {
      expect((await send(payload, 'y'.repeat(43))).statusCode).toBe(401);
      expect((await send({ ...payload, room_id: 'room-2' })).statusCode).toBe(
        403,
      );
      expect((await send({ ...payload, mentioned: false })).statusCode).toBe(
        204,
      );
      expect(
        (await send({ ...payload, tenant_id: 'injected' })).statusCode,
      ).toBe(400);
      expect((await send({ ...payload, attachment })).statusCode).toBe(400);
      expect(respond).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('accepts one consented Console attachment but no anonymous or unconsented upload', async () => {
    const { app, respond } = setup();
    const url = '/console/api/office/conversation';
    const headers = { 'x-fixture-csrf': 'ok' };
    try {
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            payload: { ...consolePayload, attachment },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers,
            payload: {
              ...consolePayload,
              attachment: { name: attachment.name, text: attachment.text },
            },
          })
        ).statusCode,
      ).toBe(400);
      expect(respond).not.toHaveBeenCalled();
      const sent = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { ...consolePayload, attachment },
      });
      expect(sent.statusCode).toBe(200);
      expect(sent.body).not.toContain(attachment.text);
      expect(respond).toHaveBeenCalledWith(
        expect.objectContaining({ tenant, attachment }),
      );
    } finally {
      await app.close();
    }
  });

  it('returns the original reply address and a stable ID for billing deduplication', async () => {
    const { app, respond, send } = setup();
    try {
      const first = await send(payload);
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toBe('no-store');
      expect(first.json()).toMatchObject({
        reply_to: 'msg-1',
        thread_id: 'thread-1',
      });
      expect(respond).toHaveBeenLastCalledWith(
        expect.objectContaining({ tenant, history: payload.history }),
      );
      expect(
        (await send({ ...payload, message: 'changed retry' })).statusCode,
      ).toBe(409);
      expect(respond.mock.calls[0]?.[0].operationId).toBe(
        respond.mock.calls[1]?.[0].operationId,
      );
    } finally {
      await app.close();
    }
  });
});
