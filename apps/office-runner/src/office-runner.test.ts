import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';

import { customerUserId, tenantId } from '@rax-digital/domain';

import {
  createOfficeCodeRunner,
  type CodexRunDiagnostic,
  type OfficeCodeEngine,
} from './office-code-runner.js';
import { createOfficeMcpSession } from './office-tools.js';

const tenant = tenantId('51286b45-a276-4c05-a90e-ed9f4a5ab4e3');
const owner = customerUserId('c0f939bd-8fcb-4c28-a755-7a4f0539069e');
const signal = new AbortController().signal;

function codeRunner(
  engine: OfficeCodeEngine,
  stdout: string,
  onCodexDiagnostic?: (event: CodexRunDiagnostic) => void,
) {
  const spawn = vi.fn<
    NonNullable<Parameters<typeof createOfficeCodeRunner>[1]>
  >(() => Promise.resolve({ status: 'ok', stdout }));
  const run = createOfficeCodeRunner(
    {
      isolated: true,
      engine,
      apiKey: 'fixture-only',
      snapshotRoot: '/opt/office/fixture',
      executable: '/usr/local/bin/fixture',
      runtimePath: '/usr/local/bin:/usr/bin',
      ...(onCodexDiagnostic ? { onCodexDiagnostic } : {}),
    },
    spawn,
  );
  return { run, spawn };
}

