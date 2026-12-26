import type { Pool, PoolClient } from 'pg';
import type {
  OperationsRepository,
  OperationsReport,
  OperatorContext,
  OperatorCommand,
  Delivery,
  SponsorDraft,
} from '@rax-digital/domain';
import { transaction } from './transaction.js';

async function receipt(
  c: PoolClient,
  context: OperatorContext,
  id: string,
  kind: OperatorCommand['kind'],
  target: string,
  metadata: Record<string, number | boolean> = {},
) {
  const result = await c.query(
    `INSERT INTO operator_audit_events
 (id,actor_admin_user_id,action,target_type,target_id,request_id,metadata,created_at)
 VALUES ($1,$2,$3,'operations',$4,$5,$6,now()) ON CONFLICT (id) DO NOTHING`,
    [id, context.actor, 'office.' + kind, target, context.request, metadata],
  );
  return result.rowCount === 1;
}

/** Aggregate only operational metadata. Never load a task result, material or chat ID. */
export class PostgresOperations implements OperationsRepository {
  constructor(private readonly pool: Pool) {}
  async report(): Promise<OperationsReport> {
    const offices = await this.pool.query<OperationsReport['offices'][number]>(`
 SELECT e.tenant_id AS tenant,t.operation_limit AS ceiling,t.expires_at AS expires,
 coalesce(o.used,0) AS used,coalesce(m.bytes,0)::float8 AS bytes,coalesce(m.files,0) AS files,
 coalesce(j.jobs,0) AS jobs,coalesce(j.failed,0) AS failed,b.tenant_id IS NOT NULL AS linked,coalesce(c.balance,0)::integer AS credits
 FROM customer_tenant_entitlements e
 LEFT JOIN office_trials t USING(tenant_id)
 LEFT JOIN office_trial_telegram_bindings b USING(tenant_id)
 LEFT JOIN (SELECT tenant_id,count(*)::integer AS used FROM office_trial_operations GROUP BY tenant_id)o USING(tenant_id)
 LEFT JOIN (SELECT tenant_id,sum(bytes) AS bytes,count(*)::integer AS files FROM office_materials GROUP BY tenant_id)m USING(tenant_id)
 LEFT JOIN (SELECT tenant_id,count(*)::integer AS jobs,(count(*) FILTER(WHERE status='failed'))::integer AS failed FROM office_task_jobs WHERE expires_at>now() GROUP BY tenant_id)j USING(tenant_id)
 LEFT JOIN (SELECT tenant_id,sum(delta) AS balance FROM office_credit_entries GROUP BY tenant_id)c USING(tenant_id)`);
    const campaigns = await this.pool.query<
      OperationsReport['campaigns'][number]
    >(
      `SELECT id,advertiser,headline,destination,locale,starts_at::text AS "startsAt",ends_at::text AS "endsAt",enabled FROM office_sponsors WHERE (enabled AND ends_at>now()) OR id IN (SELECT id FROM office_sponsors ORDER BY created_at DESC LIMIT 200) ORDER BY enabled DESC,created_at DESC`,
    );
    const replies = await this.pool.query<OperationsReport['replies'][number]>(
      `SELECT DISTINCT ON(inquiry_id) inquiry_id AS inquiry,status,created_at AS created FROM inquiry_replies ORDER BY inquiry_id,created_at DESC`,
    );
    const ledger = await this.pool.query<OperationsReport['ledger'][number]>(
      `SELECT tenant_id AS tenant,delta,balance,reason,created_at AS created FROM office_credit_entries ORDER BY created_at DESC LIMIT 50`,
    );
    const events = await this.pool.query<OperationsReport['events'][number]>(
      `SELECT action,created_at AS created,target_id AS target FROM operator_audit_events WHERE target_type='operations' ORDER BY created_at DESC LIMIT 30`,
    );
    return {
      offices: offices.rows,
      campaigns: campaigns.rows,
      replies: replies.rows,
      ledger: ledger.rows,
      events: events.rows,
    };
  }

