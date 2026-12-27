import { createHash, timingSafeEqual } from 'node:crypto';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  officeChatAttachmentLimits,
  type CustomerPrincipal,
  type OfficeChatAttachment,
  type OfficeChatHistory,
  type OfficeConversation,
} from '@rax-digital/application';
import type { TenantId } from '@rax-digital/domain';

import { registerOfficeChatHistoryRoutes } from './office-chat-history-routes.js';

export interface OfficeGroupConnector {
  readonly tenantId: TenantId;
  readonly roomId: string;
  readonly keyHash: string;
}

interface ContextTurn {
  role: 'member' | 'leader';
  text: string;
}
interface ConsoleMessage {
  operation_id: string;
  message: string;
  history?: ContextTurn[];
  attachment?: OfficeChatAttachment;
}
interface GroupMessage {
  event_id: string;
  room_id: string;
  thread_id: string;
  mentioned: boolean;
  message: string;
  history?: ContextTurn[];
}

const externalId = { type: 'string', pattern: '^[A-Za-z0-9:_-]{1,128}$' };
const text = { type: 'string', minLength: 1, maxLength: 2_000 };
const history = {
  type: 'array',
  maxItems: 24,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['role', 'text'],
    properties: { role: { type: 'string', enum: ['member', 'leader'] }, text },
  },
};
const bodyLimit = 28_000;

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

/** Stable accounting key without storing the chat service's external IDs. */
function eventOperation(room: string, id: string) {
  const value = digest(JSON.stringify(['leader-group-v1', room, id]));
  value[6] = ((value[6] ?? 0) & 0x0f) | 0x40;
  value[8] = ((value[8] ?? 0) & 0x3f) | 0x80;
  return [
    value.toString('hex', 0, 4),
    value.toString('hex', 4, 6),
    value.toString('hex', 6, 8),
    value.toString('hex', 8, 10),
    value.toString('hex', 10, 16),
  ].join('-');
}

