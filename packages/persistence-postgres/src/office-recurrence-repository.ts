import type { Pool } from 'pg';
import {
  officeTrialPlanCode,
  type OfficeRecurrenceRepository,
  type OfficeRecurrenceState,
  type CustomerUserId,
  type OfficeRecurrence,
  type TenantId,
  type OfficeTaskKind,
} from '@rax-digital/domain';
import {
  admitTask,
  inTaskTransaction,
  trialJoins,
} from './office-task-repository.js';

const fields =
  'id, cadence, first_at AS "firstAt", next_at AS "nextAt", total, remaining, status';
const day = 86400000;
export class PostgresOfficeRecurrences implements OfficeRecurrenceRepository {
  constructor(private readonly pool: Pool) {}
  public async create(
    tenant: TenantId,
    user: CustomerUserId,
    rule: OfficeRecurrence,
    sealed: Uint8Array,
    matchesInstruction: (previous: Uint8Array) => boolean,
  ) {
    const step = rule.cadence === 'daily' ? day : 7 * day;
    return inTaskTransaction<
      Awaited<ReturnType<OfficeRecurrenceRepository['create']>>
    >(this.pool, async (client) => {
      const trial = (
        await client.query<{ now: Date; expires_at: Date }>(
          `SELECT clock_timestamp() AS now, o.expires_at ${trialJoins}
          AND EXISTS(SELECT 1 FROM customer_users u WHERE u.id=$3 AND u.tenant_id=$1 AND u.status='active' AND u.email_verified_at IS NOT NULL)
          FOR UPDATE OF o`,
          [tenant, officeTrialPlanCode, user],
        )
      ).rows[0];
      if (!trial) return 'unavailable';
      const prior = (
        await client.query<
          OfficeRecurrenceState & { user_id: string; payload: Buffer | null }
        >(
          `SELECT ${fields},user_id,payload FROM office_recurrences WHERE tenant_id=$1 AND id=$2`,
          [tenant, rule.id],
        )
      ).rows[0];
      if (prior)
        return prior.user_id === user &&
          prior.status === 'active' &&
          prior.cadence === rule.cadence &&
          prior.firstAt.getTime() === rule.firstAt.getTime() &&
          prior.total === rule.total &&
          prior.payload !== null &&
          matchesInstruction(prior.payload)
          ? 'replay'
          : 'conflict';
      const first = rule.firstAt.getTime(),
        last = first + (rule.total - 1) * step;
      if (
        first <= trial.now.getTime() ||
        first > trial.now.getTime() + step ||
        last >= trial.expires_at.getTime() - 60000
      )
        return 'invalid_schedule';
      const counts = await client.query<{ active: number; total: number }>(
        "SELECT count(*) FILTER(WHERE status='active')::int AS active,count(*)::int AS total FROM office_recurrences WHERE tenant_id=$1 AND expires_at>now()",
        [tenant],
      );
      if (
        (counts.rows[0]?.active ?? 4) >= 4 ||
        (counts.rows[0]?.total ?? 32) >= 32
      )
        return 'busy';
      await client.query(
        `INSERT INTO office_recurrences(tenant_id,user_id,id,cadence,first_at,next_at,total,remaining,payload,status,expires_at)
      VALUES($1,$2,$3,$4,$5,$5,$6,$6,$7,'active',$8)`,
        [
          tenant,
          user,
          rule.id,
          rule.cadence,
          rule.firstAt,
          rule.total,
          Buffer.from(sealed),
          new Date(Math.min(last + day, trial.expires_at.getTime())),
        ],
      );
      return 'created';
    });
  }
  public async list(tenant: TenantId, user: CustomerUserId) {
    return (
      await this.pool.query<OfficeRecurrenceState>(
        `SELECT ${fields} FROM office_recurrences
      WHERE tenant_id=$1 AND user_id=$2 AND expires_at>now() ORDER BY (status='active') DESC,next_at`,
        [tenant, user],
      )
    ).rows;
  }
  public async cancel(tenant: TenantId, user: CustomerUserId, id: string) {
    return (
      (
        await this.pool.query(
          "UPDATE office_recurrences SET status='cancelled',payload=NULL WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND status='active'",
          [tenant, user, id],
        )
      ).rowCount === 1
    );
  }

  public async dispatch(
    tenant: TenantId,
    kind: OfficeTaskKind,
    prepare: Parameters<OfficeRecurrenceRepository['dispatch']>[2],
  ) {
    // One transaction across admission, charge and cursor advancement. Cancellation
    // takes the same rule lock. Never catch up a backlog after a long outage.
    await inTaskTransaction(this.pool, async (client) => {
      const row = (
        await client.query<
          OfficeRecurrenceState & {
            user_id: string;
            payload: Buffer;
            current: boolean;
          }
        >(
          `SELECT ${fields}, user_id,payload, next_at>now()-interval '1 hour'
          AND EXISTS (SELECT 1 FROM customer_users u WHERE u.tenant_id=$1 AND u.id=r.user_id AND u.status='active' AND u.email_verified_at IS NOT NULL) AS current
          FROM office_recurrences r WHERE tenant_id=$1 AND status='active' AND next_at<=now() AND expires_at>now()
          ORDER BY next_at,id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`,
          [tenant],
        )
      ).rows[0];
      if (!row) return;
      const job = row.current
        ? prepare(row.user_id, row.id, row.payload)
        : null;
      const admission = job
        ? await admitTask(client, tenant, job.id, job.payload, false, kind)
        : null;
      if (admission?.status === 'busy') return;
      const admitted = admission?.status === 'queued';
      const remaining = row.remaining - (admitted ? 1 : 0);
      const status = !admitted
        ? 'stopped'
        : remaining === 0
          ? 'finished'
          : 'active';
      // Keep the timestamp's PostgreSQL precision and a fixed UTC cadence.
      await client.query(
        `UPDATE office_recurrences SET status=$3,remaining=$4,
        next_at=CASE WHEN $3<>'active' THEN next_at
          WHEN cadence='daily' THEN next_at+interval '24 hours' ELSE next_at+interval '168 hours' END,
        payload=CASE WHEN $3='active' THEN payload END WHERE tenant_id=$1 AND id=$2`,
        [tenant, row.id, status, remaining],
      );
    });
  }
  public async purgeExpired() {
    await this.pool
      .query(`DELETE FROM office_recurrences WHERE (tenant_id,id) IN
      (SELECT tenant_id,id FROM office_recurrences WHERE expires_at<=now() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)`);
  }
}
