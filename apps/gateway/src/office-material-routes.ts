import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  CustomerApiKeyPathSchema,
  OfficeIndexConsentSchema,
  OfficeGroundedAnswerSchema,
  OfficeMaterialSearchSchema,
  OfficeMaterialUploadSchema,
  type OfficeMaterialSearch,
  type OfficeMaterialUpload,
  type OfficeGroundedAnswerRequest,
} from '@rax-digital/api-contract';
import {
  OfficeEmbeddingUnavailable,
  officeTrialMaterialLimits,
  type CustomerPrincipal,
  type OfficeMaterialsService,
  type OfficeGroundedAnswers,
  type OfficeSemanticService,
} from '@rax-digital/application';
import type { TenantId } from '@rax-digital/domain';

import type { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const base = '/console/api/office/materials';
const config = {
  rateLimit: { max: 60, timeWindow: '1 minute', groupId: 'office-materials' },
};
const searchConfig = {
  rateLimit: {
    max: 20,
    timeWindow: '1 minute',
    groupId: 'office-material-search',
  },
};
const errors = {
  full: [409, 'The Office materials storage limit was reached.'],
  invalid: [400, 'Upload a supported UTF-8 text document.'],
  too_large: [413, 'The material exceeds the per-file limit.'],
  unavailable: [403, 'An active Office trial is required for this operation.'],
  not_found: [404, 'Material not found.'],
} as const;

function errorReply(reply: FastifyReply, code: keyof typeof errors) {
  const [status, message] = errors[code];
  return reply.code(status).send({ error: { code, message } });
}

export function registerOfficeMaterialRoutes(
  app: FastifyInstance,
  materials: OfficeMaterialsService,
  trials: OfficeTrialWorkspaces,
  authorize: (
    request: FastifyRequest,
    reply: FastifyReply,
    mutation: boolean,
  ) => Promise<CustomerPrincipal | null>,
  semantic?: OfficeSemanticService,
  answers?: OfficeGroundedAnswers,
  hostedTenant?: TenantId,
): void {
  app.register((scope, _options, done) => {
    scope.addHook('onRequest', (_request, reply, next) => {
      reply.header('cache-control', 'no-store');
      next();
    });
    // PostgreSQL errors can contain a failing row. Never log those details
    // from routes that handle workspace content, even on constraint failures.
    scope.setErrorHandler((error, request, reply) => {
      if (error instanceof OfficeEmbeddingUnavailable) {
        request.log.warn(
          { reason: error.reason },
          'Office embedding request unavailable',
        );
        return reply.code(503).send({
          error: {
            code: 'embedding_unavailable',
            message: 'Office embedding is temporarily unavailable.',
          },
        });
      }
      const status =
        typeof error === 'object' &&
        error !== null &&
        'statusCode' in error &&
        typeof error.statusCode === 'number'
          ? error.statusCode
          : 500;
      if (status >= 400 && status < 500) {
        return reply.code(status).send({
          error: {
            code: status === 413 ? 'too_large' : 'invalid',
            message: 'The Office materials request was rejected.',
          },
        });
      }
      request.log.error('Office materials request failed');
      return reply.code(503).send({
        error: {
          code: 'materials_unavailable',
          message: 'Office materials are temporarily unavailable.',
        },
      });
    });

    async function keywordFallback(
      request: FastifyRequest,
      reply: FastifyReply,
      id: TenantId,
      phrase: string,
      reason: OfficeEmbeddingUnavailable['reason'],
    ) {
      // A timeout can outlast a session or trial. Re-check access before
      // opening the local library, just as a new keyword request would.
      const actor = await tenant(request, reply, true, true);
      if (actor === undefined) return reply;
      if (actor !== id) return errorReply(reply, 'unavailable');
      request.log.warn(
        { reason },
        'Office search degraded to local keyword lookup',
      );
      return {
        status: 'keyword_fallback',
        results: await materials.search(id, phrase),
      };
    }

    async function tenant(
      request: FastifyRequest,
      reply: FastifyReply,
      mutation: boolean,
      active = false,
    ) {
      const actor = await authorize(request, reply, mutation);
      if (actor === null) return undefined;
      if (hostedTenant !== undefined && actor.tenantId !== hostedTenant) {
        errorReply(reply, 'not_found');
        return undefined;
      }
      const trial = await trials.status(actor.tenantId);
      if (trial.status !== 'active' && (active || trial.status !== 'expired')) {
        errorReply(reply, 'unavailable');
        return undefined;
      }
      return actor.tenantId;
    }

    scope.get(base, { config }, async (request, reply) => {
      const id = await tenant(request, reply, false);
      if (id === undefined) return reply;
      const list = await materials.list(id);
      return semantic === undefined
        ? list
        : {
            ...list,
            semantic: {
              ...(await semantic.status(id)),
              generation: answers !== undefined,
            },
          };
    });
    scope.post<{ Body: OfficeMaterialUpload }>(
      base,
      {
        config,
        // Escaped newlines, tabs or quotation marks can double the JSON size.
        bodyLimit: 2 * officeTrialMaterialLimits.maxFileBytes + 4_096,
        schema: { body: OfficeMaterialUploadSchema },
      },
      async (request, reply) => {
        const id = await tenant(request, reply, true, true);
        if (id === undefined) return reply;
        if (hostedTenant !== undefined && request.body.allow_storage !== true)
          return errorReply(reply, 'invalid');
        const result = await materials.upload(id, request.body);
        return result.status === 'saved'
          ? reply.code(201).send(result.file)
          : errorReply(reply, result.status);
      },
    );
    // Put phrases in a body so they are not exposed in access logs or URLs.
    scope.post<{ Body: OfficeMaterialSearch }>(
      `${base}/search`,
      {
        config: searchConfig,
        bodyLimit: 2048,
        schema: { body: OfficeMaterialSearchSchema },
      },
      async (request, reply) => {
        const id = await tenant(request, reply, true);
        return id === undefined
          ? reply
          : { results: await materials.search(id, request.body.phrase) };
      },
    );
    scope.post<{ Body: OfficeMaterialSearch }>(
      `${base}/locate`,
      {
        config: searchConfig,
        bodyLimit: 2048,
        schema: { body: OfficeMaterialSearchSchema },
      },
      async (request, reply) => {
        const id = await tenant(request, reply, true, true);
        return id === undefined
          ? reply
          : { results: await materials.locate(id, request.body.phrase) };
      },
    );
    scope.get<{ Params: { id: string } }>(
      `${base}/:id`,
      {
        config,
        schema: { params: CustomerApiKeyPathSchema },
      },
      async (request, reply) => {
        const id = await tenant(request, reply, false);
        if (id === undefined) return reply;
        return (
          (await materials.read(id, request.params.id)) ??
          errorReply(reply, 'not_found')
        );
      },
    );
    scope.delete<{ Params: { id: string } }>(
      `${base}/:id`,
      {
        config,
        schema: { params: CustomerApiKeyPathSchema },
      },
      async (request, reply) => {
        const id = await tenant(request, reply, true);
        if (id === undefined) return reply;
        return (await materials.delete(id, request.params.id))
          ? reply.code(204).send()
          : errorReply(reply, 'not_found');
      },
    );
    if (semantic !== undefined) {
      const semanticConfig = {
        rateLimit: {
          max: 12,
          timeWindow: '1 minute',
          groupId: 'office-material-semantic',
        },
      };
      scope.post<{ Params: { id: string } }>(
        `${base}/:id/semantic`,
        {
          config: semanticConfig,
          bodyLimit: 1024,
          schema: {
            params: CustomerApiKeyPathSchema,
            body: OfficeIndexConsentSchema,
          },
        },
        async (request, reply) => {
          const id = await tenant(request, reply, true, true);
          if (id === undefined) return reply;
          const result = await semantic.indexDocument(id, request.params.id);
          if (result === 'indexed') return { status: 'indexed' };
          if (result === 'missing') return errorReply(reply, 'not_found');
          const status =
            result === 'too_large' ? 413 : result === 'unavailable' ? 503 : 409;
          return reply.code(status).send({
            error: {
              code: `semantic_${result}`,
              message: 'The material could not be indexed.',
            },
          });
        },
      );
      scope.delete<{ Params: { id: string } }>(
        `${base}/:id/semantic`,
        {
          config,
          schema: { params: CustomerApiKeyPathSchema },
        },
        async (request, reply) => {
          const id = await tenant(request, reply, true);
          if (id === undefined) return reply;
          await semantic.remove(id, request.params.id);
          return reply.code(204).send();
        },
      );
      scope.post<{ Body: OfficeMaterialSearch }>(
        `${base}/semantic/ask`,
        {
          config: semanticConfig,
          bodyLimit: 2048,
          schema: { body: OfficeMaterialSearchSchema },
        },
        async (request, reply) => {
          const id = await tenant(request, reply, true, true);
          if (id === undefined) return reply;
          const { phrase } = request.body;
          try {
            return { results: await semantic.ask(id, phrase) };
          } catch (error) {
            if (error instanceof OfficeEmbeddingUnavailable)
              return keywordFallback(request, reply, id, phrase, error.reason);
            throw error;
          }
        },
      );
      if (answers !== undefined) {
        scope.post<{ Body: OfficeGroundedAnswerRequest }>(
          `${base}/semantic/answer`,
          {
            config: semanticConfig,
            bodyLimit: 2_048,
            schema: { body: OfficeGroundedAnswerSchema },
          },
          async (request, reply) => {
            const id = await tenant(request, reply, true, true);
            if (id === undefined) return reply;
            const { operation_id, phrase } = request.body;
            const answer = await answers.answer(id, operation_id, phrase);
            return answer.status === 'embedding_unavailable'
              ? keywordFallback(request, reply, id, phrase, answer.reason)
              : answer;
          },
        );
      }
    }
    done();
  });
}
