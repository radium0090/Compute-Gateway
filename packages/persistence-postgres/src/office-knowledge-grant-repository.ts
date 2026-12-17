import type { Pool } from 'pg';

import {
  customerUserId,
  officeTrialPlanCode,
  tenantId,
  type CustomerUserId,
  type OfficeKnowledgeEvidence,
  type OfficeKnowledgeGrantRepository,
  type OfficeKnowledgeReadScope,
  type OfficeKnowledgeScope,
  type TenantId,
} from '@rax-digital/domain';

interface GrantRow {
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly job_id: string;
  readonly position: number;
  readonly project: string;
  readonly expires_at: Date;
  readonly role: OfficeKnowledgeReadScope['role'];
}

// Look up the owner and the current parent/step leases on every use. The
// credential is invalid if the job is cancelled, recovered, or deprovisioned.
const validGrant = `
  SELECT g.digest,g.tenant_id,g.owner_id,g.job_id,g.position,g.project,g.expires_at,s.role
  FROM office_knowledge_grants g
  JOIN customer_users u ON u.id=g.owner_id AND u.tenant_id=g.tenant_id
  JOIN office_task_jobs j ON j.tenant_id=g.tenant_id AND j.id=g.job_id
  JOIN office_workflow_steps s ON s.tenant_id=g.tenant_id AND s.job_id=g.job_id AND s.position=g.position
  JOIN office_trials o ON o.tenant_id=g.tenant_id
  JOIN tenants t ON t.id=g.tenant_id
  JOIN customer_tenant_entitlements e ON e.tenant_id=g.tenant_id
  WHERE g.digest=$1 AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp()
    AND u.status='active' AND u.email_verified_at IS NOT NULL
    AND t.status='active' AND e.status='active' AND e.plan_code=$2 AND o.expires_at>clock_timestamp()
    AND j.kind='leader_workflow' AND j.status='running' AND j.lease_id=g.lease_id
    AND j.lease_until>clock_timestamp() AND j.expires_at>clock_timestamp()
    AND s.status='working' AND s.run_lease_id=g.lease_id
    AND s.role IN ('researcher','engineer') AND s.action IN ('search_knowledge','code')
`;
const queryPattern = /[\p{Cc}\p{Cf}]/u;

/** Company data stays behind this scoped, read-only port. No caller-supplied
 * tenant, project, query language, or document ID exists on the lookup path. */
export class PostgresOfficeKnowledgeGrantRepository implements OfficeKnowledgeGrantRepository {
  public constructor(private readonly pool: Pool) {}

  public async issue(
    input: OfficeKnowledgeScope & {
      readonly digest: string;
      readonly lease: string;
    },
  ): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO office_knowledge_grants (digest,tenant_id,owner_id,job_id,position,lease_id,project,expires_at)
       SELECT $1,j.tenant_id,u.id,j.id,s.position,j.lease_id,$7,
         LEAST($8::timestamptz,j.lease_until,j.expires_at,o.expires_at)
       FROM office_task_jobs j JOIN office_workflow_steps s ON s.tenant_id=j.tenant_id AND s.job_id=j.id
       JOIN customer_users u ON u.tenant_id=j.tenant_id AND u.id=$3
       JOIN office_trials o ON o.tenant_id=j.tenant_id
       JOIN tenants t ON t.id=j.tenant_id
       JOIN customer_tenant_entitlements e ON e.tenant_id=j.tenant_id
       WHERE j.tenant_id=$2 AND j.id=$4 AND s.position=$5 AND j.lease_id=$6
         AND j.kind='leader_workflow' AND j.status='running'
         AND j.lease_until>clock_timestamp() AND j.expires_at>clock_timestamp() AND $8>clock_timestamp()
         AND s.status='working' AND s.run_lease_id=$6 AND s.action IN ('search_knowledge','code')
         AND u.status='active' AND u.email_verified_at IS NOT NULL
         AND t.status='active' AND e.status='active' AND e.plan_code=$9 AND o.expires_at>clock_timestamp()
         AND EXISTS (SELECT 1 FROM office_materials m WHERE m.tenant_id=j.tenant_id AND m.project=$7)
       ON CONFLICT DO NOTHING`,
      [
        input.digest,
        input.tenant,
        input.owner,
        input.task,
        input.step,
        input.lease,
        input.project,
        input.expiresAt,
        officeTrialPlanCode,
      ],
    );
    return result.rowCount === 1;
  }

  public async current(
    digest: string,
  ): Promise<OfficeKnowledgeReadScope | null> {
    const row = (
      await this.pool.query<GrantRow>(validGrant, [digest, officeTrialPlanCode])
    ).rows[0];
    return row
      ? {
          tenant: tenantId(row.tenant_id),
          owner: customerUserId(row.owner_id),
          task: row.job_id,
          step: row.position,
          project: row.project,
          expiresAt: row.expires_at,
          role: row.role,
        }
      : null;
  }

  public async search(
    digest: string,
    query: string,
  ): Promise<readonly OfficeKnowledgeEvidence[] | null> {
    if (!query.trim() || query.length > 120 || queryPattern.test(query))
      return null;
    const { rows } = await this.pool.query<{
      readonly id: string | null;
      readonly title: string | null;
      readonly excerpt: string | null;
      readonly created_at: Date | null;
    }>(
      `WITH scope AS MATERIALIZED (${validGrant}),
       counted AS (
         UPDATE office_knowledge_grants g SET read_attempts=read_attempts+1 FROM scope a
         WHERE g.digest=a.digest AND g.revoked_at IS NULL AND g.read_attempts<4
         RETURNING g.tenant_id,g.project
       ) SELECT h.id,h.title,h.excerpt,h.created_at FROM counted c
         LEFT JOIN LATERAL (
           SELECT m.id,m.title,m.created_at,
             substring(m.content from greatest(1,strpos(lower(m.content),lower($3))-40) for 240) AS excerpt
           FROM office_materials m WHERE m.tenant_id=c.tenant_id AND m.project=c.project
             AND (strpos(lower(m.content),lower($3))>0 OR strpos(lower(m.title),lower($3))>0)
           ORDER BY m.created_at DESC,m.id LIMIT 4
         ) h ON true`,
      [digest, officeTrialPlanCode, query.trim()],
    );
    if (rows.length === 0 || !(await this.current(digest))) return null;
    return rows.flatMap((row) =>
      row.id && row.title && row.created_at && row.excerpt !== null
        ? [
            {
              source: row.id,
              title: row.title,
              excerpt: row.excerpt,
              version: row.created_at.toISOString(),
            },
          ]
        : [],
    );
  }

  public async revoke(
    tenant: TenantId,
    owner: CustomerUserId,
    digest: string,
  ): Promise<boolean> {
    const updated = await this.pool.query(
      'UPDATE office_knowledge_grants SET revoked_at=clock_timestamp() WHERE digest=$1 AND tenant_id=$2 AND owner_id=$3 AND revoked_at IS NULL',
      [digest, tenant, owner],
    );
    return updated.rowCount === 1;
  }
}
