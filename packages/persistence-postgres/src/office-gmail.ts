import type { Pool } from 'pg';
import {
  officeTrialPlanCode,
  type GmailOwner,
  type GmailGrant,
  type GmailGrantStore,
} from '@rax-digital/domain';

// Recheck entitlement at commit and before returning private search results.
// Disconnection must still work after the trial has expired.
const eligible = `EXISTS (
  SELECT 1 FROM customer_users u
  JOIN office_trials o ON o.tenant_id=u.tenant_id
  JOIN tenants t ON t.id=u.tenant_id
  JOIN customer_tenant_entitlements e ON e.tenant_id=u.tenant_id
  WHERE u.tenant_id=$1 AND u.id=$2 AND u.status='active'
    AND u.email_verified_at IS NOT NULL AND t.status='active'
    AND e.status='active' AND e.plan_code=$4 AND o.expires_at>clock_timestamp()
)`;

export class PostgresGmailGrants implements GmailGrantStore {
  constructor(private readonly pool: Pool) {}
  async begin(owner: GmailOwner, attempt: string) {
    const result = await this.pool.query(
      `INSERT INTO office_gmail_grants(tenant_id,user_id,attempt,pending_until)
       SELECT $1::uuid,$2::uuid,$3,now()+interval '10 minutes' WHERE ${eligible}
       ON CONFLICT (tenant_id,user_id) DO UPDATE
       SET attempt=EXCLUDED.attempt,pending_until=EXCLUDED.pending_until
       WHERE office_gmail_grants.sealed IS NULL`,
      [owner.tenantId, owner.userId, attempt, officeTrialPlanCode],
    );
    return result.rowCount === 1;
  }
  async commit(owner: GmailOwner, grant: GmailGrant) {
    const result = await this.pool.query(
      `UPDATE office_gmail_grants SET sealed=$5
       WHERE tenant_id=$1 AND user_id=$2 AND attempt=$3 AND sealed IS NULL
       AND pending_until>clock_timestamp() AND ${eligible}`,
      [
        owner.tenantId,
        owner.userId,
        grant.attempt,
        officeTrialPlanCode,
        Buffer.from(grant.sealed),
      ],
    );
    return result.rowCount === 1;
  }
  async active(owner: GmailOwner, attempt: string) {
    const result = await this.pool.query(
      `SELECT 1 FROM office_gmail_grants WHERE tenant_id=$1 AND user_id=$2
       AND attempt=$3 AND sealed IS NOT NULL AND ${eligible}`,
      [owner.tenantId, owner.userId, attempt, officeTrialPlanCode],
    );
    return result.rowCount === 1;
  }
  async read(owner: GmailOwner) {
    const result = await this.pool.query<GmailGrant>(
      'SELECT attempt,sealed FROM office_gmail_grants WHERE tenant_id=$1 AND user_id=$2 AND sealed IS NOT NULL',
      [owner.tenantId, owner.userId],
    );
    return result.rows[0] ?? null;
  }
  async remove(owner: GmailOwner) {
    const result = await this.pool.query<{
      attempt: string;
      sealed: Buffer | null;
    }>(
      'DELETE FROM office_gmail_grants WHERE tenant_id=$1 AND user_id=$2 RETURNING attempt,sealed',
      [owner.tenantId, owner.userId],
    );
    const row = result.rows[0];
    return row?.sealed ? { attempt: row.attempt, sealed: row.sealed } : null;
  }
}
