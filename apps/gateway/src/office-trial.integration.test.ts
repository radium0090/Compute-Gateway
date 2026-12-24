import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CustomerConsoleService,
  OfficeMaterialsService,
  OfficeTrialService,
} from '@rax-digital/application';
import { NodeCustomerSecurity } from '@rax-digital/auth';
import { loadConfig } from '@rax-digital/config';
import { officeTrialPlanCode, type TenantId } from '@rax-digital/domain';
import { createLogger } from '@rax-digital/observability';
import {
  createPostgresPool,
  PostgresCustomerAuditRepository,
  PostgresCustomerControlRepository,
  PostgresCustomerIdentityRepository,
  PostgresOfficeMaterialRepository,
  PostgresOfficeTrialRepository,
  runMigrations,
} from '@rax-digital/persistence-postgres';

import { buildGateway } from './app.js';
import { OfficeTrialWorkspaces } from './office-trial-workspaces.js';

const databaseUrl = process.env.RCG_TEST_DATABASE_URL;
const describeIntegration =
  databaseUrl === undefined ? describe.skip : describe;
const origin = 'https://office.example.test';
const webhookSecret = 'fake-telegram-webhook-secret-for-integration';
const route = '/console/api/office';

describeIntegration('standard Office trial with PostgreSQL', () => {
  const pool = createPostgresPool({
    databaseUrl:
      databaseUrl ?? 'postgresql://integration-test.invalid/compute_gateway',
    connectTimeoutMs: 5_000,
    maxConnections: 8,
  });
  const identities = new PostgresCustomerIdentityRepository(pool);
  const controls = new PostgresCustomerControlRepository(pool);
  const storage = new PostgresOfficeTrialRepository(pool);
  const trials = new OfficeTrialService(storage);
  const mail = new Map<string, string>();
  const tenants: TenantId[] = [];
  const customer = new CustomerConsoleService(
    identities,
    controls,
    new PostgresCustomerAuditRepository(pool),
    new NodeCustomerSecurity({
      sessionPepper: 'fake-session-pepper-for-local-office-integration',
    }),
    {
      sendEmailVerification: (input) => {
        mail.set(input.email, input.verificationToken);
        return Promise.resolve();
      },
      sendPasswordReset: () => Promise.resolve(),
    },
    {
      provision: () => {
        throw new Error('Office customers must not mint data-plane keys');
      },
    },
    { idGenerator: randomUUID, environment: 'test' },
  );

  const appFor = (registrationEnabled = true) =>
    buildGateway({
      config: loadConfig({
        RCG_ENVIRONMENT: 'test',
        RCG_DATABASE_URL:
          databaseUrl ??
          'postgresql://integration-test.invalid/compute_gateway',
        RCG_KEY_HASH_PEPPER: 'fake-pepper-for-local-office-integration',
      }),
      logger: createLogger({ environment: 'test', level: 'error' }),
      readinessProbe: { check: () => Promise.resolve({ ready: true }) },
      customer: {
        service: customer,
        origin,
        sessionTtlMs: 3_600_000,
        registrationEnabled,
        officeTrial: new OfficeTrialWorkspaces(trials),
        officeTrialBindings: storage,
        officeMaterials: new OfficeMaterialsService(
          new PostgresOfficeMaterialRepository(pool),
          randomUUID,
        ),
        officeTelegram: { username: 'RaxIntegrationBot', webhookSecret },
      },
    });

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
  });
  afterAll(async () => {
    // Exact per-test UUIDs only, in the isolated integration database.
    for (const tenant of tenants) {
      await pool.query('DELETE FROM customer_users WHERE tenant_id = $1', [
        tenant,
      ]);
      await pool.query('DELETE FROM tenants WHERE id = $1', [tenant]);
    }
    await pool.end();
  });

  it('requires verified approval, shares drafts across channels, and persists quota and binding across restarts', async () => {
    let app = await appFor();
    const password = 'fixture-password-not-used-anywhere-else';
    const post = (
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) =>
      app.inject({
        method: 'POST',
        url,
        headers,
        ...(payload === undefined ? {} : { payload }),
      });
    async function register(label: string) {
      const email = `office-${randomUUID()}@example.test`;
      expect(
        (
          await post(
            '/console/api/register',
            { origin },
            {
              email,
              password,
              display_name: label,
              organization_name: label,
              accepted_terms: true,
            },
          )
        ).statusCode,
      ).toBe(202);
      const record = await identities.findUserByEmail(email);
      if (record === null) throw new Error('Registration was not stored');
      tenants.push(record.tenantId);
      const login = () =>
        post('/console/api/login', { origin }, { email, password });
      expect((await login()).statusCode).toBe(401);
      const token = mail.get(email);
      expect(token).toBeDefined();
      expect(
        (await post('/console/api/verification/confirm', { origin }, { token }))
          .statusCode,
      ).toBe(200);
      const session = await login();
      expect(session.statusCode).toBe(200);
      const cookie = session.cookies.find(
        (value) => value.name === '__Host-rcg_customer_session',
      );
      if (cookie === undefined) throw new Error('Session cookie not found');
      const headers = {
        origin,
        cookie: `${cookie.name}=${cookie.value}`,
        'x-rcg-csrf-token': session.json<{ csrf_token: string }>().csrf_token,
      };
      expect((await post(`${route}/trial`, headers)).statusCode).toBe(403);
      return { tenant: record.tenantId, headers };
    }

    async function approveTrial(tenant: TenantId) {
      const profile = await controls.findEntitlements(tenant);
      if (profile === null)
        throw new Error('Missing verified tenant entitlement');
      await controls.setEntitlements({
        tenantId: tenant,
        tenantStatus: 'active',
        entitlements: {
          ...profile,
          status: 'active',
          planCode: officeTrialPlanCode,
          policy: { ...profile.policy, allowedModelPatterns: ['rax/fast'] },
        },
      });
    }

    const push = (id: number, text: string, chat: number) =>
      post(
        '/hooks/office/telegram',
        { 'x-telegram-bot-api-secret-token': webhookSecret },
        {
          update_id: id,
          message: {
            date: Math.floor(Date.now() / 1_000),
            text,
            chat: { id: chat, type: 'private' },
            from: { id: chat, is_bot: false },
          },
        },
      );
    const snapshot = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: route, headers });

    try {
      expect((await app.inject('/ai-office')).body).toContain(
        'href="/console/register?product=office"',
      );
      expect(
        (await app.inject('/console/register?product=office')).body,
      ).toContain('lang="ja" data-product="office"');
      expect((await app.inject('/console/login')).body).toContain('lang="en"');
      expect((await app.inject('/console/office-entry.js')).statusCode).toBe(
        200,
      );
      const first = await register('First customer');
      const second = await register('Second customer');
      for (const participant of [first, second]) {
        await approveTrial(participant.tenant);
        expect(
          (await post(`${route}/trial`, participant.headers)).json(),
        ).toMatchObject({ status: 'active', remaining: 5 });
        expect(
          (
            await post('/console/api/api-keys', participant.headers, {
              name: 'Do not create',
            })
          ).statusCode,
        ).toBe(403);
      }

      const library = `${route}/materials`;
      const upload = (
        headers: Record<string, string>,
        n: number,
        content: string,
      ) =>
        post(library, headers, { title: `サンプル${String(n)}.txt`, content });
      const files = await Promise.all(
        Array.from({ length: 26 }, (_, n) =>
          upload(first.headers, n, '資料\n納期を確認します。'),
        ),
      );
      expect(files.filter((file) => file.statusCode === 201)).toHaveLength(25);
      expect(files.filter((file) => file.statusCode === 409)).toHaveLength(1);
      const lookup = await post(`${library}/search`, first.headers, {
        phrase: '納期',
      });
      expect(lookup.statusCode).toBe(200);
      const { results } = lookup.json<{
        results: { line: number; excerpt: string }[];
      }>();
      expect(
        results.some(
          ({ line, excerpt }) => line === 2 && excerpt === '納期を確認します。',
        ),
      ).toBe(true);
      expect((await snapshot(first.headers)).json()).toMatchObject({
        runs: [],
        remaining: 5,
      });
      const item = files
        .find((file) => file.statusCode === 201)
        ?.json<{ id: string }>();
      expect(item).toBeDefined();
      const materialUrl = `${library}/${item?.id ?? ''}`;
      expect(
        (await app.inject({ url: materialUrl, headers: second.headers }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await post(`${library}/search`, second.headers, { phrase: '納期' })
        ).json(),
      ).toMatchObject({ results: [] });
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: materialUrl,
            headers: second.headers,
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: materialUrl,
            headers: first.headers,
          })
        ).statusCode,
      ).toBe(204);
      const quote = '退货需在收到货品后七日内申请。';
      const reference = await upload(first.headers, 26, `概要\r\n\r\n${quote}`);
      expect(reference.statusCode).toBe(201);
      const referenceId = reference.json<{ id: string }>().id;
      const other = await post(library, second.headers, {
        title: '退货.txt',
        content: '別のお客様の資料。',
      });
      expect(other.statusCode).toBe(201);
      const locate = (headers: Record<string, string>, phrase: string) =>
        post(`${library}/locate`, headers, { phrase });
      const zh = await locate(first.headers, '外地客户怎么申请退货？');
      expect(zh.statusCode).toBe(200);
      expect(zh.json()).toEqual({
        results: [
          {
            id: referenceId,
            title: 'サンプル26.txt',
            project: '',
            line: 3,
            excerpt: quote,
          },
        ],
      });
      const ja = await locate(first.headers, '納期はどれくらいですか？');
      expect(ja.statusCode).toBe(200);
      const excerpts = ja.json<{
        results: { line: number; excerpt: string }[];
      }>().results;
      expect(excerpts).toHaveLength(3);
      for (const passage of excerpts)
        expect(passage).toMatchObject({
          line: 2,
          excerpt: '納期を確認します。',
        });
      expect(
        (await locate(second.headers, '外地客户怎么申请退货？')).json(),
      ).toEqual({ results: [] });
      expect((await snapshot(first.headers)).json()).toMatchObject({
        runs: [],
        remaining: 5,
      });
      const otherId = other.json<{ id: string }>().id;
      for (const [id, headers] of [
        [otherId, second.headers],
        [referenceId, first.headers],
      ] as const) {
        expect(
          (
            await app.inject({
              method: 'DELETE',
              url: `${library}/${id}`,
              headers,
            })
          ).statusCode,
        ).toBe(204);
      }
      expect(
        (await locate(first.headers, '外地客户怎么申请退货？')).json(),
      ).toEqual({ results: [] });
      const large = 'x'.repeat(2 * 1024 * 1024);
      const bytes = await Promise.all(
        Array.from({ length: 6 }, (_, n) => upload(second.headers, n, large)),
      );
      expect(bytes.filter((file) => file.statusCode === 201)).toHaveLength(5);
      expect(bytes.filter((file) => file.statusCode === 409)).toHaveLength(1);

      const firstRun = randomUUID();
      const assigned = await post(`${route}/chat`, first.headers, {
        operation_id: firstRun,
        message: '納期の返信案を作って',
      });
      expect(assigned.json()).toMatchObject({
        run: { id: firstRun, revision: 0, status: 'awaiting_approval' },
      });
      expect((await snapshot(second.headers)).json()).toMatchObject({
        runs: [],
        remaining: 5,
      });
      const action = `${route}/runs/${firstRun}/actions`;
      expect(
        (await post(action, second.headers, { action: 'approve', revision: 0 }))
          .statusCode,
      ).toBe(404);

      const chat = 10_000_000 + Math.floor(Math.random() * 1_000_000_000);
      const url = (await post(`${route}/telegram/link`, first.headers)).json<{
        url: string;
      }>().url;
      const nonce = new URL(url).searchParams.get('start');
      const claim = await push(1, `/start ${String(nonce)}`, chat);
      expect(claim.statusCode).toBe(200);
      const code = /\d{6}/u.exec(claim.json<{ text: string }>().text)?.[0];
      expect(code).toBeDefined();
      expect((await push(2, 'もう少し丁寧に', chat)).statusCode).toBe(204);
      expect(
        (await post(`${route}/telegram/confirm`, second.headers, { code }))
          .statusCode,
      ).toBe(409);
      expect(
        (await post(`${route}/telegram/confirm`, first.headers, { code }))
          .statusCode,
      ).toBe(204);
      expect(await storage.link(second.tenant, chat, new Date())).toBe(false);

      const revised = await push(3, 'もう少し丁寧にしてください', chat);
      expect(revised.json<{ text: string }>().text).toContain(
        '誠にありがとうございます',
      );
      expect(
        (await push(3, 'もう少し丁寧にしてください', chat)).statusCode,
      ).toBe(204);
      expect((await snapshot(first.headers)).json()).toMatchObject({
        remaining: 3,
        runs: [{ id: firstRun, revision: 1 }],
      });
      expect(
        (await post(action, first.headers, { action: 'approve', revision: 0 }))
          .statusCode,
      ).toBe(409);
      expect(
        (
          await post(action, first.headers, { action: 'approve', revision: 1 })
        ).json(),
      ).toMatchObject({ run: { status: 'approved' } });

      await app.close();
      app = await appFor(false);
      expect((await app.inject('/ai-office')).body).not.toContain(
        'href="/console/register?product=office"',
      );
      expect((await snapshot(first.headers)).json()).toMatchObject({
        remaining: 3,
        telegram: 'linked',
        runs: [],
      });
      // Replaying an admitted creation after losing volatile run state must not re-execute.
      await post(`${route}/chat`, first.headers, {
        operation_id: firstRun,
        message: '納期の返信案を作って',
      });
      expect((await snapshot(first.headers)).json()).toMatchObject({
        remaining: 3,
      });
      expect(
        (await push(4, '请帮我起草中文报价回复', chat)).json<{ text: string }>()
          .text,
      ).toContain('报价');
      const revisions = await post(`${route}/chat`, first.headers, {
        operation_id: randomUUID(),
        message: '再简洁一点',
      });
      expect(revisions.json<{ text: string }>().text).toContain('报价后再联系');
      const concurrent = await Promise.all(
        Array.from({ length: 8 }, () =>
          trials.claim(first.tenant, randomUUID()),
        ),
      );
      expect(concurrent.filter((status) => status === 'admitted')).toHaveLength(
        1,
      );
      expect(
        (await post(`${route}/trial`, first.headers)).json(),
      ).toMatchObject({ remaining: 0 });
      // An operator ceiling affects only the selected trial, without a refund
      // or a new expiry. The same ledger and duplicate guard remain in use.
      const beforeGrant = await trials.status(first.tenant);
      await expect(
        pool.query(
          'UPDATE office_trials SET operation_limit = 1000 WHERE tenant_id = $1',
          [first.tenant],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await pool.query(
        'UPDATE office_trials SET operation_limit = 999 WHERE tenant_id = $1',
        [first.tenant],
      );
      const granted = await trials.status(first.tenant);
      expect(granted).toEqual({
        ...beforeGrant,
        operationLimit: 999,
        usedOperations: 5,
        remaining: 994,
      });
      expect(await trials.status(second.tenant)).toMatchObject({
        operationLimit: 5,
        remaining: 5,
      });
      expect(await trials.claim(first.tenant, firstRun)).toBe('duplicate');
      expect(await trials.claim(first.tenant, randomUUID())).toBe('admitted');
      expect(await trials.status(first.tenant)).toMatchObject({
        remaining: 993,
      });
      expect(
        await storage.claim({
          tenantId: second.tenant,
          operationId: randomUUID(),
          now: new Date(Date.now() + 8 * 24 * 60 * 60 * 1_000),
        }),
      ).toBe('unavailable');
      await app.inject({
        method: 'DELETE',
        url: `${route}/telegram/link`,
        headers: first.headers,
      });
      expect((await push(5, '给我看草稿', chat)).statusCode).toBe(204);
    } finally {
      await app.close();
    }
  });
});
