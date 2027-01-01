import { readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { zipSync } from 'fflate';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  officeTrialPlanCode,
  type OfficeTrialBindingRepository,
  type TenantId,
} from '@rax-digital/domain';

import {
  BusinessInquiryRequestSchema,
  CustomerApiKeyCreateRequestSchema,
  CustomerApiKeyPathSchema,
  CustomerEmailRequestSchema,
  CustomerLoginRequestSchema,
  CustomerPasswordResetRequestSchema,
  CustomerRegistrationRequestSchema,
  CustomerTokenRequestSchema,
  type BusinessInquiryRequest,
  type CustomerApiKeyCreateRequest,
  type CustomerApiKeyPath,
  type CustomerEmailRequest,
  type CustomerLoginRequest,
  type CustomerPasswordResetRequest,
  type CustomerRegistrationRequest,
  type CustomerTokenRequest,
} from '@rax-digital/api-contract';
import {
  CustomerInputError,
  type CustomerConsoleService,
  type CustomerPrincipal,
  type OfficeMaterialsService,
  type OfficeGroundedAnswers,
  type OfficeSemanticService,
  type OfficePilot,
} from '@rax-digital/application';

import { registerOfficeRoutes } from './office-routes.js';
import { registerOfficeGmail } from './office-gmail-routes.js';
import { registerPricing } from './pricing-routes.js';
import type { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const sessionCookieName = '__Host-rcg_customer_session';
const consoleCsp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');
const siteCsp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const consoleApiRateLimit = {
  max: 180,
  timeWindow: '1 minute',
  groupId: 'customer-console-api',
} as const;
const loginRateLimit = {
  max: 20,
  timeWindow: '1 minute',
  groupId: 'customer-login',
  hook: 'preValidation',
  keyGenerator: anonymousIdentityKey,
} as const;
const publicMutationRateLimit = {
  max: 5,
  timeWindow: '1 hour',
  groupId: 'customer-public-mutation',
  hook: 'preValidation',
  keyGenerator: anonymousIdentityKey,
} as const;
const registrationRateLimit = {
  max: 5,
  timeWindow: '1 hour',
  groupId: 'customer-registration-source',
} as const;

function anonymousIdentityKey(request: FastifyRequest): string {
  const body = request.body;
  if (typeof body === 'object' && body !== null) {
    const record = body as Readonly<Record<string, unknown>>;
    const identity =
      typeof record.email === 'string'
        ? record.email.trim().toLowerCase()
        : typeof record.token === 'string'
          ? record.token
          : undefined;
    if (identity !== undefined && identity !== '') {
      return createHash('sha256').update(identity, 'utf8').digest('hex');
    }
  }
  return request.ip;
}

export type CustomerRouteService = Pick<
  CustomerConsoleService,
  | 'authenticate'
  | 'authorizeMutation'
  | 'createApiKey'
  | 'createBusinessInquiry'
  | 'dashboard'
  | 'login'
  | 'logout'
  | 'register'
  | 'requestPasswordReset'
  | 'resendVerification'
  | 'resetPassword'
  | 'revokeApiKey'
  | 'verifyEmail'
>;

export interface CustomerRouteDependencies {
  readonly placement?: import('@rax-digital/application').Operations['placement'];
  readonly service: CustomerRouteService;
  readonly origin: string;
  readonly sessionTtlMs: number;
  readonly registrationEnabled: boolean;
  readonly office?: OfficePilot;
  readonly officeTrial?: OfficeTrialWorkspaces;
  readonly officeGmail?: import('@rax-digital/application').OfficeGmail;
  readonly mailWatches?: import('@rax-digital/application').OfficeMailWatches;
  readonly officeConversation?: import('@rax-digital/application').OfficeConversation;
  readonly officeChatHistory?: import('@rax-digital/application').OfficeChatHistory;
  readonly telegramChat?: import('@rax-digital/application').OfficeTelegramChat;
  readonly officeChatRetention?: Pick<
    import('@rax-digital/domain').OfficeChatHistoryRepository,
    'purgeExpired'
  >;
  readonly officeTasks?: import('@rax-digital/application').OfficeTasks;
  readonly officeConversationTenant?: TenantId;
  readonly officeGroupConnector?: import('./office-conversation-routes.js').OfficeGroupConnector;
  readonly officeMaterials?: OfficeMaterialsService;
  readonly officeHostedMaterialsTenant?: TenantId;
  readonly officeSemantic?: OfficeSemanticService;
  readonly officeAnswers?: OfficeGroundedAnswers;
  readonly officeTrialBindings?: OfficeTrialBindingRepository;
  readonly officeTelegram?: {
    readonly username: string;
    readonly webhookSecret: string;
  };
}

function usesOfficeEntry(
  request: FastifyRequest,
  dependencies: CustomerRouteDependencies,
): boolean {
  return (
    dependencies.officeTrial !== undefined &&
    new URLSearchParams(request.url.split('?', 2)[1]).get('product') ===
      'office'
  );
}

function officeConsoleHtml(html: string): string {
  return html
    .replace('<html lang="en">', '<html lang="ja" data-product="office">')
    .replace(
      'Customer Console · RAX Compute Gateway',
      'RAX AI Office · お客様ページ',
    )
    .replace('Loading secure console…', '読み込み中…');
}

function apiError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ error: { code, message } });
}

