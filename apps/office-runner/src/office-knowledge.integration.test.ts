import { randomBytes, randomUUID } from 'node:crypto';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { customerUserId, tenantId, type TenantId } from '@rax-digital/domain';
import {
  createPostgresPool,
  PostgresOfficeKnowledgeGrantRepository,
  PostgresOfficeTaskRepository,
  PostgresOfficeWorkflowRepository,
  runMigrations,
} from '@rax-digital/persistence-postgres';

import {
  createOfficeCodeRunner,
  type CodexRunDiagnostic,
} from './office-code-runner.js';
import { issueOfficeKnowledgeCredential } from './office-knowledge-http.js';
import { listenOfficeKnowledgeLoopback } from './office-knowledge-loopback.js';

const database = process.env.RCG_TEST_DATABASE_URL;
const safeLiveDatabase = URL.parse(database ?? '');
const context = database === undefined ? describe.skip : describe;
const liveEnabled = process.env.RCG_OFFICE_RUNNER_LIVE === 'true';
if (
  liveEnabled &&
  (safeLiveDatabase?.hostname !== '127.0.0.1' ||
    safeLiveDatabase.pathname !== '/rax_runner_acceptance')
)
  throw new Error(
    'Real CLI acceptance requires the dedicated loopback rax_runner_acceptance database',
  );
const tenant = tenantId(randomUUID());
const other = tenantId(randomUUID());
const owner = customerUserId(randomUUID());
const outsider = customerUserId(randomUUID());
const approved = 'runner-acceptance-library';
const denied = 'separate-project';
const secret = 'SYNTH-RETURN-746';

