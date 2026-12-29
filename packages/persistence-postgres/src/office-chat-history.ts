import type { Pool } from 'pg';
import { transaction } from './transaction.js';
import {
  officeTrialPlanCode,
  type TenantId,
  type TelegramChatConsent,
  type TelegramChatPermissions,
} from '@rax-digital/domain';
import { trialJoins } from './office-task-repository.js';

import type {
  OfficeChatHistoryRepository,
  OfficeChatOwner,
  OfficeChatPreference,
} from '@rax-digital/domain';

const activeMember = `EXISTS (SELECT 1 FROM customer_users u WHERE u.tenant_id=b.tenant_id
  AND u.id=b.confirmed_by AND u.status='active' AND u.email_verified_at IS NOT NULL)
  AND EXISTS (SELECT 1 ${trialJoins})`;
const revoke = `UPDATE office_trial_telegram_bindings SET conversation_id=NULL,conversation_since=NULL
    WHERE tenant_id=$1 AND confirmed_by=$2`;

export class PostgresOfficeChatHistory
  implements OfficeChatHistoryRepository, TelegramChatPermissions
{
  public constructor(private readonly pool: Pool) {}

  private scope(owner: OfficeChatOwner) {
    return [owner.tenantId, owner.id];
  }

  async chatStatus(owner: OfficeChatOwner) {
    const result = await this.pool.query<{
      shared: boolean;
      latest: string | null;
    }>(
      `SELECT b.conversation_id IS NOT NULL AS shared,
        CASE WHEN b.conversation_id IS NOT NULL THEN
          (SELECT id FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2
            AND expires_at>now() ORDER BY created_at DESC,id DESC LIMIT 1) END AS latest
       FROM office_trial_telegram_bindings b WHERE b.tenant_id=$1 AND b.confirmed_by=$2`,
      this.scope(owner),
    );
    return {
      personal: result.rowCount === 1,
      shared: result.rows[0]?.shared ?? false,
      latest: result.rows[0]?.latest ?? null,
    };
  }

  async shareChat(owner: OfficeChatOwner, enabled: boolean) {
    if (!enabled) {
      await this.pool.query(revoke, this.scope(owner));
      return true;
    }
    return transaction(this.pool, async (client) => {
      // Same lock order as turning off history and appending a Telegram answer.
      const preference = await client.query(
        'SELECT 1 FROM office_chat_preferences WHERE tenant_id=$1 AND user_id=$2 AND enabled FOR UPDATE',
        this.scope(owner),
      );
      if (!preference.rowCount) return false;
      const result = await client.query(
        `UPDATE office_trial_telegram_bindings b SET
          conversation_id=COALESCE(conversation_id,gen_random_uuid()),
          conversation_since=COALESCE(conversation_since,clock_timestamp())
        WHERE tenant_id=$1 AND confirmed_by=$3 AND ${activeMember}`,
        [owner.tenantId, officeTrialPlanCode, owner.id],
      );
      return result.rowCount === 1;
    });
  }

  async consent(tenant: TenantId, chat: number) {
    const result = await this.pool.query<TelegramChatConsent>(
      `SELECT b.tenant_id AS "tenantId",b.confirmed_by AS id,b.conversation_id AS "grant",
          b.conversation_since AS since,p.generation::text
       FROM office_trial_telegram_bindings b JOIN office_chat_preferences p
         ON p.tenant_id=b.tenant_id AND p.user_id=b.confirmed_by AND p.enabled
       WHERE b.tenant_id=$1 AND b.chat_id=$3 AND b.conversation_id IS NOT NULL AND ${activeMember}`,
      [tenant, officeTrialPlanCode, chat],
    );
    return result.rows[0] ?? null;
  }

  public async preference(owner: OfficeChatOwner) {
    const { rows } = await this.pool.query<OfficeChatPreference>(
      `SELECT enabled, generation::text FROM office_chat_preferences
       WHERE tenant_id=$1 AND user_id=$2`,
      this.scope(owner),
    );
    return rows[0] ?? { enabled: false, generation: '0' };
  }

  public async setEnabled(owner: OfficeChatOwner, enabled: boolean) {
    await transaction(this.pool, async (client) => {
      const scope = this.scope(owner);
      await client.query(
        `INSERT INTO office_chat_preferences (tenant_id,user_id,enabled)
          SELECT tenant_id,id,$3 FROM customer_users WHERE tenant_id=$1 AND id=$2
          ON CONFLICT (user_id) DO UPDATE SET enabled=excluded.enabled,
            generation=office_chat_preferences.generation+
              (office_chat_preferences.enabled<>excluded.enabled)::int
          WHERE office_chat_preferences.tenant_id=excluded.tenant_id`,
        [...scope, enabled],
      );
      if (!enabled) {
        await client.query(revoke, scope);
        await client.query(
          'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2',
          scope,
        );
      }
    });
  }

  public async read(
    owner: OfficeChatOwner,
    generation: string,
    limit: number,
    filter?: { pinnedOnly?: boolean; id?: string },
  ) {
    const { rows } = await this.pool.query<{
      id: string;
      created_at: Date;
      sealed: Uint8Array;
      pinned: boolean;
    }>(
      `SELECT t.id,t.created_at,t.sealed,t.pinned FROM office_chat_turns t
       JOIN office_chat_preferences p USING (tenant_id,user_id)
       WHERE t.tenant_id=$1 AND t.user_id=$2 AND p.enabled AND p.generation=$3
        AND t.expires_at > statement_timestamp()
        AND (NOT $5::boolean OR t.pinned) AND ($6::uuid IS NULL OR t.id=$6)
       ORDER BY t.created_at DESC,t.id DESC LIMIT $4`,
      [
        ...this.scope(owner),
        generation,
        limit,
        filter?.pinnedOnly ?? false,
        filter?.id ?? null,
      ],
    );
    return rows.map(({ id, sealed, created_at, pinned }) => ({
      pinned,
      id,
      sealed,
      createdAt: created_at,
    }));
  }

  public async setPinned(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    pinned: boolean,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      const scope = this.scope(owner);
      // Serialize pin limits with deletion, opt-out, and other devices.
      const lock = await client.query(
        `SELECT 1 FROM office_chat_preferences
        WHERE tenant_id=$1 AND user_id=$2 AND enabled AND generation=$3 FOR UPDATE`,
        [...scope, generation],
      );
      if (!lock.rowCount) return false;
      const updated = await client.query(
        `UPDATE office_chat_turns SET pinned=$4
      WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND expires_at>statement_timestamp()
      AND (NOT $4 OR pinned OR (SELECT count(*) FROM office_chat_turns
        WHERE tenant_id=$1 AND user_id=$2 AND pinned AND expires_at>statement_timestamp())<$5)`,
        [...scope, id, pinned, limit],
      );
      // An in-flight response based on a withdrawn note cannot re-enter history.
      if (updated.rowCount && !pinned)
        await client.query(
          'UPDATE office_chat_preferences SET generation=generation+1 WHERE tenant_id=$1 AND user_id=$2',
          scope,
        );
      return updated.rowCount === 1;
    });
  }

  public async append(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    sealed: Uint8Array,
    maxTurns: number,
    telegramGrant?: string,
  ) {
    return transaction(this.pool, async (client) => {
      const scope = this.scope(owner);
      // All writers, including deletes, take the same preference row lock.
      // A reply generated before a clear/opt-out cannot resurrect a transcript.
      const { rowCount } = await client.query(
        `SELECT 1 FROM office_chat_preferences
         WHERE tenant_id=$1 AND user_id=$2 AND enabled AND generation=$3 FOR UPDATE`,
        [...scope, generation],
      );
      if (rowCount !== 1) return false;
      if (telegramGrant !== undefined) {
        const grant = await client.query(
          `SELECT 1 FROM office_trial_telegram_bindings b WHERE b.tenant_id=$1
           AND b.confirmed_by=$3 AND b.conversation_id=$4 AND ${activeMember} FOR SHARE OF b`,
          [owner.tenantId, officeTrialPlanCode, owner.id, telegramGrant],
        );
        if (!grant.rowCount) return false;
      }
      await client.query(
        `INSERT INTO office_chat_turns (tenant_id,user_id,id,sealed) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id,user_id,id) DO NOTHING`,
        [...scope, id, Buffer.from(sealed)],
      );
      await client.query(
        `DELETE FROM office_chat_turns t
         USING (SELECT id FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2
           ORDER BY created_at DESC,id DESC OFFSET $3) excess
         WHERE t.tenant_id=$1 AND t.user_id=$2 AND t.id=excess.id`,
        [...scope, maxTurns],
      );
      return true;
    });
  }

  public async delete(owner: OfficeChatOwner, id?: string) {
    await transaction(this.pool, async (client) => {
      const scope = this.scope(owner);
      await client.query(
        `UPDATE office_chat_preferences SET generation=generation+1
         WHERE tenant_id=$1 AND user_id=$2`,
        scope,
      );
      if (id === undefined)
        await client.query(
          'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2',
          scope,
        );
      else
        await client.query(
          'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
          [...scope, id],
        );
    });
  }

  public async purgeExpired() {
    await this.pool.query(`WITH expired AS (
        SELECT tenant_id,user_id,id FROM office_chat_turns WHERE expires_at <= statement_timestamp()
        ORDER BY expires_at LIMIT 500
      ) DELETE FROM office_chat_turns t USING expired e
      WHERE (t.tenant_id,t.user_id,t.id)=(e.tenant_id,e.user_id,e.id)`);
  }
}
