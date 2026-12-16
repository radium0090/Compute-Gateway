import type { Pool } from 'pg';

import {
  officeTrialPlanCode,
  type OfficeMaterial,
  type OfficeMaterialLimits,
  type OfficeMaterialRepository,
  type OfficeMaterialSummary,
  type TenantId,
} from '@rax-digital/domain';

type SummaryRow = Omit<OfficeMaterialSummary, 'createdAt'> & {
  readonly created_at: Date;
};
type MaterialRow = SummaryRow & Pick<OfficeMaterial, 'content'>;

const fields = 'id, title, project, bytes, created_at';

function summary(row: SummaryRow): OfficeMaterialSummary {
  const { id, title, project, bytes, created_at: createdAt } = row;
  return { id, title, project, bytes, createdAt };
}

function material(row: MaterialRow): OfficeMaterial {
  return { ...summary(row), content: row.content };
}

/** Tenant scope is compulsory for every access, including reads by document ID. */
export class PostgresOfficeMaterialRepository implements OfficeMaterialRepository {
  public constructor(private readonly pool: Pool) {}

  public async list(tenant: TenantId) {
    const { rows } = await this.pool.query<SummaryRow>(
      `SELECT ${fields} FROM office_materials WHERE tenant_id = $1
       ORDER BY created_at DESC, id DESC`,
      [tenant],
    );
    return rows.map(summary);
  }

  public async find(tenant: TenantId, id: string) {
    const { rows } = await this.pool.query<MaterialRow>(
      `SELECT ${fields}, content FROM office_materials WHERE tenant_id = $1 AND id = $2`,
      [tenant, id],
    );
    return rows[0] === undefined ? null : material(rows[0]);
  }

  public async match(tenant: TenantId, phrase: string) {
    const { rows } = await this.pool.query<MaterialRow>(
      `SELECT ${fields}, content FROM office_materials WHERE tenant_id = $1
       AND (strpos(lower(title), $2) > 0 OR strpos(lower(content), $2) > 0)
       ORDER BY created_at DESC, id DESC LIMIT 8`,
      [tenant, phrase],
    );
    return rows.map(material);
  }

  public async add(
    tenant: TenantId,
    document: OfficeMaterial,
    limits: OfficeMaterialLimits,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Lock the trial owner before counting so two uploads cannot consume
      // the same last slot or free bytes. Read usage after acquiring the lock.
      const lock = await client.query(
        'SELECT tenant_id FROM office_trials WHERE tenant_id = $1 FOR UPDATE',
        [tenant],
      );
      const allowance =
        lock.rowCount === 1
          ? await client.query<{
              readonly permitted: boolean;
              readonly files: number;
              readonly bytes: number;
            }>(
              `SELECT EXISTS (
           SELECT 1 FROM office_trials o
           JOIN tenants t ON t.id = o.tenant_id
           JOIN customer_tenant_entitlements e ON e.tenant_id = o.tenant_id
           WHERE o.tenant_id = $1 AND o.expires_at > clock_timestamp()
           AND t.status = 'active' AND e.status = 'active' AND e.plan_code = $2
         ) AS permitted, count(*)::integer AS files,
           COALESCE(sum(bytes), 0)::integer AS bytes
         FROM office_materials WHERE tenant_id = $1`,
              [tenant, officeTrialPlanCode],
            )
          : undefined;
      const budget = allowance?.rows[0];
      if (!budget?.permitted) {
        await client.query('COMMIT');
        return 'unavailable' as const;
      }
      if (
        budget.files >= limits.maxFiles ||
        budget.bytes + document.bytes > limits.maxBytes
      ) {
        await client.query('COMMIT');
        return 'full' as const;
      }
      await client.query(
        `INSERT INTO office_materials (tenant_id, id, title, project, content, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          tenant,
          document.id,
          document.title,
          document.project,
          document.content,
          document.createdAt,
        ],
      );
      await client.query('COMMIT');
      return 'saved' as const;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  public async remove(tenant: TenantId, id: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM office_materials WHERE tenant_id = $1 AND id = $2',
      [tenant, id],
    );
    return rowCount === 1;
  }
}
