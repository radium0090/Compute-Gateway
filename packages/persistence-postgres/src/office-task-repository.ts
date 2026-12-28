import type { Pool, PoolClient } from 'pg';

import {
  officeTrialPlanCode,
  tenantId,
  type OfficeTaskAdmission,
  type OfficeTaskFinish,
  type OfficeTaskJob,
  type OfficeTaskKind,
  type OfficeTaskLease,
  type OfficeTaskNotice,
  type OfficeTaskNoticeAttempt,
  type OfficeTaskRecord,
  type OfficeTaskRepository,
  type OfficeTaskStatus,
  type TenantId,
} from '@rax-digital/domain';

interface JobRow {
  readonly tenant_id: string;
  readonly id: string;
  readonly status: OfficeTaskStatus;
  readonly notify: boolean;
  readonly notice: OfficeTaskNotice;
  readonly attempts: number;
  readonly created_at: Date;
  readonly scheduled_at: Date | null;
  readonly updated_at: Date;
  readonly expires_at: Date;
}
type ExecutionRow = JobRow & {
  readonly kind: OfficeTaskKind;
  readonly payload: Buffer | null;
  readonly lease_until: Date | null;
};

const metadata =
  'tenant_id,id,status,notify,notice,attempts,created_at,updated_at,expires_at,scheduled_at';
const trialJoinsFor = (plan: '$2' | '$7') => `
  FROM office_trials o JOIN tenants t ON t.id = o.tenant_id
  JOIN customer_tenant_entitlements e ON e.tenant_id = o.tenant_id
  WHERE o.tenant_id = $1 AND e.plan_code = ${plan} AND t.status = 'active'
    AND e.status = 'active' AND o.expires_at > clock_timestamp()
    AND EXISTS (SELECT 1 FROM customer_users u
      WHERE u.tenant_id = o.tenant_id AND u.status = 'active'
        AND u.email_verified_at IS NOT NULL)
`;
export const trialJoins = trialJoinsFor('$2');

