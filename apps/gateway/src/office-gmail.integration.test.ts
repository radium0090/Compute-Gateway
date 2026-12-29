import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import {
  OfficeGmail,
  OfficeMailWatches,
  type MailPreview,
} from '@rax-digital/application';
import { GmailOAuthClient } from '@rax-digital/auth';
import { customerUserId, tenantId } from '@rax-digital/domain';
import {
  createPostgresPool,
  PostgresGmailGrants,
  PostgresMailWatches,
  PostgresOfficeTrialRepository,
  runMigrations,
} from '@rax-digital/persistence-postgres';
import { createOfficeTaskCipher } from './office-task-cipher.js';

const url = process.env.RCG_TEST_DATABASE_URL;
describe.skipIf(!url)('Office Gmail consent on PostgreSQL', () => {
  const pool = createPostgresPool({
    databaseUrl: url ?? 'postgresql://test.invalid/rcg',
    connectTimeoutMs: 5000,
  });
  const store = new PostgresGmailGrants(pool);
  const tenant = tenantId(randomUUID());
  const actor = {
    tenantId: tenant,
    userId: customerUserId(randomUUID()),
    sessionHash: randomUUID(),
  };
  const coworker = { ...actor, userId: customerUserId(randomUUID()) };
  const token = randomUUID();
  const profile = {
    consoleOrigin: 'https://example.invalid',
    clientId: 'fixture',
    clientSecret: randomUUID(),
  };
  const transport = vi.fn<typeof fetch>((endpoint) =>
    Promise.resolve(
      (endpoint instanceof Request
        ? endpoint.url
        : endpoint.toString()
      ).endsWith('/revoke')
        ? new Response(null, { status: 500 })
        : Response.json({
            token_type: 'Bearer',
            scope: 'https://www.googleapis.com/auth/gmail.readonly',
            access_token: randomUUID(),
            refresh_token: token,
          }),
    ),
  );
  const cipher = createOfficeTaskCipher(
    randomBytes(32).toString('base64url'),
    'rax-office-gmail',
  );
  const entered = Promise.withResolvers<boolean>();
  const results = Promise.withResolvers<MailPreview[]>();
  const matches = vi.fn<() => Promise<string[]>>(() =>
    Promise.resolve(['id1']),
  );
  const build = () =>
    new OfficeGmail(
      tenant,
      store,
      cipher,
      new GmailOAuthClient({ ...profile, fetchImpl: transport }),
      {
        matches,
        preview: () => {
          entered.resolve(true);
          return results.promise;
        },
      },
      (state) => createHash('sha256').update(state).digest('hex'),
    );
  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    await pool.query(
      "INSERT INTO tenants(id,name,status) VALUES ($1,'fixture','active')",
      [tenant],
    );
    for (const who of [actor, coworker])
      await pool.query(
        "INSERT INTO customer_users(id,tenant_id,email,display_name,password_hash,status,email_verified_at,created_at,updated_at) VALUES ($1,$2,$3,'fixture','scrypt$v=1$N=1$r=1$p=1$fixture$fixture','active',now(),now(),now())",
        [who.userId, tenant, randomUUID() + '@example.invalid'],
      );
    await pool.query(
      "INSERT INTO customer_tenant_entitlements(tenant_id,status,plan_code,created_at,updated_at) VALUES ($1,'active','office_trial',now(),now())",
      [tenant],
    );
    await pool.query(
      "INSERT INTO office_trials(tenant_id,opened_at,expires_at,operation_limit) VALUES($1,now(),now()+interval '1 day',5)",
      [tenant],
    );
  });
  afterAll(async () => {
    await pool.query('DELETE FROM customer_users WHERE tenant_id=$1', [tenant]);
    await pool.query('DELETE FROM tenants WHERE id=$1', [tenant]);
    await pool.end();
  });
  it('scopes encrypted grants to one member, survives restart and drops a late preview on unlink', async () => {
    const service = build();
    const auth = new URL((await service.begin(actor)) ?? '');
    expect(
      await service.complete(
        actor,
        auth.searchParams.get('state') ?? '',
        randomUUID(),
      ),
    ).toBe(true);
    const grant = await store.read(actor);
    expect(grant).not.toBeNull();
    expect(Buffer.from(grant?.sealed ?? []).includes(token)).toBe(false);
    const restart = build();
    expect(await restart.connected(actor)).toBe(true);
    expect(await restart.begin(actor)).toBeNull();
    expect(await restart.connected(coworker)).toBe(false);
    expect(await restart.disconnect(coworker)).toBe('absent');
    expect(
      await restart.preview(
        coworker,
        'is:unread',
        new AbortController().signal,
      ),
    ).toBeNull();
    const pending = restart.preview(
      actor,
      'label:orders',
      new AbortController().signal,
    );
    await entered.promise;
    expect(await service.disconnect(actor)).toBe('local_only');
    results.resolve([{ subject: 'late', from: 'test', date: 'today' }]);
    expect(await pending).toBeNull();
    expect(await store.read(actor)).toBeNull();
  });
  it('uses personal bindings, charges once under concurrent checks, deduplicates and fences revoked work', async () => {
    const mail = build();
    const auth = new URL((await mail.begin(actor)) ?? '');
    expect(
      await mail.complete(
        actor,
        auth.searchParams.get('state') ?? '',
        randomUUID(),
      ),
    ).toBe(true);
    const bindings = new PostgresOfficeTrialRepository(pool);
    const send = vi.fn(() => Promise.resolve(true));
    const watchStore = new PostgresMailWatches(pool);
    const worker = () =>
      new OfficeMailWatches(
        mail,
        watchStore,
        cipher,
        randomUUID,
        (value) => createHash('sha256').update(value).digest('hex'),
        send,
      );
    const rules = worker();
    const input = {
      firstAt: new Date(Date.now() + 300000).toISOString(),
      cadence: 'daily' as const,
      consent: true,
      query: 'label:private-orders',
    };
    const due = () =>
      pool.query(
        "UPDATE office_mail_watches SET next_at=now()-interval '3 seconds' WHERE tenant_id=$1",
        [tenant],
      );
    const tick = () => worker().tick(new AbortController().signal);
    try {
      for (const member of [undefined, coworker.userId]) {
        expect(await bindings.link(tenant, 10234, new Date(), member)).toBe(
          true,
        );
        expect(await rules.create(actor, input)).toBe(false);
        await bindings.unlink(tenant);
      }
      expect(await bindings.link(tenant, 10234, new Date(), actor.userId)).toBe(
        true,
      );
      expect(await rules.create(actor, input)).toBe(true);
      expect(await rules.create(actor, input)).toBe(false);
      expect((await rules.status(coworker)).rule).toBeNull();
      const first = (await rules.status(actor)).rule;
      expect(first?.query).toBe(input.query);
      expect(
        Buffer.from(
          (await watchStore.status(actor)).watch?.payload ?? [],
        ).includes(input.query),
      ).toBe(false);
      await rules.cancel(coworker, first?.id ?? '');
      await due();
      await Promise.all([tick(), tick()]);
      expect((await rules.status(actor)).rule?.outcome).toBe('sent');
      expect(send).toHaveBeenCalledWith(10234, expect.any(AbortSignal));
      expect(matches).toHaveBeenCalledTimes(1);
      expect(
        (
          await pool.query(
            'SELECT 1 FROM office_trial_operations WHERE tenant_id=$1',
            [tenant],
          )
        ).rowCount,
      ).toBe(1);
      await due();
      await tick();
      expect(send).toHaveBeenCalledTimes(1);
      expect((await rules.status(actor)).rule?.outcome).toBe('unchanged');
      const pending = Promise.withResolvers<string[]>();
      const started = Promise.withResolvers<boolean>();
      matches.mockImplementationOnce(() => {
        started.resolve(true);
        return pending.promise;
      });
      await due();
      const checking = tick();
      await Promise.race([started.promise, checking]);
      await bindings.unlink(tenant);
      pending.resolve(['id2']);
      await checking;
      expect(send).toHaveBeenCalledTimes(1);
      expect((await rules.status(actor)).rule).toBeNull();
      await bindings.link(tenant, 10234, new Date(), actor.userId);
      expect(await rules.create(actor, { ...input, cadence: 'weekly' })).toBe(
        true,
      );
      await rules.cancel(actor, first?.id ?? '');
      expect((await rules.status(actor)).rule?.cadence).toBe('weekly');
      await pool.query(
        'UPDATE office_trials SET operation_limit=3 WHERE tenant_id=$1',
        [tenant],
      );
      await due();
      await tick();
      expect((await rules.status(actor)).rule?.outcome).toBe('exhausted');
      await mail.disconnect(actor);
      expect((await rules.status(actor)).rule).toBeNull();
    } finally {
      await bindings.unlink(tenant);
      await store.remove(actor);
    }
  });
  it('prevents stale commits after cancellation, cross-process restart and account suspension', async () => {
    const a = 'a'.repeat(64),
      b = 'b'.repeat(64);
    const sealed = randomBytes(100);
    expect(await store.begin(actor, a)).toBe(true);
    await store.remove(actor);
    expect(await store.commit(actor, { attempt: a, sealed })).toBe(false);
    expect(await store.begin(actor, b)).toBe(true);
    expect(await store.commit(actor, { attempt: a, sealed })).toBe(false);
    expect(await store.commit(coworker, { attempt: b, sealed })).toBe(false);
    await pool.query(
      "UPDATE customer_users SET status='disabled' WHERE id=$1",
      [actor.userId],
    );
    try {
      expect(await store.commit(actor, { attempt: b, sealed })).toBe(false);
      expect(await store.begin(actor, a)).toBe(false);
    } finally {
      await pool.query(
        "UPDATE customer_users SET status='active' WHERE id=$1",
        [actor.userId],
      );
      await store.remove(actor);
    }
  });
});
