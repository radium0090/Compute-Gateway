import { describe, expect, it, vi } from 'vitest';

import {
  CustomerInputError,
  OfficeEmbeddingUnavailable,
  OfficeGmail,
  OfficeGroundedAnswers,
  OfficeMaterialsService,
  OfficePilot,
  OfficeSemanticService,
  OfficeTrialService,
  type CustomerLoginResult,
  type CustomerPrincipal,
} from '@rax-digital/application';
import { loadConfig } from '@rax-digital/config';
import { GmailOAuthClient } from '@rax-digital/auth';
import {
  apiKeyHash,
  apiKeyId,
  apiKeyPublicId,
  customerUserId,
  type GmailGrant,
  type GmailOwner,
  tenantId,
  type TenantId,
} from '@rax-digital/domain';
import { createLogger } from '@rax-digital/observability';

import { buildGateway } from './app.js';
import { createOfficeTaskCipher } from './office-task-cipher.js';
import type { CustomerRouteService } from './customer-routes.js';
import { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const origin = 'https://gateway.example.com';
const sessionToken = 's'.repeat(43);
const csrfToken = 'c'.repeat(43);
const actor: CustomerPrincipal = {
  id: customerUserId('00000000-0000-4000-8000-000000000001'),
  tenantId: tenantId('00000000-0000-4000-8000-000000000002'),
  email: 'owner@example.com',
  displayName: 'Example Owner',
};
const login: CustomerLoginResult = {
  ok: true,
  sessionToken,
  csrfToken,
  expiresAt: new Date('2026-11-20T00:00:00.000Z'),
  principal: actor,
};
const config = loadConfig({
  RCG_ENVIRONMENT: 'test',
  RCG_DATABASE_URL: 'postgresql://rcg:fake@localhost:5432/compute_gateway',
  RCG_KEY_HASH_PEPPER: 'fake-pepper-with-at-least-32-characters',
});
const logger = createLogger({ environment: 'test', level: 'error' });

function service(): CustomerRouteService {
  return {
    register: vi.fn(() => Promise.resolve()),
    verifyEmail: vi.fn(() => Promise.resolve(true)),
    resendVerification: vi.fn(() => Promise.resolve()),
    login: vi.fn(() => Promise.resolve(login)),
    authenticate: vi.fn((token: string) =>
      Promise.resolve(token === sessionToken ? actor : null),
    ),
    authorizeMutation: vi.fn((token: string, csrf: string) =>
      Promise.resolve(
        token === sessionToken && csrf === csrfToken ? actor : null,
      ),
    ),
    logout: vi.fn(() => Promise.resolve()),
    requestPasswordReset: vi.fn(() => Promise.resolve()),
    resetPassword: vi.fn(() => Promise.resolve(true)),
    dashboard: vi.fn(() => Promise.resolve({ entitlements: null, keys: [] })),
    createApiKey: vi.fn(() =>
      Promise.reject(new Error('not used in this fixture')),
    ),
    revokeApiKey: vi.fn(() => Promise.resolve(true)),
    createBusinessInquiry: vi.fn(() => Promise.resolve()),
  };
}

function gateway(
  value = service(),
  registrationEnabled = true,
  office?: OfficePilot | OfficeTrialWorkspaces,
  officeTelegram?: {
    readonly username: string;
    readonly webhookSecret: string;
  },
  materials?: OfficeMaterialsService,
  semantic?: OfficeSemanticService,
  answers?: OfficeGroundedAnswers,
  hostedMaterialsTenant?: TenantId,
) {
  return buildGateway({
    config,
    logger,
    readinessProbe: { check: () => Promise.resolve({ ready: true }) },
    customer: {
      service: value,
      origin,
      sessionTtlMs: 8 * 60 * 60 * 1_000,
      registrationEnabled,
      ...(office instanceof OfficeTrialWorkspaces
        ? { officeTrial: office }
        : office === undefined
          ? {}
          : { office }),
      ...(officeTelegram === undefined ? {} : { officeTelegram }),
      ...(materials === undefined ? {} : { officeMaterials: materials }),
      ...(semantic === undefined ? {} : { officeSemantic: semantic }),
      ...(answers === undefined ? {} : { officeAnswers: answers }),
      ...(hostedMaterialsTenant === undefined
        ? {}
        : { officeHostedMaterialsTenant: hostedMaterialsTenant }),
    },
  });
}

describe('customer and product routes', () => {
  it('binds Gmail consent to a Console session and never returns the OAuth exchange', async () => {
    let saved: GmailGrant | null = null;
    const commit = vi.fn((_owner: GmailOwner, grant: GmailGrant) => {
      saved = grant;
      return Promise.resolve(true);
    });
    const messages = [{ from: 'Test', subject: 'Invoice', date: 'Monday' }];
    const search = vi.fn(() => Promise.resolve(messages));
    const gmail = new OfficeGmail(
      actor.tenantId,
      {
        begin: () => Promise.resolve(true),
        commit,
        read: () => Promise.resolve(saved),
        remove: () => {
          const grant = saved;
          saved = null;
          return Promise.resolve(grant);
        },
        active: (_owner, attempt) =>
          Promise.resolve(saved?.attempt === attempt),
      },
      createOfficeTaskCipher(
        Buffer.alloc(32, 4).toString('base64url'),
        'rax-office-gmail',
      ),
      new GmailOAuthClient({
        clientId: 'fixture',
        clientSecret: 'test-only',
        consoleOrigin: origin,
        fetchImpl: () =>
          Promise.resolve(
            Response.json({
              scope: 'https://www.googleapis.com/auth/gmail.readonly',
              token_type: 'Bearer',
              access_token: 'test-access',
              refresh_token: 'test-refresh',
            }),
          ),
      }),
      { preview: search, matches: () => Promise.resolve([]) },
      () => 'a'.repeat(64),
    );
    const app = await buildGateway({
      config,
      logger,
      readinessProbe: { check: () => Promise.resolve({ ready: true }) },
      customer: {
        service: service(),
        origin,
        sessionTtlMs: 3600000,
        registrationEnabled: false,
        officeGmail: gmail,
        officeTrial: new OfficeTrialWorkspaces(
          new OfficeTrialService({
            canOpen: () => Promise.resolve(false),
            find: () => Promise.resolve(null),
            open: () => Promise.resolve(null),
            claim: () => Promise.resolve('unavailable'),
          }),
        ),
      },
    });
    const base = '/console/api/office/gmail';
    const cookie = '__Host-rcg_customer_session=' + sessionToken;
    const headers = { cookie, origin, 'x-rcg-csrf-token': csrfToken };
    const connect = {
      method: 'POST' as const,
      url: base + '/connect',
      headers,
      payload: { consent: true },
    };
    try {
      expect(
        (
          await app.inject({
            ...connect,
            headers: { ...headers, origin: 'https://other.invalid' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ ...connect, headers: { cookie, origin } }))
          .statusCode,
      ).toBe(401);
      expect(
        (await app.inject({ ...connect, payload: { consent: false } }))
          .statusCode,
      ).toBe(400);
      const start = await app.inject(connect);
      expect(start.statusCode).toBe(200);
      expect(start.body).not.toContain('test-only');
      const state = new URL(start.json<{ url: string }>().url).searchParams.get(
        'state',
      );
      const callback = {
        url: base + '/callback?state=' + (state ?? '') + '&code=test-code',
        headers: { cookie },
      };
      const result = await app.inject(callback);
      expect(result.statusCode).toBe(303);
      expect(result.headers.location).toBe(
        '/console/office?product=office&view=settings',
      );
      expect(result.body).not.toContain('test-refresh');
      expect((await app.inject(callback)).headers.location).toContain(
        'gmail=failed',
      );
      expect(commit).toHaveBeenCalledTimes(1);
      expect((await app.inject({ url: base, headers })).json()).toEqual({
        connected: true,
      });
      const preview = {
        method: 'POST' as const,
        url: base + '/preview',
        headers,
      };
      expect(
        (await app.inject({ ...preview, payload: { query: '  ' } })).statusCode,
      ).toBe(400);
      const match = await app.inject({
        ...preview,
        payload: { query: ' label:orders ' },
      });
      expect(match.json()).toEqual({ messages });
      expect(match.headers['cache-control']).toBe('no-store');
      expect(search).toHaveBeenCalledWith(
        'test-access',
        'label:orders',
        expect.any(AbortSignal),
      );
      expect(
        (await app.inject({ method: 'DELETE', url: base, headers })).json(),
      ).toEqual({ status: 'revoked' });
      expect(
        (await app.inject({ ...preview, payload: { query: 'label:orders' } }))
          .statusCode,
      ).toBe(403);
      expect(search).toHaveBeenCalledTimes(1);
      expect(
        (await app.inject({ method: 'DELETE', url: base, headers })).json(),
      ).toEqual({ status: 'absent' });
    } finally {
      await app.close();
    }
  });

  it('shares assignments and revisions between Console and a confirmed private Telegram chat', async () => {
    let active = true;
    const office = new OfficePilot(actor.tenantId, () =>
      Promise.resolve(active),
    );
    const webhookSecret = 'fake-office-webhook-secret-for-route-tests';
    const app = await gateway(service(), false, office, {
      username: 'ExampleOfficeBot',
      webhookSecret,
    });
    try {
      const base = '/console/api/office';
      const auth = {
        origin,
        cookie: `__Host-rcg_customer_session=${sessionToken}`,
        'x-rcg-csrf-token': csrfToken,
      };
      const read = () =>
        app.inject({ method: 'GET', url: base, headers: auth });
      const post = (path: string, payload?: object) =>
        app.inject({
          method: 'POST',
          url: `${base}${path}`,
          headers: auth,
          ...(payload === undefined ? {} : { payload }),
        });
      const deliver = (
        id: number,
        message: string,
        secret = webhookSecret,
        chat = 924,
        type = 'private',
      ) =>
        app.inject({
          method: 'POST',
          url: '/hooks/office/telegram',
          headers: { 'x-telegram-bot-api-secret-token': secret },
          payload: {
            update_id: id,
            message: {
              date: Math.floor(Date.now() / 1_000),
              chat: { id: chat, type },
              from: { id: chat, is_bot: false },
              text: message,
            },
          },
        });
      const link = (await post('/telegram/link')).json<{ url: string }>().url;
      const nonce = new URL(link).searchParams.get('start');
      expect(link).toMatch(/^https:\/\/t\.me\/ExampleOfficeBot\?start=/u);
      expect(
        (await deliver(1, `/start ${String(nonce)}`, 'wrong')).statusCode,
      ).toBe(401);
      expect(
        (
          await deliver(
            2,
            `/start ${String(nonce)}`,
            webhookSecret,
            924,
            'supergroup',
          )
        ).statusCode,
      ).toBe(204);
      const claim = await deliver(3, `/start ${String(nonce)}`);
      expect(claim.statusCode).toBe(200);
      const challenge = /\d{6}/u.exec(claim.json<{ text: string }>().text)?.[0];
      expect(challenge).toBeDefined();
      expect(
        (await deliver(4, `/start ${String(nonce)}`, webhookSecret, 925))
          .statusCode,
      ).toBe(204);
      expect((await deliver(5, '帮我起草中文报价回复')).statusCode).toBe(204);
      expect((await read()).json()).toMatchObject({
        runs: [],
        telegram: 'awaiting_console',
      });
      expect(
        (await post('/telegram/confirm', { code: challenge })).statusCode,
      ).toBe(204);

      const id = '00000000-0000-4000-8000-000000000343';
      const submitted = await post('/chat', {
        operation_id: id,
        message: '納期の返信案を作ってください',
      });
      expect(submitted.statusCode).toBe(200);
      expect(submitted.json()).toMatchObject({
        run: { id, revision: 0, status: 'awaiting_approval' },
      });
      expect(
        (await deliver(6, 'もう少し丁寧に', webhookSecret, 925)).statusCode,
      ).toBe(204);
      const revision = await deliver(7, 'もう少し丁寧にしてください');
      const response = revision.json<{ text: string; method: string }>();
      expect(response.method).toBe('sendMessage');
      expect(response.text).toContain('同じ依頼');
      expect(response.text).toContain('未送信');
      expect(response.text).toContain('誠にありがとうございます');
      expect((await deliver(7, 'もう少し丁寧にしてください')).statusCode).toBe(
        204,
      );
      expect((await read()).json()).toMatchObject({
        remaining: 3,
        runs: [{ id, revision: 1, status: 'awaiting_approval' }],
      });
      expect(
        (await post(`/runs/${id}/actions`, { action: 'approve', revision: 0 }))
          .statusCode,
      ).toBe(409);
      expect(
        (await post(`/runs/${id}/actions`, { action: 'approve', revision: 1 }))
          .statusCode,
      ).toBe(200);

      const quote = await deliver(8, '请帮我起草一份中文报价回复');
      expect(quote.json<{ text: string }>().text).toContain(
        '确认追加采购的报价',
      );
      const edited = await post('/chat', {
        operation_id: '00000000-0000-4000-8000-000000000344',
        message: '再简洁一点',
      });
      expect(edited.json<{ text: string }>().text).toContain('已修改同一任务');
      expect(edited.json<{ text: string }>().text).toContain('报价后再联系');
      expect(
        (await deliver(9, '现在进度怎么样')).json<{ text: string }>().text,
      ).toContain('报价后再联系');
      expect((await read()).json()).toMatchObject({ remaining: 1 });
      active = false;
      expect((await deliver(10, '请给我看草稿')).statusCode).toBe(204);
      active = true;
      const removed = await app.inject({
        method: 'DELETE',
        url: `${base}/telegram/link`,
        headers: auth,
      });
      expect(removed.statusCode).toBe(204);
      expect((await deliver(11, '请给我看草稿')).statusCode).toBe(204);
    } finally {
      await app.close();
    }
  });

  it('registers no private Office route without an explicit pilot', async () => {
    const app = await gateway();
    for (const url of [
      '/console/office',
      '/console/office.js',
      '/console/office-browser.js',
      '/console/office-browser.zip',
      '/console/api/office',
    ]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
    }
    await app.close();
  });

  it('admits only the invited active tenant and safe fixture inputs, then approves a draft', async () => {
    let entitled = true;
    const value = service();
    const office = new OfficePilot(actor.tenantId, () =>
      Promise.resolve(entitled),
    );
    let viewer = actor;
    value.authenticate = vi.fn(() => Promise.resolve(viewer));
    value.authorizeMutation = vi.fn((session: string, csrf: string) =>
      Promise.resolve(
        session === sessionToken && csrf === csrfToken ? viewer : null,
      ),
    );
    const app = await gateway(value, false, office);
    const cookie = `__Host-rcg_customer_session=${sessionToken}`;
    const headers = { cookie, origin, 'x-rcg-csrf-token': csrfToken };
    const api = '/console/api/office';
    const operationId = '00000000-0000-4000-8000-000000000123';
    const payload = { operation_id: operationId, fixture: 'ja-delivery' };
    const read = () =>
      app.inject({ method: 'GET', url: api, headers: { cookie } });
    const start = (requestHeaders = headers, body = payload) =>
      app.inject({
        method: 'POST',
        url: `${api}/runs`,
        headers: requestHeaders,
        payload: body,
      });
    const page = await app.inject({ method: 'GET', url: '/console/office' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect((await app.inject({ method: 'GET', url: api })).statusCode).toBe(
      401,
    );
    expect(
      (await start({ ...headers, origin: 'https://wrong.example' })).statusCode,
    ).toBe(403);
    expect(
      (await start({ ...headers, 'x-rcg-csrf-token': 'invalid' })).statusCode,
    ).toBe(401);
    const extra = { ...payload, inquiry: 'No free-form content is accepted' };
    expect((await start(headers, extra)).statusCode).toBe(400);
    expect(
      (await start(headers, { ...payload, fixture: 'unknown' })).statusCode,
    ).toBe(400);
    viewer = {
      ...actor,
      tenantId: tenantId('00000000-0000-4000-8000-000000000004'),
    };
    expect((await read()).statusCode).toBe(404);
    expect((await start()).statusCode).toBe(404);
    viewer = actor;
    entitled = false;
    expect((await read()).statusCode).toBe(404);
    expect((await start()).statusCode).toBe(404);
    entitled = true;
    expect((await start()).json()).toMatchObject({ run: { id: operationId } });
    const review = await read();
    expect(review.headers['cache-control']).toBe('no-store');
    expect(review.json()).toMatchObject({
      runs: [{ status: 'awaiting_approval' }],
    });
    const approve = () =>
      app.inject({
        method: 'POST',
        url: `${api}/runs/${operationId}/actions`,
        headers,
        payload: { action: 'approve' },
      });
    viewer = {
      ...viewer,
      tenantId: tenantId('00000000-0000-4000-8000-000000000004'),
    };
    expect((await approve()).statusCode).toBe(404);
    viewer = actor;
    expect((await approve()).json()).toMatchObject({
      run: { status: 'approved' },
    });
    expect((await start()).json()).toMatchObject({
      run: { status: 'approved' },
    });
    expect((await read()).json()).toMatchObject({ remaining: 4 });
    await app.close();
  });

  it('renders a read-only localized price estimate without customer data', async () => {
    const app = await gateway();
    try {
      const price = await app.inject(
        '/site/pricing?lang=en&currency=USD&plan=Team&agent=2',
      );
      expect(price.statusCode).toBe(200);
      expect(price.headers['content-security-policy']).toContain(
        "default-src 'none'",
      );
      expect(price.body).toContain('Coming Soon');
      expect(price.body).toContain('$117</output>');
      const teams = price.body
        .split('<article class="card ')
        .slice(1)
        .map((part) =>
          Array.from(part.matchAll(/data-people="(\d+)"/gu), (match) =>
            Number(match[1]),
          ),
        );
      expect(teams).toEqual([
        [1],
        [3],
        [3, 3, 2],
        Array.from({ length: 10 }, () => 2),
      ]);
      expect(price.body).toContain('/ai-office#contact');
      expect(price.body).not.toContain('/console/register');
      expect(price.body).not.toContain('stripe.com');
      const zh = await app.inject('/site/pricing?lang=zh&plan=Scale&noAds=1');
      expect(zh.body).toContain('不适用或无效的加购已重置');
      expect(zh.body).toContain('¥89,800</output>');
      const invalid = await app.inject(
        '/site/pricing?plan=%22%3E%3Csvg%3E&agent=999&lang=constructor',
      );
      expect(invalid.body).not.toContain('<svg>');
      expect(invalid.body).toContain('料金プラン');
      expect(invalid.body).toContain('¥14,800</output>');
      for (const ext of ['css', 'js'])
        expect((await app.inject('/site/pricing.' + ext)).statusCode).toBe(200);
      expect(
        (await app.inject({ method: 'POST', url: '/site/pricing' })).statusCode,
      ).toBeGreaterThanOrEqual(400);
    } finally {
      await app.close();
    }
  });

  it('serves the product site with a restrictive policy', async () => {
    const app = await gateway();
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('One API for your agents.');
    expect(response.body).toContain('/site/pricing?lang=en');
    expect(response.body).toContain('href="/ai-office"');
    expect(response.body).not.toContain('href="/console/register"');
    expect(response.body).toContain('No live model calls or API key required.');
    expect(response.body).toContain('Talk to RAX Digital');
    expect(response.body).not.toContain('class="plan-table"');
    for (const scenario of ['lab-healthy', 'lab-limited', 'lab-interrupted']) {
      expect(response.body).toContain(`id="${scenario}"`);
    }
    expect(response.headers['content-security-policy']).toContain(
      "default-src 'none'",
    );
    const privacy = await app.inject({
      method: 'GET',
      url: '/legal/privacy',
    });
    expect(privacy.statusCode).toBe(200);
    expect(privacy.body).toContain('Privacy notice');
    const consolePage = await app.inject({
      method: 'GET',
      url: '/console/login',
    });
    expect(consolePage.statusCode).toBe(200);
    expect(consolePage.body).toContain('Customer Console');
    const consoleScript = await app.inject({
      method: 'GET',
      url: '/console/app.js',
    });
    expect(consoleScript.statusCode).toBe(200);
    expect(consoleScript.body).toContain('Resend verification');
    expect(consoleScript.body).toContain('aria-modal="true"');
    await app.close();
  });

  it('exposes the AI Office walkthrough and inquiry form while registration is closed', async () => {
    const value = service();
    const app = await gateway(value, false);
    const preview = await app.inject({
      method: 'GET',
      url: '/ai-office?source=homepage',
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toContain('text/html');
    expect(preview.headers['content-security-policy']).toContain(
      "connect-src 'self'",
    );
    expect(preview.headers['x-frame-options']).toBe('DENY');
    expect(preview.body).toContain('<html lang="ja">');
    expect(preview.body).toContain('シミュレーション');
    expect(preview.body).toContain('実際の仕事や顧客情報は表示されません');
    expect(preview.body).toContain('id="preview-pixel-map"');
    expect(preview.body.match(/data-preview-step=/gu)).toHaveLength(3);
    expect(preview.body).toContain('data-office-approve');
    expect(preview.body).toContain('id="use-cases"');
    expect(preview.body).toContain('id="access"');
    expect(preview.body).toContain('導入・費用について相談する');
    expect(preview.body).toContain('action="/api/inquiries"');
    expect(preview.body).not.toContain('href="/console/register');
    expect(preview.body).not.toContain('href="/console/login?product=office"');

    const css = await app.inject({ method: 'GET', url: '/site/ai-office.css' });
    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
    expect(css.body).toContain('.office-desk');
    expect(css.body).toContain('prefers-reduced-motion');

    const message = '[AI Office] 日中のお問い合わせ対応を試したいです。';
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/inquiries',
      headers: { origin },
      payload: {
        name: 'Test Customer',
        email: 'customer@example.com',
        message,
        accepted_privacy: true,
      },
    });
    expect(accepted.statusCode).toBe(202);
    expect(value.createBusinessInquiry).toHaveBeenCalledWith(
      expect.objectContaining({ message }),
    );
    expect(value.register).not.toHaveBeenCalled();
    await app.close();
  });

  it('serves the original Pixel Agents renderer and matching pack on the public site without an Office workspace', async () => {
    const app = await gateway(service(), false);
    try {
      const preview = await app.inject('/site/office-preview.js');
      expect(preview.statusCode).toBe(200);
      expect(preview.body).toContain("from './office-pixel.js'");
      const renderer = await app.inject('/site/office-pixel.js');
      expect(renderer.body).toContain("import('./pixel-agents/engine.js')");
      expect(renderer.body).not.toContain('/api/');
      const engine = await app.inject('/site/pixel-agents/engine.js');
      expect(engine.statusCode).toBe(200);
      expect(engine.body).toContain('Copyright (c) 2026 Pablo De Lucca');
      expect(engine.body).not.toContain('new WebSocket');
      const { revision, characters, layout } = (
        await app.inject('/site/pixel-agents/assets.json')
      ).json<{ revision: string; characters: unknown[]; layout: unknown }>();
      expect(revision).toBe('746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc');
      expect(engine.body).toContain(revision);
      expect(characters.length).toBeGreaterThan(2);
      expect(layout).toMatchObject({ cols: 21, rows: 22 });
      const license = await app.inject('/site/pixel-agents/license');
      expect(license.body).toContain('MIT License');
      expect((await app.inject('/site/pixel-agents/terminal')).statusCode).toBe(
        404,
      );
      expect((await app.inject('/console/office.js')).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it.each([true, false])(
    'keeps the Office login available when registration is %s',
    async (registrationEnabled) => {
      const workspaces = new OfficeTrialWorkspaces(
        new OfficeTrialService({
          canOpen: () => Promise.resolve(false),
          find: () => Promise.resolve(null),
          open: () => Promise.resolve(null),
          claim: () => Promise.resolve('unavailable'),
        }),
      );
      const app = await gateway(service(), registrationEnabled, workspaces);
      try {
        const landing = await app.inject('/ai-office');
        expect(landing.body).toContain('href="/site/pricing"');
        const pricing = await app.inject('/site/pricing');
        expect(pricing.body.includes('/console/register?product=office')).toBe(
          registrationEnabled,
        );
        expect(pricing.body).toContain('/console/login?product=office');
        expect(pricing.body).toContain(
          registrationEnabled ? '7日間、合計5回' : '/ai-office#office-preview',
        );
        expect(landing.statusCode).toBe(200);
        expect(landing.body).toContain('href="#office-preview"');
        expect(landing.body).toContain('href="#contact"');
        expect(landing.body).toContain('href="/console/login?product=office"');
        expect(landing.body).not.toContain('<!-- office-login -->');
        expect(landing.body).not.toContain('<!-- office-trial-status -->');
        if (registrationEnabled) {
          expect(landing.body).toContain(
            'href="/console/register?product=office"',
          );
          expect(landing.body).toContain('メール確認と承認後');
          expect(landing.body).not.toContain('<!-- office-signup -->');
        } else {
          expect(landing.body).not.toContain('href="/console/register');
          expect(landing.body).toContain('現在、新規申込みは停止中です');
        }
      } finally {
        await app.close();
      }
    },
  );

  it('serves a single Leader composer alongside licensed Pixel Agents assets, without terminal endpoints', async () => {
    const workspaces = new OfficeTrialWorkspaces(
      new OfficeTrialService({
        canOpen: () => Promise.resolve(false),
        find: () => Promise.resolve(null),
        open: () => Promise.resolve(null),
        claim: () => Promise.resolve('unavailable'),
      }),
    );
    const app = await gateway(service(), true, workspaces);
    try {
      const entry = await app.inject('/console/office.js');
      expect(entry.body).toContain('id="office-browser-open"');
      const browserZip = await app.inject('/console/office-browser.zip');
      expect(browserZip.statusCode).toBe(200);
      expect(browserZip.headers['content-type']).toContain('application/zip');
      const { unzipSync } = await import('fflate');
      const files = unzipSync(browserZip.rawPayload);
      expect(Object.keys(files).sort()).toEqual([
        'forms.js',
        'manifest.json',
        'popup.css',
        'popup.html',
        'popup.js',
        'receive.js',
      ]);
      expect(
        JSON.parse(new TextDecoder().decode(files['manifest.json'])),
      ).toMatchObject({ permissions: ['activeTab', 'scripting'] });
      expect(entry.body).toContain('id="office-pixel-map"');
      expect(entry.body.match(/<textarea name="message"/gu)).toHaveLength(1);
      expect(entry.body).not.toContain('data-chat-mode');
      expect(entry.body).toContain('data-action="approve"');
      const engine = await app.inject('/console/pixel-agents/engine.js');
      expect(engine.statusCode).toBe(200);
      expect(engine.headers['content-type']).toMatch(/javascript/u);
      expect(engine.body).toContain('Copyright (c) 2026 Pablo De Lucca');
      expect(engine.body).not.toContain('new WebSocket');
      const assets = await app.inject({
        url: '/console/pixel-agents/assets.json',
        headers: { 'accept-encoding': 'identity' },
      });
      expect(assets.statusCode).toBe(200);
      expect(assets.headers['content-encoding']).toBeUndefined();
      const pack = assets.json<{
        revision: string;
        layout: { cols: number; rows: number; furniture: unknown[] };
        characters: { down: unknown[] }[];
      }>();
      expect(pack.revision).toBe('746663cbc0a35ac7a9ed27b2e5f26f1ad5fe38bc');
      expect(pack.layout).toMatchObject({ cols: 21, rows: 22 });
      expect(pack.layout.furniture).toHaveLength(36);
      expect(pack.characters[0]?.down).toHaveLength(8);
      const compressed = await app.inject({
        url: '/console/pixel-agents/assets.json',
        headers: { 'accept-encoding': 'gzip, br' },
      });
      expect(compressed.headers['content-encoding']).toBe('gzip');
      expect(compressed.rawPayload.byteLength).toBeLessThan(65_536);
      expect(
        (await app.inject('/console/pixel-agents/terminal')).statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('scopes hosted materials before reading the repository and requires upload consent', async () => {
    const file = '00000000-0000-4000-8000-000000000123';
    const add = vi.fn(() => Promise.resolve('saved' as const));
    const list = vi.fn(() => Promise.resolve([]));
    const evidence = vi.fn(() => Promise.resolve([]));
    const materials = new OfficeMaterialsService(
      {
        list,
        add,
        find: () => Promise.resolve(null),
        match: () => Promise.resolve([]),
        evidence,
        remove: () => Promise.resolve(false),
      },
      () => file,
    );
    const headers = {
      origin,
      cookie: `__Host-rcg_customer_session=${sessionToken}`,
      'x-rcg-csrf-token': csrfToken,
    };
    const url = '/console/api/office/materials';
    const data = { title: '案内.txt', content: '案内' };
    const activeTrial = () =>
      new OfficeTrialWorkspaces(
        new OfficeTrialService({
          canOpen: () => Promise.resolve(true),
          find: () =>
            Promise.resolve({
              openedAt: new Date(0),
              expiresAt: new Date('2099-01-01'),
              operationLimit: 20,
              usedOperations: 5,
            }),
          open: () => Promise.resolve(null),
          claim: () => Promise.resolve('unavailable'),
        }),
      );
    const allowed = await gateway(
      service(),
      true,
      activeTrial(),
      undefined,
      materials,
      undefined,
      undefined,
      actor.tenantId,
    );
    const denied = await gateway(
      service(),
      true,
      activeTrial(),
      undefined,
      materials,
      undefined,
      undefined,
      tenantId(file),
    );
    try {
      const ownTrial = await allowed.inject({
        url: '/console/api/office/trial',
        headers,
      });
      expect(ownTrial.json()).toMatchObject({
        materials_enabled: true,
        materials_hosted: true,
        operationLimit: 20,
        usedOperations: 5,
        remaining: 15,
      });
      const otherTrial = await denied.inject({
        url: '/console/api/office/trial',
        headers,
      });
      expect(otherTrial.json()).not.toHaveProperty('materials_enabled');
      expect((await denied.inject({ url, headers })).statusCode).toBe(404);
      expect(
        (
          await denied.inject({
            url: `${url}/locate`,
            method: 'POST',
            headers,
            payload: { phrase: '納期' },
          })
        ).statusCode,
      ).toBe(404);
      expect(evidence).not.toHaveBeenCalled();
      expect(
        (
          await denied.inject({
            url,
            method: 'POST',
            headers,
            payload: { ...data, allow_storage: true },
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await allowed.inject({ url, method: 'POST', headers, payload: data }))
          .statusCode,
      ).toBe(400);
      expect(list).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
      expect(
        (
          await allowed.inject({
            url,
            method: 'POST',
            headers,
            payload: { ...data, allow_storage: true },
          })
        ).statusCode,
      ).toBe(201);
      expect(add).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all([allowed.close(), denied.close()]);
    }
  });

  it('requires customer authentication and CSRF, and never returns stored content in lists', async () => {
    const id = '00000000-0000-4000-8000-000000000123';
    const source = {
      id,
      title: '案内.txt',
      project: '',
      content: '第一行\n納期を確認します。',
      bytes: 34,
      createdAt: new Date('2026-12-16T00:00:00Z'),
    };
    const { content, ...publicFields } = source;
    const add = vi.fn(() => Promise.resolve('saved' as const));
    const match = vi.fn(() => Promise.resolve([source]));
    const evidence = vi.fn(() =>
      Promise.resolve([
        {
          id,
          title: source.title,
          project: '',
          line: 2,
          excerpt: '納期を確認します。',
        },
      ]),
    );
    const materials = new OfficeMaterialsService(
      {
        list: () => Promise.resolve([publicFields]),
        find: () => Promise.resolve(source),
        match,
        evidence,
        add,
        remove: () => Promise.reject(new Error(content)),
      },
      () => id,
    );
    let trialActive = true;
    const trial = new OfficeTrialWorkspaces(
      new OfficeTrialService({
        canOpen: () => Promise.resolve(true),
        find: () =>
          Promise.resolve({
            openedAt: new Date(0),
            expiresAt: new Date(
              trialActive ? '2099-01-01T00:00:00Z' : '2000-01-01T00:00:00Z',
            ),
            operationLimit: 5,
            usedOperations: 0,
          }),
        open: () => Promise.resolve(null),
        claim: () => Promise.resolve('unavailable'),
      }),
    );
    const embed = vi.fn(() => Promise.resolve([[1, 0]]));
    const vectorSearch = vi.fn(() =>
      Promise.resolve([
        { id, title: source.title, line: 2, excerpt: '納期を確認します。' },
      ]),
    );
    const semantic = new OfficeSemanticService(
      { find: (_owner, file) => Promise.resolve(file === id ? source : null) },
      {
        ready: () => Promise.resolve(true),
        indexed: () => Promise.resolve([id]),
        enabled: () => Promise.resolve([id]),
        reserve: () => Promise.resolve('reserved'),
        finish: () => Promise.resolve(true),
        abandon: () => Promise.resolve(),
        remove: () => Promise.resolve(true),
        search: vectorSearch,
      },
      { embed, profile: 'fixture', host: 'embed.example.test', dimensions: 2 },
      () => Promise.resolve([{ text: '納期を確認します。', line: 2 }]),
      () => id,
    );
    const generate = vi.fn(() =>
      Promise.resolve(
        JSON.stringify({
          statements: [
            {
              text: '回答では納期を確認します。',
              source: 1,
              quote: '納期を確認します。',
            },
          ],
        }),
      ),
    );
    const claim = vi.fn(() => Promise.resolve('admitted' as const));
    const answers = new OfficeGroundedAnswers(
      semantic,
      {
        status: (tenant) => trial.status(tenant),
        claim,
      },
      generate,
    );
    const app = await gateway(
      service(),
      true,
      trial,
      undefined,
      materials,
      semantic,
      answers,
    );
    const url = '/console/api/office/materials';
    const cookie = `__Host-rcg_customer_session=${sessionToken}`;
    const auth = { origin, cookie, 'x-rcg-csrf-token': csrfToken };
    const payload = { title: source.title, content };
    try {
      expect((await app.inject(url)).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...auth, origin: 'https://outside.example.test' },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { origin, cookie },
            payload,
          })
        ).statusCode,
      ).toBe(401);
      expect(add).not.toHaveBeenCalled();
      expect(
        (await app.inject({ method: 'POST', url, headers: auth, payload }))
          .statusCode,
      ).toBe(201);
      expect(add).toHaveBeenCalledWith(
        actor.tenantId,
        expect.objectContaining({ content }),
        expect.objectContaining({ maxFiles: 25 }),
      );
      const listing = await app.inject({ url, headers: { cookie } });
      expect(listing.headers['cache-control']).toBe('no-store');
      expect(listing.body).not.toContain('納期を確認します');
      expect(listing.json()).toMatchObject({
        limits: { maxBytes: 10_485_760, maxFiles: 25, maxFileBytes: 2_097_152 },
        extensions: ['.txt', '.md', '.csv', '.tsv', '.json'],
      });
      // Quotation marks make the HTTP body nearly twice the stored byte size.
      const largeUpload = await app.inject({
        method: 'POST',
        url,
        headers: auth,
        payload: { title: 'columns.csv', content: '"'.repeat(2_097_152) },
      });
      expect(largeUpload.statusCode).toBe(201);
      expect(largeUpload.json()).toMatchObject({ bytes: 2_097_152 });
      const found = await app.inject({
        method: 'POST',
        url: `${url}/search`,
        headers: auth,
        payload: { phrase: '納期' },
      });
      expect(found.json()).toMatchObject({
        results: [{ id, line: 2, excerpt: '納期を確認します。' }],
      });
      const locate = (
        headers: Record<string, string>,
        phrase = '納期はいつですか？',
      ) =>
        app.inject({
          method: 'POST',
          url: `${url}/locate`,
          headers,
          payload: { phrase },
        });
      expect((await locate({ origin, cookie })).statusCode).toBe(401);
      expect(
        (await locate({ ...auth, origin: 'https://outside.example.test' }))
          .statusCode,
      ).toBe(403);
      expect((await locate(auth, '日'.repeat(121))).statusCode).toBe(400);
      expect(evidence).not.toHaveBeenCalled();
      const localEvidence = await locate(auth);
      expect(localEvidence.statusCode).toBe(200);
      expect(localEvidence.headers['cache-control']).toBe('no-store');
      expect(localEvidence.json()).toEqual({
        results: [
          {
            id,
            title: source.title,
            project: '',
            line: 2,
            excerpt: '納期を確認します。',
          },
        ],
      });
      expect(evidence).toHaveBeenCalledWith(
        actor.tenantId,
        expect.arrayContaining(['納期']),
      );
      expect(embed).not.toHaveBeenCalled();
      expect(claim).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
      expect(
        (await app.inject({ url: `${url}/${id}`, headers: { cookie } })).json(),
      ).toMatchObject({ content });
      const rejected = await app.inject({
        method: 'DELETE',
        url: `${url}/${id}`,
        headers: auth,
      });
      expect(rejected.statusCode).toBe(503);
      expect(rejected.body).not.toContain('納期を確認します');
      const indexUrl = `${url}/${id}/semantic`;
      expect(
        (
          await app.inject({
            method: 'POST',
            url: indexUrl,
            headers: auth,
            payload: {},
          })
        ).statusCode,
      ).toBe(400);
      expect(embed).not.toHaveBeenCalled();
      expect(
        (
          await app.inject({
            method: 'POST',
            url: indexUrl,
            headers: auth,
            payload: { allow_embedding: true },
          })
        ).json(),
      ).toEqual({ status: 'indexed' });
      const ask = await app.inject({
        method: 'POST',
        url: `${url}/semantic/ask`,
        headers: auth,
        payload: { phrase: 'いつ届く？' },
      });
      expect(ask.json()).toMatchObject({
        results: [{ id, line: 2, excerpt: '納期を確認します。' }],
      });
      expect(embed).toHaveBeenCalledTimes(2);
      const answerUrl = `${url}/semantic/answer`;
      const question = {
        operation_id: '00000000-0000-4000-8000-000000000124',
        phrase: 'いつ届く？',
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: answerUrl,
            headers: auth,
            payload: question,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: answerUrl,
            headers: { origin, cookie },
            payload: { ...question, allow_generation: true },
          })
        ).statusCode,
      ).toBe(401);
      expect(generate).not.toHaveBeenCalled();
      const generated = await app.inject({
        method: 'POST',
        url: answerUrl,
        headers: auth,
        payload: { ...question, allow_generation: true },
      });
      expect(generated.headers['cache-control']).toBe('no-store');
      expect(generated.json()).toMatchObject({
        status: 'answered',
        statements: [
          {
            text: '回答では納期を確認します。',
            source: { id, line: 2, excerpt: '納期を確認します。' },
          },
        ],
      });
      expect(generate).toHaveBeenCalledOnce();
      const semanticAsk = () =>
        app.inject({
          method: 'POST',
          url: `${url}/semantic/ask`,
          headers: auth,
          payload: { phrase: '納期' },
        });
      match.mockClear();
      vectorSearch.mockResolvedValueOnce([]);
      expect((await semanticAsk()).json()).toEqual({ results: [] });
      vectorSearch.mockRejectedValueOnce(
        new Error('database details are private'),
      );
      expect((await semanticAsk()).statusCode).toBe(503);
      expect(match).not.toHaveBeenCalled();

      embed.mockRejectedValueOnce(new OfficeEmbeddingUnavailable('rate_limit'));
      expect((await semanticAsk()).json()).toMatchObject({
        status: 'keyword_fallback',
        results: [{ id, line: 2 }],
      });
      expect(match).toHaveBeenCalledWith(actor.tenantId, '納期');
      embed.mockRejectedValueOnce(
        new OfficeEmbeddingUnavailable('provider_unavailable'),
      );
      const fallbackAnswer = await app.inject({
        method: 'POST',
        url: answerUrl,
        headers: auth,
        payload: { ...question, phrase: '納期', allow_generation: true },
      });
      expect(fallbackAnswer.json()).toMatchObject({
        status: 'keyword_fallback',
        results: [{ id, line: 2 }],
      });
      expect(claim).toHaveBeenCalledOnce();
      expect(generate).toHaveBeenCalledOnce();
      expect((await semanticAsk()).json()).toMatchObject({
        results: [{ id, line: 2 }],
      });

      match.mockClear();
      embed.mockImplementationOnce(() => {
        trialActive = false;
        return Promise.reject(new OfficeEmbeddingUnavailable('connection'));
      });
      expect((await semanticAsk()).statusCode).toBe(403);
      expect((await locate(auth)).statusCode).toBe(403);
      expect(evidence).toHaveBeenCalledOnce();
      expect(match).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('accepts same-origin inquiries and rejects foreign origins', async () => {
    const value = service();
    const app = await gateway(value);
    const body = {
      name: 'Customer',
      email: 'customer@example.com',
      message: 'We need a private deployment.',
      accepted_privacy: true,
    };
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/inquiries',
      headers: { origin: 'https://attacker.example' },
      payload: body,
    });
    expect(rejected.statusCode).toBe(403);
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/inquiries',
      headers: { origin },
      payload: body,
    });
    expect(accepted.statusCode).toBe(202);
    expect(value.createBusinessInquiry).toHaveBeenCalledOnce();
    const trapped = await app.inject({
      method: 'POST',
      url: '/api/inquiries',
      headers: { origin },
      payload: { ...body, website: 'https://spam.example' },
    });
    expect(trapped.statusCode).toBe(204);
    expect(value.createBusinessInquiry).toHaveBeenCalledOnce();
    await app.close();
  });

  it('keeps public registration behind an operator switch', async () => {
    const value = service();
    const app = await gateway(value, false);
    const response = await app.inject({
      method: 'POST',
      url: '/console/api/register?product=office',
      headers: { origin },
      payload: {
        email: 'signup-probe@example.invalid',
        display_name: ' ',
        organization_name: 'XServer stage probe',
        password: 'synthetic-fixture-only',
        accepted_terms: true,
      },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      error: { code: 'registration_closed' },
    });
    expect(value.register).not.toHaveBeenCalled();
    await app.close();
  });

  it('masks duplicate registration outcomes at the public boundary', async () => {
    const value = service();
    value.register = vi.fn(() =>
      Promise.reject(
        new CustomerInputError(
          'account_exists',
          'An account already exists for this email address.',
        ),
      ),
    );
    const app = await gateway(value);
    const response = await app.inject({
      method: 'POST',
      url: '/console/api/register',
      headers: { origin },
      payload: {
        email: actor.email,
        display_name: actor.displayName,
        organization_name: 'Example',
        password: 'a secure password',
        accepted_terms: true,
      },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ verification_required: true });
    await app.close();
  });

  it('bounds registration mail sends from one client even when email addresses vary', async () => {
    const value = service();
    const app = await gateway(value);
    try {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const result = await app.inject({
          method: 'POST',
          url: '/console/api/register',
          remoteAddress: '192.0.2.37',
          headers: { origin },
          payload: {
            email: `customer-${String(attempt)}@example.test`,
            display_name: 'Customer',
            organization_name: 'Example',
            password: 'a secure password',
            accepted_terms: true,
          },
        });
        expect(result.statusCode).toBe(attempt < 5 ? 202 : 429);
      }
      expect(value.register).toHaveBeenCalledTimes(5);
    } finally {
      await app.close();
    }
  });

  it('uses a host-only customer cookie and requires CSRF for mutations', async () => {
    const value = service();
    const app = await gateway(value);
    const response = await app.inject({
      method: 'POST',
      url: '/console/api/login',
      headers: { origin },
      payload: { email: actor.email, password: 'a secure password' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toContain(
      '__Host-rcg_customer_session=',
    );
    expect(response.headers['set-cookie']).toContain('HttpOnly');

    const rejected = await app.inject({
      method: 'DELETE',
      url: '/console/api/api-keys/00000000-0000-4000-8000-000000000010',
      headers: {
        origin,
        cookie: `__Host-rcg_customer_session=${sessionToken}`,
      },
    });
    expect(rejected.statusCode).toBe(401);
    const accepted = await app.inject({
      method: 'DELETE',
      url: '/console/api/api-keys/00000000-0000-4000-8000-000000000010',
      headers: {
        origin,
        cookie: `__Host-rcg_customer_session=${sessionToken}`,
        'x-rcg-csrf-token': csrfToken,
      },
    });
    expect(accepted.statusCode).toBe(204);
    await app.close();
  });

  it('serves the complete verified-account lifecycle without exposing key hashes', async () => {
    const value = service();
    value.dashboard = vi.fn(() =>
      Promise.resolve({
        entitlements: {
          tenantId: actor.tenantId,
          status: 'active' as const,
          planCode: 'private_beta',
          policy: {
            allowedModelPatterns: ['rax/*'],
            allowStreaming: true,
            allowTools: false,
            requestsPerMinute: 30,
            maxConcurrentRequests: 3,
            maxRequestTokens: 4_096,
            maxOutputTokens: 512,
          },
          maxActiveApiKeys: 2,
          keyTtlDays: 30,
          createdAt: new Date('2026-11-19T00:00:00.000Z'),
          updatedAt: new Date('2026-11-19T00:00:00.000Z'),
        },
        keys: [],
      }),
    );
    value.createApiKey = vi.fn(() =>
      Promise.resolve({
        credential: 'rcg_prod_public_secret-shown-once',
        apiKey: {
          id: apiKeyId('00000000-0000-4000-8000-000000000010'),
          publicId: apiKeyPublicId('customer-public-id'),
          keyHash: apiKeyHash('a'.repeat(64)),
          tenantId: actor.tenantId,
          name: 'production app',
          environment: 'production' as const,
          status: 'active' as const,
          policy: {
            allowedModelPatterns: ['rax/*'],
            allowStreaming: true,
            allowTools: false,
            requestsPerMinute: 30,
            maxConcurrentRequests: 3,
          },
          createdAt: new Date('2026-11-19T00:00:00.000Z'),
          expiresAt: new Date('2026-12-19T00:00:00.000Z'),
        },
      }),
    );
    const app = await gateway(value);
    const register = await app.inject({
      method: 'POST',
      url: '/console/api/register',
      headers: { origin },
      payload: {
        email: actor.email,
        display_name: actor.displayName,
        organization_name: 'Example',
        password: 'a secure password',
        accepted_terms: true,
      },
    });
    const resend = await app.inject({
      method: 'POST',
      url: '/console/api/verification/resend',
      headers: { origin },
      payload: { email: actor.email },
    });
    const verify = await app.inject({
      method: 'POST',
      url: '/console/api/verification/confirm',
      headers: { origin },
      payload: { token: 'v'.repeat(43) },
    });
    const loginResponse = await app.inject({
      method: 'POST',
      url: '/console/api/login',
      headers: { origin },
      payload: { email: actor.email, password: 'a secure password' },
    });
    const session = await app.inject({
      method: 'GET',
      url: '/console/api/session',
      headers: { cookie: `__Host-rcg_customer_session=${sessionToken}` },
    });
    const resetRequest = await app.inject({
      method: 'POST',
      url: '/console/api/password-reset/request',
      headers: { origin },
      payload: { email: actor.email },
    });
    const reset = await app.inject({
      method: 'POST',
      url: '/console/api/password-reset/confirm',
      headers: { origin },
      payload: { token: 'r'.repeat(43), password: 'a new secure password' },
    });
    const dashboard = await app.inject({
      method: 'GET',
      url: '/console/api/dashboard',
      headers: { cookie: `__Host-rcg_customer_session=${sessionToken}` },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/console/api/api-keys',
      headers: {
        cookie: `__Host-rcg_customer_session=${sessionToken}`,
        origin,
        'x-rcg-csrf-token': csrfToken,
      },
      payload: { name: 'production app' },
    });
    const logout = await app.inject({
      method: 'POST',
      url: '/console/api/logout',
      headers: {
        cookie: `__Host-rcg_customer_session=${sessionToken}`,
        origin,
        'x-rcg-csrf-token': csrfToken,
      },
    });

    expect(register.statusCode).toBe(202);
    expect(resend.statusCode).toBe(202);
    expect(verify.statusCode).toBe(200);
    expect(loginResponse.statusCode).toBe(200);
    expect(session.statusCode).toBe(200);
    expect(resetRequest.statusCode).toBe(202);
    expect(reset.statusCode).toBe(200);
    expect(dashboard.statusCode).toBe(200);
    expect(created.statusCode).toBe(201);
    expect(created.body).toContain('rcg_prod_public_secret-shown-once');
    expect(created.body).not.toContain('key_hash');
    expect(logout.statusCode).toBe(204);
    expect(value.register).toHaveBeenCalledOnce();
    expect(value.resendVerification).toHaveBeenCalledOnce();
    expect(value.requestPasswordReset).toHaveBeenCalledOnce();
    expect(value.createApiKey).toHaveBeenCalledOnce();
    expect(value.logout).toHaveBeenCalledOnce();
    await app.close();
  });
});