function toJob(row: JobRow): OfficeTaskJob {
  return {
    tenant: tenantId(row.tenant_id),
    id: row.id,
    status: row.status,
    notify: row.notify,
    notice: row.notice,
    attempts: row.attempts,
    createdAt: row.created_at,
    ...(row.scheduled_at ? { scheduledAt: row.scheduled_at } : {}),
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}

export async function inTaskTransaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function admitTask(
  client: PoolClient,
  tenant: TenantId,
  id: string,
  payload: Uint8Array,
  notify: boolean,
  kind: OfficeTaskKind = 'leader_text',
  scheduledAt?: Date,
): Promise<OfficeTaskAdmission> {
  // A usage charge and its task appear together. The lock is the same
  // trial-row lock used for ordinary chat and Telegram admission.
  const eligible = await client.query<{
    operation_limit: number;
    valid_time: boolean;
    chat: string | null;
  }>(
    `SELECT o.operation_limit,
          ($3::timestamptz IS NULL OR
            ($3 > clock_timestamp() AND $3 <= transaction_timestamp() + interval '24 hours'
             AND $3 < o.expires_at - interval '1 minute')) AS valid_time,
          (SELECT b.chat_id FROM office_trial_telegram_bindings b WHERE b.tenant_id = o.tenant_id) AS chat
          ${trialJoins} FOR UPDATE OF o`,
    [tenant, officeTrialPlanCode, scheduledAt ?? null],
  );
  const trial = eligible.rows[0];
  let result: OfficeTaskAdmission = { status: 'unavailable' };
  if (trial !== undefined) {
    const prior = (
      await client.query<JobRow>(
        `SELECT ${metadata} FROM office_task_jobs WHERE tenant_id = $1 AND id = $2
             AND expires_at > clock_timestamp()`,
        [tenant, id],
      )
    ).rows[0];
    if (prior !== undefined) {
      // Never replace a saved task or change its notification on retry.
      result =
        prior.scheduled_at?.getTime() === scheduledAt?.getTime()
          ? { status: 'replay', job: toJob(prior) }
          : { status: 'conflict' };
    } else if (!trial.valid_time) {
      result = { status: 'invalid_schedule' };
    } else if (notify && trial.chat === null) {
      result = { status: 'notification_unavailable' };
    } else {
      const usage = (
        await client.query<{
          used: number;
          seen: boolean;
          pending: number;
        }>(
          `SELECT count(*)::integer AS used,
                    coalesce(bool_or(operation_id = $2), false) AS seen,
                    (SELECT count(*)::integer FROM office_task_jobs j
                       WHERE j.tenant_id = $1 AND status IN ('scheduled','queued', 'running')
                         AND expires_at > clock_timestamp()) AS pending
              FROM office_trial_operations WHERE tenant_id = $1`,
          [tenant, id],
        )
      ).rows[0];
      if (!usage) throw new Error('Office usage query returned no row');
      if (usage.seen) result = { status: 'conflict' };
      else if (usage.used >= trial.operation_limit)
        result = { status: 'exhausted' };
      else if (usage.pending >= 4) result = { status: 'busy' };
      else {
        await client.query(
          `INSERT INTO office_trial_operations (tenant_id, operation_id, admitted_at)
               VALUES ($1, $2, statement_timestamp())`,
          [tenant, id],
        );
        const job = (
          await client.query<JobRow>(
            `INSERT INTO office_task_jobs (tenant_id,id,kind,status,payload,notify,notice_chat_id,created_at,updated_at,expires_at,scheduled_at)
               VALUES ($1,$2,$6,CASE WHEN $7::timestamptz IS NULL THEN 'queued' ELSE 'scheduled' END,
                 $3,$4,$5,transaction_timestamp(),statement_timestamp(),
                 transaction_timestamp() + interval '7 days',$7)
               RETURNING ${metadata}`,
            [
              tenant,
              id,
              Buffer.from(payload),
              notify,
              notify ? trial.chat : null,
              kind,
              scheduledAt ?? null,
            ],
          )
        ).rows[0];
        if (!job) throw new Error('Office task insertion returned no row');
        result = { status: 'queued', job: toJob(job) };
      }
    }
  }

  return result;
}

export class PostgresOfficeTaskRepository implements OfficeTaskRepository {
  public constructor(private readonly pool: Pool) {}

  public async enqueue(
    tenant: TenantId,
    id: string,
    payload: Uint8Array,
    notify: boolean,
    kind: OfficeTaskKind = 'leader_text',
    scheduledAt?: Date,
  ): Promise<OfficeTaskAdmission> {
    return inTaskTransaction(this.pool, (client) =>
      admitTask(client, tenant, id, payload, notify, kind, scheduledAt),
    );
  }

  public async get(
    tenant: TenantId,
    id: string,
  ): Promise<OfficeTaskRecord | null> {
    const { rows } = await this.pool.query<
      JobRow & { readonly result: Buffer | null }
    >(
      `SELECT ${metadata}, result FROM office_task_jobs
       WHERE tenant_id = $1 AND id = $2 AND expires_at > clock_timestamp()`,
      [tenant, id],
    );
    const row = rows[0];
    return row === undefined ? null : { job: toJob(row), result: row.result };
  }

  public async list(tenant: TenantId): Promise<readonly OfficeTaskJob[]> {
    const { rows } = await this.pool.query<JobRow>(
      `SELECT ${metadata} FROM office_task_jobs
       WHERE tenant_id = $1 AND expires_at > clock_timestamp()
       ORDER BY (status IN ('scheduled','queued','running')) DESC, created_at DESC, id LIMIT 20`,
      [tenant],
    );
    return rows.map(toJob);
  }

  public async claim(
    tenant: TenantId,
    leaseId: string,
  ): Promise<OfficeTaskLease | null> {
    // One recovery attempt after process death. Retire a second expired lease
    // so the task will not stay "running" after a persistent failure.
    await this.pool.query(
      `UPDATE office_task_jobs SET status = 'failed', payload = NULL, lease_id = NULL,
         lease_until = NULL, updated_at = clock_timestamp(),
         notice = CASE WHEN notify THEN 'pending' ELSE 'off' END
       WHERE tenant_id = $1 AND expires_at > clock_timestamp() AND status = 'running'
         AND attempts = 2 AND lease_until <= clock_timestamp()`,
      [tenant],
    );
    const { rows } = await this.pool.query<ExecutionRow>(
      `WITH candidate AS (
          SELECT j.tenant_id, j.id FROM office_task_jobs j
          WHERE j.tenant_id = $1 AND j.expires_at > clock_timestamp() AND j.attempts < 2
            AND (j.status = 'queued'
                 OR (j.status='scheduled' AND j.scheduled_at <= statement_timestamp())
                 OR (j.status = 'running' AND j.lease_until <= clock_timestamp()))
            AND EXISTS (SELECT 1 ${trialJoins})
          ORDER BY coalesce(j.scheduled_at,j.created_at), j.id
          LIMIT 1 FOR UPDATE OF j SKIP LOCKED
        ) UPDATE office_task_jobs j
        SET status = 'running', attempts = j.attempts + 1, lease_id = $3,
          lease_until = statement_timestamp() + interval '60 seconds', updated_at = clock_timestamp()
        FROM candidate c WHERE j.tenant_id = c.tenant_id AND j.id = c.id
        RETURNING j.*`,
      [tenant, officeTrialPlanCode, leaseId],
    );
    const row = rows[0];
    if (!row?.lease_until || row.payload === null) return null;
    return {
      job: toJob(row),
      kind: row.kind,
      payload: row.payload,
      leaseId,
      until: row.lease_until,
    };
  }

  public async finish(
    lease: OfficeTaskLease,
    outcome: OfficeTaskFinish,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE office_task_jobs SET status = $4, payload = NULL, result = $6,
          lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp(),
          notice = CASE WHEN notify THEN 'pending' ELSE 'off' END
        WHERE tenant_id = $1 AND id = $2 AND lease_id = $3 AND status = 'running'
          AND attempts = $5 AND lease_until > clock_timestamp() AND expires_at > clock_timestamp()
          AND EXISTS (SELECT 1 ${trialJoinsFor('$7')})`,
      [
        lease.job.tenant,
        lease.job.id,
        lease.leaseId,
        outcome.status,
        lease.job.attempts,
        outcome.status === 'completed' ? Buffer.from(outcome.result) : null,
        officeTrialPlanCode,
      ],
    );
    return result.rowCount === 1;
  }

  public async cancel(tenant: TenantId, id: string): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE office_task_jobs SET status = 'cancelled', payload = NULL,
         lease_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
       WHERE tenant_id = $1 AND id = $2 AND status IN ('scheduled','queued', 'running')
         AND expires_at > clock_timestamp()`,
      [tenant, id],
    );
    return result.rowCount === 1;
  }

  public async remove(tenant: TenantId, id: string): Promise<boolean> {
    const deleted = await this.pool.query(
      'DELETE FROM office_task_jobs WHERE tenant_id = $1 AND id = $2',
      [tenant, id],
    );
    return deleted.rowCount === 1;
  }

  public async purgeExpired(): Promise<void> {
    await this.pool.query(`WITH expired AS (
      SELECT tenant_id, id FROM office_task_jobs WHERE expires_at <= clock_timestamp()
      ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED
    ) DELETE FROM office_task_jobs j USING expired e WHERE j.tenant_id = e.tenant_id AND j.id = e.id`);
  }

  public async claimNotice(
    tenant: TenantId,
  ): Promise<OfficeTaskNoticeAttempt | null> {
    await this.pool.query(
      "UPDATE office_task_jobs j SET notice = 'not_confirmed' WHERE j.tenant_id = $1 AND j.notice = 'pending' AND NOT EXISTS (SELECT 1 FROM office_trial_telegram_bindings b WHERE b.tenant_id = j.tenant_id AND b.chat_id = j.notice_chat_id)",
      [tenant],
    );
    // sendMessage has no idempotency field. Mark before I/O, so a timeout
    // or worker restart never produces a second private-chat message.
    const { rows } = await this.pool.query<{
      id: string;
      chat_id: string;
      status: 'completed' | 'failed';
    }>(
      `WITH selected AS (
        SELECT j.tenant_id, j.id, b.chat_id FROM office_task_jobs j
        JOIN office_trial_telegram_bindings b ON b.tenant_id = j.tenant_id AND b.chat_id = j.notice_chat_id
        WHERE j.tenant_id = $1 AND j.notice = 'pending'
          AND j.expires_at > clock_timestamp() AND EXISTS (SELECT 1 ${trialJoins})
        ORDER BY j.updated_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED
      ) UPDATE office_task_jobs j SET notice = 'attempted'
        FROM selected s WHERE j.tenant_id = s.tenant_id AND j.id = s.id
        RETURNING j.id, s.chat_id, j.status`,
      [tenant, officeTrialPlanCode],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const chatId = Number(row.chat_id);
    return Number.isSafeInteger(chatId) && chatId > 0
      ? { jobId: row.id, chatId, outcome: row.status }
      : null;
  }

  public async finishNotice(
    tenant: TenantId,
    id: string,
    delivered: boolean,
  ): Promise<void> {
    await this.pool.query(
      "UPDATE office_task_jobs SET notice = $3 WHERE tenant_id = $1 AND id = $2 AND notice = 'attempted'",
      [tenant, id, delivered ? 'delivered' : 'not_confirmed'],
    );
  }

  /** Recheck the private recipient immediately before I/O. After an upstream
   * submission starts it cannot be recalled reliably. Do not retry it. */
  public async noticeCurrent(
    tenant: TenantId,
    attempt: OfficeTaskNoticeAttempt,
  ): Promise<boolean> {
    const found = await this.pool.query(
      `SELECT 1 FROM office_task_jobs j
       JOIN office_trial_telegram_bindings b ON b.tenant_id=j.tenant_id AND b.chat_id=j.notice_chat_id
       WHERE j.tenant_id=$1 AND j.id=$3 AND b.chat_id=$4 AND j.notice='attempted'
         AND j.expires_at>clock_timestamp() AND EXISTS (SELECT 1 ${trialJoins})`,
      [tenant, officeTrialPlanCode, attempt.jobId, attempt.chatId],
    );
    return found.rowCount === 1;
  }
}
