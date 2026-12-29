import type { Pool } from 'pg';
import {
  officeTrialPlanCode,
  type GmailOwner,
  type MailSchedule,
  type MailWatch,
  type MailCheck,
  type MailOutcome,
  type MailWatchStore,
  type TenantId,
} from '@rax-digital/domain';
import { inTaskTransaction, trialJoins } from './office-task-repository.js';

// Trial, grant and private chat must all belong to the same member. A previous
// tenant-only Telegram binding never authorizes a personal mailbox.
const member = `SELECT b.chat_id,g.attempt
  FROM office_trial_telegram_bindings b
  JOIN office_gmail_grants g ON g.tenant_id=b.tenant_id AND g.user_id=b.confirmed_by
  JOIN customer_users u ON u.id=g.user_id AND u.tenant_id=g.tenant_id
  WHERE b.tenant_id=$1 AND g.sealed IS NOT NULL AND u.email_verified_at IS NOT NULL
    AND u.status='active'`;
const permitted = `EXISTS (${member} AND b.confirmed_by=w.user_id AND b.chat_id=w.chat_id AND g.attempt=w.attempt)
    AND EXISTS(SELECT 1 ${trialJoins}) AND w.expires_at>clock_timestamp()`;

export class PostgresMailWatches implements MailWatchStore {
  constructor(private readonly pool: Pool) {}
  async status(owner: GmailOwner) {
    const result = await this.pool.query<MailWatch & { linked: boolean }>(
      `SELECT EXISTS(${member} AND b.confirmed_by=$2) AS linked,
      w.id,w.cadence,w.payload,w.outcome,w.checked_at AS "checkedAt",w.next_at AS "nextAt",w.expires_at AS "expiresAt"
      FROM (SELECT 1) x LEFT JOIN office_mail_watches w
      ON w.tenant_id=$1 AND w.user_id=$2 AND w.expires_at>now()`,
      [owner.tenantId, owner.userId],
    );
    const row = result.rows[0];
    return { linked: row?.linked === true, watch: row?.id ? row : null };
  }
  async schedule(owner: GmailOwner, rule: MailSchedule) {
    const result = await this.pool.query(
      `INSERT INTO office_mail_watches(tenant_id,user_id,id,chat_id,attempt,payload,cadence,next_at,expires_at)
      SELECT o.tenant_id,$3,$4,m.chat_id,m.attempt,$5,$6,$7,LEAST(o.expires_at,now()+interval '672 hours')
      FROM (${member} AND b.confirmed_by=$3 FOR SHARE OF b,g) m
      CROSS JOIN (SELECT o.tenant_id,o.expires_at ${trialJoins}) o
      WHERE $7::timestamptz>clock_timestamp() AND $7<o.expires_at
        AND $7<=now()+CASE WHEN $6='daily' THEN interval '24 hours' ELSE interval '168 hours' END
      ON CONFLICT DO NOTHING`,
      [
        owner.tenantId,
        officeTrialPlanCode,
        owner.userId,
        rule.id,
        Buffer.from(rule.payload),
        rule.cadence,
        rule.nextAt,
      ],
    );
    return result.rowCount === 1;
  }
  async cancel(owner: GmailOwner, id: string) {
    await this.pool.query(
      'DELETE FROM office_mail_watches WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
      [owner.tenantId, owner.userId, id],
    );
  }
  async claim(tenant: TenantId, runId: string): Promise<MailCheck | null> {
    return inTaskTransaction(this.pool, async (client) => {
      await client.query(
        'DELETE FROM office_mail_watches WHERE tenant_id=$1 AND expires_at<=now()',
        [tenant],
      );
      const row = (
        await client.query<
          Pick<
            MailCheck,
            'id' | 'userId' | 'attempt' | 'payload' | 'fingerprint'
          > & { chat: string; valid: boolean }
        >(
          `SELECT id,user_id AS "userId",attempt,payload,fingerprint,chat_id AS chat,
        (${permitted} AND next_at>now()-interval '1 hour') AS valid
        FROM office_mail_watches w WHERE tenant_id=$1 AND next_at<=now()
        AND outcome NOT IN ('exhausted','stopped','failed') FOR UPDATE OF w SKIP LOCKED`,
          [tenant, officeTrialPlanCode],
        )
      ).rows[0];
      if (!row) return null;
      const chatId = Number(row.chat);
      const stop = async (outcome: 'stopped' | 'exhausted') => {
        await client.query(
          'UPDATE office_mail_watches SET outcome=$2 WHERE tenant_id=$1',
          [tenant, outcome],
        );
        return null;
      };
      if (!row.valid || !Number.isSafeInteger(chatId)) return stop('stopped');
      // Serialize with interactive and recurring text admissions. Read the
      // ledger in a separate statement after acquiring the trial lock.
      const trial = (
        await client.query<{ operation_limit: number }>(
          `SELECT o.operation_limit ${trialJoins} FOR UPDATE OF o`,
          [tenant, officeTrialPlanCode],
        )
      ).rows[0];
      if (!trial) return stop('stopped');
      const charge = await client.query(
        `INSERT INTO office_trial_operations(tenant_id,operation_id,admitted_at)
        SELECT $1,$2,now() WHERE (SELECT count(*) FROM office_trial_operations WHERE tenant_id=$1)<$3`,
        [tenant, runId, trial.operation_limit],
      );
      if (!charge.rowCount) return stop('exhausted');
      // Advance before I/O. A crashed worker never replays an uncertain send.
      await client.query(
        `UPDATE office_mail_watches SET run_id=$2,checked_at=now(),outcome='unconfirmed',
        next_at=next_at+CASE WHEN cadence='daily' THEN interval '24 hours' ELSE interval '168 hours' END WHERE tenant_id=$1`,
        [tenant, runId],
      );
      return {
        id: row.id,
        userId: row.userId,
        attempt: row.attempt,
        fingerprint: row.fingerprint,
        payload: row.payload,
        tenantId: tenant,
        chatId,
        runId,
      };
    });
  }
  async current(check: MailCheck) {
    const result = await this.pool.query(
      `SELECT 1 FROM office_mail_watches w WHERE tenant_id=$1 AND id=$3 AND run_id=$4 AND user_id=$5 AND ${permitted}`,
      [
        check.tenantId,
        officeTrialPlanCode,
        check.id,
        check.runId,
        check.userId,
      ],
    );
    return result.rowCount === 1;
  }
  async record(
    check: MailCheck,
    outcome: MailOutcome,
    fingerprint: string | null,
  ) {
    const result = await this.pool.query(
      `UPDATE office_mail_watches w SET outcome=$5,fingerprint=$6
      WHERE tenant_id=$1 AND id=$3 AND run_id=$4 AND user_id=$7 AND ${permitted}`,
      [
        check.tenantId,
        officeTrialPlanCode,
        check.id,
        check.runId,
        outcome,
        fingerprint,
        check.userId,
      ],
    );
    return result.rowCount === 1;
  }
}
