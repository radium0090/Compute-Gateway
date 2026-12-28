import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { CustomerPrincipal, OfficeTasks } from '@rax-digital/application';
import type { OfficeTaskJob } from '@rax-digital/domain';

const base = '/console/api/office/tasks';
const uuidV4 = {
  type: 'string',
  pattern:
    '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
};
const params = { type: 'object', required: ['id'], properties: { id: uuidV4 } };
const config = {
  rateLimit: {
    max: 40,
    timeWindow: '1 minute',
    groupId: 'office-durable-tasks',
  },
};

function format(job: OfficeTaskJob) {
  return {
    id: job.id,
    status: job.status,
    tries: job.attempts,
    notification: job.notice,
    created_at: job.createdAt.toISOString(),
    ...(job.scheduledAt ? { scheduled_at: job.scheduledAt.toISOString() } : {}),
    updated_at: job.updatedAt.toISOString(),
    expires_at: job.expiresAt.toISOString(),
  };
}

export function registerOfficeTaskRoutes(
  app: FastifyInstance,
  tasks: OfficeTasks,
  authorize: (
    request: FastifyRequest,
    reply: FastifyReply,
    mutation: boolean,
  ) => Promise<CustomerPrincipal | null>,
): void {
  app.register((scope, _options, done) => {
    scope.addHook('onRequest', (_request, reply, next) => {
      reply.header('cache-control', 'no-store');
      next();
    });
    scope.setErrorHandler((error, request, reply) => {
      const status =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? error.statusCode
          : undefined;
      if (typeof status === 'number' && status >= 400 && status < 500)
        return reply.code(status).send({ error: { code: 'invalid_request' } });
      request.log.error('Office saved task request failed');
      return reply.code(503).send({ error: { code: 'unavailable' } });
    });
    async function allowed(
      request: FastifyRequest,
      reply: FastifyReply,
      mutation: boolean,
    ) {
      const actor = await authorize(request, reply, mutation);
      if (actor === null) return false;
      if (actor.tenantId === tasks.tenant) return true;
      reply.code(404).send({ error: { code: 'not_found' } });
      return false;
    }
    scope.get(base, { config }, async (request, reply) => {
      if (!(await allowed(request, reply, false))) return reply;
      return { tasks: (await tasks.list()).map(format) };
    });
    if (tasks.canRepeat()) {
      const rules = base + '/recurrences';
      async function owner(
        request: FastifyRequest,
        reply: FastifyReply,
        mutation: boolean,
      ) {
        const actor = await authorize(request, reply, mutation);
        if (actor && actor.tenantId !== tasks.tenant) {
          reply.code(404).send({ error: { code: 'not_found' } });
          return null;
        }
        return actor;
      }
      scope.get(rules, { config }, async (request, reply) => {
        const actor = await owner(request, reply, false);
        if (!actor) return reply;
        return { rules: await tasks.recurring(actor.id) };
      });
      scope.post<{
        Body: {
          operation_id: string;
          message: string;
          cadence: 'weekly' | 'daily';
          first_at: string;
          total: number;
        };
      }>(
        rules,
        {
          config,
          bodyLimit: 10000,
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: [
                'operation_id',
                'message',
                'cadence',
                'first_at',
                'total',
                'allow_repeat',
              ],
              properties: {
                operation_id: uuidV4,
                message: { type: 'string', minLength: 1, maxLength: 2000 },
                cadence: { type: 'string', enum: ['daily', 'weekly'] },
                first_at: {
                  type: 'string',
                  format: 'date-time',
                  pattern: 'Z$',
                },
                total: { type: 'integer', minimum: 2, maximum: 28 },
                allow_repeat: { const: true },
              },
            },
          },
        },
        async (request, reply) => {
          const actor = await owner(request, reply, true);
          if (!actor) return reply;
          const { operation_id, message, cadence, first_at, total } =
            request.body;
          const status = await tasks.repeat(
            actor.id,
            { id: operation_id, firstAt: new Date(first_at), cadence, total },
            message,
          );
          if (status === 'created' || status === 'replay')
            return reply
              .code(status === 'created' ? 201 : 200)
              .send({ status });
          return reply
            .code(
              {
                invalid_schedule: 400,
                unavailable: 403,
                conflict: 409,
                busy: 429,
              }[status],
            )
            .send({ error: { code: status } });
        },
      );
      scope.delete<{ Params: { id: string } }>(
        rules + '/:id',
        { config, schema: { params } },
        async (request, reply) => {
          const actor = await owner(request, reply, true);
          if (!actor) return reply;
          return (await tasks.stopRepeating(actor.id, request.params.id))
            ? reply.code(204).send()
            : reply.code(404).send({ error: { code: 'not_found' } });
        },
      );
    }
    scope.get<{ Params: { id: string } }>(
      base + '/:id',
      { config, schema: { params } },
      async (request, reply) => {
        if (!(await allowed(request, reply, false))) return reply;
        const saved = await tasks.get(request.params.id);
        if (saved === null)
          return reply.code(404).send({ error: { code: 'not_found' } });
        return {
          task: format(saved.job),
          ...(saved.text === undefined ? {} : { text: saved.text }),
          ...(saved.steps === undefined
            ? {}
            : {
                steps: saved.steps.map((step) => ({
                  position: step.position,
                  role: step.role,
                  action: step.action,
                  after: step.after,
                  status: step.status,
                  tries: step.attempts,
                })),
              }),
        };
      },
    );
    scope.post<{
      Body: {
        operation_id: string;
        message: string;
        allow_store: true;
        notify_telegram?: boolean;
        scheduled_at?: string;
      };
    }>(
      base,
      {
        config,
        bodyLimit: 10_000,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['operation_id', 'message', 'allow_store'],
            properties: {
              operation_id: uuidV4,
              message: { type: 'string', minLength: 1, maxLength: 2_000 },
              allow_store: { const: true },
              notify_telegram: { type: 'boolean' },
              scheduled_at: {
                type: 'string',
                format: 'date-time',
                pattern:
                  '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,3})?Z$',
              },
            },
          },
        },
      },
      async (request, reply) => {
        if (!(await allowed(request, reply, true))) return reply;
        const { operation_id, message, notify_telegram } = request.body;
        const result = await tasks.enqueue(
          operation_id,
          message,
          notify_telegram === true,
          request.body.scheduled_at
            ? new Date(request.body.scheduled_at)
            : undefined,
        );
        if ('job' in result)
          return reply
            .code(result.status === 'queued' ? 202 : 200)
            .send({ task: format(result.job) });
        const status = {
          invalid_request: 400,
          invalid_schedule: 400,
          conflict: 409,
          unavailable: 403,
          exhausted: 429,
          busy: 429,
          notification_unavailable: 409,
        }[result.status];
        return reply.code(status).send({ error: { code: result.status } });
      },
    );
    scope.post<{ Params: { id: string } }>(
      base + '/:id/cancel',
      { config, schema: { params } },
      async (request, reply) => {
        if (!(await allowed(request, reply, true))) return reply;
        return (await tasks.cancel(request.params.id))
          ? reply.code(204).send()
          : reply.code(409).send({ error: { code: 'not_running' } });
      },
    );
    scope.delete<{ Params: { id: string } }>(
      base + '/:id',
      { config, schema: { params } },
      async (request, reply) => {
        if (!(await allowed(request, reply, true))) return reply;
        return (await tasks.remove(request.params.id))
          ? reply.code(204).send()
          : reply.code(404).send({ error: { code: 'not_found' } });
      },
    );
    done();
  });
}

