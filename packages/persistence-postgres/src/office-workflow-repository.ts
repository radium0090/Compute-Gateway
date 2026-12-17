import type { Pool } from 'pg';

import {
  officeTrialPlanCode,
  type OfficeStepEvent,
  type OfficeStepRecord,
  type OfficeStepSpec,
  type OfficeTaskLease,
  type OfficeWorkflowRepository,
  type TenantId,
} from '@rax-digital/domain';

interface StepRow {
  readonly position: number;
  readonly role: OfficeStepSpec['role'];
  readonly action: OfficeStepSpec['action'];
  readonly dependencies: number[];
  readonly status: OfficeStepEvent['status'];
  readonly attempts: number;
  readonly updated_at: Date;
}
interface ProtectedStepRow extends StepRow {
  readonly result: Buffer | null;
}

const projection =
  's.position,s.role,s.action,s.dependencies,s.status,s.attempts,s.updated_at';

function metadata(row: StepRow): OfficeStepEvent {
  return {
    position: row.position,
    role: row.role,
    action: row.action,
    after: row.dependencies,
    status: row.status,
    attempts: row.attempts,
    updatedAt: row.updated_at,
  };
}

const authorizedJob = `
  SELECT j.tenant_id,j.id FROM office_task_jobs j
    JOIN office_trials o ON o.tenant_id = j.tenant_id
    JOIN customer_tenant_entitlements e ON e.tenant_id = j.tenant_id
    JOIN tenants t ON t.id = j.tenant_id
  WHERE j.tenant_id = $1 AND j.id = $2 AND j.lease_id = $3
    AND j.kind = 'leader_workflow' AND j.status = 'running'
    AND j.lease_until > clock_timestamp() AND j.expires_at > clock_timestamp()
    AND t.status = 'active' AND e.status = 'active' AND e.plan_code = $4
    AND o.expires_at > clock_timestamp()
    AND EXISTS (SELECT 1 FROM customer_users u WHERE u.tenant_id = j.tenant_id
      AND u.status = 'active' AND u.email_verified_at IS NOT NULL)
`;
// Lock the parent for writes so cancellation and step completion cannot
// both win. Never take the lock across a model/tool call.
const currentLease = `WITH owner AS MATERIALIZED (${authorizedJob} FOR UPDATE OF j)`;

function leaseArgs(lease: OfficeTaskLease) {
  return [lease.job.tenant, lease.job.id, lease.leaseId, officeTrialPlanCode];
}

export class PostgresOfficeWorkflowRepository implements OfficeWorkflowRepository {
  public constructor(private readonly pool: Pool) {}

  public async read(
    lease: OfficeTaskLease,
  ): Promise<readonly OfficeStepRecord[] | null> {
    const { rows } = await this.pool.query<
      ProtectedStepRow | { position: null }
    >(
      `WITH owner AS (${authorizedJob})
       SELECT ${projection},s.result FROM owner o
       LEFT JOIN office_workflow_steps s ON s.tenant_id=o.tenant_id AND s.job_id=o.id
       ORDER BY s.position`,
      leaseArgs(lease),
    );
    if (rows.length === 0) return null;
    return rows.flatMap((row) =>
      row.position === null ? [] : [{ ...metadata(row), result: row.result }],
    );
  }

  public async seed(
    lease: OfficeTaskLease,
    plan: readonly OfficeStepSpec[],
  ): Promise<boolean> {
    const res = await this.pool.query(
      `${currentLease}
       INSERT INTO office_workflow_steps (tenant_id,job_id,position,role,action,dependencies)
       SELECT o.tenant_id,o.id,p.position,p.role,p.action,p.dependencies
       FROM owner o CROSS JOIN jsonb_to_recordset($5::jsonb) AS
         p(position smallint,role text,action text,dependencies smallint[])
       WHERE NOT EXISTS (
         SELECT 1 FROM office_workflow_steps s WHERE s.tenant_id=o.tenant_id AND s.job_id=o.id
       ) ON CONFLICT DO NOTHING`,
      [
        ...leaseArgs(lease),
        JSON.stringify(
          plan.map((step) => ({
            position: step.position,
            role: step.role,
            action: step.action,
            dependencies: step.after,
          })),
        ),
      ],
    );
    return res.rowCount === plan.length && plan.length > 0;
  }

  public async begin(
    lease: OfficeTaskLease,
    position: number,
  ): Promise<boolean> {
    const res = await this.pool.query(
      `${currentLease}
       UPDATE office_workflow_steps s
       SET status='working', attempts=attempts+1, run_lease_id=$3, updated_at=clock_timestamp()
       FROM owner o WHERE s.tenant_id=o.tenant_id AND s.job_id=o.id AND s.position=$5
         AND s.attempts<2 AND (s.status='waiting' OR (s.status='working' AND s.run_lease_id<>$3))
         AND NOT EXISTS (
           SELECT 1 FROM unnest(s.dependencies) AS d(position)
           WHERE NOT EXISTS (
             SELECT 1 FROM office_workflow_steps complete
             WHERE complete.tenant_id=s.tenant_id AND complete.job_id=s.job_id
               AND complete.position=d.position AND complete.status='completed'
           )
         )`,
      [...leaseArgs(lease), position],
    );
    return res.rowCount === 1;
  }

  public async finish(
    lease: OfficeTaskLease,
    position: number,
    result: Uint8Array | null,
  ): Promise<boolean> {
    const res = await this.pool.query(
      `${currentLease}
       UPDATE office_workflow_steps s SET status=CASE WHEN $6::bytea IS NULL THEN 'failed' ELSE 'completed' END,
         result=$6, run_lease_id=NULL, updated_at=clock_timestamp()
       FROM owner o WHERE s.tenant_id=o.tenant_id AND s.job_id=o.id AND s.position=$5
         AND s.status='working' AND s.run_lease_id=$3`,
      [
        ...leaseArgs(lease),
        position,
        result === null ? null : Buffer.from(result),
      ],
    );
    return res.rowCount === 1;
  }

  public async events(
    tenant: TenantId,
    jobId: string,
  ): Promise<readonly OfficeStepEvent[]> {
    const { rows } = await this.pool.query<StepRow>(
      `SELECT ${projection} FROM office_workflow_steps s JOIN office_task_jobs j
       ON j.tenant_id=s.tenant_id AND j.id=s.job_id
       WHERE s.tenant_id=$1 AND s.job_id=$2 AND j.expires_at>clock_timestamp() ORDER BY s.position`,
      [tenant, jobId],
    );
    return rows.map(metadata);
  }
}
