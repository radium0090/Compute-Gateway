import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { runMigrations } from './migrations.js';
import { createPostgresPool } from './postgres.js';
import { PostgresOperations } from './operations.js';
const databaseUrl = process.env.RCG_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('Operations isolation', () => {
  const db = createPostgresPool({
    databaseUrl: databaseUrl ?? 'postgresql://invalid.invalid/test',
    connectTimeoutMs: 5000,
    maxConnections: 4,
  });
  const store = new PostgresOperations(db);
  const actor = randomUUID(),
    tenant = randomUUID(),
    campaign = randomUUID(),
    inquiry = randomUUID();
  const ctx = { actor, request: 'test_ops' };
  beforeAll(async () => {
    await runMigrations(db, 'db/migrations');
    await db.query(
      `INSERT INTO admin_users(id,email,display_name,password_hash,status,created_at,updated_at)
 VALUES($1,$2,'Test','scrypt$v=1$N=32768$r=8$p=3$AAAAAAAAAAAAAAAAAAAAAA$bSiBtLmp2p10SfHCPaF2JTc6SdKodsv8cpvatDq-dok','active',now(),now())`,
      [actor, actor + '@example.com'],
    );
    await db.query(
      "INSERT INTO tenants(id,name,status) VALUES ($1,'ops','active')",
      [tenant],
    );
    await db.query(
      `INSERT INTO customer_tenant_entitlements(tenant_id,status,plan_code,created_at,updated_at) VALUES ($1,'active','office_trial',now(),now())`,
      [tenant],
    );
    await db.query(
      "INSERT INTO office_trials VALUES ($1,now(),now()+interval '1 day',5)",
      [tenant],
    );
    for (let i = 0; i < 2; i++)
      await db.query(
        'INSERT INTO office_trial_operations VALUES ($1,$2,now())',
        [tenant, randomUUID()],
      );
    await db.query(
      `INSERT INTO business_inquiries(id,name,email,message,consented_at,request_id,created_at,updated_at)
 VALUES ($1,'Test','customer@example.com','Test message only',now(),$2,now(),now())`,
      [inquiry, randomUUID()],
    );
  });
  afterAll(async () => {
    await db.query('DELETE FROM business_inquiries WHERE id=$1', [inquiry]);
    await db.query('DELETE FROM office_sponsors WHERE id=$1', [campaign]);
    await db.query(
      'DELETE FROM operator_audit_events WHERE actor_admin_user_id=$1',
      [actor],
    );
    await db.query('DELETE FROM admin_users WHERE id=$1', [actor]);
    await db.query('DELETE FROM tenants WHERE id=$1', [tenant]);
    await db.end();
  });
  it('serializes duplicates and keeps credits separate from trial claims', async () => {
    const grant = {
      kind: 'credits',
      tenant,
      expected: 0,
      delta: 100,
      reason: 'grant',
    } as const;
    const changes = await Promise.all(
      [1, 2].map(() => store.change(ctx, { ...grant, id: randomUUID() })),
    );
    expect(changes.filter(Boolean)).toHaveLength(1);
    const change = (limit: number) =>
      store.change(ctx, {
        kind: 'trial',
        tenant,
        id: randomUUID(),
        expected: 5,
        limit,
      });
    expect(await change(1)).toBe(false);
    expect(await change(6)).toBe(true);
    expect(await change(7)).toBe(false);
    const report = await store.report();
    expect(report.offices.find((o) => o.tenant === tenant)).toMatchObject({
      used: 2,
      ceiling: 6,
      credits: 100,
    });
    expect(JSON.stringify(report)).not.toContain('customer@example.com');
  });
  it('only serves published locale-matched trial placements', async () => {
    const draft = {
      advertiser: 'Sample',
      headline: 'Text',
      destination: 'https://example.org',
      locale: 'ja',
      startsAt: '2020-01-01T00:00:00Z',
      endsAt: '2090-01-01T00:00:00Z',
    } as const;
    expect(
      await store.change(ctx, { kind: 'sponsor', id: campaign, draft }),
    ).toBe(true);
    expect(await store.placement(tenant, 'ja')).toBeNull();
    const toggle = (enabled: boolean) =>
      store.change(ctx, {
        kind: 'placement',
        id: randomUUID(),
        campaign,
        enabled,
      });
    expect(await toggle(true)).toBe(true);
    expect(await store.placement(tenant, 'ja')).toMatchObject({
      headline: 'Text',
    });
    expect(await store.placement(tenant, 'zh')).toBeNull();
    expect(await store.placement(randomUUID(), 'ja')).toBeNull();
    expect(await toggle(false)).toBe(true);
    expect(await store.placement(tenant, 'ja')).toBeNull();
  });
  it('never replays uncertain replies', async () => {
    const id = randomUUID();
    expect(await store.reserveReply(ctx, id, inquiry)).toBe(
      'customer@example.com',
    );
    expect(await store.reserveReply(ctx, randomUUID(), inquiry)).toBeNull();
    await store.settleReply(id, 'unknown');
    expect(await store.reserveReply(ctx, randomUUID(), inquiry)).toBeNull();
  });
});
