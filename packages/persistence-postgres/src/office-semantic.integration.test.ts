import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { tenantId, type TenantId } from '@rax-digital/domain';

import { runMigrations } from './migrations.js';
import { PostgresOfficeMaterialRepository } from './office-material-repository.js';
import { PostgresOfficeSemanticIndex } from './office-semantic-repository.js';
import { createPostgresPool } from './postgres.js';

const databaseUrl = process.env.RCG_TEST_PGVECTOR_DATABASE_URL;
const describeVector = databaseUrl === undefined ? describe.skip : describe;

describeVector('Office semantic PostgreSQL + pgvector', () => {
  const pool = createPostgresPool({
    databaseUrl: databaseUrl ?? 'postgresql://fixture.invalid/compute_gateway',
    connectTimeoutMs: 5_000,
  });
  const store = new PostgresOfficeMaterialRepository(pool);
  const index = new PostgresOfficeSemanticIndex(pool);
  const owner = tenantId(randomUUID());
  const other = tenantId(randomUUID());

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    expect(await index.ready()).toBe(true);
    for (const tenant of [owner, other]) {
      await pool.query(
        "INSERT INTO tenants (id, name, status) VALUES ($1, 'vector fixture', 'active')",
        [tenant],
      );
      await pool.query(
        `INSERT INTO customer_tenant_entitlements (tenant_id, status, plan_code, created_at, updated_at)
         VALUES ($1, 'active', 'office_trial', now(), now())`,
        [tenant],
      );
      await pool.query(
        "INSERT INTO office_trials (tenant_id, opened_at, expires_at, operation_limit) VALUES ($1, now(), now() + interval '1 hour', 5)",
        [tenant],
      );
    }
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM tenants WHERE id IN ($1, $2)', [
        owner,
        other,
      ]);
    } finally {
      await pool.end();
    }
  });

  async function add(tenant: TenantId, title: string, content: string) {
    const id = randomUUID();
    expect(
      await store.add(
        tenant,
        {
          id,
          title,
          content,
          project: '',
          bytes: Buffer.byteLength(content),
          createdAt: new Date(),
        },
        { maxBytes: 1000, maxFiles: 10, maxFileBytes: 500 },
      ),
    ).toBe('saved');
    return id;
  }

  async function reserve(tenant: TenantId, id: string, profile: string) {
    const intent = randomUUID();
    expect(
      await index.reserve({ tenant, id, profile, intent, maximumFiles: 3 }),
    ).toBe('reserved');
    return intent;
  }

  async function publish(
    tenant: TenantId,
    id: string,
    intent: string,
    embedding: readonly number[],
    text: string,
  ) {
    return index.finish({
      tenant,
      id,
      intent,
      passages: [{ line: 2, text, embedding }],
    });
  }

  it('ranks only current, authorized passages and cannot republish after removal', async () => {
    const answer = '立替精算は領収書を提出してください。';
    const original = await add(owner, '出張.txt', `出張費\n${answer}`);
    const unrelated = await add(owner, '休暇.txt', '休暇と勤怠');
    const secret = await add(other, '他社.txt', '他社だけの資料');
    expect(
      await publish(
        owner,
        original,
        await reserve(owner, original, 'current'),
        [1, 0],
        answer,
      ),
    ).toBe(true);
    expect(
      await publish(
        owner,
        unrelated,
        await reserve(owner, unrelated, 'current'),
        [0, 1],
        '休暇と勤怠',
      ),
    ).toBe(true);
    expect(
      await publish(
        other,
        secret,
        await reserve(other, secret, 'current'),
        [1, 0, 0],
        '他社だけの資料',
      ),
    ).toBe(true);

    expect(await index.search(owner, 'current', [1, 0])).toEqual([
      { id: original, title: '出張.txt', excerpt: answer, line: 2 },
    ]);
    expect(await index.search(owner, 'different-profile', [1, 0, 0])).toEqual(
      [],
    );
    expect(await index.search(other, 'current', [1, 0, 0])).toEqual([
      { id: secret, title: '他社.txt', excerpt: '他社だけの資料', line: 2 },
    ]);
    expect(await index.remove(other, original)).toBe(false);
    expect(await index.remove(owner, original)).toBe(true);
    expect(await index.search(owner, 'current', [1, 0])).toEqual([]);
    expect(await store.find(owner, original)).not.toBeNull();

    const pending = await reserve(owner, original, 'current');
    expect(await index.remove(owner, original)).toBe(true);
    expect(await publish(owner, original, pending, [1, 0], answer)).toBe(false);
    const indexing = await reserve(owner, original, 'current');
    expect(await store.remove(owner, original)).toBe(true);
    expect(await publish(owner, original, indexing, [1, 0], answer)).toBe(
      false,
    );
    expect(await index.search(owner, 'current', [1, 0])).toEqual([]);

    const expiring = await add(owner, '終了.txt', answer);
    const started = await reserve(owner, expiring, 'current');
    await pool.query(
      'UPDATE office_trials SET expires_at = clock_timestamp() WHERE tenant_id = $1',
      [owner],
    );
    expect(await publish(owner, expiring, started, [1, 0], answer)).toBe(false);
  });
});