function cookieValue(header: string | undefined): string | null {
  if (header === undefined) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === sessionCookieName) return rest.join('=') || null;
  }
  return null;
}

function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${sessionCookieName}=${token}; Path=/; Max-Age=${String(maxAgeSeconds)}; Secure; HttpOnly; SameSite=Lax`;
}

function clearSessionCookie(): string {
  return `${sessionCookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
}

function checkOrigin(
  request: FastifyRequest,
  reply: FastifyReply,
  expectedOrigin: string,
): boolean {
  if (request.headers.origin === expectedOrigin) return true;
  apiError(reply, 403, 'origin_rejected', 'The request origin is not allowed.');
  return false;
}

async function requirePrincipal(
  request: FastifyRequest,
  reply: FastifyReply,
  service: CustomerRouteService,
  mutation: boolean,
): Promise<CustomerPrincipal | null> {
  const session = cookieValue(request.headers.cookie);
  if (session === null) {
    apiError(reply, 401, 'authentication_required', 'Please sign in.');
    return null;
  }
  const csrf = request.headers['x-rcg-csrf-token'];
  const actor = mutation
    ? await service.authorizeMutation(
        session,
        typeof csrf === 'string' ? csrf : '',
      )
    : await service.authenticate(session);
  if (actor === null) {
    apiError(reply, 401, 'authentication_required', 'Please sign in.');
    return null;
  }
  return actor;
}

function serializePrincipal(value: CustomerPrincipal) {
  return {
    id: value.id,
    tenant_id: value.tenantId,
    email: value.email,
    display_name: value.displayName,
  };
}

function customerInputError(error: CustomerInputError, reply: FastifyReply) {
  switch (error.code) {
    case 'account_exists':
      return apiError(reply, 409, error.code, error.message);
    case 'email_delivery_failed':
      return apiError(reply, 503, error.code, error.message);
    case 'entitlement_unavailable':
      return apiError(reply, 403, error.code, error.message);
    case 'key_limit_reached':
      return apiError(reply, 409, error.code, error.message);
    case 'account_unavailable':
    case 'token_invalid':
      return apiError(reply, 400, error.code, error.message);
  }
}