  async change(
    ctx: OperatorContext,
    x: Exclude<OperatorCommand, { kind: 'reply' }>,
  ) {
    return transaction(this.pool, async (c) => {
      if (x.kind === 'credits') {
        const lock = await c.query(
          'SELECT tenant_id FROM customer_tenant_entitlements WHERE tenant_id=$1 FOR UPDATE',
          [x.tenant],
        );
        if (!lock.rowCount) return false;
        const result = await c.query<{ balance: number }>(
          'SELECT coalesce(sum(delta),0)::integer AS balance FROM office_credit_entries WHERE tenant_id=$1',
          [x.tenant],
        );
        if (
          result.rows[0]?.balance !== x.expected ||
          !(await receipt(c, ctx, x.id, x.kind, x.tenant, { delta: x.delta }))
        )
          return false;
        await c.query(
          'INSERT INTO office_credit_entries(id,tenant_id,actor_id,delta,balance,reason) VALUES ($1,$2,$3,$4,$5,$6)',
          [x.id, x.tenant, ctx.actor, x.delta, x.expected + x.delta, x.reason],
        );
        return true;
      }
      if (x.kind === 'trial') {
        // Serialize against admission before reading usage, including concurrent claims.
        const lock = await c.query(
          `SELECT tenant_id FROM office_trials WHERE tenant_id=$1 AND operation_limit=$2 AND expires_at>now() FOR UPDATE`,
          [x.tenant, x.expected],
        );
        if (!lock.rowCount) return false;
        const used = await c.query<{ n: number }>(
          'SELECT count(*)::integer AS n FROM office_trial_operations WHERE tenant_id=$1',
          [x.tenant],
        );
        if (
          (used.rows[0]?.n ?? Infinity) > x.limit ||
          !(await receipt(c, ctx, x.id, x.kind, x.tenant, {
            before: x.expected,
            after: x.limit,
          }))
        )
          return false;
        await c.query(
          'UPDATE office_trials SET operation_limit=$2 WHERE tenant_id=$1',
          [x.tenant, x.limit],
        );
        return true;
      }
      if (x.kind === 'sponsor') {
        const d = x.draft;
        if (!(await receipt(c, ctx, x.id, x.kind, x.id))) return false;
        await c.query(
          'INSERT INTO office_sponsors(id,advertiser,headline,destination,locale,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [
            x.id,
            d.advertiser,
            d.headline,
            d.destination,
            d.locale,
            d.startsAt,
            d.endsAt,
          ],
        );
        return true;
      }
      const lock = await c.query(
        'SELECT id FROM office_sponsors WHERE id=$1 AND enabled<>$2 AND (NOT $2 OR ends_at>now()) FOR UPDATE',
        [x.campaign, x.enabled],
      );
      if (
        !lock.rowCount ||
        !(await receipt(c, ctx, x.id, x.kind, x.campaign, {
          enabled: x.enabled,
        }))
      )
        return false;
      await c.query('UPDATE office_sponsors SET enabled=$2 WHERE id=$1', [
        x.campaign,
        x.enabled,
      ]);
      return true;
    });
  }
  async reserveReply(ctx: OperatorContext, id: string, inquiry: string) {
    return transaction(this.pool, async (c) => {
      const item = await c.query<{ email: string }>(
        `SELECT email FROM business_inquiries WHERE id=$1 AND status IN ('new','in_progress') FOR UPDATE`,
        [inquiry],
      );
      const recipient = item.rows[0]?.email;
      if (!recipient) return null;
      const recent = await c.query(
        `SELECT 1 FROM inquiry_replies WHERE inquiry_id=$1 AND (status IN ('pending','unknown') OR created_at>now()-interval '60 seconds') LIMIT 1`,
        [inquiry],
      );
      if (recent.rowCount || !(await receipt(c, ctx, id, 'reply', inquiry)))
        return null;
      await c.query(
        `INSERT INTO inquiry_replies(id,inquiry_id,status) VALUES ($1,$2,'pending')`,
        [id, inquiry],
      );
      await c.query(
        "UPDATE business_inquiries SET status='in_progress',updated_at=now() WHERE id=$1",
        [inquiry],
      );
      return recipient;
    });
  }
  async settleReply(id: string, status: Delivery) {
    await this.pool.query(
      "UPDATE inquiry_replies SET status=$2 WHERE id=$1 AND status='pending'",
      [id, status],
    );
  }
  async placement(tenant: string, locale: string) {
    const r = await this.pool.query<
      Pick<SponsorDraft, 'advertiser' | 'headline' | 'destination'>
    >(
      `
 SELECT s.advertiser,s.headline,s.destination FROM office_sponsors s
 WHERE s.enabled AND s.starts_at<=now() AND s.ends_at>now() AND s.locale=$2
 AND EXISTS (SELECT 1 FROM customer_tenant_entitlements e JOIN office_trials t USING(tenant_id)
 JOIN tenants a ON a.id=e.tenant_id WHERE e.tenant_id=$1 AND e.status='active' AND a.status='active'
 AND e.plan_code='office_trial' AND t.expires_at>now())
 ORDER BY s.starts_at DESC,s.id LIMIT 1`,
      [tenant, locale],
    );
    return r.rows[0] ?? null;
  }
}
