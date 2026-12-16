import type { Pool, PoolClient } from 'pg';
import pgvector from 'pgvector';

import {
  officeSemanticDistanceLimit,
  officeTrialPlanCode,
  type OfficeSemanticHit,
  type OfficeSemanticIndex,
  type TenantId,
} from '@rax-digital/domain';

type Reserve = Parameters<OfficeSemanticIndex['reserve']>[0];
type Finish = Parameters<OfficeSemanticIndex['finish']>[0];

/** pgvector ranks candidates; relational joins and foreign keys enforce visibility. */
export class PostgresOfficeSemanticIndex implements OfficeSemanticIndex {
  public constructor(private readonly pool: Pool) {}

  public async ready(): Promise<boolean> {
    const { rows } = await this.pool.query<{ present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector')
       AND to_regtype('vector') IS NOT NULL
       AND to_regclass('office_semantic_sources') IS NOT NULL AS present`,
    );
    return rows[0]?.present === true;
  }

  public async indexed(tenant: TenantId, profile: string) {
    const { rows } = await this.pool.query<{ material_id: string }>(
      `SELECT material_id FROM office_semantic_sources
       WHERE tenant_id = $1 AND profile = $2 AND indexed_at IS NOT NULL`,
      [tenant, profile],
    );
    return rows.map((row) => row.material_id);
  }

  public async enabled(tenant: TenantId) {
    const schema = await this.pool.query<{ present: boolean }>(
      "SELECT to_regclass('office_semantic_sources') IS NOT NULL AS present",
    );
    if (schema.rows[0]?.present !== true) return [];
    const { rows } = await this.pool.query<{ material_id: string }>(
      `SELECT material_id FROM office_semantic_sources WHERE tenant_id = $1`,
      [tenant],
    );
    return rows.map((row) => row.material_id);
  }

  public reserve(input: Reserve): ReturnType<OfficeSemanticIndex['reserve']> {
    return this.transaction(async (client) => {
      const { tenant, id, intent, profile, maximumFiles } = input;
      // Serialize quota reservations, not the embedding call. Abandoned work
      // can be reclaimed without letting its late response publish passages.
      const trial = await client.query(
        `SELECT o.tenant_id FROM office_trials o
         JOIN tenants t ON t.id = o.tenant_id
         JOIN customer_tenant_entitlements e ON e.tenant_id = o.tenant_id
         WHERE o.tenant_id = $1 AND o.expires_at > clock_timestamp()
         AND t.status = 'active' AND e.status = 'active' AND e.plan_code = $2
         FOR UPDATE OF o`,
        [tenant, officeTrialPlanCode],
      );
      if (trial.rowCount !== 1) return 'missing';
      const file = await client.query(
        'SELECT id FROM office_materials WHERE tenant_id = $1 AND id = $2 FOR KEY SHARE',
        [tenant, id],
      );
      if (file.rowCount !== 1) return 'missing';
      await client.query(
        `DELETE FROM office_semantic_sources WHERE tenant_id = $1 AND indexed_at IS NULL
         AND requested_at < clock_timestamp() - interval '60 seconds'`,
        [tenant],
      );
      const current = await client.query<{ profile: string; indexed: boolean }>(
        `SELECT profile, indexed_at IS NOT NULL AS indexed FROM office_semantic_sources
         WHERE tenant_id = $1 AND material_id = $2 FOR UPDATE`,
        [tenant, id],
      );
      const source = current.rows[0];
      if (source !== undefined && !source.indexed) return 'busy';
      if (source?.profile === profile) return 'indexed';
      if (source === undefined) {
        const allowance = await client.query<{ files: number }>(
          'SELECT count(*)::integer AS files FROM office_semantic_sources WHERE tenant_id = $1',
          [tenant],
        );
        if ((allowance.rows[0]?.files ?? maximumFiles) >= maximumFiles)
          return 'full';
      }
      await client.query(
        `INSERT INTO office_semantic_sources (tenant_id, material_id, profile, intent)
         VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, material_id) DO UPDATE
         SET profile = EXCLUDED.profile, intent = EXCLUDED.intent,
             indexed_at = NULL, requested_at = clock_timestamp()`,
        [tenant, id, profile, intent],
      );
      return 'reserved';
    });
  }

  public finish(input: Finish): Promise<boolean> {
    return this.transaction(async (client) => {
      const { tenant, id, intent, passages } = input;
      const lease = await client.query(
        `UPDATE office_semantic_sources SET indexed_at = clock_timestamp()
         WHERE tenant_id = $1 AND material_id = $2 AND intent = $3 AND indexed_at IS NULL
         AND EXISTS (
           SELECT 1 FROM office_trials o JOIN tenants t ON t.id = o.tenant_id
           JOIN customer_tenant_entitlements e ON e.tenant_id = t.id
           WHERE o.tenant_id = $1 AND o.expires_at > clock_timestamp()
           AND t.status = 'active' AND e.status = 'active' AND e.plan_code = $4
         )`,
        [tenant, id, intent, officeTrialPlanCode],
      );
      if (lease.rowCount !== 1) return false;
      await client.query(
        'DELETE FROM office_semantic_passages WHERE tenant_id = $1 AND material_id = $2',
        [tenant, id],
      );
      for (const [position, passage] of passages.entries()) {
        await client.query(
          `INSERT INTO office_semantic_passages
           (tenant_id, material_id, position, source_line, excerpt, embedding)
           VALUES ($1, $2, $3, $4, $5, $6::real[])`,
          [tenant, id, position, passage.line, passage.text, passage.embedding],
        );
      }
      return true;
    });
  }

  public async abandon(tenant: TenantId, id: string, intent: string) {
    await this.pool.query(
      `DELETE FROM office_semantic_sources
       WHERE tenant_id = $1 AND material_id = $2 AND intent = $3 AND indexed_at IS NULL`,
      [tenant, id, intent],
    );
  }

  public async remove(tenant: TenantId, id: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM office_semantic_sources WHERE tenant_id = $1 AND material_id = $2',
      [tenant, id],
    );
    return rowCount === 1;
  }

  public async search(
    tenant: TenantId,
    profile: string,
    embedding: readonly number[],
  ) {
    const { rows } = await this.pool.query<OfficeSemanticHit>(
      `WITH candidates AS MATERIALIZED (
         SELECT m.id, m.title, p.source_line AS line, p.excerpt, p.embedding
         FROM office_materials m
         JOIN office_semantic_sources s ON (s.tenant_id, s.material_id) = (m.tenant_id, m.id)
         JOIN office_semantic_passages p ON (p.tenant_id, p.material_id) = (s.tenant_id, s.material_id)
         WHERE m.tenant_id = $1 AND s.profile = $2 AND s.indexed_at IS NOT NULL
       ), ranked AS (
         SELECT id, title, line, excerpt, embedding::vector <=> $3::vector AS distance
         FROM candidates
       )
       SELECT id, title, line, excerpt FROM ranked
       WHERE distance <= $4 ORDER BY distance, id, line LIMIT 4`,
      [
        tenant,
        profile,
        pgvector.toSql([...embedding]),
        officeSemanticDistanceLimit,
      ],
    );
    return rows;
  }

  private async transaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
