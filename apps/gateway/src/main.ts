import { createHash, createHmac, hkdfSync, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

import type { FastifyInstance } from 'fastify';

import {
  Operations,
  AdminConsoleService,
  CreateChatCompletionService,
  CustomerConsoleService,
  DemoClaimService,
  ListModelsService,
  OfficeConversation,
  OfficeGmail,
  OfficeMailWatches,
  OfficeChatHistory,
  OfficeTelegramChat,
  OfficeMaterialsService,
  OfficePilot,
  OfficeGroundedAnswers,
  OfficeSemanticService,
  OfficeTasks,
  OfficeTrialService,
} from '@rax-digital/application';
import {
  ApiKeyAuthenticator,
  GitHubOAuthClient,
  GmailOAuthClient,
  NodeAdminSecurity,
  NodeCustomerSecurity,
  NodeDemoSecurity,
  provisionApiKey,
} from '@rax-digital/auth';
import type { PolicyConfig, RuntimeConfig } from '@rax-digital/config';
import { createRedisCoordination } from '@rax-digital/coordination-redis';
import type {
  CircuitBreaker,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderConcurrencyController,
  RequestAdmissionController,
  RoutingExecutionPolicy,
  TenantId,
} from '@rax-digital/domain';
import { apiKeyId, tenantId } from '@rax-digital/domain';
import {
  createLogger,
  createRoutingObserver,
  type MetricsRequestHandler,
} from '@rax-digital/observability';
import {
  PostgresApiKeyRepository,
  PostgresOperations,
  PostgresAdminAuditRepository,
  PostgresAdminControlRepository,
  PostgresAdminIdentityRepository,
  PostgresDemoClaimRepository,
  PostgresCustomerAuditRepository,
  PostgresCustomerControlRepository,
  PostgresCustomerIdentityRepository,
  PostgresOfficeMaterialRepository,
  PostgresOfficeSemanticIndex,
  PostgresOfficeTrialRepository,
  PostgresOfficeRecurrences,
  PostgresGmailGrants,
  PostgresMailWatches,
  PostgresOfficeTaskRepository,
  PostgresOfficeChatHistory,
  PostgresOfficeWorkflowRepository,
  PostgresReadinessProbe,
  createPostgresPool,
  runMigrations,
} from '@rax-digital/persistence-postgres';
import { AnthropicAdapter } from '@rax-digital/provider-anthropic';
import { GeminiAdapter } from '@rax-digital/provider-gemini';
import { OpenAiAdapter } from '@rax-digital/provider-openai';
import {
  InMemoryCircuitBreaker,
  InMemoryCoordination,
  StaticModelCatalog,
  StaticPolicyRouter,
} from '@rax-digital/router';

import { buildGateway } from './app.js';
import { ResendCustomerMailer } from './customer-mailer.js';
import type { ReadinessProbe } from './health.js';
import { createOfficeInformationWorker } from './office-information-worker.js';
import { createOfficeTaskCipher } from './office-task-cipher.js';
import { gmailReader } from './office-gmail-reader.js';
import {
  createMailNotifier,
  createOfficeTaskTelegramNotifier,
} from './office-task-telegram.js';
import { createOfficeWorkflowRuntime } from './office-workflow-runtime.js';
import {
  createOfficeBoundedCompletion,
  createOfficeModelWorker,
  createOfficeTrialAuthenticator,
} from './office-model-worker.js';
import { OfficeTrialWorkspaces } from './office-trial-workspaces.js';
import {
  OfficeEmbeddingClient,
  splitOfficeText,
} from './office-semantic-adapters.js';

interface CoordinationRuntime {
  readonly requestAdmission: RequestAdmissionController;
  readonly providerConcurrency: ProviderConcurrencyController;
  readonly circuitBreaker: CircuitBreaker;
  readonly readiness?: { check(): Promise<{ readonly ready: boolean }> };
  close(): Promise<void>;
}

function executionPolicy(
  config: RuntimeConfig,
  policy: PolicyConfig,
): RoutingExecutionPolicy {
  return {
    totalTimeoutMs: Math.min(
      config.totalTimeoutMs,
      policy.routing.total_timeout_ms,
    ),
    connectTimeoutMs:
      policy.routing.connect_timeout_ms ?? config.connectTimeoutMs,
    maxAttempts: policy.routing.max_attempts,
    sameRouteRetries: policy.routing.same_route_retries ?? 0,
    minimumAttemptBudgetMs: policy.routing.minimum_attempt_budget_ms ?? 2_000,
    globalMaxConcurrentCalls:
      policy.routing.global_max_concurrent_calls ?? 1_000,
    providerMaxConcurrentCalls:
      policy.routing.provider_max_concurrent_calls ?? 100,
    retryBaseDelayMs: policy.routing.retry_base_delay_ms ?? 100,
  };
}

async function coordinationRuntime(
  config: RuntimeConfig,
  policy: PolicyConfig,
): Promise<CoordinationRuntime> {
  const circuit = policy.routing.circuit ?? {
    failure_threshold: 5,
    rolling_window_ms: 30_000,
    open_duration_ms: 30_000,
    half_open_max_calls: 1,
  };
  if (config.redisUrl !== undefined) {
    const redis = await createRedisCoordination({
      redisUrl: config.redisUrl,
      connectTimeoutMs: config.connectTimeoutMs,
      circuit: {
        failureThreshold: circuit.failure_threshold,
        rollingWindowMs: circuit.rolling_window_ms,
        openDurationMs: circuit.open_duration_ms,
        halfOpenMaxCalls: circuit.half_open_max_calls,
      },
    });
    return {
      requestAdmission: redis,
      providerConcurrency: redis,
      circuitBreaker: redis,
      readiness: redis,
      close: () => redis.close(),
    };
  }
  const coordination = new InMemoryCoordination();
  return {
    requestAdmission: coordination,
    providerConcurrency: coordination,
    circuitBreaker: new InMemoryCircuitBreaker({
      failureThreshold: circuit.failure_threshold,
      rollingWindowMs: circuit.rolling_window_ms,
      openDurationMs: circuit.open_duration_ms,
      halfOpenMaxCalls: circuit.half_open_max_calls,
    }),
    close: () => Promise.resolve(),
  };
}

function readinessProbe(
  postgres: PostgresReadinessProbe,
  coordination: CoordinationRuntime,
): ReadinessProbe {
  return {
    check: async () => {
      const [database, redis] = await Promise.all([
        postgres.check(),
        coordination.readiness?.check(),
      ]);
      return {
        ready: database.ready && (redis?.ready ?? true),
        checks: {
          postgres: database.ready ? 'ok' : 'error',
          ...(redis === undefined
            ? {}
            : { redis: redis.ready ? ('ok' as const) : ('error' as const) }),
        },
      };
    },
  };
}

async function closeWithinGrace(
  app: FastifyInstance,
  graceMs: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Gateway shutdown grace period elapsed'));
    }, graceMs);
    timer.unref();
  });

  try {
    await Promise.race([app.close(), timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function modelCapabilities(
  capabilities: readonly (
    | 'chat'
    | 'streaming'
    | 'tools'
    | 'strict_tools'
    | 'parallel_tool_control'
    | 'json_object'
    | 'json_schema'
  )[],
): ProviderCapabilities {
  return {
    chat: true,
    streaming: capabilities.includes('streaming'),
    tools: capabilities.includes('tools'),
    strictTools: capabilities.includes('strict_tools'),
    parallelToolControl: capabilities.includes('parallel_tool_control'),
    jsonObject: capabilities.includes('json_object'),
    jsonSchema: capabilities.includes('json_schema'),
    systemMessages: true,
  };
}

/** Builds the provider registry exclusively from validated policy and secrets. */
export function buildProviderRegistry(
  policy: PolicyConfig,
  credentials: ReadonlyMap<string, string>,
): ReadonlyMap<string, ProviderAdapter> {
  const adapters = new Map<string, ProviderAdapter>();
  for (const [providerRef, provider] of Object.entries(policy.providers)) {
    const apiKey = credentials.get(providerRef);
    if (apiKey === undefined) {
      throw new TypeError(
        `Validated provider ${providerRef} has no credential`,
      );
    }
    const models = Object.fromEntries(
      Object.entries(provider.models).map(([model, definition]) => [
        model,
        modelCapabilities(definition.capabilities),
      ]),
    );
    switch (provider.adapter) {
      case 'openai':
        adapters.set(
          providerRef,
          new OpenAiAdapter({
            id: providerRef,
            baseUrl: provider.base_url,
            apiKey,
            models,
          }),
        );
        break;
      case 'anthropic':
        adapters.set(
          providerRef,
          new AnthropicAdapter({
            id: providerRef,
            baseUrl: provider.base_url,
            apiKey,
            models,
          }),
        );
        break;
      case 'gemini':
        adapters.set(
          providerRef,
          new GeminiAdapter({
            id: providerRef,
            baseUrl: provider.base_url,
            apiKey,
            models,
          }),
        );
        break;
    }
  }
  return adapters;
}

/** Starts the gateway and owns all infrastructure lifecycle resources. */
export async function runGateway(
  config: RuntimeConfig,
  policy: PolicyConfig,
  credentials: ReadonlyMap<string, string>,
  metricsRequestHandler?: MetricsRequestHandler,
): Promise<void> {
  const logger = createLogger({
    environment: config.environment,
    level: config.logLevel,
  });
  const pool = createPostgresPool({
    databaseUrl: config.databaseUrl,
    connectTimeoutMs: config.connectTimeoutMs,
  });
  const authenticator = new ApiKeyAuthenticator(
    new PostgresApiKeyRepository(pool),
    config.keyHashPepper,
    config.environment,
    () => new Date(),
  );
  const runtime = await (async () => {
    let coordination: CoordinationRuntime | undefined;
    try {
      coordination = await coordinationRuntime(config, policy);
      const router = new StaticPolicyRouter(policy);
      const apiKeyRepository = new PostgresApiKeyRepository(pool);
      const customerControlRepository = new PostgresCustomerControlRepository(
        pool,
      );
      const probe = readinessProbe(
        new PostgresReadinessProbe(pool),
        coordination,
      );
      const providers = buildProviderRegistry(policy, credentials);
      const resilience = {
        requestAdmission: coordination.requestAdmission,
        providerConcurrency: coordination.providerConcurrency,
        circuitBreaker: coordination.circuitBreaker,
        policy: executionPolicy(config, policy),
        observer: createRoutingObserver(),
      };
      const chatCompletionService = new CreateChatCompletionService(
        authenticator,
        router,
        providers,
        resilience,
      );
      const operations = new Operations(
        new PostgresOperations(pool),
        config.consoleEnabled &&
          config.consoleResendApiKey &&
          config.consoleMailFrom &&
          config.consoleOrigin
          ? new ResendCustomerMailer({
              apiKey: config.consoleResendApiKey,
              from: config.consoleMailFrom,
              origin: config.consoleOrigin,
            })
          : undefined,
      );
      const admin = (() => {
        if (!config.adminEnabled) return undefined;
        if (
          config.adminOrigin === undefined ||
          config.adminSessionPepper === undefined
        ) {
          throw new TypeError(
            'Validated administrator configuration is incomplete',
          );
        }
        const security = new NodeAdminSecurity({
          sessionPepper: config.adminSessionPepper,
        });
        return {
          operations,
          service: new AdminConsoleService(
            new PostgresAdminIdentityRepository(pool),
            new PostgresAdminControlRepository(pool),
            apiKeyRepository,
            new PostgresAdminAuditRepository(pool),
            security,
            {
              provision: (input) =>
                provisionApiKey(
                  {
                    id: apiKeyId(input.id),
                    tenantId: input.tenantId,
                    name: input.name,
                    environment: input.environment,
                    policy: input.policy,
                    pepper: config.keyHashPepper,
                    expiresAt: input.expiresAt,
                  },
                  input.now,
                ),
            },
            {
              sessionTtlMs: config.adminSessionTtlMs,
              idGenerator: randomUUID,
              customerAdministration: customerControlRepository,
            },
          ),
          origin: config.adminOrigin,
          sessionTtlMs: config.adminSessionTtlMs,
        };
      })();
      const demo = (() => {
        if (!config.demoEnabled) return undefined;
        if (
          config.demoOrigin === undefined ||
          config.demoGithubClientId === undefined ||
          config.demoGithubClientSecret === undefined ||
          config.demoHashPepper === undefined ||
          config.demoTenantId === undefined
        ) {
          throw new TypeError(
            'Validated hosted demo configuration is incomplete',
          );
        }
        const security = new NodeDemoSecurity(config.demoHashPepper);
        return {
          service: new DemoClaimService(
            new PostgresDemoClaimRepository(pool),
            security,
            new GitHubOAuthClient({
              clientId: config.demoGithubClientId,
              clientSecret: config.demoGithubClientSecret,
              redirectUri: `${config.demoOrigin}/demo/callback`,
            }),
            {
              provision: (input) =>
                provisionApiKey(
                  {
                    id: apiKeyId(input.id),
                    tenantId: input.tenantId,
                    name: input.name,
                    environment: input.environment,
                    policy: input.policy,
                    pepper: config.keyHashPepper,
                    expiresAt: input.expiresAt,
                  },
                  input.now,
                ),
            },
            {
              tenantId: config.demoTenantId,
              environment: config.environment,
              model: config.demoModel,
              keyTtlMs: config.demoKeyTtlMs,
              stateTtlMs: 10 * 60 * 1_000,
              accountMinimumAgeDays: config.demoAccountMinimumAgeDays,
              accountCooldownMs: config.demoAccountCooldownMs,
              maximumDailyClaims: config.demoMaximumDailyClaims,
              requestsPerMinute: config.demoRequestsPerMinute,
              maxRequestTokens: config.demoMaxRequestTokens,
              maxOutputTokens: config.demoMaxOutputTokens,
              idGenerator: randomUUID,
            },
          ),
          origin: config.demoOrigin,
        };
      })();
      const customer = (() => {
        if (!config.consoleEnabled) return undefined;
        if (
          config.consoleOrigin === undefined ||
          config.consoleSessionPepper === undefined ||
          config.consoleMailFrom === undefined ||
          config.consoleResendApiKey === undefined
        ) {
          throw new TypeError(
            'Validated customer console configuration is incomplete',
          );
        }
        const security = new NodeCustomerSecurity({
          sessionPepper: config.consoleSessionPepper,
        });
        const invited =
          config.officePilotTenantId === undefined
            ? undefined
            : tenantId(config.officePilotTenantId);
        const trialStore = config.officeTrialEnabled
          ? new PostgresOfficeTrialRepository(pool)
          : undefined;
        const trialService =
          trialStore === undefined
            ? undefined
            : new OfficeTrialService(trialStore);
        const materialStore = config.officeMaterialsEnabled
          ? new PostgresOfficeMaterialRepository(pool)
          : undefined;
        const officeSemantic =
          config.officeSemanticEnabled &&
          materialStore !== undefined &&
          config.officeEmbeddingUrl !== undefined &&
          config.officeEmbeddingKey !== undefined &&
          config.officeEmbeddingModel !== undefined &&
          config.officeEmbeddingDimensions !== undefined
            ? new OfficeSemanticService(
                materialStore,
                new PostgresOfficeSemanticIndex(pool),
                new OfficeEmbeddingClient({
                  url: config.officeEmbeddingUrl,
                  key: config.officeEmbeddingKey,
                  model: config.officeEmbeddingModel,
                  dimensions: config.officeEmbeddingDimensions,
                }),
                splitOfficeText,
                randomUUID,
              )
            : undefined;
        const trialModel = (() => {
          const model = config.officeTrialModel;
          if (trialService === undefined || model === undefined)
            return undefined;
          const internal = createOfficeTrialAuthenticator({
            trials: trialService,
            customers: customerControlRepository,
            model,
            environment: config.environment,
          });
          const completions = new CreateChatCompletionService(
            internal,
            router,
            providers,
            resilience,
          );
          return (tenant: TenantId) => ({
            authenticator: internal,
            tenant,
            credential: tenant,
            model,
            completions,
          });
        })();
        const trialWorker =
          trialModel === undefined
            ? undefined
            : (tenant: TenantId) => createOfficeModelWorker(trialModel(tenant));
        const officeConversation =
          config.officeConversationEnabled &&
          trialService !== undefined &&
          trialModel !== undefined
            ? new OfficeConversation(
                trialService,
                (tenant, messages, signal) =>
                  createOfficeBoundedCompletion(trialModel(tenant))(
                    messages,
                    256,
                    signal,
                  ),
                config.officePublicLookupEnabled
                  ? {
                      ...createOfficeInformationWorker(
                        config.officePublicSearchKey,
                      ),
                      ...(config.officeConversationTenantId === undefined
                        ? {}
                        : {
                            tenant: tenantId(config.officeConversationTenantId),
                          }),
                    }
                  : undefined,
              )
            : undefined;
        const chatHistoryStore =
          config.officeChatHistoryKey === undefined
            ? undefined
            : new PostgresOfficeChatHistory(pool);
        const officeChatHistory =
          config.officeChatHistoryEnabled &&
          chatHistoryStore !== undefined &&
          config.officeChatHistoryKey !== undefined &&
          config.officeConversationTenantId !== undefined
            ? new OfficeChatHistory(
                chatHistoryStore,
                createOfficeTaskCipher(
                  config.officeChatHistoryKey,
                  'rax-office-chat',
                ),
                tenantId(config.officeConversationTenantId),
              )
            : undefined;
        let officeGmail: OfficeGmail | undefined;
        let mailWatches: OfficeMailWatches | undefined;
        if (config.officeGmailEnabled) {
          if (
            !config.officeConversationTenantId ||
            !config.officeGmailKey ||
            !config.officeGmailClientId ||
            !config.officeGmailClientSecret
          )
            throw new TypeError('Validated Gmail configuration is incomplete');
          officeGmail = new OfficeGmail(
            tenantId(config.officeConversationTenantId),
            new PostgresGmailGrants(pool),
            createOfficeTaskCipher(config.officeGmailKey, 'rax-office-gmail'),
            new GmailOAuthClient({
              consoleOrigin: config.consoleOrigin,
              clientId: config.officeGmailClientId,
              clientSecret: config.officeGmailClientSecret,
            }),
            gmailReader(),
            (state) => createHash('sha256').update(state).digest('hex'),
          );
          if (config.officeMailWatchEnabled && config.officeTaskTelegramToken) {
            const key = hkdfSync(
              'sha256',
              Buffer.from(config.officeGmailKey, 'base64url'),
              '',
              'rax-mail-comparison-v1',
              32,
            );
            mailWatches = new OfficeMailWatches(
              officeGmail,
              new PostgresMailWatches(pool),
              createOfficeTaskCipher(
                config.officeGmailKey,
                'rax-office-mail-watch',
              ),
              randomUUID,
              (value) =>
                createHmac('sha256', Buffer.from(key))
                  .update(value)
                  .digest('hex'),
              createMailNotifier(
                config.consoleOrigin,
                config.officeTaskTelegramToken,
              ),
            );
          }
        }
        let officeTasks: OfficeTasks | undefined;
        if (config.officeBackgroundTasksEnabled) {
          if (
            officeConversation === undefined ||
            trialService === undefined ||
            trialModel === undefined ||
            config.officeConversationTenantId === undefined ||
            config.officeTaskKey === undefined
          )
            throw new Error('The Office background task profile is incomplete');
          const cipher = createOfficeTaskCipher(config.officeTaskKey);
          const workflow = config.officeWorkflowEnabled
            ? new PostgresOfficeWorkflowRepository(pool)
            : undefined;
          officeTasks = new OfficeTasks(
            tenantId(config.officeConversationTenantId),
            new PostgresOfficeTaskRepository(pool),
            cipher,
            (input) => officeConversation.runSavedText(input),
            randomUUID,
            config.officeTaskTelegramToken === undefined
              ? undefined
              : createOfficeTaskTelegramNotifier(
                  config.consoleOrigin,
                  config.officeTaskTelegramToken,
                ),
            workflow === undefined
              ? undefined
              : {
                  progress: workflow,
                  engine: createOfficeWorkflowRuntime({
                    store: workflow,
                    cipher,
                    active: async (tenant) =>
                      (await trialService.status(tenant)).status === 'active',
                    complete: (tenant, messages, tokens, signal) =>
                      createOfficeBoundedCompletion(trialModel(tenant))(
                        messages,
                        tokens,
                        signal,
                      ),
                  }),
                },
            new PostgresOfficeRecurrences(pool),
          );
        }
        const officeAnswers =
          config.officeGroundedAnswersEnabled &&
          officeSemantic !== undefined &&
          trialService !== undefined &&
          trialModel !== undefined
            ? new OfficeGroundedAnswers(
                officeSemantic,
                trialService,
                (tenant, messages, signal) =>
                  createOfficeBoundedCompletion(trialModel(tenant))(
                    messages,
                    256,
                    signal,
                  ),
              )
            : undefined;
        return {
          service: new CustomerConsoleService(
            new PostgresCustomerIdentityRepository(pool),
            customerControlRepository,
            new PostgresCustomerAuditRepository(pool),
            security,
            new ResendCustomerMailer({
              apiKey: config.consoleResendApiKey,
              from: config.consoleMailFrom,
              origin: config.consoleOrigin,
            }),
            {
              provision: (input) =>
                provisionApiKey(
                  {
                    id: apiKeyId(input.id),
                    tenantId: input.tenantId,
                    name: input.name,
                    environment: input.environment,
                    policy: input.policy,
                    pepper: config.keyHashPepper,
                    expiresAt: input.expiresAt,
                  },
                  input.now,
                ),
            },
            {
              environment: config.environment,
              sessionTtlMs: config.consoleSessionTtlMs,
              idGenerator: randomUUID,
            },
          ),
          origin: config.consoleOrigin,
          sessionTtlMs: config.consoleSessionTtlMs,
          placement: operations.placement.bind(operations),
          registrationEnabled: config.consoleRegistrationEnabled,
          ...(materialStore !== undefined
            ? {
                officeMaterials: new OfficeMaterialsService(
                  materialStore,
                  randomUUID,
                ),
              }
            : {}),
          ...(config.officeHostedMaterialsTenantId === undefined
            ? {}
            : {
                officeHostedMaterialsTenant: tenantId(
                  config.officeHostedMaterialsTenantId,
                ),
              }),
          ...(officeSemantic === undefined ? {} : { officeSemantic }),
          ...(officeAnswers === undefined ? {} : { officeAnswers }),
          ...(officeConversation === undefined ? {} : { officeConversation }),
          ...(officeChatHistory === undefined ? {} : { officeChatHistory }),
          ...(config.officeTelegramChatEnabled &&
          officeChatHistory &&
          chatHistoryStore &&
          officeConversation
            ? {
                telegramChat: new OfficeTelegramChat(
                  chatHistoryStore,
                  officeChatHistory,
                  officeConversation,
                ),
              }
            : {}),
          ...(chatHistoryStore === undefined
            ? {}
            : { officeChatRetention: chatHistoryStore }),
          ...(officeTasks === undefined ? {} : { officeTasks }),
          ...(officeGmail === undefined ? {} : { officeGmail }),
          ...(mailWatches === undefined ? {} : { mailWatches }),
          ...(config.officeConversationTenantId === undefined
            ? {}
            : {
                officeConversationTenant: tenantId(
                  config.officeConversationTenantId,
                ),
              }),
          ...(config.officeGroupConnector === undefined
            ? {}
            : {
                officeGroupConnector: {
                  ...config.officeGroupConnector,
                  tenantId: tenantId(config.officeGroupConnector.tenantId),
                },
              }),
          ...(trialStore !== undefined && trialService !== undefined
            ? {
                officeTrial: new OfficeTrialWorkspaces(
                  trialService,
                  Date.now,
                  trialWorker,
                ),
                officeTrialBindings: trialStore,
              }
            : {}),
          ...(invited === undefined
            ? {}
            : {
                office: new OfficePilot(
                  invited,
                  async (tenant) =>
                    (await customerControlRepository.findEntitlements(tenant))
                      ?.status === 'active',
                  Date.now,
                  config.officePilotGatewayKey === undefined ||
                    config.officePilotModel === undefined
                    ? undefined
                    : createOfficeModelWorker({
                        authenticator,
                        tenant: invited,
                        credential: config.officePilotGatewayKey,
                        model: config.officePilotModel,
                        completions: chatCompletionService,
                      }),
                ),
              }),
          ...(config.officeTelegramUsername === undefined ||
          config.officeTelegramWebhookSecret === undefined
            ? {}
            : {
                officeTelegram: {
                  username: config.officeTelegramUsername,
                  webhookSecret: config.officeTelegramWebhookSecret,
                },
              }),
        };
      })();
      const app = await buildGateway({
        config,
        logger,
        ...(metricsRequestHandler === undefined
          ? {}
          : { metricsRequestHandler }),
        readinessProbe: probe,
        ...(admin === undefined ? {} : { admin }),
        ...(demo === undefined ? {} : { demo }),
        ...(customer === undefined ? {} : { customer }),
        chatCompletionService,
        listModelsService: new ListModelsService(
          authenticator,
          new StaticModelCatalog(policy),
        ),
      });
      return { coordination, app };
    } catch {
      await coordination?.close();
      await pool.end();
      logger.error(
        { event: 'gateway.start_failed' },
        'gateway failed to start',
      );
      throw new Error('Gateway startup failed');
    }
  })();
  const { coordination, app } = runtime;
  let shuttingDown = false;
  let finishShutdown: (() => void) | undefined;
  const shutdownCompleted = new Promise<void>((resolveShutdown) => {
    finishShutdown = resolveShutdown;
  });

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ event: 'gateway.stopping', signal }, 'gateway stopping');
    try {
      await closeWithinGrace(app, config.shutdownGraceMs);
      logger.info({ event: 'gateway.stopped' }, 'gateway stopped');
    } catch {
      logger.error(
        { event: 'gateway.shutdown_failed' },
        'gateway shutdown failed',
      );
      process.exitCode = 1;
    } finally {
      await coordination.close();
      await pool.end();
      finishShutdown?.();
    }
  };

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  try {
    await app.listen({ host: config.host, port: config.port });
    logger.info(
      { event: 'gateway.started', host: config.host, port: config.port },
      'gateway started',
    );
    await shutdownCompleted;
  } catch {
    await coordination.close();
    await pool.end();
    logger.error({ event: 'gateway.start_failed' }, 'gateway failed to start');
    throw new Error('Gateway startup failed');
  }
}

/** Runs ordered migrations as a dedicated operator command. */
export async function runMigrationCommand(
  config: RuntimeConfig,
): Promise<void> {
  const logger = createLogger({
    environment: config.environment,
    level: config.logLevel,
  });
  const pool = createPostgresPool({
    databaseUrl: config.databaseUrl,
    connectTimeoutMs: config.connectTimeoutMs,
    maxConnections: 1,
  });
  try {
    const result = await runMigrations(pool, resolve('db/migrations'));
    logger.info(
      {
        event: 'database.migrations_completed',
        applied_count: result.appliedVersions.length,
      },
      'database migrations completed',
    );
  } finally {
    await pool.end();
  }
}
