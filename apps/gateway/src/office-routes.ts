import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import {
  officeActions,
  officeChatAttachmentLimits,
  officeFixtureIds,
  OfficeLeader,
  type CustomerPrincipal,
  type OfficeAction,
  type OfficeFixtureId,
  type OfficeMaterialsService,
  type OfficeGroundedAnswers,
  type OfficeConversation,
  type OfficeSemanticService,
  type OfficePilot,
} from '@rax-digital/application';
import type {
  OfficeTrialBindingRepository,
  TenantId,
} from '@rax-digital/domain';

import { OfficeTelegram } from './office-telegram.js';
import {
  registerOfficeConversationRoutes,
  type OfficeGroupConnector,
} from './office-conversation-routes.js';
import {
  attachOfficeTaskLoop,
  registerOfficeTaskRoutes,
} from './office-task-routes.js';
import { registerOfficeMaterialRoutes } from './office-material-routes.js';
import { OfficeTrialTelegram } from './office-trial-telegram.js';
import type { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const idSchema = {
  type: 'string',
  pattern:
    '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
} as const;

const startSchema = {
  body: {
    type: 'object',
    required: ['operation_id', 'fixture'],
    additionalProperties: false,
    properties: {
      operation_id: idSchema,
      fixture: { type: 'string', enum: officeFixtureIds },
    },
  },
} as const;

const actionSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: { id: idSchema },
  },
  body: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: officeActions },
      revision: { type: 'integer', minimum: 0 },
    },
  },
} as const;

const messageSchema = {
  body: {
    type: 'object',
    required: ['operation_id', 'message'],
    additionalProperties: false,
    properties: {
      operation_id: idSchema,
      message: { type: 'string', minLength: 1, maxLength: 2_000 },
      run_id: idSchema,
    },
  },
} as const;

const linkSchema = {
  body: {
    type: 'object',
    required: ['code'],
    additionalProperties: false,
    properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } },
  },
} as const;

const errors = {
  busy: [409, 'Another Office run is still active.'],
  limit: [429, 'The local Office pilot limit was reached.'],
  not_found: [404, 'Office run not found.'],
  conflict: [409, 'This operation conflicts with the current Office run.'],
} as const;

function resultReply(
  reply: FastifyReply,
  result: ReturnType<OfficePilot['start']>,
) {
  if (result.ok) return reply.send({ run: result.run });
  const [status, message] = errors[result.reason];
  return reply.code(status).send({ error: { code: result.reason, message } });
}

