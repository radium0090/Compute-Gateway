import type { Pool, PoolClient } from 'pg';

import type {
  OfficeChatHistoryRepository,
  OfficeChatOwner,
  OfficeChatPreference,
} from '@rax-digital/domain';

export class PostgresOfficeChatHistory implements OfficeChatHistoryRepository {
  public constructor(private readonly pool: Pool) {}

  private scope(owner: OfficeChatOwner) {
    return [owner.tenantId, owner.id];
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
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

  public async preference(owner: OfficeChatOwner) {
    const { rows } = await this.pool.query<OfficeChatPreference>(
      `SELECT enabled, generation::text FROM office_chat_preferences
       WHERE tenant_id=$1 AND user_id=$2`,
      this.scope(owner),
    );
    return rows[0] ?? { enabled: false, generation: '0' };
  }

  public async setEnabled(owner: OfficeChatOwner, enabled: boolean) {
    await this.transaction(async (client) => {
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
      if (!enabled)
        await client.query(
          'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2',
          scope,
        );
    });
  }

  public async read(owner: OfficeChatOwner, generation: string, limit: number) {
    const { rows } = await this.pool.query<{
      id: string;
      created_at: Date;
      sealed: Uint8Array;
    }>(
      `SELECT t.id,t.created_at,t.sealed FROM office_chat_turns t
       JOIN office_chat_preferences p USING (tenant_id,user_id)
       WHERE t.tenant_id=$1 AND t.user_id=$2 AND p.enabled AND p.generation=$3
        AND t.expires_at > statement_timestamp()
       ORDER BY t.created_at DESC,t.id DESC LIMIT $4`,
      [...this.scope(owner), generation, limit],
    );
    return rows.map(({ id, sealed, created_at }) => ({
      id,
      sealed,
      createdAt: created_at,
    }));
  }

  public async append(
    owner: OfficeChatOwner,
    generation: string,
    id: string,
    sealed: Uint8Array,
    maxTurns: number,
  ) {
    return this.transaction(async (client) => {
      const scope = this.scope(owner);
      // All writers, including deletes, take the same preference row lock.
      // A reply generated before a clear/opt-out cannot resurrect a transcript.
      const { rowCount } = await client.query(
        `SELECT 1 FROM office_chat_preferences
         WHERE tenant_id=$1 AND user_id=$2 AND enabled AND generation=$3 FOR UPDATE`,
        [...scope, generation],
      );
      if (rowCount !== 1) return false;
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
    await this.transaction(async (client) => {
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