/** Own one polling loop for this runtime. Shutdown aborts local work without
 * declaring failure; the next process may recover its still-persisted lease. */
export function attachOfficeTaskLoop(
  app: FastifyInstance,
  tasks: OfficeTasks,
): void {
  const shutdown = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let cleanupAt = 0;
  let recurrenceAt = 0;
  const schedule = () => {
    if (shutdown.signal.aborted) return;
    timer = setTimeout(() => {
      pending = (async () => {
        try {
          if (Date.now() >= cleanupAt) {
            await tasks.purgeExpired();
            cleanupAt = Date.now() + 10 * 60_000;
          }
          await tasks.tick(shutdown.signal);
          if (
            !shutdown.signal.aborted &&
            tasks.canRepeat() &&
            Date.now() >= recurrenceAt
          ) {
            recurrenceAt = Date.now() + 15000;
            await tasks.dispatchDue();
          }
        } catch {
          if (!shutdown.signal.aborted)
            app.log.error('Office background worker tick failed');
        } finally {
          schedule();
        }
      })();
    }, 1_500);
    timer.unref();
  };
  app.addHook('onReady', (done) => {
    schedule();
    done();
  });
  app.addHook('onClose', async () => {
    shutdown.abort();
    clearTimeout(timer);
    await pending;
  });
}
