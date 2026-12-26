import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { customerUserId, tenantId } from '@rax-digital/domain';

import { PostgresOfficeChatHistory } from './office-chat-history.js';

const owner = {
  tenantId: tenantId('fixture-tenant'),
  id: customerUserId('fixture-user'),
};
const id = 'fixture-turn';
const buffer = Buffer.from('sealed fixture');

function fixture() {
  const row = { id, created_at: new Date(0), sealed: buffer, pinned: false };
  const query = vi.fn<
    (
      sql: string,
      values?: readonly unknown[],
    ) => Promise<{ rowCount: number; rows: unknown[] }>
  >((sql) =>
    Promise.resolve({
      rowCount: 1,
      rows: sql.includes('generation::text')
        ? [{ enabled: true, generation: '11' }]
        : sql.includes('SELECT t.id')
          ? [row]
          : [],
    }),
  );
  const release = vi.fn();
  const connect = vi.fn(() => Promise.resolve({ query, release }));
  const repository = new PostgresOfficeChatHistory({
    query,
    connect,
  } as unknown as Pool);
  return { repository, query, release };
}

describe('Office chat history persistence boundaries', () => {
  it('scopes preferences, replay, retention and writes to both tenant and account', async () => {
    const { repository, query, release } = fixture();
    expect(await repository.preference(owner)).toEqual({
      enabled: true,
      generation: '11',
    });
    expect(await repository.read(owner, '11', 3)).toEqual([
      { id, createdAt: new Date(0), sealed: buffer, pinned: false },
    ]);
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('p.generation=$3'),
      [owner.tenantId, owner.id, '11', 3, false, null],
    );
    expect(await repository.append(owner, '11', id, buffer, 200)).toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'), [
      owner.tenantId,
      owner.id,
      '11',
    ]);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (tenant_id,user_id,id) DO NOTHING'),
      [owner.tenantId, owner.id, id, buffer],
    );
    expect(query).toHaveBeenCalledWith(expect.stringContaining('OFFSET $3'), [
      owner.tenantId,
      owner.id,
      200,
    ]);
    await repository.setEnabled(owner, false);
    expect(query).toHaveBeenCalledWith(
      'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2',
      [owner.tenantId, owner.id],
    );
    await repository.delete(owner, id);
    expect(query).toHaveBeenCalledWith(
      'DELETE FROM office_chat_turns WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
      [owner.tenantId, owner.id, id],
    );
    await repository.delete(owner);
    await repository.purgeExpired();
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('LIMIT 500'),
    );
    expect(release).toHaveBeenCalledTimes(4);
  });

  it('does not write for a stale permission generation and releases a failed transaction', async () => {
    const { repository, query, release } = fixture();
    query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await repository.append(owner, '10', id, buffer, 200)).toBe(false);
    expect(query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO office_chat_turns'),
      expect.any(Array),
    );
    query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockRejectedValueOnce(new Error('synthetic SQL failure'));
    await expect(repository.setEnabled(owner, true)).rejects.toThrow(
      'synthetic SQL failure',
    );
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(2);
  });
});