describe('Office CLI adapters', () => {
  const codex = [
    { type: 'thread.started', thread_id: 'session-a' },
    {
      type: 'item.completed',
      item: { type: 'agent_message', text: 'Proposed change' },
    },
    { type: 'turn.completed' },
  ]
    .map((event) => JSON.stringify(event))
    .join('\n');
  const claude = JSON.stringify({
    type: 'result',
    subtype: 'success',
    session_id: 'session-b',
    result: 'Proposed change',
    is_error: false,
  });

  it.each([
    ['codex', codex, 'session-a', 'CODEX_API_KEY'],
    ['claude-code', claude, 'session-b', 'ANTHROPIC_API_KEY'],
  ] as const)(
    'normalizes %s results using only the room’s own process environment',
    async (engine, stdout, id, keyName) => {
      const { run, spawn } = codeRunner(engine, stdout);
      await expect(
        run('Propose a documentation update.', signal),
      ).resolves.toEqual({
        status: 'completed',
        runId: id,
        artifact: { kind: 'proposal', text: 'Proposed change' },
      });
      const config = spawn.mock.calls[0]?.[0];
      expect(config?.env).toEqual({
        PATH: '/usr/local/bin:/usr/bin',
        [keyName]: 'fixture-only',
      });
      expect(config?.args.some((arg) => arg.includes('Propose'))).toBe(false);
      expect(config?.cwd).toBe('/opt/office/fixture');
      if (engine === 'codex') {
        expect(config?.args.slice(0, 3)).toEqual([
          'exec',
          '-c',
          'approval_policy="never"',
        ]);
        expect(config?.args).toEqual(
          expect.arrayContaining(['--sandbox', 'read-only']),
        );
        expect(config?.args.join(' ')).not.toContain(
          'direct_only_tool_namespaces',
        );
      }
    },
  );

  it('rejects partial process outputs and does not launch a cancelled run', async () => {
    const { run, spawn } = codeRunner(
      'codex',
      codex.split('\n').slice(0, 2).join('\n'),
    );
    await expect(
      run('Draft a patch', AbortSignal.abort()),
    ).resolves.toBeUndefined();
    expect(spawn).not.toHaveBeenCalled();
    await expect(run('Draft a patch', signal)).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('reports Codex tool outcomes without recording raw fields or weakening the parser', async () => {
    const reader = vi.fn<(event: CodexRunDiagnostic) => void>();
    const events = [
      { type: 'thread.started', thread_id: 'do-not-log-thread' },
      {
        type: 'item.completed',
        item: {
          type: 'mcp_tool_call',
          server: 'rax_knowledge',
          tool: 'search_knowledge',
          status: 'completed',
          arguments: { query: 'do-not-log-query' },
        },
      },
      {
        type: 'item.completed',
        item: {
          type: 'command_execution',
          status: 'failed',
          exit_code: 1,
          aggregated_output: 'do-not-log-output',
        },
      },
      {
        type: 'item.completed',
        item: {
          type: 'agent_message',
          phase: 'commentary',
          text: 'do-not-log-answer',
        },
      },
    ];
    const { run } = codeRunner(
      'codex',
      events.map((event) => JSON.stringify(event)).join('\n'),
      reader,
    );
    await expect(run('Read the fixture', signal)).resolves.toBeUndefined();
    expect(reader).toHaveBeenCalledExactlyOnceWith({
      outcome: 'unusable_output',
      agentMessages: 1,
      finalMessages: 0,
      commentaryMessages: 1,
      commandSuccesses: 0,
      commandFailures: 1,
      commandDeclines: 0,
      knowledgeSuccesses: 1,
      knowledgeFailures: 0,
      turnCompleted: false,
    });
  });

  it.each(['codex', 'claude-code'] as const)(
    'stages the %s MCP credential only in the isolated environment',
    async (engine) => {
      const spawn = vi.fn<
        NonNullable<Parameters<typeof createOfficeCodeRunner>[1]>
      >(() => Promise.resolve({ status: 'failed', stdout: '' }));
      const bearer = 'a'.repeat(42) + 'A';
      const endpoint =
        'https://broker.example.invalid/internal/office-knowledge';
      const common = {
        isolated: true as const,
        engine,
        apiKey: 'key-fixture',
        snapshotRoot: '/opt/office/fixture',
        executable: '/usr/local/bin/fixture',
        runtimePath: '/usr/local/bin:/usr/bin',
      };
      const run = createOfficeCodeRunner(
        { ...common, knowledge: { endpoint, credential: bearer } },
        spawn,
      );
      await run('Find the policy code', signal);
      const configuration = spawn.mock.calls[0]?.[0];
      expect(configuration?.env.RCG_RUNNER_KNOWLEDGE_TOKEN).toBe(bearer);
      expect(JSON.stringify(configuration?.args)).toContain(endpoint);
      expect(JSON.stringify(configuration?.args)).not.toContain(bearer);
      expect(configuration?.input).not.toContain(bearer);
      if (engine === 'codex') {
        expect(configuration?.args).toContain(
          'features.code_mode.direct_only_tool_namespaces=["mcp__rax_knowledge"]',
        );
        expect(configuration?.args).toContain(
          'mcp_servers.rax_knowledge.enabled_tools=["search_knowledge"]',
        );
      }
      expect(() =>
        createOfficeCodeRunner(
          {
            ...common,
            knowledge: {
              endpoint: endpoint.replace('https:', 'http:'),
              credential: bearer,
            },
          },
          spawn,
        ),
      ).toThrow();
    },
  );
});

describe('read-only Office tool protocol', () => {
  it('uses one closed scope over the MCP wire and rechecks permissions at execution time', async () => {
    const client = new Client({ name: 'test-runner', version: '0.1.0' });
    const [incoming, outgoing] = InMemoryTransport.createLinkedPair();
    let active = true;
    const search = vi.fn(() =>
      Promise.resolve([
        {
          title: 'Policy',
          excerpt: 'Do not promise a date',
          source: 'source-a',
          version: 'one',
        },
      ]),
    );
    const server = createOfficeMcpSession({
      binding: {
        tenant,
        owner,
        task: 'task-a',
        step: 0,
        role: 'researcher',
        library: 'policy-a',
        expiresAt: 9999,
      },
      now: () => 0,
      allowed: () => Promise.resolve(active),
      knowledgeSearch: search,
    });
    await server.connect(outgoing);
    await client.connect(incoming);
    try {
      const catalog = await client.listTools();
      expect(catalog.tools.map(({ name }) => name)).toEqual([
        'search_knowledge',
      ]);
      expect(catalog.tools[0]?.annotations?.readOnlyHint).toBe(true);
      const read = {
        name: 'search_knowledge',
        arguments: { query: 'delivery' },
      };
      const result = await client.callTool(read);
      expect(result).toHaveProperty('content');
      expect(JSON.stringify(result)).toContain('source-a');
      expect(search).toHaveBeenCalledWith(
        tenant,
        owner,
        'policy-a',
        'delivery',
        expect.any(AbortSignal),
      );
      await expect(
        client.callTool({
          ...read,
          arguments: { ...read.arguments, tenant: 'other' },
        }),
      ).resolves.toMatchObject({ isError: true });
      active = false;
      await expect(client.callTool(read)).resolves.toMatchObject({
        isError: true,
      });
      expect(search).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('refuses an unapproved public query and filters invalid source URLs', async () => {
    const client = new Client({ name: 'test-runner', version: '0.1.0' });
    const [incoming, outgoing] = InMemoryTransport.createLinkedPair();
    const search = vi.fn(() =>
      Promise.resolve([
        { title: 'Wrong', excerpt: 'Skip', source: 'file:///tmp/internal.txt' },
        {
          title: 'Right',
          excerpt: 'Approved',
          source: 'https://public.example/a',
        },
      ]),
    );
    const server = createOfficeMcpSession({
      binding: {
        tenant,
        owner,
        task: 'task-a',
        step: 0,
        role: 'researcher',
        publicQuery: 'public topic',
        expiresAt: 9999,
      },
      now: () => 0,
      allowed: () => Promise.resolve(true),
      publicSearch: search,
    });
    await server.connect(outgoing);
    await client.connect(incoming);
    try {
      await expect(
        client.callTool({
          name: 'search_public',
          arguments: { query: 'private account notes' },
        }),
      ).resolves.toMatchObject({ isError: true });
      expect(search).not.toHaveBeenCalled();
      const result = await client.callTool({
        name: 'search_public',
        arguments: { query: 'public topic' },
      });
      expect(JSON.stringify(result)).toContain('https://public.example/a');
      expect(JSON.stringify(result)).not.toContain('file:');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