/** Registers the public product site and customer-only console surface. */
export async function registerCustomerRoutes(
  app: FastifyInstance,
  dependencies: CustomerRouteDependencies,
): Promise<void> {
  const [
    siteHtml,
    officeHtml,
    siteCss,
    officeCss,
    siteJs,
    officePreviewJs,
    officePixelJs,
    privacyHtml,
    serviceHtml,
    consoleHtml,
    consoleCss,
    consoleJs,
  ] = await Promise.all([
    readFile(new URL('../public/site/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/site/ai-office.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/site/app.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/site/ai-office.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/site/app.js', import.meta.url), 'utf8'),
    readFile(
      new URL('../public/site/office-preview.js', import.meta.url),
      'utf8',
    ),
    readFile(
      new URL('../public/console/office-pixel.js', import.meta.url),
      'utf8',
    ),
    readFile(new URL('../public/site/privacy.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/site/service.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/console/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/console/app.css', import.meta.url), 'utf8'),
    readFile(new URL('../public/console/app.js', import.meta.url), 'utf8'),
  ]);

  app.addHook('onSend', async (request, reply) => {
    const [path = ''] = request.url.split('?', 1);
    if (
      path === '/' ||
      path === '/ai-office' ||
      path.startsWith('/site/') ||
      path.startsWith('/legal/')
    ) {
      reply.headers({
        'content-security-policy': siteCsp,
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-resource-policy': 'same-origin',
        'permissions-policy': 'camera=(), geolocation=(), microphone=()',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
      });
    }
    if (path.startsWith('/console')) {
      reply.headers({
        'cache-control': 'no-store',
        'content-security-policy': consoleCsp,
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-resource-policy': 'same-origin',
        'permissions-policy': 'camera=(), geolocation=(), microphone=()',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
      });
    }
  });

  await registerPricing(
    app,
    Boolean(dependencies.officeTrial && dependencies.registrationEnabled),
    Boolean(dependencies.officeTrial),
  );
  app.get('/', async (_request, reply) =>
    reply.type('text/html; charset=utf-8').send(siteHtml),
  );
  app.get('/ai-office', async (_request, reply) => {
    let page = officeHtml;
    if (dependencies.officeTrial !== undefined) {
      page = page.replace(
        '<!-- office-login -->',
        '<a class="button button-small button-quiet office-login" href="/console/login?product=office">ログイン</a>',
      );
      if (dependencies.registrationEnabled) {
        page = page
          .replace(
            '<!-- office-signup -->',
            '<a class="button office-trial-link" href="/console/register?product=office">トライアルに申し込む</a>',
          )
          .replace(
            '<!-- office-trial-status -->',
            '<p class="hero-note office-trial-note">メール確認と承認後、7日間・合計5回までお試しいただけます。</p>',
          );
      } else {
        page = page.replace(
          '<!-- office-trial-status -->',
          '<p class="hero-note office-trial-note">現在、新規申込みは停止中です。このデモは登録なしでお試しいただけます。</p>',
        );
      }
    }
    return reply.type('text/html; charset=utf-8').send(page);
  });
  app.get('/site/app.css', async (_request, reply) =>
    reply.type('text/css; charset=utf-8').send(siteCss),
  );
  app.get('/site/ai-office.css', async (_request, reply) =>
    reply.type('text/css; charset=utf-8').send(officeCss),
  );
  app.get('/site/app.js', async (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').send(siteJs),
  );
  app.get('/site/office-preview.js', async (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').send(officePreviewJs),
  );
  // These are static, licensed renderer assets; the public demo never loads
  // a Console session, a tenant layout, or a live activity endpoint.
  registerPixelAssets('/site');
  app.get('/legal/privacy', async (_request, reply) =>
    reply.type('text/html; charset=utf-8').send(privacyHtml),
  );
  app.get('/legal/service', async (_request, reply) =>
    reply.type('text/html; charset=utf-8').send(serviceHtml),
  );

  app.get('/console', async (_request, reply) =>
    reply.redirect('/console/', 308),
  );
  for (const path of [
    '/console/',
    '/console/login',
    '/console/register',
    '/console/verify',
    '/console/reset-password',
  ]) {
    app.get(path, async (request, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .send(
          usesOfficeEntry(request, dependencies)
            ? officeConsoleHtml(consoleHtml)
            : consoleHtml,
        ),
    );
  }
  app.get('/console/app.css', async (_request, reply) =>
    reply.type('text/css; charset=utf-8').send(consoleCss),
  );
  app.get('/console/app.js', async (_request, reply) =>
    reply.type('text/javascript; charset=utf-8').send(consoleJs),
  );

  const office = dependencies.office;
  if (dependencies.officeTrial !== undefined) {
    const entryJs = await readFile(
      new URL('../public/console/office-entry.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office-entry.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(entryJs),
    );
  }
  if (office !== undefined || dependencies.officeTrial !== undefined) {
    const localeJs = await readFile(
      new URL('../public/console/office-locale.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office-locale.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(localeJs),
    );
    const scheduleJs = await readFile(
      new URL('../public/console/office-schedule.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office-schedule.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(scheduleJs),
    );
    const officeJs = await readFile(
      new URL('../public/console/office.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office', async (request, reply) =>
      reply
        .type('text/html; charset=utf-8')
        .send(
          usesOfficeEntry(request, dependencies)
            ? officeConsoleHtml(consoleHtml)
            : consoleHtml,
        ),
    );
    app.get('/console/office.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(officeJs),
    );
    const browserJs = await readFile(
      new URL('../public/console/office-browser.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office-browser.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(browserJs),
    );
    // Fixed release assets only. Do not assemble archives from request input.
    const browserFiles = await Promise.all(
      [
        'manifest.json',
        'popup.html',
        'popup.js',
        'forms.js',
        'popup.css',
        'receive.js',
      ].map(
        async (name) =>
          [
            name,
            await readFile(
              new URL(
                '../public/console/browser-agent/' + name,
                import.meta.url,
              ),
            ),
          ] as const,
      ),
    );
    const browserZip = Buffer.from(
      zipSync(Object.fromEntries(browserFiles), {
        mtime: new Date(2026, 0, 1),
      }),
    );
    app.get('/console/office-browser.zip', async (_request, reply) =>
      reply
        .header(
          'content-disposition',
          'attachment; filename="rax-office-browser.zip"',
        )
        .type('application/zip')
        .send(browserZip),
    );
    const officeFilesJs = await readFile(
      new URL('../public/console/office-files.js', import.meta.url),
      'utf8',
    );
    app.get('/console/office-files.js', async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(officeFilesJs),
    );
    if (dependencies.officeChatHistory !== undefined) {
      const js = await readFile(
        new URL('../public/console/office-chat-history.js', import.meta.url),
        'utf8',
      );
      app.get('/console/office-chat-history.js', async (_request, reply) =>
        reply.type('text/javascript; charset=utf-8').send(js),
      );
    }
    registerPixelAssets('/console');
    if (dependencies.officeMaterials !== undefined) {
      const materialsJs = await readFile(
        new URL('../public/console/office-materials.js', import.meta.url),
        'utf8',
      );
      app.get('/console/office-materials.js', async (_request, reply) =>
        reply.type('text/javascript; charset=utf-8').send(materialsJs),
      );
    }
    const gmail = dependencies.officeGmail;
    if (gmail && dependencies.officeTrial) {
      const script = await readFile(
        new URL('../public/console/office-gmail.js', import.meta.url),
        'utf8',
      );
      app.get('/console/office-gmail.js', async (_request, reply) =>
        reply.type('text/javascript; charset=utf-8').send(script),
      );
      registerOfficeGmail(
        app,
        gmail,
        async (request, reply, mutation) => {
          if (mutation && !checkOrigin(request, reply, dependencies.origin))
            return null;
          const actor = await requirePrincipal(
            request,
            reply,
            dependencies.service,
            mutation,
          );
          if (!actor) return null;
          const token = cookieValue(request.headers.cookie);
          if (!token || actor.tenantId !== gmail.tenant) {
            apiError(reply, 404, 'office_unavailable', 'Office not available.');
            return null;
          }
          return {
            userId: actor.id,
            tenantId: actor.tenantId,
            sessionHash: createHash('sha256').update(token).digest('hex'),
          };
        },
        dependencies.mailWatches,
      );
    }
    registerOfficeRoutes(app, {
      ...(gmail ? { gmailTenant: gmail.tenant } : {}),
      ...(office === undefined ? {} : { pilot: office }),
      ...(dependencies.officeTrial === undefined
        ? {}
        : { trials: dependencies.officeTrial }),
      ...(dependencies.officeMaterials === undefined
        ? {}
        : { materials: dependencies.officeMaterials }),
      ...(dependencies.officeHostedMaterialsTenant === undefined
        ? {}
        : { hostedMaterialsTenant: dependencies.officeHostedMaterialsTenant }),
      ...(dependencies.officeSemantic === undefined
        ? {}
        : { semantic: dependencies.officeSemantic }),
      ...(dependencies.officeAnswers === undefined
        ? {}
        : { answers: dependencies.officeAnswers }),
      ...(dependencies.officeConversation === undefined
        ? {}
        : { conversation: dependencies.officeConversation }),
      ...(dependencies.officeChatHistory === undefined
        ? {}
        : { chatHistory: dependencies.officeChatHistory }),
      ...(dependencies.telegramChat
        ? { telegramChat: dependencies.telegramChat }
        : {}),
      ...(dependencies.officeChatRetention === undefined
        ? {}
        : { chatRetention: dependencies.officeChatRetention }),
      ...(dependencies.officeTasks === undefined
        ? {}
        : { tasks: dependencies.officeTasks }),
      ...(dependencies.officeConversationTenant === undefined
        ? {}
        : { conversationTenant: dependencies.officeConversationTenant }),
      ...(dependencies.officeGroupConnector === undefined
        ? {}
        : { connector: dependencies.officeGroupConnector }),
      ...(dependencies.officeTrialBindings === undefined
        ? {}
        : { bindings: dependencies.officeTrialBindings }),
      origin: dependencies.origin,
      ...(dependencies.officeTelegram === undefined
        ? {}
        : { telegram: dependencies.officeTelegram }),
      authorize: async (request, reply, mutation) => {
        if (mutation && !checkOrigin(request, reply, dependencies.origin))
          return null;
        const actor = await requirePrincipal(
          request,
          reply,
          dependencies.service,
          mutation,
        );
        if (actor === null || office === undefined) return actor;
        if (await office.canAccess(actor.tenantId)) return actor;
        apiError(
          reply,
          404,
          'office_unavailable',
          'Office pilot not available.',
        );
        return null;
      },
    });
  }

  function registerPixelAssets(prefix: '/site' | '/console') {
    app.get(`${prefix}/office-pixel.js`, async (_request, reply) =>
      reply.type('text/javascript; charset=utf-8').send(officePixelJs),
    );
    const pixelRoot = new URL(
      '../public/console/pixel-agents/',
      import.meta.url,
    );
    app.get(`${prefix}/pixel-agents/engine.js`, async (_request, reply) =>
      reply
        .type('text/javascript; charset=utf-8')
        .send(createReadStream(new URL('engine.js', pixelRoot))),
    );
    app.get(`${prefix}/pixel-agents/assets.json`, async (request, reply) => {
      const packed = await readFile(new URL('assets.json.gz', pixelRoot));
      reply.type('application/json').header('vary', 'Accept-Encoding');
      if (
        request.headers['accept-encoding']?.split(',').some((coding) => {
          const [name, quality] = coding.trim().split(';');
          return (
            name?.trim().toLowerCase() === 'gzip' &&
            (quality === undefined || Number(quality.trim().slice(2)) > 0)
          );
        })
      )
        return reply.header('content-encoding', 'gzip').send(packed);
      return reply.send(Readable.from([packed]).pipe(createGunzip()));
    });
    app.get(`${prefix}/pixel-agents/license`, async (_request, reply) =>
      reply
        .type('text/plain; charset=utf-8')
        .send(createReadStream(new URL('LICENSE', pixelRoot))),
    );
  }

  app.post<{ Body: BusinessInquiryRequest }>(
    '/api/inquiries',
    {
      schema: { body: BusinessInquiryRequestSchema },
      config: { rateLimit: publicMutationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      if (request.body.website !== undefined) return reply.code(204).send();
      await dependencies.service.createBusinessInquiry({
        name: request.body.name,
        email: request.body.email,
        ...(request.body.company === undefined
          ? {}
          : { company: request.body.company }),
        message: request.body.message,
        requestId: request.id,
      });
      return reply.code(202).send({ accepted: true });
    },
  );

  app.post<{ Body: CustomerRegistrationRequest }>(
    '/console/api/register',
    {
      schema: { body: CustomerRegistrationRequestSchema },
      config: { rateLimit: registrationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      if (!dependencies.registrationEnabled) {
        return apiError(
          reply,
          503,
          'registration_closed',
          'Public registration is temporarily closed.',
        );
      }
      try {
        await dependencies.service.register({
          email: request.body.email,
          displayName: request.body.display_name,
          organizationName: request.body.organization_name,
          password: request.body.password,
          requestId: request.id,
          ...(usesOfficeEntry(request, dependencies) ? { office: true } : {}),
        });
        reply.code(202);
        return { verification_required: true };
      } catch (error) {
        if (error instanceof CustomerInputError) {
          if (error.code === 'account_exists') {
            reply.code(202);
            return { verification_required: true };
          }
          return customerInputError(error, reply);
        }
        throw error;
      }
    },
  );

  app.post<{ Body: CustomerEmailRequest }>(
    '/console/api/verification/resend',
    {
      schema: { body: CustomerEmailRequestSchema },
      config: { rateLimit: publicMutationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      if (usesOfficeEntry(request, dependencies)) {
        await dependencies.service.resendVerification(request.body.email, true);
      } else {
        await dependencies.service.resendVerification(request.body.email);
      }
      return reply.code(202).send({ accepted: true });
    },
  );

  app.post<{ Body: CustomerTokenRequest }>(
    '/console/api/verification/confirm',
    {
      schema: { body: CustomerTokenRequestSchema },
      config: { rateLimit: publicMutationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const verified = await dependencies.service.verifyEmail(
        request.body.token,
        request.id,
      );
      return verified
        ? { verified: true }
        : apiError(
            reply,
            400,
            'token_invalid',
            'The verification link is invalid or expired.',
          );
    },
  );

  app.post<{ Body: CustomerLoginRequest }>(
    '/console/api/login',
    {
      schema: { body: CustomerLoginRequestSchema },
      config: { rateLimit: loginRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const result = await dependencies.service.login({
        email: request.body.email,
        password: request.body.password,
        requestId: request.id,
      });
      if (!result.ok) {
        return apiError(
          reply,
          401,
          'invalid_credentials',
          'The email or password is invalid, or the account is not verified.',
        );
      }
      reply.header(
        'set-cookie',
        sessionCookie(
          result.sessionToken,
          Math.floor(dependencies.sessionTtlMs / 1_000),
        ),
      );
      return {
        user: serializePrincipal(result.principal),
        csrf_token: result.csrfToken,
        expires_at: result.expiresAt.toISOString(),
      };
    },
  );

  app.get(
    '/console/api/session',
    { config: { rateLimit: consoleApiRateLimit } },
    async (request, reply) => {
      const actor = await requirePrincipal(
        request,
        reply,
        dependencies.service,
        false,
      );
      return actor === null ? reply : { user: serializePrincipal(actor) };
    },
  );

  app.post(
    '/console/api/logout',
    { config: { rateLimit: consoleApiRateLimit } },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const actor = await requirePrincipal(
        request,
        reply,
        dependencies.service,
        true,
      );
      if (actor === null) return reply;
      const session = cookieValue(request.headers.cookie);
      if (session !== null) {
        await dependencies.service.logout(session, actor, request.id);
      }
      reply.header('set-cookie', clearSessionCookie());
      return reply.code(204).send();
    },
  );

  app.post<{ Body: CustomerEmailRequest }>(
    '/console/api/password-reset/request',
    {
      schema: { body: CustomerEmailRequestSchema },
      config: { rateLimit: publicMutationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      if (usesOfficeEntry(request, dependencies)) {
        await dependencies.service.requestPasswordReset(
          request.body.email,
          true,
        );
      } else {
        await dependencies.service.requestPasswordReset(request.body.email);
      }
      return reply.code(202).send({ accepted: true });
    },
  );

  app.post<{ Body: CustomerPasswordResetRequest }>(
    '/console/api/password-reset/confirm',
    {
      schema: { body: CustomerPasswordResetRequestSchema },
      config: { rateLimit: publicMutationRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const reset = await dependencies.service.resetPassword({
        token: request.body.token,
        password: request.body.password,
        requestId: request.id,
      });
      return reset
        ? { reset: true }
        : apiError(
            reply,
            400,
            'token_invalid',
            'The password reset link is invalid or expired.',
          );
    },
  );

  const placement = dependencies.placement;
  if (placement && dependencies.officeTrial) {
    app.get(
      '/console/api/office/sponsor/:locale',
      { config: { rateLimit: consoleApiRateLimit } },
      async (request, reply) => {
        const actor = await requirePrincipal(
          request,
          reply,
          dependencies.service,
          false,
        );
        if (!actor) return reply;
        const locale = (request.params as { locale: string }).locale;
        return {
          placement: ['ja', 'zh', 'en'].includes(locale)
            ? await placement(actor.tenantId, locale)
            : null,
        };
      },
    );
  }
  app.get(
    '/console/api/dashboard',
    { config: { rateLimit: consoleApiRateLimit } },
    async (request, reply) => {
      const actor = await requirePrincipal(
        request,
        reply,
        dependencies.service,
        false,
      );
      if (actor === null) return reply;
      const dashboard = await dependencies.service.dashboard(actor);
      return {
        user: serializePrincipal(actor),
        ...(office?.isInvited(actor.tenantId) === true &&
        dashboard.entitlements?.status === 'active'
          ? { office_pilot_available: true }
          : {}),
        ...(dependencies.officeTrial !== undefined &&
        dashboard.entitlements?.status === 'active' &&
        dashboard.entitlements.planCode === officeTrialPlanCode
          ? { office_trial_available: true }
          : {}),
        entitlements:
          dashboard.entitlements === null
            ? null
            : {
                status: dashboard.entitlements.status,
                plan_code: dashboard.entitlements.planCode,
                allowed_model_patterns:
                  dashboard.entitlements.policy.allowedModelPatterns,
                allow_streaming: dashboard.entitlements.policy.allowStreaming,
                allow_tools: dashboard.entitlements.policy.allowTools,
                requests_per_minute:
                  dashboard.entitlements.policy.requestsPerMinute,
                max_concurrent_requests:
                  dashboard.entitlements.policy.maxConcurrentRequests,
                max_active_api_keys: dashboard.entitlements.maxActiveApiKeys,
              },
        api_keys: dashboard.keys.map((key) => ({
          id: key.id,
          public_id: key.publicId,
          name: key.name,
          environment: key.environment,
          status: key.status,
          created_at: key.createdAt.toISOString(),
          expires_at: key.expiresAt?.toISOString() ?? null,
          last_used_at: key.lastUsedAt?.toISOString() ?? null,
        })),
      };
    },
  );

  app.post<{ Body: CustomerApiKeyCreateRequest }>(
    '/console/api/api-keys',
    {
      schema: { body: CustomerApiKeyCreateRequestSchema },
      config: { rateLimit: consoleApiRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const actor = await requirePrincipal(
        request,
        reply,
        dependencies.service,
        true,
      );
      if (actor === null) return reply;
      try {
        const provisioned = await dependencies.service.createApiKey({
          actor,
          name: request.body.name,
          requestId: request.id,
        });
        reply.code(201);
        return {
          credential: provisioned.credential,
          api_key: {
            id: provisioned.apiKey.id,
            public_id: provisioned.apiKey.publicId,
            name: provisioned.apiKey.name,
            expires_at: provisioned.apiKey.expiresAt?.toISOString() ?? null,
          },
        };
      } catch (error) {
        if (error instanceof CustomerInputError) {
          return customerInputError(error, reply);
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: CustomerApiKeyPath }>(
    '/console/api/api-keys/:id',
    {
      schema: { params: CustomerApiKeyPathSchema },
      config: { rateLimit: consoleApiRateLimit },
    },
    async (request, reply) => {
      if (!checkOrigin(request, reply, dependencies.origin)) return reply;
      const actor = await requirePrincipal(
        request,
        reply,
        dependencies.service,
        true,
      );
      if (actor === null) return reply;
      const revoked = await dependencies.service.revokeApiKey({
        actor,
        id: request.params.id,
        requestId: request.id,
      });
      return revoked
        ? reply.code(204).send()
        : apiError(reply, 404, 'api_key_not_found', 'API key not found.');
    },
  );
}
