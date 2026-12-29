import { describe, expect, it } from 'vitest';

import {
  ConfigValidationError,
  describeSecretPresence,
  loadConfig,
} from './config.js';

const validEnvironment = {
  RCG_ENVIRONMENT: 'test',
  RCG_DATABASE_URL: 'postgresql://rcg:fake@localhost:5432/compute_gateway',
  RCG_KEY_HASH_PEPPER: 'fake-pepper-with-at-least-32-characters',
} as const;

describe('loadConfig', () => {
  it('loads validated defaults and typed overrides', () => {
    const config = loadConfig({
      ...validEnvironment,
      RCG_PORT: '9090',
      RCG_METRICS_ENABLED: 'false',
      RCG_SERVICE_VERSION: 'v0.1.0',
      RCG_COMMIT_SHA: 'abcdef1234567',
    });

    expect(config.port).toBe(9090);
    expect(config.metricsEnabled).toBe(false);
    expect(config.totalTimeoutMs).toBe(60_000);
    expect(config.connectTimeoutMs).toBe(30_000);
    expect(config.configFile).toBe('/etc/rax-compute-gateway/config.yaml');
    expect(config.serviceVersion).toBe('v0.1.0');
    expect(config.commitSha).toBe('abcdef1234567');
    expect(config.adminEnabled).toBe(false);
    expect(config.consoleEnabled).toBe(false);
    expect(config.demoEnabled).toBe(false);
    expect(config.demoKeyTtlMs).toBe(300_000);
  });

  it('rejects missing required settings without echoing secret values', () => {
    const leakedCandidate = 'must-never-appear-in-an-error';

    expect(() =>
      loadConfig({
        RCG_ENVIRONMENT: 'test',
        RCG_DATABASE_URL: leakedCandidate,
        RCG_KEY_HASH_PEPPER: 'short',
      }),
    ).toThrow(ConfigValidationError);

    try {
      loadConfig({
        RCG_ENVIRONMENT: 'test',
        RCG_DATABASE_URL: leakedCandidate,
        RCG_KEY_HASH_PEPPER: 'short',
      });
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ConfigValidationError);
      expect((error as Error).message).not.toContain(leakedCandidate);
      expect((error as Error).message).not.toContain('short');
    }
  });

  it('enforces timeout ordering and production proxy safety', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_ENVIRONMENT: 'production',
        RCG_TOTAL_TIMEOUT_MS: '5000',
        RCG_CONNECT_TIMEOUT_MS: '5000',
        RCG_TRUST_PROXY: 'true',
      }),
    ).toThrow(/must be less|explicit proxy CIDRs/);
  });

  it('loads explicit proxy CIDRs without allowing trust-all', () => {
    const production = {
      ...validEnvironment,
      RCG_ENVIRONMENT: 'production',
      RCG_REDIS_URL: 'redis://redis:6379',
    };
    expect(
      loadConfig({
        ...production,
        RCG_TRUST_PROXY_CIDRS: '10.249.254.2/32, fd00::8/128',
      }),
    ).toMatchObject({
      trustProxy: false,
      trustProxyCidrs: ['10.249.254.2/32', 'fd00::8/128'],
    });
    expect(() =>
      loadConfig({ ...production, RCG_TRUST_PROXY: 'true' }),
    ).toThrow(/not allowed in production/);
  });

  it.each([
    '',
    '0.0.0.0/0',
    '::/0',
    '10.249.254.2/33',
    'fd00::8/129',
    'localhost/32',
    'fe80::1%en0/128',
    '10.249.254.2/32,',
  ])('rejects malformed or wildcard proxy CIDRs: %j', (cidrs) => {
    expect(() =>
      loadConfig({ ...validEnvironment, RCG_TRUST_PROXY_CIDRS: cidrs }),
    ).toThrow(/RCG_TRUST_PROXY_CIDRS/);
  });

  it('rejects ambiguous explicit and trust-all proxy modes', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_TRUST_PROXY: 'true',
        RCG_TRUST_PROXY_CIDRS: '10.249.254.2/32',
      }),
    ).toThrow(/cannot be combined/);
  });

  it('requires Redis for production distributed controls', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, RCG_ENVIRONMENT: 'production' }),
    ).toThrow(/RCG_REDIS_URL is required/);

    expect(
      loadConfig({
        ...validEnvironment,
        RCG_ENVIRONMENT: 'production',
        RCG_REDIS_URL: 'rediss://redis.example:6379',
      }).redisUrl,
    ).toBe('rediss://redis.example:6379');
  });

  it('reports only whether secrets are set', () => {
    const config = loadConfig({
      ...validEnvironment,
      RCG_MASTER_KEY: 'fake-master-key-with-at-least-32-characters',
    });

    expect(describeSecretPresence(config)).toEqual({
      RCG_KEY_HASH_PEPPER: '<set>',
      RCG_MASTER_KEY: '<set>',
      RCG_ADMIN_SESSION_PEPPER: '<unset>',
      RCG_CONSOLE_SESSION_PEPPER: '<unset>',
      RCG_CONSOLE_RESEND_API_KEY: '<unset>',
      RCG_DEMO_GITHUB_CLIENT_SECRET: '<unset>',
      RCG_DEMO_HASH_PEPPER: '<unset>',
    });
  });

  it('requires an origin and dedicated pepper when admin is enabled', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, RCG_ADMIN_ENABLED: 'true' }),
    ).toThrow(/RCG_ADMIN_ORIGIN|RCG_ADMIN_SESSION_PEPPER/);

    expect(
      loadConfig({
        ...validEnvironment,
        RCG_ADMIN_ENABLED: 'true',
        RCG_ADMIN_ORIGIN: 'http://localhost:8080',
        RCG_ADMIN_SESSION_PEPPER:
          'fake-admin-session-pepper-with-at-least-32-characters',
      }).adminEnabled,
    ).toBe(true);
  });

  it('requires HTTPS for a production admin origin', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_ENVIRONMENT: 'production',
        RCG_REDIS_URL: 'redis://redis:6379',
        RCG_ADMIN_ENABLED: 'true',
        RCG_ADMIN_ORIGIN: 'http://admin.example.com',
        RCG_ADMIN_SESSION_PEPPER:
          'fake-admin-session-pepper-with-at-least-32-characters',
      }),
    ).toThrow(/must use HTTPS/);
  });

  it('requires isolated origin, session, and mail configuration for the customer console', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, RCG_CONSOLE_ENABLED: 'true' }),
    ).toThrow(/RCG_CONSOLE_ORIGIN|RCG_CONSOLE_SESSION_PEPPER/);

    const config = loadConfig({
      ...validEnvironment,
      RCG_CONSOLE_ENABLED: 'true',
      RCG_CONSOLE_ORIGIN: 'http://localhost:8080',
      RCG_CONSOLE_SESSION_PEPPER:
        'fake-console-session-pepper-with-at-least-32-characters',
      RCG_CONSOLE_MAIL_FROM: 'RAX <console@example.com>',
      RCG_CONSOLE_RESEND_API_KEY: 'fake-resend-key',
      RCG_CONSOLE_REGISTRATION_ENABLED: 'true',
    });
    expect(config.consoleEnabled).toBe(true);
    expect(config.consoleRegistrationEnabled).toBe(true);
    expect(describeSecretPresence(config)).toMatchObject({
      RCG_CONSOLE_SESSION_PEPPER: '<set>',
      RCG_CONSOLE_RESEND_API_KEY: '<set>',
    });
  });

  it('requires HTTPS for a production customer console origin', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_ENVIRONMENT: 'production',
        RCG_REDIS_URL: 'redis://redis:6379',
        RCG_CONSOLE_ENABLED: 'true',
        RCG_CONSOLE_ORIGIN: 'http://gateway.example.com',
        RCG_CONSOLE_SESSION_PEPPER:
          'fake-console-session-pepper-with-at-least-32-characters',
        RCG_CONSOLE_MAIL_FROM: 'RAX <console@example.com>',
        RCG_CONSOLE_RESEND_API_KEY: 'fake-resend-key',
      }),
    ).toThrow(/RCG_CONSOLE_ORIGIN must use HTTPS/);
  });

  it('restricts the invited Office pilot tenant to an enabled local Console', () => {
    const invitation = '00000000-0000-4000-8000-000000000002';
    expect(loadConfig(validEnvironment).officePilotTenantId).toBeUndefined();
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_OFFICE_PILOT_TENANT_ID: invitation,
      }),
    ).toThrow(/RCG_CONSOLE_ENABLED/);
    const local = {
      ...validEnvironment,
      RCG_CONSOLE_ENABLED: 'true',
      RCG_CONSOLE_ORIGIN: 'https://gateway.example.com',
      RCG_CONSOLE_SESSION_PEPPER:
        'fake-console-session-pepper-with-at-least-32-characters',
      RCG_CONSOLE_MAIL_FROM: 'RAX <console@example.com>',
      RCG_CONSOLE_RESEND_API_KEY: 'fake-resend-key',
      RCG_OFFICE_PILOT_TENANT_ID: invitation,
    };
    expect(loadConfig(local).officePilotTenantId).toBe(invitation);
    const trial = {
      ...local,
      RCG_OFFICE_PILOT_TENANT_ID: undefined,
      RCG_OFFICE_TRIAL_ENABLED: 'true',
      RCG_OFFICE_TRIAL_MODEL: 'rax/fast',
    };
    expect(loadConfig(trial).officeTrialEnabled).toBe(true);
    expect(loadConfig(trial).officeMaterialsEnabled).toBe(false);
    expect(
      loadConfig({ ...trial, RCG_OFFICE_MATERIALS_ENABLED: 'true' })
        .officeMaterialsEnabled,
    ).toBe(true);
    expect(() =>
      loadConfig({ ...local, RCG_OFFICE_MATERIALS_ENABLED: 'true' }),
    ).toThrow(/RCG_OFFICE_MATERIALS_ENABLED/);
    expect(() =>
      loadConfig({ ...trial, RCG_OFFICE_TRIAL_ENABLED: 'false' }),
    ).toThrow(/RCG_OFFICE_TRIAL_MODEL/);
    expect(() =>
      loadConfig({
        ...trial,
        RCG_ENVIRONMENT: 'production',
        RCG_REDIS_URL: 'redis://redis:6379',
      }),
    ).toThrow(/RCG_OFFICE_TRIAL_ENABLED/);
    const hostedTrial = {
      ...trial,
      RCG_ENVIRONMENT: 'production',
      RCG_REDIS_URL: 'rediss://redis.example.test:6379',
      RCG_OFFICE_TELEGRAM_USERNAME: 'RaxExampleBot',
      RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET:
        'fake-high-entropy-value-for-hosted-trial-tests',
    };
    const hosted = loadConfig(hostedTrial);
    expect(hosted.officeTrialEnabled).toBe(true);
    expect(hosted.officeBackgroundTasksEnabled).toBe(false);
    expect(hosted.officeChatHistoryEnabled).toBe(false);
    const hostedBackground = {
      ...hostedTrial,
      RCG_OFFICE_CONVERSATION_ENABLED: 'true',
      RCG_OFFICE_CONVERSATION_TENANT_ID: invitation,
      RCG_OFFICE_BACKGROUND_TASKS_ENABLED: 'true',
      RCG_OFFICE_TASK_KEY: Buffer.alloc(32, 7).toString('base64url'),
    };
    expect(loadConfig(hostedBackground).officeBackgroundTasksEnabled).toBe(
      true,
    );
    const hostedChat = {
      ...hostedBackground,
      RCG_OFFICE_CHAT_HISTORY_ENABLED: 'true',
      RCG_OFFICE_CHAT_HISTORY_KEY: Buffer.alloc(32, 8).toString('base64url'),
    };
    expect(loadConfig(hostedChat).officeChatHistoryEnabled).toBe(true);
    expect(loadConfig(hostedChat).officeTelegramChatEnabled).toBe(false);
    expect(
      loadConfig({ ...hostedChat, RCG_OFFICE_TELEGRAM_CHAT_ENABLED: 'true' })
        .officeTelegramChatEnabled,
    ).toBe(true);
    expect(() =>
      loadConfig({
        ...hostedBackground,
        RCG_OFFICE_TELEGRAM_CHAT_ENABLED: 'true',
      }),
    ).toThrow(/TELEGRAM_CHAT/);
    expect(hosted.officeGmailEnabled).toBe(false);
    const gmail = {
      ...hostedChat,
      RCG_OFFICE_GMAIL_ENABLED: 'true',
      RCG_OFFICE_GMAIL_CLIENT_ID: 'test.apps.googleusercontent.com',
      RCG_OFFICE_GMAIL_CLIENT_SECRET: 'synthetic-test-only',
      RCG_OFFICE_GMAIL_KEY: Buffer.alloc(32, 17).toString('base64url'),
    };
    expect(loadConfig(gmail).officeGmailEnabled).toBe(true);
    expect(loadConfig(gmail).officeMailWatchEnabled).toBe(false);
    const watch = { ...gmail, RCG_OFFICE_MAIL_WATCH_ENABLED: 'true' };
    expect(() => loadConfig(watch)).toThrow(/RCG_OFFICE_MAIL_WATCH_ENABLED/);
    expect(
      loadConfig({
        ...watch,
        RCG_OFFICE_TASK_TELEGRAM_TOKEN: '000000:synthetic_test_token_not_real',
      }).officeMailWatchEnabled,
    ).toBe(true);
    for (const changes of [
      { RCG_OFFICE_GMAIL_CLIENT_SECRET: undefined },
      { RCG_OFFICE_GMAIL_CLIENT_ID: 'unexpected' },
      { RCG_OFFICE_GMAIL_KEY: hostedChat.RCG_OFFICE_TASK_KEY },
      { RCG_OFFICE_GMAIL_KEY: hostedChat.RCG_OFFICE_CHAT_HISTORY_KEY },
      { RCG_OFFICE_CONVERSATION_TENANT_ID: undefined },
    ]) {
      expect(() => loadConfig({ ...gmail, ...changes })).toThrow(
        /RCG_OFFICE_GMAIL/,
      );
    }
    for (const missing of [
      { RCG_OFFICE_CHAT_HISTORY_KEY: undefined },
      { RCG_OFFICE_CHAT_HISTORY_KEY: hostedBackground.RCG_OFFICE_TASK_KEY },
      { RCG_OFFICE_CONVERSATION_TENANT_ID: undefined },
    ])
      expect(() => loadConfig({ ...hostedChat, ...missing })).toThrow(
        /RCG_OFFICE_CHAT_HISTORY_ENABLED/,
      );
    for (const missing of [
      { RCG_OFFICE_CONVERSATION_ENABLED: 'false' },
      { RCG_OFFICE_CONVERSATION_TENANT_ID: undefined },
      { RCG_OFFICE_TASK_KEY: undefined },
    ])
      expect(() => loadConfig({ ...hostedBackground, ...missing })).toThrow(
        /RCG_OFFICE_BACKGROUND_TASKS_ENABLED/,
      );
    expect(() =>
      loadConfig({ ...hostedTrial, RCG_OFFICE_MATERIALS_ENABLED: 'true' }),
    ).toThrow(/RCG_OFFICE_MATERIALS_ENABLED/);
    expect(hosted.consoleRegistrationEnabled).toBe(false);
    const hostedMaterials = {
      ...hostedTrial,
      RCG_OFFICE_MATERIALS_ENABLED: 'true',
      RCG_OFFICE_HOSTED_MATERIALS_TENANT_ID: invitation,
      RCG_OFFICE_SEMANTIC_ENABLED: 'true',
      RCG_OFFICE_EMBEDDING_API_KEY: 'fixture',
    };
    expect(loadConfig(hostedMaterials)).toMatchObject({
      officeHostedMaterialsTenantId: invitation,
      officeSemanticEnabled: true,
      officeEmbeddingModel: 'text-embedding-3-small',
    });
    expect(() =>
      loadConfig({
        ...hostedMaterials,
        RCG_OFFICE_EMBEDDING_DIMENSIONS: '256',
      }),
    ).toThrow(/pinned OpenAI embeddings profile/);
    expect(() =>
      loadConfig({
        ...hostedMaterials,
        RCG_OFFICE_GROUNDED_ANSWERS_ENABLED: 'true',
      }),
    ).toThrow(/RCG_OFFICE_GROUNDED_ANSWERS_ENABLED/);
    const connector = {
      ...hostedTrial,
      RCG_OFFICE_CONVERSATION_ENABLED: 'true',
      RCG_OFFICE_CONVERSATION_TENANT_ID: invitation,
      RCG_OFFICE_GROUP_TENANT_ID: invitation,
      RCG_OFFICE_GROUP_ROOM_ID: 'acceptance-room',
      RCG_OFFICE_GROUP_KEY_SHA256: 'a'.repeat(64),
    };
    expect(loadConfig(connector).officeGroupConnector).toMatchObject({
      tenantId: invitation,
      roomId: 'acceptance-room',
    });
    expect(() =>
      loadConfig({
        ...connector,
        RCG_OFFICE_CONVERSATION_TENANT_ID: undefined,
      }),
    ).toThrow(/RCG_OFFICE_CONVERSATION_TENANT_ID/);
    expect(() =>
      loadConfig({ ...connector, RCG_OFFICE_CONVERSATION_ENABLED: 'false' }),
    ).toThrow(/Office group chat requires/);
    expect(() =>
      loadConfig({ ...connector, RCG_OFFICE_GROUP_KEY_SHA256: undefined }),
    ).toThrow(/RCG_OFFICE_GROUP/);
    const semantic = {
      ...trial,
      RCG_OFFICE_MATERIALS_ENABLED: 'true',
      RCG_OFFICE_SEMANTIC_ENABLED: 'true',
      RCG_OFFICE_EMBEDDING_URL: 'https://embed.example.test/v1/embeddings',
      RCG_OFFICE_EMBEDDING_API_KEY: 'fixture',
      RCG_OFFICE_EMBEDDING_MODEL: 'fixture-v1',
      RCG_OFFICE_EMBEDDING_DIMENSIONS: '2',
    };
    expect(loadConfig(semantic)).toMatchObject({
      officeSemanticEnabled: true,
      officeEmbeddingDimensions: 2,
    });
    const defaults = {
      ...semantic,
      RCG_OFFICE_EMBEDDING_URL: undefined,
      RCG_OFFICE_EMBEDDING_MODEL: undefined,
      RCG_OFFICE_EMBEDDING_DIMENSIONS: undefined,
    };
    expect(loadConfig(defaults)).toMatchObject({
      officeEmbeddingUrl: 'https://api.openai.com/v1/embeddings',
      officeEmbeddingModel: 'text-embedding-3-small',
      officeEmbeddingDimensions: 1_536,
    });
    expect(() =>
      loadConfig({ ...defaults, RCG_OFFICE_EMBEDDING_MODEL: 'fixture-v1' }),
    ).toThrow(/RCG_OFFICE_SEMANTIC_ENABLED/);
    expect(() =>
      loadConfig({
        ...defaults,
        RCG_OFFICE_EMBEDDING_URL: semantic.RCG_OFFICE_EMBEDDING_URL,
      }),
    ).toThrow(/RCG_OFFICE_SEMANTIC_ENABLED/);
    expect(loadConfig(semantic).officeGroundedAnswersEnabled).toBe(false);
    expect(
      loadConfig({ ...semantic, RCG_OFFICE_GROUNDED_ANSWERS_ENABLED: 'true' })
        .officeGroundedAnswersEnabled,
    ).toBe(true);
    expect(() =>
      loadConfig({
        ...semantic,
        RCG_OFFICE_SEMANTIC_ENABLED: 'false',
        RCG_OFFICE_GROUNDED_ANSWERS_ENABLED: 'true',
      }),
    ).toThrow(/RCG_OFFICE_GROUNDED_ANSWERS_ENABLED/);
    expect(() =>
      loadConfig({
        ...semantic,
        RCG_OFFICE_EMBEDDING_URL:
          'https://embed.example.test/v1/embeddings?secret=fixture',
      }),
    ).toThrow(/RCG_OFFICE_SEMANTIC_ENABLED/);
    expect(() =>
      loadConfig({ ...semantic, RCG_OFFICE_MATERIALS_ENABLED: 'false' }),
    ).toThrow(/RCG_OFFICE_SEMANTIC_ENABLED/);
    expect(() =>
      loadConfig({
        ...hostedTrial,
        RCG_ENVIRONMENT: 'staging',
        RCG_OFFICE_TRIAL_MODEL: undefined,
      }),
    ).toThrow(/RCG_OFFICE_TRIAL_MODEL/);
    const modelSettings = {
      ...local,
      RCG_OFFICE_PILOT_MODEL: 'rax/fast',
      RCG_OFFICE_PILOT_GATEWAY_KEY: `rcg_test_local123_${'A'.repeat(43)}`,
    };
    expect(loadConfig(modelSettings).officePilotModel).toBe('rax/fast');
    expect(() =>
      loadConfig({
        ...modelSettings,
        RCG_ENVIRONMENT: 'development',
      }),
    ).toThrow(/environment-matched RCG_OFFICE_PILOT_GATEWAY_KEY/);
    expect(() =>
      loadConfig({ ...modelSettings, RCG_OFFICE_PILOT_GATEWAY_KEY: undefined }),
    ).toThrow(/RCG_OFFICE_PILOT_GATEWAY_KEY/);
    expect(() =>
      loadConfig({ ...local, RCG_OFFICE_TELEGRAM_USERNAME: 'RaxExampleBot' }),
    ).toThrow(/RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET/);
    const telegram = {
      ...local,
      RCG_OFFICE_TELEGRAM_USERNAME: 'RaxExampleBot',
      RCG_OFFICE_TELEGRAM_WEBHOOK_SECRET:
        'fake-high-entropy-value-for-config-tests',
    };
    expect(loadConfig(telegram).officeTelegramUsername).toBe('RaxExampleBot');
    expect(() =>
      loadConfig({
        ...telegram,
        RCG_CONSOLE_ORIGIN: 'http://localhost:8080',
      }),
    ).toThrow(/HTTPS RCG_CONSOLE_ORIGIN/);
    expect(() =>
      loadConfig({ ...local, RCG_OFFICE_PILOT_TENANT_ID: 'not-a-uuid' }),
    ).toThrow(/RCG_OFFICE_PILOT_TENANT_ID/);
    for (const environment of ['production', 'staging']) {
      expect(() =>
        loadConfig({
          ...local,
          RCG_ENVIRONMENT: environment,
          RCG_REDIS_URL: 'redis://redis:6379',
        }),
      ).toThrow(/only supported in development or test/);
    }
  });

  it('requires complete isolated configuration when the hosted demo is enabled', () => {
    expect(() =>
      loadConfig({ ...validEnvironment, RCG_DEMO_ENABLED: 'true' }),
    ).toThrow(/RCG_DEMO_ORIGIN|RCG_DEMO_GITHUB_CLIENT_ID/);

    const config = loadConfig({
      ...validEnvironment,
      RCG_DEMO_ENABLED: 'true',
      RCG_DEMO_ORIGIN: 'http://localhost:8080',
      RCG_DEMO_GITHUB_CLIENT_ID: 'github-client',
      RCG_DEMO_GITHUB_CLIENT_SECRET: 'github-secret',
      RCG_DEMO_HASH_PEPPER: 'demo-hash-pepper-with-at-least-32-characters',
      RCG_DEMO_TENANT_ID: '123e4567-e89b-42d3-a456-426614174000',
    });

    expect(config).toMatchObject({
      demoEnabled: true,
      demoModel: 'rax/fast',
      demoMaximumDailyClaims: 50,
      demoRequestsPerMinute: 2,
      demoMaxRequestTokens: 2_048,
      demoMaxOutputTokens: 128,
    });
    expect(describeSecretPresence(config)).toMatchObject({
      RCG_DEMO_GITHUB_CLIENT_SECRET: '<set>',
      RCG_DEMO_HASH_PEPPER: '<set>',
    });
  });

  it('requires HTTPS for the production hosted-demo origin', () => {
    expect(() =>
      loadConfig({
        ...validEnvironment,
        RCG_ENVIRONMENT: 'production',
        RCG_REDIS_URL: 'redis://redis:6379',
        RCG_DEMO_ENABLED: 'true',
        RCG_DEMO_ORIGIN: 'http://api.example.com',
        RCG_DEMO_GITHUB_CLIENT_ID: 'github-client',
        RCG_DEMO_GITHUB_CLIENT_SECRET: 'github-secret',
        RCG_DEMO_HASH_PEPPER: 'demo-hash-pepper-with-at-least-32-characters',
        RCG_DEMO_TENANT_ID: '123e4567-e89b-42d3-a456-426614174000',
      }),
    ).toThrow(/RCG_DEMO_ORIGIN must use HTTPS/);
  });
});
