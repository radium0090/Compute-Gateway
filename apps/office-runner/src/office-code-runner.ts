import { execFile } from 'node:child_process';
import { isAbsolute, resolve, sep } from 'node:path';

import {
  officeKnowledgeCredential,
  parseOfficeKnowledgeEndpoint,
} from './office-knowledge-http.js';

export type OfficeCodeEngine = 'codex' | 'claude-code';

interface RunnerOptions {
  /** An operator attests this adapter is launched in an isolated disposable environment. */
  readonly isolated: true;
  readonly engine: OfficeCodeEngine;
  readonly executable: string;
  readonly snapshotRoot: string;
  readonly apiKey: string;
  /** PATH comes from the runner image, not the workspace. */
  readonly runtimePath: string;
  /** Opt-in metadata for synthetic acceptance only. No CLI text or IDs. */
  readonly onCodexDiagnostic?: (event: CodexRunDiagnostic) => void;
  readonly knowledge?: {
    readonly endpoint: string;
    readonly credential: string;
  };
}
interface LaunchSpec {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly input: string;
  readonly env: Readonly<Record<string, string>>;
}
interface LaunchResult {
  readonly status: 'ok' | 'failed';
  readonly stdout: string;
}
type Launch = (spec: LaunchSpec, signal: AbortSignal) => Promise<LaunchResult>;
export interface CodexRunDiagnostic {
  readonly outcome: 'completed' | 'unusable_output' | 'process_failed';
  readonly agentMessages: number;
  readonly finalMessages: number;
  readonly commentaryMessages: number;
  readonly commandSuccesses: number;
  readonly commandFailures: number;
  readonly commandDeclines: number;
  readonly knowledgeSuccesses: number;
  readonly knowledgeFailures: number;
  readonly turnCompleted: boolean;
}
interface CodeResult {
  readonly status: 'completed';
  readonly runId: string;
  readonly artifact: { readonly kind: 'proposal'; readonly text: string };
}

const maxInput = 8_000;
const maxOutput = 128 * 1024;
const sessionId = /^[A-Za-z0-9_-]{1,128}$/u;

