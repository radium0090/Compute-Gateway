import { isIP } from 'node:net';

import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

const EnvironmentSchema = Type.Union([
  Type.Literal('development'),
  Type.Literal('test'),
  Type.Literal('staging'),
  Type.Literal('production'),
]);

const LogLevelSchema = Type.Union([
  Type.Literal('debug'),
  Type.Literal('info'),
  Type.Literal('warn'),
  Type.Literal('error'),
]);

const OfficeGroupConnectorSchema = Type.Object(
  {
    tenantId: Type.String({
      pattern:
        '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    }),
    roomId: Type.String({ pattern: '^[A-Za-z0-9:_-]{1,128}$' }),
    keyHash: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  },
  { additionalProperties: false },
);

export const RuntimeConfigSchema = Type.Object(
  {
    environment: EnvironmentSchema,
    databaseUrl: Type.String({ minLength: 1 }),
    masterKey: Type.Optional(Type.String({ minLength: 32 })),
    keyHashPepper: Type.String({ minLength: 32 }),
    configFile: Type.String({ minLength: 1 }),
    redisUrl: Type.Optional(Type.String({ minLength: 1 })),
    otlpEndpoint: Type.Optional(Type.String({ minLength: 1 })),
    host: Type.String({ minLength: 1 }),
    port: Type.Integer({ minimum: 1, maximum: 65_535 }),
    logLevel: LogLevelSchema,
    requestBodyLimitBytes: Type.Integer({ minimum: 1 }),
    totalTimeoutMs: Type.Integer({ minimum: 1_000, maximum: 300_000 }),
    connectTimeoutMs: Type.Integer({ minimum: 1 }),
    shutdownGraceMs: Type.Integer({ minimum: 1 }),
    trustProxy: Type.Boolean(),
    trustProxyCidrs: Type.Optional(
      Type.Array(Type.String(), {
        minItems: 1,
        maxItems: 16,
        uniqueItems: true,
      }),
    ),
    metricsEnabled: Type.Boolean(),
    adminEnabled: Type.Boolean(),
    adminOrigin: Type.Optional(Type.String({ minLength: 1 })),
    adminSessionPepper: Type.Optional(Type.String({ minLength: 32 })),
    adminSessionTtlMs: Type.Integer({ minimum: 900_000, maximum: 86_400_000 }),
    consoleEnabled: Type.Boolean(),
    consoleOrigin: Type.Optional(Type.String({ minLength: 1 })),
    consoleSessionPepper: Type.Optional(Type.String({ minLength: 32 })),
    consoleSessionTtlMs: Type.Integer({
      minimum: 900_000,
      maximum: 86_400_000,
    }),
    consoleRegistrationEnabled: Type.Boolean(),
    consoleMailFrom: Type.Optional(
      Type.String({ minLength: 3, maxLength: 320 }),
    ),
    consoleResendApiKey: Type.Optional(Type.String({ minLength: 1 })),
    officeTrialEnabled: Type.Boolean(),
    officeConversationEnabled: Type.Boolean(),
    officeChatHistoryEnabled: Type.Boolean(),
    officeTelegramChatEnabled: Type.Boolean(),
    officeGmailEnabled: Type.Boolean(),
    officeMailWatchEnabled: Type.Boolean(),
    officeGmailClientId: Type.Optional(
      Type.String({
        pattern: '^[A-Za-z0-9_-]+[.]apps[.]googleusercontent[.]com$',
        maxLength: 256,
      }),
    ),
    officeGmailClientSecret: Type.Optional(
      Type.String({ pattern: '^[!-~]{16,512}$' }),
    ),
    officeGmailKey: Type.Optional(
      Type.String({ pattern: '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' }),
    ),
    officeChatHistoryKey: Type.Optional(
      Type.String({ pattern: '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' }),
    ),
    officePublicLookupEnabled: Type.Boolean(),
    officeBackgroundTasksEnabled: Type.Boolean(),
    officeWorkflowEnabled: Type.Boolean(),
    officeTaskKey: Type.Optional(
      Type.String({ pattern: '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' }),
    ),
    officeTaskTelegramToken: Type.Optional(
      Type.String({ pattern: '^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$' }),
    ),
    officePublicSearchKey: Type.Optional(
      Type.String({ pattern: '^[A-Za-z0-9_-]{16,200}$' }),
    ),
    officeConversationTenantId: Type.Optional(
      OfficeGroupConnectorSchema.properties.tenantId,
    ),
    officeGroupConnector: Type.Optional(OfficeGroupConnectorSchema),
    officeMaterialsEnabled: Type.Boolean(),
    officeHostedMaterialsTenantId: Type.Optional(
      OfficeGroupConnectorSchema.properties.tenantId,
    ),
    officeSemanticEnabled: Type.Boolean(),
    officeGroundedAnswersEnabled: Type.Boolean(),
    officeEmbeddingUrl: Type.Optional(
      Type.String({ minLength: 1, maxLength: 600 }),
    ),
    officeEmbeddingKey: Type.Optional(Type.String({ minLength: 1 })),
    officeEmbeddingModel: Type.Optional(
      Type.String({ minLength: 1, maxLength: 160 }),
    ),
    officeEmbeddingDimensions: Type.Optional(
      Type.Integer({ minimum: 2, maximum: 3_072 }),
    ),
    officeTrialModel: Type.Optional(
      Type.String({ pattern: '^rax/[a-z0-9._-]{1,48}$' }),
    ),
    officePilotTenantId: Type.Optional(
      Type.String({
        pattern:
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      }),
    ),
    officeTelegramUsername: Type.Optional(
      Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_]{1,28}[Bb][Oo][Tt]$' }),
    ),
    officeTelegramWebhookSecret: Type.Optional(
      Type.String({ pattern: '^[A-Za-z0-9_-]{32,256}$' }),
    ),
    officePilotGatewayKey: Type.Optional(
      Type.String({
        pattern: '^rcg_(dev|test)_[A-Za-z0-9-]{8,64}_[A-Za-z0-9_-]{43,86}$',
      }),
    ),
    officePilotModel: Type.Optional(
      Type.String({ pattern: '^rax/[a-z0-9._-]{1,48}$' }),
    ),
    demoEnabled: Type.Boolean(),
    demoOrigin: Type.Optional(Type.String({ minLength: 1 })),
    demoGithubClientId: Type.Optional(Type.String({ minLength: 1 })),
    demoGithubClientSecret: Type.Optional(Type.String({ minLength: 1 })),
    demoHashPepper: Type.Optional(Type.String({ minLength: 32 })),
    demoTenantId: Type.Optional(
      Type.String({
        pattern:
          '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
      }),
    ),
    demoModel: Type.String({ minLength: 1, maxLength: 200 }),
    demoKeyTtlMs: Type.Integer({ minimum: 60_000, maximum: 300_000 }),
    demoAccountMinimumAgeDays: Type.Integer({ minimum: 0, maximum: 3_650 }),
    demoAccountCooldownMs: Type.Integer({
      minimum: 60_000,
      maximum: 2_592_000_000,
    }),
    demoMaximumDailyClaims: Type.Integer({ minimum: 1, maximum: 10_000 }),
    demoRequestsPerMinute: Type.Integer({ minimum: 1, maximum: 60 }),
    demoMaxRequestTokens: Type.Integer({ minimum: 1, maximum: 100_000 }),
    demoMaxOutputTokens: Type.Integer({ minimum: 1, maximum: 4_096 }),
    serviceVersion: Type.String({
      minLength: 1,
      maxLength: 64,
      pattern: '^[A-Za-z0-9][A-Za-z0-9._+-]*$',
    }),
    commitSha: Type.String({ pattern: '^(unknown|[a-f0-9]{7,64})$' }),
  },
  { additionalProperties: false },
);

/** Fully validated process settings consumed by the composition root. */
export type RuntimeConfig = Static<typeof RuntimeConfigSchema>;

/** Explicit configuration source used instead of hidden global environment reads. */
export type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const fieldToEnvironmentVariable: Readonly<Record<string, string>> = {
  environment: 'RCG_ENVIRONMENT',
  databaseUrl: 'RCG_DATABASE_URL',
  masterKey: 'RCG_MASTER_KEY',
  keyHashPepper: 'RCG_KEY_HASH_PEPPER',
  configFile: 'RCG_CONFIG_FILE',
  redisUrl: 'RCG_REDIS_URL',
  otlpEndpoint: 'OTEL_EXPORTER_OTLP_ENDPOINT',
  host: 'RCG_HOST',
  port: 'RCG_PORT',
  logLevel: 'RCG_LOG_LEVEL',
  requestBodyLimitBytes: 'RCG_REQUEST_BODY_LIMIT_BYTES',
  totalTimeoutMs: 'RCG_TOTAL_TIMEOUT_MS',
  connectTimeoutMs: 'RCG_CONNECT_TIMEOUT_MS',
  shutdownGraceMs: 'RCG_SHUTDOWN_GRACE_MS',
  trustProxy: 'RCG_TRUST_PROXY',
  trustProxyCidrs: 'RCG_TRUST_PROXY_CIDRS',
  metricsEnabled: 'RCG_METRICS_ENABLED',
  adminEnabled: 'RCG_ADMIN_ENABLED',
  adminOrigin: 'RCG_ADMIN_ORIGIN',
  adminSessionPepper: 'RCG_ADMIN_SESSION_PEPPER',
  adminSessionTtlMs: 'RCG_ADMIN_SESSION_TTL_MS',
  consoleEnabled: 'RCG_CONSOLE_ENABLED',
  consoleOrigin: 'RCG_CONSOLE_ORIGIN',
  consoleSessionPepper: 'RCG_CONSOLE_SESSION_PEPPER',
  consoleSessionTtlMs: 'RCG_CONSOLE_SESSION_TTL_MS',
  consoleRegistrationEnabled: 'RCG_CONSOLE_REGISTRATION_ENABLED',
  consoleMailFrom: 'RCG_CONSOLE_MAIL_FROM',
  consoleResendApiKey: 'RCG_CONSOLE_RESEND_API_KEY',
  officePilotTenantId: 'RCG_OFFICE_PILOT_TENANT_ID',
  officeTrialEnabled: 'RCG_OFFICE_TRIAL_ENABLED',
  officeConversationEnabled: 'RCG_OFFICE_CONVERSATION_ENABLED',
  officeChatHistoryEnabled: 'RCG_OFFICE_CHAT_HISTORY_ENABLED',
  officeTelegramChatEnabled: 'RCG_OFFICE_TELEGRAM_CHAT_ENABLED',
  officeGmailEnabled: 'RCG_OFFICE_GMAIL_ENABLED',
  officeMailWatchEnabled: 'RCG_OFFICE_MAIL_WATCH_ENABLED',
  officeGmailClientId: 'RCG_OFFICE_GMAIL_CLIENT_ID',
  officeGmailClientSecret: 'RCG_OFFICE_GMAIL_CLIENT_SECRET',
  officeGmailKey: 'RCG_OFFICE_GMAIL_KEY',
  officeChatHistoryKey: 'RCG_OFFICE_CHAT_HISTORY_KEY',
  officePublicLookupEnabled: 'RCG_OFFICE_PUBLIC_LOOKUP_ENABLED',
  officeBackgroundTasksEnabled: 'RCG_OFFICE_BACKGROUND_TASKS_ENABLED',
  officeWorkflowEnabled: 'RCG_OFFICE_WORKFLOW_ENABLED',
  officeTaskKey: 'RCG_OFFICE_TASK_KEY',
  officeTaskTelegramToken: 'RCG_OFFICE_TASK_TELEGRAM_TOKEN',
  officePublicSearchKey: 'RCG_OFFICE_PUBLIC_SEARCH_KEY',
  officeConversationTenantId: 'RCG_OFFICE_CONVERSATION_TENANT_ID',
  officeGroupConnector:
    'RCG_OFFICE_GROUP_TENANT_ID / RCG_OFFICE_GROUP_ROOM_ID / RCG_OFFICE_GROUP_KEY_SHA256',
  officeMaterialsEnabled: 'RCG_OFFICE_MATERIALS_ENABLED',
  officeHostedMaterialsTenantId: 'RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID',
  officeSemanticEnabled: 'RCG_OFFICE_SEMANTIC_ENABLED',
  officeGroundedAnswersEnabled: 'RCG_OFFICE_GROUNDED_ANSWERS_ENABLED',
  officeEmbeddingUrl: 'RCG_OFFICE_EMBEDDING_URL',
  officeEmbeddingKey: 'RCG_OFFICE_EMBEDDING_API_KEY',
  officeEmbeddingModel: 'RCG_OFFICE_EMBEDDING_MODEL',
  officeEmbeddingDimensions: 'RCG_OFFICE_EMBEDDING_DIMENSIONS',
  officeTrialModel: 'RCG_OFFICE_TRIAL_MODEL',
  officeTelegramUsername: 'RCG_OFFICE_TELEGRAM_USERNAME',
  officeTelegramWebhookSecret: 'RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET',
  officePilotGatewayKey: 'RCG_OFFICE_PILOT_GATEWAY_KEY',
  officePilotModel: 'RCG_OFFICE_PILOT_MODEL',
  demoEnabled: 'RCG_DEMO_ENABLED',
  demoOrigin: 'RCG_DEMO_ORIGIN',
  demoGithubClientId: 'RCG_DEMO_GITHUB_CLIENT_ID',
  demoGithubClientSecret: 'RCG_DEMO_GITHUB_CLIENT_SECRET',
  demoHashPepper: 'RCG_DEMO_HASH_PEPPER',
  demoTenantId: 'RCG_DEMO_TENANT_ID',
  demoModel: 'RCG_DEMO_MODEL',
  demoKeyTtlMs: 'RCG_DEMO_KEY_TTL_MS',
  demoAccountMinimumAgeDays: 'RCG_DEMO_ACCOUNT_MINIMUM_AGE_DAYS',
  demoAccountCooldownMs: 'RCG_DEMO_ACCOUNT_COOLDOWN_MS',
  demoMaximumDailyClaims: 'RCG_DEMO_MAXIMUM_DAILY_CLAIMS',
  demoRequestsPerMinute: 'RCG_DEMO_REQUESTS_PER_MINUTE',
  demoMaxRequestTokens: 'RCG_DEMO_MAX_REQUEST_TOKENS',
  demoMaxOutputTokens: 'RCG_DEMO_MAX_OUTPUT_TOKENS',
  serviceVersion: 'RCG_SERVICE_VERSION',
  commitSha: 'RCG_COMMIT_SHA',
};

/** Safe startup failure containing environment-variable names, never values. */
export class ConfigValidationError extends Error {
  public constructor(public readonly issues: readonly string[]) {
    super(`Configuration validation failed: ${issues.join('; ')}`);
    this.name = 'ConfigValidationError';
  }
}

function parseInteger(value: string | undefined, fallback: number): number {
  return value === undefined ? fallback : Number(value);
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return value as unknown as boolean;
}

const defaultOfficeEmbeddings = {
  url: 'https://api.openai.com/v1/embeddings',
  model: 'text-embedding-3-small',
  dimensions: 1_536,
} as const;

/** Resolve one profile only; explicit development targets never inherit another model's shape. */
export function readOfficeEmbeddingTarget(
  source: EnvironmentSource,
  useDefault: boolean,
) {
  const intendedModel = source.RCG_OFFICE_EMBEDDING_MODEL;
  const inferOpenAiUrl =
    useDefault &&
    (intendedModel === undefined ||
      intendedModel === defaultOfficeEmbeddings.model);
  const url =
    source.RCG_OFFICE_EMBEDDING_URL ??
    (inferOpenAiUrl ? defaultOfficeEmbeddings.url : undefined);
  const useOpenAi = useDefault && url === defaultOfficeEmbeddings.url;
  const model =
    source.RCG_OFFICE_EMBEDDING_MODEL ??
    (useOpenAi ? defaultOfficeEmbeddings.model : undefined);
  const dimensions =
    source.RCG_OFFICE_EMBEDDING_DIMENSIONS === undefined
      ? useOpenAi && model === defaultOfficeEmbeddings.model
        ? defaultOfficeEmbeddings.dimensions
        : undefined
      : parseInteger(source.RCG_OFFICE_EMBEDDING_DIMENSIONS, Number.NaN);
  return {
    ...(url === undefined ? {} : { officeEmbeddingUrl: url }),
    ...(model === undefined ? {} : { officeEmbeddingModel: model }),
    ...(dimensions === undefined
      ? {}
      : { officeEmbeddingDimensions: dimensions }),
  };
}

function isUrlWithProtocol(
  value: string,
  protocols: readonly string[],
): boolean {
  try {
    return protocols.includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function isExplicitProxyCidr(value: string): boolean {
  const parts = value.split('/');
  const [address, prefix] = parts;
  if (
    parts.length !== 2 ||
    address === undefined ||
    address.includes('%') ||
    prefix === undefined ||
    !/^[1-9][0-9]{0,2}$/u.test(prefix)
  )
    return false;
  const version = isIP(address);
  const bits = Number(prefix);
  return version === 4 ? bits <= 32 : version === 6 && bits <= 128;
}

function schemaIssueToSafeMessage(path: string): string {
  const field = path.replace(/^\//, '').split('/')[0] ?? '';
  return `${fieldToEnvironmentVariable[field] ?? 'configuration'} is invalid`;
}

/** Loads and validates all process-level settings without exposing secret values. */
export function loadConfig(source: EnvironmentSource): RuntimeConfig {
  const officeSemanticEnabled = parseBoolean(
    source.RCG_OFFICE_SEMANTIC_ENABLED,
    false,
  );
  const candidate = {
    environment: source.RCG_ENVIRONMENT,
    databaseUrl: source.RCG_DATABASE_URL,
    ...(source.RCG_MASTER_KEY === undefined
      ? {}
      : { masterKey: source.RCG_MASTER_KEY }),
    keyHashPepper: source.RCG_KEY_HASH_PEPPER,
    configFile:
      source.RCG_CONFIG_FILE ?? '/etc/rax-compute-gateway/config.yaml',
    ...(source.RCG_REDIS_URL === undefined
      ? {}
      : { redisUrl: source.RCG_REDIS_URL }),
    ...(source.OTEL_EXPORTER_OTLP_ENDPOINT === undefined
      ? {}
      : { otlpEndpoint: source.OTEL_EXPORTER_OTLP_ENDPOINT }),
    host: source.RCG_HOST ?? '0.0.0.0',
    port: parseInteger(source.RCG_PORT, 8080),
    logLevel: source.RCG_LOG_LEVEL ?? 'info',
    requestBodyLimitBytes: parseInteger(
      source.RCG_REQUEST_BODY_LIMIT_BYTES,
      2_097_152,
    ),
    totalTimeoutMs: parseInteger(source.RCG_TOTAL_TIMEOUT_MS, 60_000),
    connectTimeoutMs: parseInteger(source.RCG_CONNECT_TIMEOUT_MS, 30_000),
    shutdownGraceMs: parseInteger(source.RCG_SHUTDOWN_GRACE_MS, 30_000),
    trustProxy: parseBoolean(source.RCG_TRUST_PROXY, false),
    ...(source.RCG_TRUST_PROXY_CIDRS === undefined
      ? {}
      : {
          trustProxyCidrs: source.RCG_TRUST_PROXY_CIDRS.split(',').map(
            (value) => value.trim(),
          ),
        }),
    metricsEnabled: parseBoolean(source.RCG_METRICS_ENABLED, true),
    adminEnabled: parseBoolean(source.RCG_ADMIN_ENABLED, false),
    ...(source.RCG_ADMIN_ORIGIN === undefined
      ? {}
      : { adminOrigin: source.RCG_ADMIN_ORIGIN }),
    ...(source.RCG_ADMIN_SESSION_PEPPER === undefined
      ? {}
      : { adminSessionPepper: source.RCG_ADMIN_SESSION_PEPPER }),
    adminSessionTtlMs: parseInteger(
      source.RCG_ADMIN_SESSION_TTL_MS,
      8 * 60 * 60 * 1_000,
    ),
    consoleEnabled: parseBoolean(source.RCG_CONSOLE_ENABLED, false),
    ...(source.RCG_CONSOLE_ORIGIN === undefined
      ? {}
      : { consoleOrigin: source.RCG_CONSOLE_ORIGIN }),
    ...(source.RCG_CONSOLE_SESSION_PEPPER === undefined
      ? {}
      : { consoleSessionPepper: source.RCG_CONSOLE_SESSION_PEPPER }),
    consoleSessionTtlMs: parseInteger(
      source.RCG_CONSOLE_SESSION_TTL_MS,
      8 * 60 * 60 * 1_000,
    ),
    consoleRegistrationEnabled: parseBoolean(
      source.RCG_CONSOLE_REGISTRATION_ENABLED,
      false,
    ),
    ...(source.RCG_CONSOLE_MAIL_FROM === undefined
      ? {}
      : { consoleMailFrom: source.RCG_CONSOLE_MAIL_FROM }),
    ...(source.RCG_CONSOLE_RESEND_API_KEY === undefined
      ? {}
      : { consoleResendApiKey: source.RCG_CONSOLE_RESEND_API_KEY }),
    officeTrialEnabled: parseBoolean(source.RCG_OFFICE_TRIAL_ENABLED, false),
    officeGmailEnabled: parseBoolean(source.RCG_OFFICE_GMAIL_ENABLED, false),
    officeMailWatchEnabled: parseBoolean(
      source.RCG_OFFICE_MAIL_WATCH_ENABLED,
      false,
    ),
    ...(source.RCG_OFFICE_GMAIL_CLIENT_ID === undefined
      ? {}
      : { officeGmailClientId: source.RCG_OFFICE_GMAIL_CLIENT_ID }),
    ...(source.RCG_OFFICE_GMAIL_CLIENT_SECRET === undefined
      ? {}
      : { officeGmailClientSecret: source.RCG_OFFICE_GMAIL_CLIENT_SECRET }),
    ...(source.RCG_OFFICE_GMAIL_KEY === undefined
      ? {}
      : { officeGmailKey: source.RCG_OFFICE_GMAIL_KEY }),
    officeConversationEnabled: parseBoolean(
      source.RCG_OFFICE_CONVERSATION_ENABLED,
      false,
    ),
    officeChatHistoryEnabled: parseBoolean(
      source.RCG_OFFICE_CHAT_HISTORY_ENABLED,
      false,
    ),
    officeTelegramChatEnabled: parseBoolean(
      source.RCG_OFFICE_TELEGRAM_CHAT_ENABLED,
      false,
    ),
    ...(source.RCG_OFFICE_CHAT_HISTORY_KEY === undefined
      ? {}
      : { officeChatHistoryKey: source.RCG_OFFICE_CHAT_HISTORY_KEY }),
    officePublicLookupEnabled: parseBoolean(
      source.RCG_OFFICE_PUBLIC_LOOKUP_ENABLED,
      false,
    ),
    officeBackgroundTasksEnabled: parseBoolean(
      source.RCG_OFFICE_BACKGROUND_TASKS_ENABLED,
      false,
    ),
    officeWorkflowEnabled: parseBoolean(
      source.RCG_OFFICE_WORKFLOW_ENABLED,
      false,
    ),
    ...(source.RCG_OFFICE_TASK_KEY === undefined
      ? {}
      : { officeTaskKey: source.RCG_OFFICE_TASK_KEY }),
    ...(source.RCG_OFFICE_TASK_TELEGRAM_TOKEN === undefined
      ? {}
      : { officeTaskTelegramToken: source.RCG_OFFICE_TASK_TELEGRAM_TOKEN }),
    ...(source.RCG_OFFICE_PUBLIC_SEARCH_KEY === undefined
      ? {}
      : { officePublicSearchKey: source.RCG_OFFICE_PUBLIC_SEARCH_KEY }),
    ...(source.RCG_OFFICE_CONVERSATION_TENANT_ID === undefined
      ? {}
      : {
          officeConversationTenantId: source.RCG_OFFICE_CONVERSATION_TENANT_ID,
        }),
    ...(source.RCG_OFFICE_GROUP_TENANT_ID === undefined &&
    source.RCG_OFFICE_GROUP_ROOM_ID === undefined &&
    source.RCG_OFFICE_GROUP_KEY_SHA256 === undefined
      ? {}
      : {
          officeGroupConnector: {
            tenantId: source.RCG_OFFICE_GROUP_TENANT_ID,
            roomId: source.RCG_OFFICE_GROUP_ROOM_ID,
            keyHash: source.RCG_OFFICE_GROUP_KEY_SHA256,
          },
        }),
    officeMaterialsEnabled: parseBoolean(
      source.RCG_OFFICE_MATERIALS_ENABLED,
      false,
    ),
    ...(source.RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID === undefined
      ? {}
      : {
          officeHostedMaterialsTenantId:
            source.RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID,
        }),
    officeSemanticEnabled,
    officeGroundedAnswersEnabled: parseBoolean(
      source.RCG_OFFICE_GROUNDED_ANSWERS_ENABLED,
      false,
    ),
    ...readOfficeEmbeddingTarget(source, officeSemanticEnabled),
    ...(source.RCG_OFFICE_EMBEDDING_API_KEY === undefined
      ? {}
      : { officeEmbeddingKey: source.RCG_OFFICE_EMBEDDING_API_KEY }),
    ...(source.RCG_OFFICE_TRIAL_MODEL === undefined
      ? {}
      : { officeTrialModel: source.RCG_OFFICE_TRIAL_MODEL }),
    ...(source.RCG_OFFICE_PILOT_TENANT_ID === undefined
      ? {}
      : { officePilotTenantId: source.RCG_OFFICE_PILOT_TENANT_ID }),
    ...(source.RCG_OFFICE_TELEGRAM_USERNAME === undefined
      ? {}
      : { officeTelegramUsername: source.RCG_OFFICE_TELEGRAM_USERNAME }),
    ...(source.RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET === undefined
      ? {}
      : {
          officeTelegramWebhookSecret:
            source.RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET,
        }),
    ...(source.RCG_OFFICE_PILOT_GATEWAY_KEY === undefined
      ? {}
      : { officePilotGatewayKey: source.RCG_OFFICE_PILOT_GATEWAY_KEY }),
    ...(source.RCG_OFFICE_PILOT_MODEL === undefined
      ? {}
      : { officePilotModel: source.RCG_OFFICE_PILOT_MODEL }),
    demoEnabled: parseBoolean(source.RCG_DEMO_ENABLED, false),
    ...(source.RCG_DEMO_ORIGIN === undefined
      ? {}
      : { demoOrigin: source.RCG_DEMO_ORIGIN }),
    ...(source.RCG_DEMO_GITHUB_CLIENT_ID === undefined
      ? {}
      : { demoGithubClientId: source.RCG_DEMO_GITHUB_CLIENT_ID }),
    ...(source.RCG_DEMO_GITHUB_CLIENT_SECRET === undefined
      ? {}
      : { demoGithubClientSecret: source.RCG_DEMO_GITHUB_CLIENT_SECRET }),
    ...(source.RCG_DEMO_HASH_PEPPER === undefined
      ? {}
      : { demoHashPepper: source.RCG_DEMO_HASH_PEPPER }),
    ...(source.RCG_DEMO_TENANT_ID === undefined
      ? {}
      : { demoTenantId: source.RCG_DEMO_TENANT_ID }),
    demoModel: source.RCG_DEMO_MODEL ?? 'rax/fast',
    demoKeyTtlMs: parseInteger(source.RCG_DEMO_KEY_TTL_MS, 300_000),
    demoAccountMinimumAgeDays: parseInteger(
      source.RCG_DEMO_ACCOUNT_MINIMUM_AGE_DAYS,
      7,
    ),
    demoAccountCooldownMs: parseInteger(
      source.RCG_DEMO_ACCOUNT_COOLDOWN_MS,
      86_400_000,
    ),
    demoMaximumDailyClaims: parseInteger(
      source.RCG_DEMO_MAXIMUM_DAILY_CLAIMS,
      50,
    ),
    demoRequestsPerMinute: parseInteger(source.RCG_DEMO_REQUESTS_PER_MINUTE, 2),
    demoMaxRequestTokens: parseInteger(
      source.RCG_DEMO_MAX_REQUEST_TOKENS,
      2_048,
    ),
    demoMaxOutputTokens: parseInteger(source.RCG_DEMO_MAX_OUTPUT_TOKENS, 128),
    serviceVersion: source.RCG_SERVICE_VERSION ?? '0.0.0',
    commitSha: source.RCG_COMMIT_SHA ?? 'unknown',
  };

  const issues = [...Value.Errors(RuntimeConfigSchema, candidate)].map(
    (error) => schemaIssueToSafeMessage(error.path),
  );

  if (
    typeof candidate.databaseUrl === 'string' &&
    !isUrlWithProtocol(candidate.databaseUrl, ['postgres:', 'postgresql:'])
  ) {
    issues.push('RCG_DATABASE_URL must be a PostgreSQL URL');
  }

  if (
    candidate.redisUrl !== undefined &&
    !isUrlWithProtocol(candidate.redisUrl, ['redis:', 'rediss:'])
  ) {
    issues.push('RCG_REDIS_URL must be a Redis URL');
  }

  if (
    candidate.otlpEndpoint !== undefined &&
    !isUrlWithProtocol(candidate.otlpEndpoint, ['http:', 'https:'])
  ) {
    issues.push('OTEL_EXPORTER_OTLP_ENDPOINT must be an HTTP(S) URL');
  }

  if (candidate.connectTimeoutMs >= candidate.totalTimeoutMs) {
    issues.push(
      'RCG_CONNECT_TIMEOUT_MS must be less than RCG_TOTAL_TIMEOUT_MS',
    );
  }

  if (/\s/.test(candidate.host)) {
    issues.push('RCG_HOST is invalid');
  }

  if (candidate.environment === 'production' && candidate.trustProxy) {
    issues.push(
      'RCG_TRUST_PROXY=true is not allowed in production; use explicit proxy CIDRs',
    );
  }
  if (candidate.trustProxyCidrs !== undefined) {
    if (
      candidate.trustProxy ||
      !candidate.trustProxyCidrs.every(isExplicitProxyCidr)
    ) {
      issues.push(
        'RCG_TRUST_PROXY_CIDRS must contain explicit nonzero IP prefixes and cannot be combined with RCG_TRUST_PROXY=true',
      );
    }
  }

  if (
    candidate.environment === 'production' &&
    candidate.redisUrl === undefined
  ) {
    issues.push(
      'RCG_REDIS_URL is required in production for distributed limits',
    );
  }

  if (candidate.adminEnabled) {
    if (candidate.adminOrigin === undefined) {
      issues.push(
        'RCG_ADMIN_ORIGIN is required when the admin console is enabled',
      );
    } else if (!isUrlWithProtocol(candidate.adminOrigin, ['http:', 'https:'])) {
      issues.push('RCG_ADMIN_ORIGIN must be an HTTP(S) origin');
    } else {
      const origin = new URL(candidate.adminOrigin);
      if (origin.origin !== candidate.adminOrigin || origin.pathname !== '/') {
        issues.push('RCG_ADMIN_ORIGIN must contain only scheme and authority');
      }
      if (
        candidate.environment === 'production' &&
        origin.protocol !== 'https:'
      ) {
        issues.push('RCG_ADMIN_ORIGIN must use HTTPS in production');
      }
    }
    if (candidate.adminSessionPepper === undefined) {
      issues.push(
        'RCG_ADMIN_SESSION_PEPPER is required when the admin console is enabled',
      );
    }
  }

  if (candidate.consoleEnabled) {
    if (candidate.consoleOrigin === undefined) {
      issues.push(
        'RCG_CONSOLE_ORIGIN is required when the customer console is enabled',
      );
    } else if (
      !isUrlWithProtocol(candidate.consoleOrigin, ['http:', 'https:'])
    ) {
      issues.push('RCG_CONSOLE_ORIGIN must be an HTTP(S) origin');
    } else {
      const origin = new URL(candidate.consoleOrigin);
      if (
        origin.origin !== candidate.consoleOrigin ||
        origin.pathname !== '/'
      ) {
        issues.push(
          'RCG_CONSOLE_ORIGIN must contain only scheme and authority',
        );
      }
      if (
        candidate.environment === 'production' &&
        origin.protocol !== 'https:'
      ) {
        issues.push('RCG_CONSOLE_ORIGIN must use HTTPS in production');
      }
    }
    if (candidate.consoleSessionPepper === undefined) {
      issues.push(
        'RCG_CONSOLE_SESSION_PEPPER is required when the customer console is enabled',
      );
    }
    if (candidate.consoleMailFrom === undefined) {
      issues.push(
        'RCG_CONSOLE_MAIL_FROM is required when the customer console is enabled',
      );
    }
    if (candidate.consoleResendApiKey === undefined) {
      issues.push(
        'RCG_CONSOLE_RESEND_API_KEY is required when the customer console is enabled',
      );
    }
  } else if (candidate.consoleRegistrationEnabled) {
    issues.push(
      'RCG_CONSOLE_ENABLED must be true when public registration is enabled',
    );
  }

  if (
    candidate.officeTrialEnabled &&
    (!candidate.consoleEnabled || candidate.officePilotTenantId !== undefined)
  ) {
    issues.push(
      'RCG_OFFICE_TRIAL_ENABLED requires a Console without RCG_OFFICE_PILOT_TENANT_ID',
    );
  }
  if (
    candidate.officeTrialEnabled &&
    (candidate.environment === 'staging' ||
      candidate.environment === 'production') &&
    (candidate.consoleOrigin?.startsWith('https://') !== true ||
      candidate.redisUrl === undefined ||
      candidate.officeTrialModel === undefined ||
      candidate.officeTelegramUsername === undefined ||
      candidate.officeTelegramWebhookSecret === undefined)
  ) {
    issues.push(
      'Hosted RCG_OFFICE_TRIAL_ENABLED requires HTTPS Console, Redis, RCG_OFFICE_TRIAL_MODEL, and Telegram configuration',
    );
  }
  if (
    candidate.officeTrialModel !== undefined &&
    !candidate.officeTrialEnabled
  ) {
    issues.push('RCG_OFFICE_TRIAL_MODEL requires RCG_OFFICE_TRIAL_ENABLED');
  }
  if (
    candidate.officeMailWatchEnabled &&
    (!candidate.officeGmailEnabled ||
      !candidate.officeBackgroundTasksEnabled ||
      !candidate.officeTaskTelegramToken ||
      !candidate.officeTelegramUsername)
  )
    issues.push(
      'RCG_OFFICE_MAIL_WATCH_ENABLED requires scoped Gmail, background tasks and Telegram notifications',
    );
  if (
    candidate.officeGmailEnabled &&
    (!candidate.officeConversationEnabled ||
      !candidate.officeConversationTenantId ||
      !candidate.consoleOrigin?.startsWith('https://') ||
      !candidate.officeGmailClientId ||
      !candidate.officeGmailClientSecret ||
      !candidate.officeGmailKey ||
      [
        candidate.officeTaskKey,
        candidate.officeChatHistoryKey,
        candidate.consoleSessionPepper,
        candidate.keyHashPepper,
        candidate.officeGmailClientSecret,
        candidate.masterKey,
      ].includes(candidate.officeGmailKey))
  )
    issues.push(
      'RCG_OFFICE_GMAIL_ENABLED requires scoped Office conversation, HTTPS, OAuth credentials and an independent RCG_OFFICE_GMAIL_KEY',
    );
  if (
    candidate.officeTelegramChatEnabled &&
    (!candidate.officeChatHistoryEnabled ||
      !candidate.officeTelegramUsername ||
      !candidate.officeTelegramWebhookSecret)
  )
    issues.push(
      'RCG_OFFICE_TELEGRAM_CHAT_ENABLED requires scoped history and a Telegram webhook',
    );
  if (
    candidate.officeChatHistoryEnabled &&
    (!candidate.officeConversationEnabled ||
      candidate.officeChatHistoryKey === undefined ||
      candidate.officeConversationTenantId === undefined ||
      candidate.officeChatHistoryKey === candidate.officeTaskKey ||
      candidate.officeChatHistoryKey === candidate.consoleSessionPepper)
  ) {
    issues.push(
      'RCG_OFFICE_CHAT_HISTORY_ENABLED requires an enabled Office conversation, an independent RCG_OFFICE_CHAT_HISTORY_KEY, and a single RCG_OFFICE_CONVERSATION_TENANT_ID',
    );
  }
  if (
    candidate.officeBackgroundTasksEnabled &&
    (!candidate.officeConversationEnabled ||
      candidate.officeTaskKey === undefined ||
      candidate.officeConversationTenantId === undefined)
  )
    issues.push(
      'RCG_OFFICE_BACKGROUND_TASKS_ENABLED requires an enabled Office conversation, an independent RCG_OFFICE_TASK_KEY, and a single RCG_OFFICE_CONVERSATION_TENANT_ID',
    );
  if (
    candidate.officeBackgroundTasksEnabled &&
    candidate.officeTaskTelegramToken !== undefined &&
    !candidate.consoleOrigin?.startsWith('https://')
  )
    issues.push('Background Office Telegram requires an HTTPS Console origin');
  if (
    candidate.officeWorkflowEnabled &&
    (!candidate.officeBackgroundTasksEnabled ||
      !candidate.officeConversationEnabled)
  )
    issues.push(
      'RCG_OFFICE_WORKFLOW_ENABLED requires explicit Office conversation and background task opt-in',
    );

  if (
    candidate.officeConversationEnabled &&
    (!candidate.officeTrialEnabled || candidate.officeTrialModel === undefined)
  ) {
    issues.push(
      'RCG_OFFICE_CONVERSATION_ENABLED requires an Office trial model',
    );
  }
  if (
    candidate.officeGroupConnector !== undefined &&
    (!candidate.officeConversationEnabled ||
      !candidate.consoleOrigin?.startsWith('https://'))
  ) {
    issues.push(
      'Office group chat requires an enabled Office conversation and HTTPS Console origin',
    );
  }
  if (
    (candidate.environment === 'staging' ||
      candidate.environment === 'production') &&
    candidate.officeConversationEnabled &&
    candidate.officeConversationTenantId === undefined
  ) {
    issues.push(
      'Hosted Office conversation requires RCG_OFFICE_CONVERSATION_TENANT_ID',
    );
  }
  if (
    candidate.officeConversationTenantId !== undefined &&
    candidate.officeGroupConnector !== undefined &&
    candidate.officeGroupConnector.tenantId !==
      candidate.officeConversationTenantId
  ) {
    issues.push(
      'Office group chat tenant must match the enabled conversation tenant',
    );
  }
  const hostedOffice =
    candidate.environment === 'staging' ||
    candidate.environment === 'production';
  if (
    candidate.officeMaterialsEnabled &&
    (!candidate.officeTrialEnabled ||
      (hostedOffice && candidate.officeHostedMaterialsTenantId === undefined))
  ) {
    issues.push(
      'RCG_OFFICE_MATERIALS_ENABLED requires the Office trial and an explicit single tenant scope on hosted environments',
    );
  }
  if (
    candidate.officeHostedMaterialsTenantId !== undefined &&
    (!hostedOffice || !candidate.officeMaterialsEnabled)
  ) {
    issues.push(
      'RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID requires hosted Office materials',
    );
  }
  if (candidate.officeSemanticEnabled) {
    const url =
      candidate.officeEmbeddingUrl === undefined
        ? null
        : URL.parse(candidate.officeEmbeddingUrl);
    if (
      !candidate.officeMaterialsEnabled ||
      url?.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.search !== '' ||
      url.hash !== '' ||
      !url.pathname.endsWith('/embeddings') ||
      candidate.officeEmbeddingKey === undefined ||
      candidate.officeEmbeddingModel === undefined ||
      candidate.officeEmbeddingDimensions === undefined
    ) {
      issues.push(
        'RCG_OFFICE_SEMANTIC_ENABLED requires Office materials and a credential-free HTTPS embeddings URL, API key, model, and dimensions',
      );
    }
    if (
      hostedOffice &&
      (url?.href !== defaultOfficeEmbeddings.url ||
        candidate.officeEmbeddingModel !== defaultOfficeEmbeddings.model ||
        candidate.officeEmbeddingDimensions !==
          defaultOfficeEmbeddings.dimensions)
    ) {
      issues.push(
        'Hosted RCG_OFFICE_SEMANTIC_ENABLED requires the pinned OpenAI embeddings profile',
      );
    }
  }
  if (
    candidate.officeGroundedAnswersEnabled &&
    (hostedOffice ||
      !candidate.officeSemanticEnabled ||
      candidate.officeTrialModel === undefined)
  ) {
    issues.push(
      'RCG_OFFICE_GROUNDED_ANSWERS_ENABLED requires development/test semantic search and RCG_OFFICE_TRIAL_MODEL',
    );
  }

  if (candidate.officePilotTenantId !== undefined) {
    if (!candidate.consoleEnabled) {
      issues.push(
        'RCG_CONSOLE_ENABLED must be true when the Office pilot is configured',
      );
    }
    if (
      candidate.environment !== 'development' &&
      candidate.environment !== 'test'
    ) {
      issues.push(
        'RCG_OFFICE_PILOT_TENANT_ID is only supported in development or test',
      );
    }
  }

  if (
    candidate.officeTelegramUsername !== undefined ||
    candidate.officeTelegramWebhookSecret !== undefined
  ) {
    if (
      (!candidate.officeTrialEnabled &&
        candidate.officePilotTenantId === undefined) ||
      candidate.officeTelegramUsername === undefined ||
      candidate.officeTelegramWebhookSecret === undefined ||
      candidate.consoleOrigin?.startsWith('https://') !== true
    ) {
      issues.push(
        'Office Telegram requires an Office trial or pilot, RCG_OFFICE_TELEGRAM_USERNAME, RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET, and an HTTPS RCG_CONSOLE_ORIGIN',
      );
    }
  }

  if (
    candidate.officePilotGatewayKey !== undefined ||
    candidate.officePilotModel !== undefined
  ) {
    const prefix =
      candidate.environment === 'development' ? 'rcg_dev_' : 'rcg_test_';
    if (
      candidate.officePilotTenantId === undefined ||
      candidate.officePilotModel === undefined ||
      candidate.officePilotGatewayKey?.startsWith(prefix) !== true
    ) {
      issues.push(
        'Office model execution requires RCG_OFFICE_PILOT_TENANT_ID, RCG_OFFICE_PILOT_MODEL, and an environment-matched RCG_OFFICE_PILOT_GATEWAY_KEY',
      );
    }
  }

  if (candidate.demoEnabled) {
    if (candidate.demoOrigin === undefined) {
      issues.push(
        'RCG_DEMO_ORIGIN is required when the hosted demo is enabled',
      );
    } else if (!isUrlWithProtocol(candidate.demoOrigin, ['http:', 'https:'])) {
      issues.push('RCG_DEMO_ORIGIN must be an HTTP(S) origin');
    } else {
      const origin = new URL(candidate.demoOrigin);
      if (origin.origin !== candidate.demoOrigin || origin.pathname !== '/') {
        issues.push('RCG_DEMO_ORIGIN must contain only scheme and authority');
      }
      if (
        candidate.environment === 'production' &&
        origin.protocol !== 'https:'
      ) {
        issues.push('RCG_DEMO_ORIGIN must use HTTPS in production');
      }
    }
    if (candidate.demoGithubClientId === undefined) {
      issues.push(
        'RCG_DEMO_GITHUB_CLIENT_ID is required when the hosted demo is enabled',
      );
    }
    if (candidate.demoGithubClientSecret === undefined) {
      issues.push(
        'RCG_DEMO_GITHUB_CLIENT_SECRET is required when the hosted demo is enabled',
      );
    }
    if (candidate.demoHashPepper === undefined) {
      issues.push(
        'RCG_DEMO_HASH_PEPPER is required when the hosted demo is enabled',
      );
    }
    if (candidate.demoTenantId === undefined) {
      issues.push(
        'RCG_DEMO_TENANT_ID is required when the hosted demo is enabled',
      );
    }
  }

  if (issues.length > 0 || !Value.Check(RuntimeConfigSchema, candidate)) {
    throw new ConfigValidationError([...new Set(issues)]);
  }

  return candidate;
}

/** Returns secret presence only, suitable for diagnostics. */
export function describeSecretPresence(
  config: RuntimeConfig,
): Readonly<
  Record<
    | 'RCG_KEY_HASH_PEPPER'
    | 'RCG_MASTER_KEY'
    | 'RCG_ADMIN_SESSION_PEPPER'
    | 'RCG_CONSOLE_SESSION_PEPPER'
    | 'RCG_CONSOLE_RESEND_API_KEY'
    | 'RCG_DEMO_GITHUB_CLIENT_SECRET'
    | 'RCG_DEMO_HASH_PEPPER',
    '<set>' | '<unset>'
  >
> {
  return {
    RCG_KEY_HASH_PEPPER: '<set>',
    RCG_MASTER_KEY: config.masterKey === undefined ? '<unset>' : '<set>',
    RCG_ADMIN_SESSION_PEPPER:
      config.adminSessionPepper === undefined ? '<unset>' : '<set>',
    RCG_CONSOLE_SESSION_PEPPER:
      config.consoleSessionPepper === undefined ? '<unset>' : '<set>',
    RCG_CONSOLE_RESEND_API_KEY:
      config.consoleResendApiKey === undefined ? '<unset>' : '<set>',
    RCG_DEMO_GITHUB_CLIENT_SECRET:
      config.demoGithubClientSecret === undefined ? '<unset>' : '<set>',
    RCG_DEMO_HASH_PEPPER:
      config.demoHashPepper === undefined ? '<unset>' : '<set>',
  };
}
