import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type {
  CustomerPrincipal,
  OfficeChatHistory,
} from '@rax-digital/application';

const base = '/console/api/office/conversation/history';
const config = {
  rateLimit: {
    max: 40,
    timeWindow: '1 minute',
    groupId: 'office-chat-history',
  },
};

export function registerOfficeChatHistoryRoutes(
  app: FastifyInstance,
  history: OfficeChatHistory,
  authorize: (
    request: FastifyRequest,
    reply: FastifyReply,
    mutation: boolean,
  ) => Promise<CustomerPrincipal | null>,
) {
  app.get(base, { config }, async (request, reply) => {
    const actor = await authorize(request, reply, false);
    return actor === null ? reply : history.page(actor);
  });

  app.post<{ Body: { query?: string; offset?: number } }>(
    base + '/search',
    {
      config,
      bodyLimit: 2048,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            query: { type: 'string', maxLength: 120 },
            offset: { type: 'integer', minimum: 0, maximum: 200 },
          },
        },
      },
    },
    async (request, reply) => {
      const actor = await authorize(request, reply, true);
      return actor === null
        ? reply
        : history.page(actor, request.body.query, request.body.offset);
    },
  );

  app.put<{ Body: { enabled: boolean } }>(
    base,
    {
      config,
      bodyLimit: 128,
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          additionalProperties: false,
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request, reply) => {
      const actor = await authorize(request, reply, true);
      if (actor === null) return reply;
      await history.setEnabled(actor, request.body.enabled);
      return reply.code(204).send();
    },
  );

  app.delete(base, { config }, async (request, reply) => {
    const actor = await authorize(request, reply, true);
    if (actor === null) return reply;
    await history.delete(actor);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>(
    base + '/:id',
    {
      config,
      schema: {
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: {
              type: 'string',
              pattern:
                '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
            },
          },
        },
      },
    },
    async (request, reply) => {
      const actor = await authorize(request, reply, true);
      if (actor === null) return reply;
      await history.delete(actor, request.params.id);
      return reply.code(204).send();
    },
  );
}