export function registerOfficeConversationRoutes(
  app: FastifyInstance,
  conversation: Pick<OfficeConversation, 'respond'>,
  authorize: (
    request: FastifyRequest,
    reply: FastifyReply,
    mutation: boolean,
  ) => Promise<CustomerPrincipal | null>,
  connector?: OfficeGroupConnector,
  archive?: OfficeChatHistory,
): void {
  app.register((scope, _opts, done) => {
    scope.addHook('onRequest', (_request, reply, next) => {
      reply.header('cache-control', 'no-store');
      next();
    });
    scope.setErrorHandler((error, request, reply) => {
      const status =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? error.statusCode
          : undefined;
      if (typeof status === 'number' && status >= 400 && status < 500) {
        return reply.code(status).send({ error: { code: 'invalid_request' } });
      }
      request.log.error('Office conversation request failed');
      return reply.code(503).send({ error: { code: 'unavailable' } });
    });

    async function answer(
      request: FastifyRequest,
      reply: FastifyReply,
      input: {
        tenant: TenantId;
        operationId: string;
        message: string;
        history?: ContextTurn[];
        attachment?: OfficeChatAttachment;
        consoleLookup?: boolean;
        pinned?: readonly string[];
      },
      thread?: { thread_id: string; reply_to: string },
      durable?: {
        actor: CustomerPrincipal;
        generation: string;
        archive: OfficeChatHistory;
      },
    ) {
      if (input.message.trim() === '')
        return reply.code(400).send({ error: { code: 'invalid_request' } });
      const abort = new AbortController();
      const close = () => {
        abort.abort();
      };
      // Once the user opts into history, finish the bounded model call if
      // the page closes. This does not enqueue a job or retry on restart.
      if (!durable) reply.raw.once('close', close);
      try {
        const result = await conversation.respond({
          ...input,
          history: input.history ?? [],
          signal: abort.signal,
        });
        if (result.status === 'answered') {
          const saved =
            durable === undefined
              ? undefined
              : await durable.archive.save(
                  durable.actor,
                  durable.generation,
                  input.operationId,
                  input.message,
                  result,
                );
          if (reply.raw.destroyed) {
            reply.hijack();
            return;
          }
          return await reply.send({
            ...thread,
            text: result.text,
            operation_id: input.operationId,
            ...(saved === undefined ? {} : { saved }),
            ...(result.sources === undefined
              ? {}
              : { sources: result.sources }),
          });
        }
        if (reply.raw.destroyed) {
          reply.hijack();
          return;
        }
        const status = {
          duplicate: 409,
          exhausted: 429,
          unavailable: 403,
          model_unavailable: 503,
          invalid_attachment: 400,
        }[result.status];
        return await reply
          .code(status)
          .send({ error: { code: result.status } });
      } finally {
        reply.raw.off('close', close);
      }
    }

    scope.post<{ Body: ConsoleMessage }>(
      '/console/api/office/conversation',
      {
        bodyLimit,
        config: {
          rateLimit: {
            max: 24,
            timeWindow: '1 minute',
            groupId: 'office-conversation',
          },
        },
        schema: {
          body: {
            type: 'object',
            required: ['operation_id', 'message'],
            additionalProperties: false,
            properties: {
              operation_id: {
                type: 'string',
                pattern:
                  '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
              },
              message: text,
              history,
              attachment: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'text', 'allow_model_processing'],
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 160 },
                  text: {
                    type: 'string',
                    minLength: 1,
                    maxLength: officeChatAttachmentLimits.max_bytes,
                  },
                  allow_model_processing: { const: true },
                },
              },
            },
          },
        },
      },
      async (request, reply) => {
        const actor = await authorize(request, reply, true);
        if (actor === null) return reply;
        const storage =
          archive?.tenant === actor.tenantId ? archive : undefined;
        const prepared =
          request.body.attachment === undefined
            ? await storage?.prepare(actor)
            : undefined;
        return answer(
          request,
          reply,
          {
            tenant: actor.tenantId,
            consoleLookup: true,
            operationId: request.body.operation_id,
            message: request.body.message,
            ...(prepared !== undefined
              ? { history: prepared.history, pinned: prepared.pinned }
              : request.body.history === undefined
                ? {}
                : { history: request.body.history }),
            ...(request.body.attachment === undefined
              ? {}
              : { attachment: request.body.attachment }),
          },
          undefined,
          prepared && storage
            ? { actor, generation: prepared.generation, archive: storage }
            : undefined,
        );
      },
    );

    if (archive !== undefined)
      registerOfficeChatHistoryRoutes(
        scope,
        archive,
        async (request, reply, mutation) => {
          const actor = await authorize(request, reply, mutation);
          if (actor === null || actor.tenantId === archive.tenant) return actor;
          reply.code(404).send({ error: { code: 'unavailable' } });
          return null;
        },
      );

    if (connector !== undefined) {
      const keyHash = Buffer.from(connector.keyHash, 'hex');
      scope.post<{ Body: GroupMessage }>(
        '/hooks/office/leader/v1/messages',
        {
          bodyLimit,
          config: {
            rateLimit: {
              max: 24,
              timeWindow: '1 minute',
              groupId: 'office-group-leader',
            },
          },
          onRequest: (request, reply, next) => {
            const value = request.headers.authorization;
            const key =
              typeof value === 'string'
                ? /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(value)?.[1]
                : undefined;
            if (
              key === undefined ||
              keyHash.length !== 32 ||
              !timingSafeEqual(keyHash, digest(key))
            ) {
              reply.code(401).send({ error: { code: 'invalid_connector' } });
              return;
            }
            next();
          },
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: [
                'event_id',
                'room_id',
                'thread_id',
                'mentioned',
                'message',
              ],
              properties: {
                event_id: externalId,
                room_id: externalId,
                thread_id: externalId,
                mentioned: { type: 'boolean' },
                message: text,
                history,
              },
            },
          },
        },
        async (request, reply) => {
          const body = request.body;
          if (body.room_id !== connector.roomId)
            return reply
              .code(403)
              .send({ error: { code: 'room_not_allowed' } });
          if (!body.mentioned) return reply.code(204).send();
          return answer(
            request,
            reply,
            {
              tenant: connector.tenantId,
              operationId: eventOperation(connector.roomId, body.event_id),
              message: body.message,
              ...(body.history === undefined ? {} : { history: body.history }),
            },
            { thread_id: body.thread_id, reply_to: body.event_id },
          );
        },
      );
    }
    done();
  });
}