context('Private MCP company library and Office grants on PostgreSQL', () => {
  const pool = createPostgresPool({
    databaseUrl:
      database ?? 'postgresql://fixture.invalid/rax_runner_acceptance',
    connectTimeoutMs: 5_000,
  });
  const jobs = new PostgresOfficeTaskRepository(pool);
  const steps = new PostgresOfficeWorkflowRepository(pool);
  const grants = new PostgresOfficeKnowledgeGrantRepository(pool);
  let broker:
    Awaited<ReturnType<typeof listenOfficeKnowledgeLoopback>> | undefined;

  async function seedTenant(scope: TenantId, user: string) {
    await pool.query(
      "INSERT INTO tenants(id,name,status) VALUES($1,'Runner acceptance','active')",
      [scope],
    );
    await pool.query(
      `INSERT INTO customer_users (
      id,tenant_id,email,display_name,password_hash,status,email_verified_at,created_at,updated_at)
      VALUES($1,$2,$3,'Fixture',$4,'active',now(),now(),now())`,
      [
        user,
        scope,
        user + '@invalid.example',
        'scrypt$v=1$N=1$r=1$p=1$fixture$fixture',
      ],
    );
    await pool.query(
      `INSERT INTO customer_tenant_entitlements(tenant_id,status,plan_code,created_at,updated_at)
      VALUES($1,'active','office_trial',now(),now())`,
      [scope],
    );
    await pool.query(
      `INSERT INTO office_trials(tenant_id,opened_at,expires_at,operation_limit)
      VALUES($1,now(),now()+interval '1 hour',20)`,
      [scope],
    );
  }

  async function addSource(scope: TenantId, project: string, text: string) {
    await pool.query(
      'INSERT INTO office_materials(tenant_id,id,title,project,content,created_at) VALUES($1,$2,$3,$4,$5,now())',
      [scope, randomUUID(), 'Synthetic return policy', project, text],
    );
  }

  beforeAll(async () => {
    await runMigrations(pool, 'db/migrations');
    await seedTenant(tenant, owner);
    await seedTenant(other, outsider);
    await addSource(
      tenant,
      approved,
      `返品 (returns): the synthetic process code is ${secret}.`,
    );
    await addSource(
      tenant,
      denied,
      '返品 (returns): UNAUTHORIZED-PROJECT-MARKER',
    );
    await addSource(
      other,
      approved,
      '返品 (returns): UNAUTHORIZED-TENANT-MARKER',
    );
    broker = await listenOfficeKnowledgeLoopback(grants);
  });

  afterAll(async () => {
    try {
      await broker?.close();
      await pool.query('DELETE FROM customer_users WHERE id IN ($1,$2)', [
        owner,
        outsider,
      ]);
      await pool.query('DELETE FROM tenants WHERE id IN ($1,$2)', [
        tenant,
        other,
      ]);
    } finally {
      await pool.end();
    }
  });

  async function begin() {
    const job = randomUUID();
    const admitted = await jobs.enqueue(
      tenant,
      job,
      randomBytes(40),
      false,
      'leader_workflow',
    );
    expect(admitted.status).toBe('queued');
    const lease = await jobs.claim(tenant, randomUUID());
    if (lease?.job.id !== job) throw new Error('Expected the new job lease');
    expect(
      await steps.seed(lease, [
        { position: 0, role: 'engineer', action: 'code', after: [] },
      ]),
    ).toBe(true);
    expect(await steps.begin(lease, 0)).toBe(true);
    const scope = {
      tenant,
      owner,
      task: job,
      step: 0,
      project: approved,
      lease: lease.leaseId,
      expiresAt: new Date(Date.now() + 55_000),
    };
    return { job, scope };
  }

  async function connect(credential: string) {
    if (!broker) throw new Error('Expected a private broker');
    const client = new Client({ name: 'acceptance', version: '0.1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(broker.endpoint, {
        requestInit: {
          headers: { authorization: 'Bearer ' + credential },
          redirect: 'error',
        },
      }),
    );
    return client;
  }

  it('serves only the approved project over real HTTP and rejects a previously connected client after revocation', async () => {
    const { job, scope } = await begin();
    const disputed = await issueOfficeKnowledgeCredential(grants, {
      ...scope,
      owner: outsider,
    });
    expect(disputed).toBeUndefined();
    const issued = await issueOfficeKnowledgeCredential(grants, scope);
    if (!issued) throw new Error('Expected a scoped credential');
    expect(await grants.revoke(other, outsider, issued.fingerprint)).toBe(
      false,
    );
    const client = await connect(issued.credential);
    const search = { name: 'search_knowledge', arguments: { query: '返品' } };
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
        'search_knowledge',
      ]);
      await expect(
        client.callTool({
          ...search,
          arguments: { ...search.arguments, project: denied },
        }),
      ).resolves.toMatchObject({ isError: true });
      const payload = JSON.stringify(await client.callTool(search));
      expect(payload).toContain(secret);
      expect(payload).not.toContain('UNAUTHORIZED');
      expect(payload).not.toContain(issued.credential);
      await expect(
        grants.revoke(tenant, owner, issued.fingerprint),
      ).resolves.toBe(true);
      await expect(client.callTool(search)).rejects.toThrow();
      await expect(grants.current(issued.fingerprint)).resolves.toBeNull();
    } finally {
      await client.close();
      await jobs.cancel(tenant, job);
    }
  });

  it('shuts off a cancelled step and enforces a persistent budget across new connections', async () => {
    const { job, scope } = await begin();
    const issued = await issueOfficeKnowledgeCredential(grants, scope);
    if (!issued) throw new Error('Expected a scoped credential');
    const search = {
      name: 'search_knowledge',
      arguments: { query: 'returns' },
    };
    for (let call = 0; call < 5; call++) {
      const client = await connect(issued.credential);
      try {
        const payload = await client.callTool(search);
        if (call === 4) expect(payload).toMatchObject({ isError: true });
        else expect(JSON.stringify(payload)).toContain(secret);
      } finally {
        await client.close();
      }
    }
    expect(await jobs.cancel(tenant, job)).toBe(true);
    await expect(grants.current(issued.fingerprint)).resolves.toBeNull();
  });

  it('does not return an already-read passage if authorization is revoked before the response', async () => {
    const { job, scope } = await begin();
    const issued = await issueOfficeKnowledgeCredential(grants, scope);
    if (!issued) throw new Error('Expected a scoped credential');
    const temporary = await listenOfficeKnowledgeLoopback({
      current: (key) => grants.current(key),
      async search(key, query) {
        const alreadyRead = await grants.search(key, query);
        expect(alreadyRead?.[0]?.excerpt).toContain(secret);
        await grants.revoke(tenant, owner, key);
        return alreadyRead;
      },
    });
    const client = new Client({ name: 'revocation-test', version: '0.1.0' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(temporary.endpoint, {
          requestInit: {
            headers: { authorization: 'Bearer ' + issued.credential },
            redirect: 'error',
          },
        }),
      );
      const response = await client.callTool({
        name: 'search_knowledge',
        arguments: { query: 'returns' },
      });
      expect(response).toMatchObject({ isError: true });
      expect(JSON.stringify(response)).not.toContain(secret);
    } finally {
      await client.close();
      await temporary.close();
      await jobs.cancel(tenant, job);
    }
  });

  it.skipIf(!liveEnabled).each([
    ['codex', 'knowledge'],
    ['claude-code', 'knowledge'],
    ['codex', 'code'],
    ['claude-code', 'code'],
  ] as const)(
    'runs real %s %s work on the disposable acceptance Runner',
    async (engine, kind) => {
      if (!broker) throw new Error('Expected the private staging broker');
      const key =
        engine === 'codex'
          ? process.env.CODEX_API_KEY
          : process.env.ANTHROPIC_API_KEY;
      const binary =
        engine === 'codex'
          ? process.env.RCG_CODEX_BINARY
          : process.env.RCG_CLAUDE_BINARY;
      const snapshot = process.env.RCG_RUNNER_APPROVED_SNAPSHOT;
      if (!key || !binary || !snapshot)
        throw new Error('Missing dedicated Runner acceptance configuration');
      const { job, scope } = await begin();
      try {
        const issued =
          kind === 'knowledge'
            ? await issueOfficeKnowledgeCredential(grants, scope)
            : undefined;
        if (kind === 'knowledge' && !issued)
          throw new Error('Expected a scoped credential');
        let diagnostic: CodexRunDiagnostic | undefined;
        const run = createOfficeCodeRunner({
          isolated: true,
          engine,
          executable: binary,
          snapshotRoot: snapshot,
          apiKey: key,
          runtimePath: '/usr/local/bin:/usr/bin:/bin',
          ...(engine === 'codex'
            ? {
                onCodexDiagnostic: (event: CodexRunDiagnostic) => {
                  diagnostic = event;
                },
              }
            : {}),
          ...(issued === undefined
            ? {}
            : {
                knowledge: {
                  credential: issued.credential,
                  endpoint: broker.endpoint.href,
                },
              }),
        });
        const request =
          kind === 'knowledge'
            ? 'Call the approved company knowledge search using the single term returns, and reply with the exact synthetic process code returned.'
            : 'Read calculator.ts in the snapshot. Quote its fixture verification marker, explain the bug in calculateFixtureTotal, and propose a correction without modifying any file.';
        const result = await run(request, AbortSignal.timeout(40_000));
        const hasMarker =
          result?.artifact.text.includes(
            kind === 'knowledge' ? secret : 'RAX-CALC-7841',
          ) ?? false;
        const usage = issued
          ? await pool.query<{ read_attempts: number }>(
              'SELECT read_attempts FROM office_knowledge_grants WHERE digest=$1',
              [issued.fingerprint],
            )
          : undefined;
        const knowledgeRead = (usage?.rows[0]?.read_attempts ?? 0) > 0;
        if (engine === 'codex' && (!hasMarker || (issued && !knowledgeRead))) {
          process.stdout.write(
            JSON.stringify({
              scenario: kind,
              artifactHasMarker: hasMarker,
              brokerReadAttempt: issued ? knowledgeRead : null,
              cli: diagnostic ?? null,
            }) + '\n',
          );
        }
        expect(result?.status).toBe('completed');
        // No model output or private credential in assertion messages.
        expect(hasMarker, 'result omitted the fixture marker').toBe(true);
        if (issued)
          expect(knowledgeRead, 'broker did not record a tool read').toBe(true);
      } finally {
        await jobs.cancel(tenant, job);
      }
    },
    45_000,
  );
});