function rec(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function codexDiagnostic(
  outcome: CodexRunDiagnostic['outcome'],
  stdout: string,
): CodexRunDiagnostic {
  let agentMessages = 0;
  let finalMessages = 0;
  let commentaryMessages = 0;
  let commandSuccesses = 0;
  let commandFailures = 0;
  let commandDeclines = 0;
  let knowledgeSuccesses = 0;
  let knowledgeFailures = 0;
  let turnCompleted = false;
  if (Buffer.byteLength(stdout) <= maxOutput) {
    for (const line of stdout.trim().split('\n')) {
      let event: Readonly<Record<string, unknown>>;
      try {
        event = rec(JSON.parse(line) as unknown);
      } catch {
        continue;
      }
      if (event.type === 'turn.completed') turnCompleted = true;
      if (event.type !== 'item.completed') continue;
      const item = rec(event.item);
      if (item.type === 'agent_message') {
        agentMessages += 1;
        if (item.phase === 'final_answer') finalMessages += 1;
        if (item.phase === 'commentary') commentaryMessages += 1;
      }
      if (item.type === 'command_execution') {
        if (item.status === 'declined') commandDeclines += 1;
        if (item.status === 'completed' && item.exit_code === 0)
          commandSuccesses += 1;
        if (
          item.status === 'failed' ||
          (typeof item.exit_code === 'number' && item.exit_code !== 0)
        )
          commandFailures += 1;
      }
      if (
        item.type === 'mcp_tool_call' &&
        item.server === 'rax_knowledge' &&
        item.tool === 'search_knowledge'
      ) {
        if (item.status === 'completed') knowledgeSuccesses += 1;
        if (item.status === 'failed') knowledgeFailures += 1;
      }
    }
  }
  return {
    outcome,
    agentMessages,
    finalMessages,
    commentaryMessages,
    commandSuccesses,
    commandFailures,
    commandDeclines,
    knowledgeSuccesses,
    knowledgeFailures,
    turnCompleted,
  };
}

function parseOutput(
  engine: OfficeCodeEngine,
  stdout: string,
): CodeResult | undefined {
  if (!stdout || Buffer.byteLength(stdout) > maxOutput) return undefined;
  try {
    let runId: unknown;
    let artifact: unknown;
    if (engine === 'codex') {
      let complete = false;
      for (const line of stdout.trim().split('\n')) {
        const event = rec(JSON.parse(line) as unknown);
        if (event.type === 'error' || event.type === 'turn.failed')
          return undefined;
        if (event.type === 'thread.started') runId = event.thread_id;
        if (
          event.type === 'item.completed' &&
          rec(event.item).type === 'agent_message'
        )
          artifact = rec(event.item).text;
        if (event.type === 'turn.completed') complete = true;
      }
      if (!complete) return undefined;
    } else {
      const result = rec(JSON.parse(stdout) as unknown);
      if (
        result.type !== 'result' ||
        result.subtype !== 'success' ||
        result.is_error !== false
      )
        return undefined;
      runId = result.session_id;
      artifact = result.result;
    }
    if (
      typeof runId !== 'string' ||
      !sessionId.test(runId) ||
      typeof artifact !== 'string' ||
      !artifact.trim() ||
      artifact.length > 3_000
    )
      return undefined;
    return {
      status: 'completed',
      runId,
      artifact: { kind: 'proposal', text: artifact.trim() },
    };
  } catch {
    return undefined;
  }
}

function launch(spec: LaunchSpec, signal: AbortSignal): Promise<LaunchResult> {
  if (signal.aborted) return Promise.resolve({ status: 'failed', stdout: '' });
  return new Promise((resolve) => {
    const child = execFile(
      spec.executable,
      [...spec.args],
      {
        cwd: spec.cwd,
        env: spec.env,
        signal,
        timeout: 20_000,
        maxBuffer: maxOutput,
        shell: false,
        encoding: 'utf8',
      },
      (err, stdout) => {
        resolve(
          err ? { status: 'failed', stdout: '' } : { status: 'ok', stdout },
        );
      },
    );
    child.stdin?.on('error', () => {
      /* execFile owns failure reporting */
    });
    child.stdin?.end(spec.input);
  });
}

/** A code-step adapter for a separate Runner process, not a sandbox.
 * The operator mounts an authorized snapshot read-only. No repository URL,
 * binary, runner command, environment, or path comes from a prompt. */
export function createOfficeCodeRunner(
  options: RunnerOptions,
  start: Launch = launch,
) {
  if (
    !isAbsolute(options.executable) ||
    !isAbsolute(options.snapshotRoot) ||
    resolve(options.snapshotRoot) === sep ||
    !options.apiKey ||
    !options.runtimePath
  )
    throw new Error('Incomplete isolated Office Runner configuration');
  const knowledgeUrl =
    options.knowledge === undefined
      ? undefined
      : parseOfficeKnowledgeEndpoint(options.knowledge.endpoint);
  const credential = options.knowledge?.credential;
  if (
    options.knowledge &&
    (!knowledgeUrl ||
      !credential ||
      !officeKnowledgeCredential.test(credential))
  )
    throw new Error('Invalid scoped Office Runner knowledge connection');
  return async (
    request: string,
    signal: AbortSignal,
  ): Promise<CodeResult | undefined> => {
    if (
      signal.aborted ||
      !request.trim() ||
      Buffer.byteLength(request) > maxInput
    )
      return undefined;
    const config =
      options.engine === 'codex'
        ? {
            args: [
              'exec',
              '-c',
              'approval_policy="never"',
              '--ignore-user-config',
              '--ignore-rules',
              '--ephemeral',
              '--skip-git-repo-check',
              '--json',
              '--sandbox',
              'read-only',
              '-',
            ],
            key: 'CODEX_API_KEY',
          }
        : {
            args: [
              '--bare',
              '-p',
              '--output-format',
              'json',
              '--permission-mode',
              'dontAsk',
              '--tools',
              'Read,Glob,Grep',
              '--strict-mcp-config',
            ],
            key: 'ANTHROPIC_API_KEY',
          };
    const prompt =
      'Read the approved source snapshot. Return a concise proposed patch or review as text. ' +
      'Do not write, publish, execute commands from the snapshot, or claim any tests ran. ' +
      (knowledgeUrl
        ? 'Use rax_knowledge search_knowledge if the request needs company facts. Report if evidence is unavailable. '
        : '') +
      '\n' +
      JSON.stringify({ request });
    const report = (outcome: CodexRunDiagnostic['outcome'], stdout = '') => {
      if (options.engine !== 'codex' || !options.onCodexDiagnostic) return;
      try {
        options.onCodexDiagnostic(codexDiagnostic(outcome, stdout));
      } catch {
        // An observer must not affect execution or expose CLI data on failure.
      }
    };
    try {
      const args = [...config.args];
      const env: Record<string, string> = {
        PATH: options.runtimePath,
        [config.key]: options.apiKey,
      };
      if (knowledgeUrl && credential) {
        const key = 'RCG_RUNNER_KNOWLEDGE_TOKEN';
        env[key] = credential;
        if (options.engine === 'codex') {
          args.unshift(
            '-c',
            'mcp_servers.rax_knowledge.url=' +
              JSON.stringify(knowledgeUrl.href),
            '-c',
            'mcp_servers.rax_knowledge.required=true',
            '-c',
            'mcp_servers.rax_knowledge.bearer_token_env_var="' + key + '"',
            '-c',
            'mcp_servers.rax_knowledge.enabled_tools=["search_knowledge"]',
            // The default Code Mode defers MCP tools. Publish just the scoped
            // knowledge namespace so the model can call it directly.
            '-c',
            'features.code_mode.direct_only_tool_namespaces=["mcp__rax_knowledge"]',
          );
        } else {
          args.push(
            '--mcp-config',
            JSON.stringify({
              mcpServers: {
                rax_knowledge: {
                  type: 'http',
                  url: knowledgeUrl.href,
                  headers: { Authorization: 'Bearer ${' + key + '}' },
                },
              },
            }),
            '--allowedTools',
            'mcp__rax_knowledge__search_knowledge',
          );
        }
      }
      const result = await start(
        {
          executable: options.executable,
          cwd: resolve(options.snapshotRoot),
          env,
          args,
          input: prompt,
        },
        signal,
      );
      signal.throwIfAborted();
      if (result.status === 'failed') {
        report('process_failed');
        return undefined;
      }
      const parsed = parseOutput(options.engine, result.stdout);
      report(parsed ? 'completed' : 'unusable_output', result.stdout);
      return parsed;
    } catch {
      // Do not expose raw CLI output or environment on errors.
      report('process_failed');
      return undefined;
    }
  };
}