/** Registers internal Console routes once the customer boundary has admitted the pilot. */
export function registerOfficeRoutes(
  app: FastifyInstance,
  dependencies: {
    readonly pilot?: OfficePilot;
    readonly trials?: OfficeTrialWorkspaces;
    readonly materials?: OfficeMaterialsService;
    readonly hostedMaterialsTenant?: TenantId;
    readonly semantic?: OfficeSemanticService;
    readonly answers?: OfficeGroundedAnswers;
    readonly conversation?: OfficeConversation;
    readonly chatHistory?: import('@rax-digital/application').OfficeChatHistory;
    readonly telegramChat?: import('@rax-digital/application').OfficeTelegramChat;
    readonly chatRetention?: Pick<
      import('@rax-digital/domain').OfficeChatHistoryRepository,
      'purgeExpired'
    >;
    readonly tasks?: import('@rax-digital/application').OfficeTasks;
    readonly conversationTenant?: TenantId;
    readonly gmailTenant?: TenantId;
    readonly connector?: OfficeGroupConnector;
    readonly bindings?: OfficeTrialBindingRepository;
    readonly origin: string;
    readonly telegram?: {
      readonly username: string;
      readonly webhookSecret: string;
    };
    readonly authorize: (
      request: FastifyRequest,
      reply: FastifyReply,
      mutation: boolean,
    ) => Promise<CustomerPrincipal | null>;
  },
): void {
  const { pilot, trials, authorize } = dependencies;
  if (dependencies.chatRetention !== undefined) {
    const store = dependencies.chatRetention;
    let timer: NodeJS.Timeout | undefined;
    let purging: Promise<void> | undefined;
    const purge = () => {
      purging ??= store
        .purgeExpired()
        .catch(() => {
          app.log.warn('Office chat expiration cleanup failed');
        })
        .finally(() => {
          purging = undefined;
        });
    };
    app.addHook('onReady', (done) => {
      purge();
      timer = setInterval(purge, 60_000);
      timer.unref();
      done();
    });
    app.addHook('onClose', async () => {
      clearInterval(timer);
      await purging;
    });
  }
  const conversationAvailable = (tenant: TenantId) =>
    dependencies.conversationTenant === undefined ||
    dependencies.conversationTenant === tenant;
  const legacy =
    pilot === undefined
      ? undefined
      : { pilot, leader: new OfficeLeader(pilot) };
  const telegram =
    dependencies.telegram === undefined || legacy === undefined
      ? undefined
      : new OfficeTelegram({
          ...dependencies.telegram,
          origin: dependencies.origin,
          leader: legacy.leader,
          hasAccess: () => legacy.pilot.invitedTenantIsActive(),
        });
  const trialTelegram =
    trials === undefined ||
    dependencies.bindings === undefined ||
    dependencies.telegram === undefined
      ? undefined
      : new OfficeTrialTelegram({
          ...dependencies.telegram,
          origin: dependencies.origin,
          workspaces: trials,
          bindings: dependencies.bindings,
          ...(dependencies.telegramChat
            ? { conversation: dependencies.telegramChat }
            : {}),
          ...(dependencies.chatHistory === undefined
            ? {}
            : { historyTenant: dependencies.chatHistory.tenant }),
        });
  const base = '/console/api/office';
  const config = {
    rateLimit: { max: 150, timeWindow: '1 minute', groupId: 'office-pilot' },
  };
  app.addHook('onClose', async () => {
    telegram?.unlink();
    await pilot?.close();
    await trials?.close();
  });

  async function resolve(
    request: FastifyRequest,
    reply: FastifyReply,
    mutation: boolean,
  ) {
    const actor = await authorize(request, reply, mutation);
    if (actor === null) return undefined;
    if (trials === undefined) return legacy;
    const trial = await trials.status(actor.tenantId);
    if (trial.status !== 'active') {
      reply.code(403).send({
        error: {
          code: 'office_trial_unavailable',
          message: 'An active Office trial is required.',
        },
      });
      return undefined;
    }
    const workspace = await trials.workspace(actor.tenantId);
    if (workspace === undefined) {
      reply.code(503).send({
        error: {
          code: 'office_workspace_busy',
          message: 'Office is full. Please try again later.',
        },
      });
      return undefined;
    }
    return { ...workspace, trial, tenant: actor.tenantId, member: actor.id };
  }

  if (trials !== undefined) {
    if (dependencies.tasks !== undefined) {
      registerOfficeTaskRoutes(app, dependencies.tasks, authorize);
      attachOfficeTaskLoop(app, dependencies.tasks);
    }
    if (dependencies.conversation !== undefined)
      registerOfficeConversationRoutes(
        app,
        dependencies.conversation,
        async (request, reply, mutation) => {
          const actor = await authorize(request, reply, mutation);
          if (actor === null || conversationAvailable(actor.tenantId))
            return actor;
          reply.code(404).send({ error: { code: 'unavailable' } });
          return null;
        },
        dependencies.connector,
        dependencies.chatHistory,
      );
    if (dependencies.materials !== undefined)
      registerOfficeMaterialRoutes(
        app,
        dependencies.materials,
        trials,
        authorize,
        dependencies.semantic,
        dependencies.answers,
        dependencies.hostedMaterialsTenant,
      );
    app.get(`${base}/trial`, { config }, async (request, reply) => {
      const actor = await authorize(request, reply, false);
      if (actor === null) return reply;
      const telegram =
        (await trialTelegram?.status(actor.tenantId)) ?? 'disabled';
      return {
        ...(await trials.status(actor.tenantId)),
        ...(dependencies.gmailTenant === actor.tenantId
          ? { gmail_available: true }
          : {}),
        telegram,
        ...(dependencies.chatHistory?.tenant === actor.tenantId
          ? { chat_history_available: true }
          : {}),
        ...(dependencies.tasks?.tenant === actor.tenantId
          ? {
              background_tasks: {
                telegram_enabled: dependencies.tasks.canNotify(),
                scheduling_enabled: true,
                ...(dependencies.tasks.canRepeat()
                  ? { recurrence_enabled: true }
                  : {}),
                ...(dependencies.tasks.hasWorkflow()
                  ? { workflow_enabled: true }
                  : {}),
              },
            }
          : {}),
        ...(dependencies.materials === undefined ||
        (dependencies.hostedMaterialsTenant !== undefined &&
          actor.tenantId !== dependencies.hostedMaterialsTenant)
          ? {}
          : {
              materials_enabled: true,
              ...(dependencies.hostedMaterialsTenant === undefined
                ? {}
                : { materials_hosted: true }),
            }),
      };
    });
    app.post(`${base}/trial`, { config }, async (request, reply) => {
      const actor = await authorize(request, reply, true);
      if (actor === null) return reply;
      const trial = await trials.open(actor.tenantId);
      if (trial.status === 'unavailable') {
        return reply.code(403).send({
          error: {
            code: 'office_trial_unavailable',
            message: 'Office trial access has not been approved.',
          },
        });
      }
      return trial;
    });
  }

  app.get(base, { config }, async (request, reply) => {
    const workspace = await resolve(request, reply, false);
    if (workspace === undefined) return reply;
    const snapshot = workspace.pilot.workspace();
    const sharing =
      'tenant' in workspace && trialTelegram && dependencies.telegramChat
        ? await dependencies.telegramChat.status({
            tenantId: workspace.tenant,
            id: workspace.member,
          })
        : undefined;
    return {
      ...snapshot,
      ...(sharing ? { telegram_context: sharing } : {}),
      remaining:
        'trial' in workspace ? workspace.trial.remaining : snapshot.remaining,
      ...('trial' in workspace ? { usage: workspace.trial } : {}),
      ...(dependencies.conversation === undefined ||
      !('tenant' in workspace) ||
      !conversationAvailable(workspace.tenant)
        ? {}
        : {
            conversation_enabled: true,
            conversation_information:
              dependencies.conversation.informationCapabilities(
                workspace.tenant,
              ),
            conversation_attachment: officeChatAttachmentLimits,
            conversation_active: dependencies.conversation.isActive(
              workspace.tenant,
            ),
          }),
      telegram:
        trialTelegram !== undefined && 'tenant' in workspace
          ? await trialTelegram.status(workspace.tenant)
          : (telegram?.status() ?? 'disabled'),
    };
  });
  app.post<{
    Body: { operation_id: string; message: string; run_id?: string };
  }>(
    `${base}/chat`,
    { schema: messageSchema, config },
    async (request, reply) => {
      const workspace = await resolve(request, reply, true);
      if (workspace === undefined) return reply;
      return workspace.leader.message(
        request.body.operation_id,
        request.body.message,
        request.body.run_id,
      );
    },
  );
  app.post<{ Body: { operation_id: string; fixture: OfficeFixtureId } }>(
    `${base}/runs`,
    { schema: startSchema, config },
    async (request, reply) => {
      const workspace = await resolve(request, reply, true);
      if (workspace === undefined) return reply;
      return resultReply(
        reply,
        workspace.pilot.start(request.body.operation_id, request.body.fixture),
      );
    },
  );
  app.post<{
    Params: { id: string };
    Body: { action: OfficeAction; revision?: number };
  }>(
    `${base}/runs/:id/actions`,
    { schema: actionSchema, config },
    async (request, reply) => {
      const workspace = await resolve(request, reply, true);
      if (workspace === undefined) return reply;
      return resultReply(
        reply,
        workspace.pilot.decide(
          request.params.id,
          request.body.action,
          request.body.revision,
        ),
      );
    },
  );

  const transport = trialTelegram ?? telegram;
  if (transport === undefined) return;
  const chat = dependencies.telegramChat;
  if (trialTelegram && chat) {
    app.post<{ Body: { consent: boolean } }>(
      base + '/telegram/context',
      {
        config,
        bodyLimit: 128,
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
        return reply.code((await chat.set(actor, true)) ? 204 : 409).send();
      },
    );
    app.delete(
      base + '/telegram/context',
      { config },
      async (request, reply) => {
        const actor = await authorize(request, reply, true);
        if (!actor) return reply;
        return reply.code((await chat.set(actor, false)) ? 204 : 404).send();
      },
    );
  }
  app.post(`${base}/telegram/link`, { config }, async (request, reply) => {
    const workspace = await resolve(request, reply, true);
    if (workspace === undefined) return reply;
    const url =
      trialTelegram !== undefined && 'tenant' in workspace
        ? await trialTelegram.initiate(workspace.tenant, workspace.member)
        : telegram?.initiate();
    return url === undefined ? reply.code(409).send() : { url };
  });
  app.post<{ Body: { code: string } }>(
    `${base}/telegram/confirm`,
    { schema: linkSchema, config },
    async (request, reply) => {
      const workspace = await resolve(request, reply, true);
      if (workspace === undefined) return reply;
      const confirmed =
        trialTelegram !== undefined && 'tenant' in workspace
          ? await trialTelegram.confirm(
              workspace.tenant,
              request.body.code,
              workspace.member,
            )
          : telegram?.confirm(request.body.code);
      return reply.code(confirmed === true ? 204 : 409).send();
    },
  );
  app.delete(`${base}/telegram/link`, { config }, async (request, reply) => {
    // An expired or suspended account must still be able to remove its link.
    const actor = await authorize(request, reply, true);
    if (actor === null) return reply;
    if (trialTelegram !== undefined) await trialTelegram.unlink(actor.tenantId);
    else telegram?.unlink();
    return reply.code(204).send();
  });

  app.post(
    '/hooks/office/telegram',
    {
      bodyLimit: 16_384,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      onRequest: (request, reply, done) => {
        reply.header('cache-control', 'no-store');
        if (
          !transport.verifyWebhook(
            request.headers['x-telegram-bot-api-secret-token'],
          )
        ) {
          reply.code(401).send();
          return;
        }
        done();
      },
    },
    async (request, reply) => {
      const response = await transport.update(request.body);
      // Telegram can execute sendMessage from the webhook response itself.
      return response === undefined
        ? reply.code(204).send()
        : reply.send(response);
    },
  );
}
