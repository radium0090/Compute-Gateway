import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type {
  CustomerPrincipal,
  OfficeChatHistory,
} from '@rax-digital/application';

const base = '/console/api/office/conversation/history';
const params = {
  type: 'object',
  required: ['id'],
  properties: {
    id: {
      type: 'string',
      pattern:
        '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    },
  },
};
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

  app.post<{
    Body: { query?: string; offset?: number; pinned_only?: boolean };
  }>(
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
            pinned_only: { type: 'boolean' },
          },
        },
      },
    },
    async (request, reply) => {
      const actor = await authorize(request, reply, true);
      return actor === null
        ? reply
        : history.page(
            actor,
            request.body.query,
            request.body.offset,
            request.body.pinned_only,
          );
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

  app.put<{ Params: { id: string }; Body: { pinned: boolean } }>(
    base + '/:id/pin',
    {
      config,
      bodyLimit: 128,
      schema: {
        params,
        body: {
          type: 'object',
          required: ['pinned'],
          additionalProperties: false,
          properties: { pinned: { type: 'boolean' } },
        },
      },
    },
    async (request, reply) => {
      const actor = await authorize(request, reply, true);
      if (!actor) return reply;
      if (
        !(await history.setPinned(
          actor,
          request.params.id,
          request.body.pinned,
        ))
      )
        return reply.code(409).send({ error: { code: 'pin_unavailable' } });
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string } }>(
    base + '/:id',
    {
      config,
      schema: {
        params,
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
