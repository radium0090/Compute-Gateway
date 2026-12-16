import type { Pool } from 'pg';

import {
  officeTrialPlanCode,
  tenantId,
  type OfficeTaskAdmission,
  type OfficeTaskFixture,
  type OfficeTaskJob,
  type OfficeTaskLease,
  type OfficeTaskRepository,
  type OfficeTaskStatus,
  type TenantId,
} from '@rax-digital/domain';

interface JobRow {
  readonly tenant_id: string;
  readonly id: string;
  readonly fixture: OfficeTaskFixture;
  readonly status: OfficeTaskStatus;
  readonly attempts: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly expires_at: Date;
  readonly lease_until: Date | null;
}

const activeTrial = `
  FROM office_trials o
  JOIN tenants t ON t.id = o.tenant_id
  JOIN customer_tenant_entitlements e ON e.tenant_id = o.tenant_id
  WHERE o.tenant_id = $1 AND e.plan_code = $3 AND t.status = 'active'
    AND e.status = 'active' AND o.expires_at > clock_timestamp()
    AND EXISTS (SELECT 1 FROM customer_users u
      WHERE u.tenant_id = o.tenant_id AND u.status = 'active'
        AND u.email_verified_at IS NOT NULL)
`;

function toJob(row: JobRow): OfficeTaskJob {
  return {
    tenant: tenantId(row.tenant_id),
    id: row.id,
    fixture: row.fixture,
    status: row.status,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

export class PostgresOfficeTaskRepository implements OfficeTaskRepository {
  public constructor(private readonly pool: Pool) {}

  public async enqueue(
    tenant: TenantId,
    id: string,
    fixture: OfficeTaskFixture,
  ): Promise<OfficeTaskAdmission> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Use the same trial-row lock as Console and Telegram admission. Charge
      // and job enqueue are one transaction, so a crash cannot leave them split.
      const eligible = await client.query<{ operation_limit: number }>(
        `SELECT o.operation_limit ${activeTrial} AND $2::uuid IS NOT NULL FOR UPDATE OF o`,
        [tenant, id, officeTrialPlanCode],
      );
      let result: OfficeTaskAdmission = { status: 'unavailable' };
      const trial = eligible.rows[0];
      if (trial !== undefined) {
        const saved = await client.query<JobRow>(
          `SELECT * FROM office_task_jobs WHERE tenant_id = $1 AND id = $2
             AND expires_at > clock_timestamp()`,
          [tenant, id],
        );
        const prior = saved.rows[0];
        if (prior !== undefined) {
          result =
            prior.fixture === fixture
              ? { status: 'replay', job: toJob(prior) }
              : { status: 'conflict' };
        } else {
          const usage = await client.query<{
            used: number;
            operation_seen: boolean;
          }>(
            `SELECT count(*)::integer AS used,
                    coalesce(bool_or(operation_id = $2), false) AS operation_seen
              FROM office_trial_operations WHERE tenant_id = $1`,
            [tenant, id],
          );
          const budget = usage.rows[0];
          if (budget?.operation_seen) result = { status: 'conflict' };
          else if (
            budget !== undefined &&
            budget.used < trial.operation_limit
          ) {
            await client.query(
              `INSERT INTO office_trial_operations (tenant_id, operation_id, admitted_at)
               VALUES ($1, $2, clock_timestamp())`,
              [tenant, id],
            );
            const savedJob = await client.query<JobRow>(
              `INSERT INTO office_task_jobs (tenant_id, id, fixture, status, created_at, updated_at, expires_at)
               VALUES ($1, $2, $3, 'queued', statement_timestamp(), statement_timestamp(),
                       statement_timestamp() + interval '7 days')
               RETURNING *`,
              [tenant, id, fixture],
            );
            const job = savedJob.rows[0];
            if (!job)
              throw new Error('Office task insertion did not return a row');
            result = { status: 'queued', job: toJob(job) };
          } else result = { status: 'exhausted' };
        }
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  public async get(
    tenant: TenantId,
    id: string,
  ): Promise<OfficeTaskJob | null> {
    const { rows } = await this.pool.query<JobRow>(
      `SELECT * FROM office_task_jobs
       WHERE tenant_id = $1 AND id = $2 AND expires_at > clock_timestamp()`,
      [tenant, id],
    );
    return rows[0] === undefined ? null : toJob(rows[0]);
  }

  public async claim(
    tenant: TenantId,
    leaseId: string,
  ): Promise<OfficeTaskLease | null> {
    // A worker may take over once after another process disappears. Retiring
    // expired second attempts prevents jobs from looking active forever.
    await this.pool.query(
      `UPDATE office_task_jobs SET status = 'failed', lease_id = NULL, lease_until = NULL,
         updated_at = clock_timestamp()
       WHERE tenant_id = $1 AND status = 'running' AND attempts = 2 AND lease_until <= clock_timestamp()`,
      [tenant],
    );
    const { rows } = await this.pool.query<JobRow>(
      `WITH candidate AS (
          SELECT j.tenant_id, j.id FROM office_task_jobs j
          WHERE j.tenant_id = $1 AND j.expires_at > clock_timestamp() AND j.attempts < 2
            AND (j.status = 'queued' OR (j.status = 'running' AND j.lease_until <= clock_timestamp()))
            AND EXISTS (SELECT 1 ${activeTrial})
          ORDER BY j.created_at, j.id
          LIMIT 1 FOR UPDATE OF j SKIP LOCKED
        )
        UPDATE office_task_jobs j
        SET status = 'running', attempts = j.attempts + 1, lease_id = $2,
          lease_until = statement_timestamp() + interval '60 seconds',
          updated_at = clock_timestamp()
        FROM candidate c WHERE j.tenant_id = c.tenant_id AND j.id = c.id
        RETURNING j.*`,
      [tenant, leaseId, officeTrialPlanCode],
    );
    const row = rows[0];
    if (!row?.lease_until) return null;
    return { job: toJob(row), leaseId, until: row.lease_until };
  }

  public async finish(
    lease: OfficeTaskLease,
    status: 'completed' | 'failed',
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE office_task_jobs SET status = $4, lease_id = NULL, lease_until = NULL,
          updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'running' AND attempts = $5
          AND lease_until > clock_timestamp() AND expires_at > clock_timestamp()`,
      [
        lease.job.tenant,
        lease.job.id,
        lease.leaseId,
        status,
        lease.job.attempts,
      ],
    );
    return result.rowCount === 1;
  }

  public async cancel(tenant: TenantId, id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE office_task_jobs SET status = 'cancelled', lease_id = NULL, lease_until = NULL,
          updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND id = $2 AND status IN ('queued', 'running')
          AND expires_at > clock_timestamp()`,
      [tenant, id],
    );
    return result.rowCount === 1;
  }
}
