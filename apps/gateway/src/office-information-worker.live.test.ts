import { randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { OfficeConversation } from '@rax-digital/application';
import { customerUserId, tenantId } from '@rax-digital/domain';

import { registerOfficeConversationRoutes } from './office-conversation-routes.js';
import { createOfficeInformationWorker } from './office-information-worker.js';

const test =
  process.env.RCG_TEST_LIVE_OFFICE_INFORMATION === 'true'
    ? describe
    : describe.skip;

test('live Office Console weather', () => {
  it('answers the real multi-turn Osaka report and preserves its official source', async () => {
    const tenant = tenantId('580cb146-705b-461c-87a8-294cc3ff42cc');
    const conversation = new OfficeConversation(
      {
        claim: () => Promise.resolve('admitted'),
        status: () =>
          Promise.resolve({
            status: 'active',
            remaining: 3,
            usedOperations: 2,
            operationLimit: 5,
            expiresAt: new Date('2099-01-01'),
          }),
      },
      () => {
        throw new Error('Weather must not fall back to model text');
      },
      { ...createOfficeInformationWorker(), tenant },
    );
    const app = Fastify();
    registerOfficeConversationRoutes(
      app,
      conversation,
      (_, reply, mutation) => {
        if (!mutation) {
          reply.code(401).send();
          return Promise.resolve(null);
        }
        return Promise.resolve({
          id: customerUserId('3070caf6-8fd2-4d10-b869-491a13b7cad2'),
          tenantId: tenant,
          email: 'qa@example.invalid',
          displayName: 'QA',
        });
      },
    );
    try {
      const url = '/console/api/office/conversation';
      const firstMessage = '大阪的天气预报';
      const first = await app.inject({
        method: 'POST',
        url,
        payload: { operation_id: randomUUID(), message: firstMessage },
      });
      expect(first.statusCode).toBe(200);
      const firstReply = first.json<{ text: string }>();
      const followUp = await app.inject({
        method: 'POST',
        url,
        payload: {
          operation_id: randomUUID(),
          message: '今天的',
          history: [
            { role: 'member', text: firstMessage },
            { role: 'leader', text: firstReply.text },
          ],
        },
      });
      const today = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Tokyo',
        dateStyle: 'short',
      }).format(new Date());
      expect(followUp.statusCode).toBe(200);
      expect(followUp.json()).toMatchObject({
        text: expect.stringContaining('大阪府 · ' + today) as string,
        sources: [
          {
            title: expect.any(String) as string,
            url: 'https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=270000',
          },
        ],
      });
    } finally {
      await app.close();
    }
  });
});
