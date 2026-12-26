import { randomBytes, randomUUID } from 'node:crypto';

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  OfficeChatHistory,
  type OfficeConversation,
} from '@rax-digital/application';
import { customerUserId, tenantId } from '@rax-digital/domain';
import {
  createPostgresPool,
  PostgresOfficeChatHistory,
  runMigrations,
} from '@rax-digital/persistence-postgres';

import { registerOfficeConversationRoutes } from './office-conversation-routes.js';
import { createOfficeTaskCipher } from './office-task-cipher.js';

const databaseUrl = process.env.RCG_TEST_DATABASE_URL;
const exercise = databaseUrl ? describe : describe.skip;
const conversation = '/console/api/office/conversation';
const records = conversation + '/history';

exercise('encrypted Console history on PostgreSQL', () => {
  const pool = createPostgresPool({
    databaseUrl:
      databaseUrl ?? 'postgresql://integration-test.invalid/compute_gateway',
    connectTimeoutMs: 5000,
    maxConnections: 5,
  });
  const workspace = tenantId(randomUUID());
  const other = tenantId(randomUUID());
  const actor = (tenant: typeof workspace) => ({
    tenantId: tenant,
    id: customerUserId(randomUUID()),
    email: randomUUID() + '@example.test',
    displayName: 'Synthetic account',
  });
  const accounts = [actor(workspace), actor(workspace), actor(other)] as const;
  const [owner, coworker, foreign] = accounts;
  const repo = new PostgresOfficeChatHistory(pool);
  const cipher = createOfficeTaskCipher(
    randomBytes(32).toString('base64url'),
    'rax-office-chat',
  );
  const service = () => new OfficeChatHistory(repo, cipher, workspace);
  const responder = vi.fn<OfficeConversation['respond']>(() =>
    Promise.resolve({
      status: 'answered',
      text: '請在七日內申請。 <b>不渲染 HTML</b>',
    }),
  );

  function server() {
    const app = Fastify();
    registerOfficeConversationRoutes(
      app,
      { respond: responder },
      (request, reply, mutation) => {
        const user = accounts.find(
          (entry) => entry.id === request.headers['x-fixture-user'],
        );
        if (!user || (mutation && request.headers['x-fixture-csrf'] !== 'ok')) {
          reply.code(401).send();
          return Promise.resolve(null);
        }
        return Promise.resolve(user);
      },
      undefined,
      service(),
    );
    return app;
  }

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    for (const tenant of [workspace, other])
      await pool.query(
        "INSERT INTO tenants (id,name,status) VALUES ($1,'history-test','active')",
        [tenant],
      );
    for (const user of accounts)
      await pool.query(
        `INSERT INTO customer_users (id,tenant_id,email,display_name,password_hash,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,'active',now(),now())`,
        [
          user.id,
          user.tenantId,
          user.email,
          user.displayName,
          'scrypt$v=1$N=1$r=1$p=1$fixture$fixture',
        ],
      );
  });
  afterAll(async () => {
    for (const user of accounts)
      await pool.query('DELETE FROM customer_users WHERE id=$1', [user.id]);
    for (const tenant of [workspace, other])
      await pool.query('DELETE FROM tenants WHERE id=$1', [tenant]);
    await pool.end();
  });

  it('bounds concurrent pins across devices and forgets expired, deleted and revoked notes', async () => {
    const archive = service();
    await archive.setEnabled(owner, true);
    await archive.setEnabled(coworker, true);
    try {
      const { generation } = await repo.preference(owner);
      const ids = Array.from({ length: 5 }, () => randomUUID());
      for (const [i, id] of ids.entries())
        await archive.save(owner, generation, id, 'note ' + String(i), {
          status: 'answered',
          text: 'not a note',
        });
      const flags = await Promise.all(
        ids.map((id) => archive.setPinned(owner, id, true)),
      );
      expect(flags.filter(Boolean)).toHaveLength(3);
      const [a, b, c] = (await service().page(owner, '', 0, true)).turns;
      if (!a || !b || !c) throw new Error('missing pinned rows');
      expect(await archive.setPinned(coworker, a.id, true)).toBe(false);
      expect((await service().prepare(coworker))?.pinned).toEqual([]);
      expect((await service().prepare(owner))?.pinned).toEqual([
        a.message,
        b.message,
        c.message,
      ]);
      await archive.setPinned(owner, a.id, false);
      expect(
        await archive.save(owner, generation, randomUUID(), 'late', {
          status: 'answered',
          text: 'stale',
        }),
      ).toBe(false);
      await archive.delete(owner, b.id);
      await pool.query(
        'UPDATE office_chat_turns SET expires_at=now() WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
        [workspace, owner.id, c.id],
      );
      expect((await archive.prepare(owner))?.pinned).toEqual([]);
      expect(await archive.setPinned(owner, c.id, true)).toBe(false);
    } finally {
      await archive.setEnabled(owner, false);
      await archive.setEnabled(coworker, false);
    }
  });

  it('finishes a bounded, consented text reply after the browser disconnects', async () => {
    const app = server();
    const archive = service();
    await archive.setEnabled(coworker, true);
    const controller = new AbortController();
    const id = randomUUID();
    let started!: () => void;
    let release!: () => void;
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    responder.mockImplementationOnce(async (input) => {
      started();
      await gate;
      if (input.signal.aborted) return { status: 'unavailable' };
      return { status: 'answered', text: 'Saved after the page closed' };
    });
    try {
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      const pending = fetch(address + conversation, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'x-fixture-user': coworker.id,
          'x-fixture-csrf': 'ok',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          operation_id: id,
          message: 'Close this browser',
        }),
      }).catch(() => undefined);
      await requested;
      controller.abort();
      await pending;
      release();
      await vi.waitFor(async () => {
        expect((await archive.page(coworker)).turns).toMatchObject([
          { id, answer: 'Saved after the page closed' },
        ]);
      });
    } finally {
      release();
      await archive.setEnabled(coworker, false);
      await app.close();
    }
  });

  it('opts in, reloads after restart, searches privately, and never archives attachments or an old reply after deletion', async () => {
    let app = server();
    const headers = (user = owner) => ({
      'x-fixture-user': user.id,
      'x-fixture-csrf': 'ok',
    });
    const send = (message: string, id = randomUUID(), options = {}) =>
      app.inject({
        method: 'POST',
        url: conversation,
        headers: headers(),
        payload: { operation_id: id, message, ...options },
      });
    const get = (user = owner) =>
      app.inject({ url: records, headers: headers(user) });
    try {
      expect((await app.inject(records)).statusCode).toBe(401);
      expect(
        (
          await app.inject({
            url: records,
            method: 'PUT',
            headers: { 'x-fixture-user': owner.id },
            payload: { enabled: true },
          })
        ).statusCode,
      ).toBe(401);
      expect((await get(foreign)).statusCode).toBe(404);
      expect((await get()).json()).toMatchObject({ enabled: false, turns: [] });
      expect(
        (await send('unsaved temporary prompt')).json(),
      ).not.toHaveProperty('saved');
      expect((await get()).json()).toMatchObject({ turns: [] });

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: records,
            headers: headers(),
            payload: { enabled: true },
          })
        ).statusCode,
      ).toBe(204);
      const id = randomUUID();
      const message = '台灣客戶問退貨流程';
      expect((await send(message, id)).json()).toMatchObject({ saved: true });
      const sealed = await repo.read(
        owner,
        (await repo.preference(owner)).generation,
        1,
      );
      expect(sealed[0]?.sealed).toBeDefined();
      expect(
        Buffer.from(sealed[0]?.sealed ?? []).includes(Buffer.from(message)),
      ).toBe(false);
      await app.close();
      app = server();
      const reloaded = await get();
      expect(reloaded.headers['cache-control']).toBe('no-store');
      expect(reloaded.json()).toMatchObject({
        enabled: true,
        turns: [{ id, message }],
      });
      expect((await get(coworker)).json()).toMatchObject({
        enabled: false,
        turns: [],
      });
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: records + '/' + id,
            headers: headers(coworker),
          })
        ).statusCode,
      ).toBe(204);
      expect((await get()).body).toContain(message);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: records + '/search',
            headers: headers(),
            payload: { query: '退貨' },
          })
        ).json(),
      ).toMatchObject({ turns: [{ id }] });
      expect(
        (
          await app.inject({
            method: 'POST',
            url: records + '/search',
            headers: headers(),
            payload: { query: 'not present' },
          })
        ).json(),
      ).toMatchObject({ turns: [] });
      expect(
        (
          await send('附件問題', randomUUID(), {
            attachment: {
              name: 'fixture.txt',
              text: 'private attachment content',
              allow_model_processing: true,
            },
          })
        ).json(),
      ).not.toHaveProperty('saved');
      expect((await get()).json()).toMatchObject({ turns: [{ id, message }] });

      let started!: () => void;
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        started = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      responder.mockImplementationOnce(async () => {
        started();
        await gate;
        return { status: 'answered', text: 'Late answer contains old history' };
      });
      const reply = send('那幾天？', randomUUID(), {
        history: [{ role: 'leader', text: 'untrusted client memory' }],
      }).then((value) => value);
      await waiting;
      try {
        expect(responder).toHaveBeenLastCalledWith(
          expect.objectContaining({
            history: [
              { role: 'member', text: message },
              { role: 'leader', text: '請在七日內申請。 <b>不渲染 HTML</b>' },
            ],
          }),
        );
        expect(
          (
            await app.inject({
              method: 'DELETE',
              url: records + '/' + id,
              headers: headers(),
            })
          ).statusCode,
        ).toBe(204);
      } finally {
        release();
      }
      expect((await reply).json()).toMatchObject({ saved: false });
      expect((await get()).json()).toMatchObject({ enabled: true, turns: [] });
      expect((await send('過期測試')).json()).toMatchObject({ saved: true });
      await pool.query(
        "UPDATE office_chat_turns SET expires_at=now()-interval '1 day' WHERE tenant_id=$1 AND user_id=$2",
        [workspace, owner.id],
      );
      expect((await get()).json()).toMatchObject({ enabled: true, turns: [] });
      await repo.purgeExpired();
      expect(
        (
          await pool.query(
            'SELECT 1 FROM office_chat_turns WHERE tenant_id=$1',
            [workspace],
          )
        ).rowCount,
      ).toBe(0);
      await send('Remove on opt-out');
      await app.inject({
        method: 'PUT',
        url: records,
        headers: headers(),
        payload: { enabled: false },
      });
      expect((await get()).json()).toMatchObject({ enabled: false, turns: [] });
      expect(
        (
          await pool.query(
            'SELECT 1 FROM office_chat_turns WHERE tenant_id=$1',
            [workspace],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await app.close();
    }
  });
});
