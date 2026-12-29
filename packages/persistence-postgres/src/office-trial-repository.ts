import type { Pool, PoolClient } from 'pg';

import {
  officeTrialPlanCode,
  tenantId,
  type OfficeTrial,
  type OfficeTrialClaim,
  type OfficeTrialRepository,
  type OfficeTrialBindingRepository,
  type CustomerUserId,
  type TenantId,
} from '@rax-digital/domain';

interface TrialRow {
  readonly opened_at: Date;
  readonly expires_at: Date;
  readonly operation_limit: number;
  readonly used: number;
}

const eligible = `
  SELECT 1
    FROM customer_tenant_entitlements e
    JOIN tenants t ON t.id = e.tenant_id
   WHERE e.tenant_id = $1 AND e.plan_code = $2
     AND e.status = 'active' AND t.status = 'active'
     AND EXISTS (
       SELECT 1 FROM customer_users u
        WHERE u.tenant_id = t.id AND u.status = 'active'
          AND u.email_verified_at IS NOT NULL
     )
`;

const readTrial = `
  SELECT o.opened_at, o.expires_at, o.operation_limit,
         (SELECT count(*)::integer FROM office_trial_operations op
           WHERE op.tenant_id = o.tenant_id) AS used
    FROM office_trials o
   WHERE o.tenant_id = $1 AND EXISTS (${eligible})
`;

function toTrial(row: TrialRow | undefined): OfficeTrial | null {
  return row === undefined
    ? null
    : {
        openedAt: row.opened_at,
        expiresAt: row.expires_at,
        operationLimit: row.operation_limit,
        usedOperations: row.used,
      };
}

/** One lifetime trial per approved tenant; a row lock serializes charges. */
export class PostgresOfficeTrialRepository
  implements OfficeTrialRepository, OfficeTrialBindingRepository
{
  public constructor(private readonly pool: Pool) {}

  public async canOpen(tenantId: TenantId): Promise<boolean> {
    const result = await this.pool.query(eligible, [
      tenantId,
      officeTrialPlanCode,
    ]);
    return result.rows.length === 1;
  }

  public async find(tenantId: TenantId): Promise<OfficeTrial | null> {
    const result = await this.pool.query<TrialRow>(readTrial, [
      tenantId,
      officeTrialPlanCode,
    ]);
    return toTrial(result.rows[0]);
  }

  public async open(
    input: Parameters<OfficeTrialRepository['open']>[0],
  ): Promise<OfficeTrial | null> {
    await this.pool.query(
      `INSERT INTO office_trials (tenant_id, opened_at, expires_at, operation_limit)
       SELECT $1, $3, $4, $5 WHERE EXISTS (${eligible})
       ON CONFLICT (tenant_id) DO NOTHING`,
      [
        input.tenantId,
        officeTrialPlanCode,
        input.now,
        input.expiresAt,
        input.operationLimit,
      ],
    );
    return this.find(input.tenantId);
  }

  public async claim(
    input: Parameters<OfficeTrialRepository['claim']>[0],
  ): Promise<OfficeTrialClaim> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const outcome = await this.claimLocked(client, input);
      await client.query('COMMIT');
      return outcome;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  public async chatForTenant(tenant: TenantId): Promise<number | null> {
    const result = await this.pool.query<{ chat_id: string }>(
      'SELECT chat_id FROM office_trial_telegram_bindings WHERE tenant_id = $1',
      [tenant],
    );
    const id = Number(result.rows[0]?.chat_id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  public async tenantForChat(chatId: number): Promise<TenantId | null> {
    const result = await this.pool.query<{ tenant_id: string }>(
      'SELECT tenant_id FROM office_trial_telegram_bindings WHERE chat_id = $1',
      [chatId],
    );
    const row = result.rows[0];
    return row === undefined ? null : tenantId(row.tenant_id);
  }

  public async link(
    tenant: TenantId,
    chatId: number,
    now: Date,
    confirmedBy?: CustomerUserId,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO office_trial_telegram_bindings (tenant_id, chat_id, linked_at,confirmed_by)
       SELECT o.tenant_id, $3, $4,$5 FROM office_trials o
        WHERE o.tenant_id = $1 AND o.expires_at > $4 AND EXISTS (${eligible})
       ON CONFLICT DO NOTHING`,
      [tenant, officeTrialPlanCode, chatId, now, confirmedBy ?? null],
    );
    return result.rowCount === 1;
  }

  public async unlink(tenant: TenantId): Promise<void> {
    await this.pool.query(
      'DELETE FROM office_trial_telegram_bindings WHERE tenant_id = $1',
      [tenant],
    );
  }

  private async claimLocked(
    client: PoolClient,
    input: Parameters<OfficeTrialRepository['claim']>[0],
  ): Promise<OfficeTrialClaim> {
    const parameters = [input.tenantId, officeTrialPlanCode] as const;
    const lock = await client.query(
      `SELECT tenant_id FROM office_trials
        WHERE tenant_id = $1 AND EXISTS (${eligible}) FOR UPDATE`,
      [...parameters],
    );
    if (lock.rows.length !== 1) return 'unavailable';
    // Read counts in a statement after acquiring the lock so a waiting
    // transaction sees the charge committed by the previous lock holder.
    const read = await client.query<TrialRow>(readTrial, [...parameters]);
    const trial = read.rows[0];
    if (trial === undefined || trial.expires_at <= input.now)
      return 'unavailable';
    const duplicate = await client.query(
      'SELECT 1 FROM office_trial_operations WHERE tenant_id = $1 AND operation_id = $2',
      [input.tenantId, input.operationId],
    );
    if (duplicate.rows.length === 1) return 'duplicate';
    if (trial.used >= trial.operation_limit) return 'exhausted';
    await client.query(
      'INSERT INTO office_trial_operations (tenant_id, operation_id, admitted_at) VALUES ($1, $2, $3)',
      [input.tenantId, input.operationId, input.now],
    );
    return 'admitted';
  }
}
