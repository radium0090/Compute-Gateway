import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { OfficeGmail, OfficeMailWatches } from '@rax-digital/application';
import type { GmailSession } from '@rax-digital/auth';

const base = '/console/api/office/gmail';
const settings = '/console/office?product=office&view=settings';
const config = {
  rateLimit: { max: 20, timeWindow: '1 minute', groupId: 'office-gmail' },
};
type Authorize = (
  request: FastifyRequest,
  reply: FastifyReply,
  mutation: boolean,
) => Promise<GmailSession | null>;

/** No mailbox credentials or provider responses are returned to the Console. */
export function registerOfficeGmail(
  app: FastifyInstance,
  gmail: OfficeGmail,
  authorize: Authorize,
  watches?: OfficeMailWatches,
) {
  app.register((scope, _opts, done) => {
    scope.setErrorHandler((error, _request, reply) => {
      const status =
        error instanceof Error && 'statusCode' in error
          ? error.statusCode
          : undefined;
      if (typeof status === 'number' && status >= 400 && status < 500)
        return reply.code(status).send({
          error: {
            code: status === 429 ? 'rate_limited' : 'invalid_request',
          },
        });
      return reply.code(503).send({ error: { code: 'gmail_unavailable' } });
    });
    scope.get(base, { config }, async (request, reply) => {
      const owner = await authorize(request, reply, false);
      if (!owner) return reply;
      const connected = await gmail.connected(owner);
      return {
        connected,
        ...(connected && watches
          ? { reminder: await watches.status(owner) }
          : {}),
      };
    });
    scope.post<{ Body: { consent: boolean } }>(
      base + '/connect',
      {
        config,
        bodyLimit: 256,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['consent'],
            properties: { consent: { const: true } },
          },
        },
      },
      async (request, reply) => {
        const actor = await authorize(request, reply, true);
        if (!actor) return reply;
        const url = await gmail.begin(actor);
        if (!url)
          return reply
            .code(409)
            .send({ error: { code: 'gmail_not_available' } });
        return { url };
      },
    );
    // Top-level Google redirect: session cookie + single-use state + PKCE,
    // not the Origin/CSRF header required on user-initiated mutations.
    scope.get(
      base + '/callback',
      { config, exposeHeadRoute: false },
      async (request, reply) => {
        try {
          const actor = await authorize(request, reply, false);
          if (!actor) return await reply;
          const params = new URLSearchParams(request.url.split('?')[1]);
          const states = params.getAll('state'),
            codes = params.getAll('code');
          const code =
            !params.has('error') && codes.length === 1 ? codes[0] : undefined;
          if (
            states.length === 1 &&
            states[0] &&
            (await gmail.complete(actor, states[0], code))
          )
            return await reply.redirect(settings, 303);
        } catch {
          // Drop codes, query strings and provider details even on failed exchange.
        }
        return reply.redirect(settings + '&gmail=failed', 303);
      },
    );
    scope.delete(base, { config }, async (request, reply) => {
      const owner = await authorize(request, reply, true);
      if (!owner) return reply;
      return { status: await gmail.disconnect(owner) };
    });
    scope.post<{ Body: { query: string } }>(
      base + '/preview',
      {
        config,
        bodyLimit: 2048,
        schema: {
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['query'],
            properties: {
              query: {
                type: 'string',
                minLength: 1,
                maxLength: 256,
                pattern: '\\S',
              },
            },
          },
        },
      },
      async (request, reply) => {
        const owner = await authorize(request, reply, true);
        if (!owner) return reply;
        const messages = await gmail.preview(
          owner,
          request.body.query,
          AbortSignal.timeout(12000),
        );
        if (!messages)
          return reply
            .code(403)
            .send({ error: { code: 'gmail_not_available' } });
        return { messages };
      },
    );
    if (watches) {
      scope.post<{ Body: Parameters<OfficeMailWatches['create']>[1] }>(
        base + '/reminder',
        {
          config,
          bodyLimit: 2048,
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: ['query', 'cadence', 'firstAt', 'consent'],
              properties: {
                query: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 256,
                  pattern: '\\S',
                },
                cadence: { enum: ['daily', 'weekly'] },
                firstAt: { type: 'string', format: 'date-time', maxLength: 32 },
                consent: { const: true },
              },
            },
          },
        },
        async (request, reply) => {
          const owner = await authorize(request, reply, true);
          if (!owner) return reply;
          if (!(await watches.create(owner, request.body)))
            return reply
              .code(409)
              .send({ error: { code: 'reminder_unavailable' } });
          return reply.code(201).send(await watches.status(owner));
        },
      );
      scope.delete<{ Params: { id: string } }>(
        base + '/reminder/:id',
        {
          config,
          schema: {
            params: {
              type: 'object',
              properties: { id: { type: 'string', format: 'uuid' } },
              required: ['id'],
            },
          },
        },
        async (request, reply) => {
          const owner = await authorize(request, reply, true);
          if (!owner) return reply;
          await watches.cancel(owner, request.params.id);
          return reply.code(204).send();
        },
      );
      const shutdown = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      let pending: Promise<void> | undefined;
      const schedule = () => {
        if (shutdown.signal.aborted) return;
        timer = setTimeout(() => {
          pending = watches
            .tick(shutdown.signal)
            .catch(() => {
              scope.log.error('Mail check failed');
            })
            .finally(schedule);
        }, 30000);
        timer.unref();
      };
      scope.addHook('onReady', (ready) => {
        schedule();
        ready();
      });
      scope.addHook('onClose', async () => {
        shutdown.abort();
        clearTimeout(timer);
        await pending;
      });
    }
    done();
  });
}
