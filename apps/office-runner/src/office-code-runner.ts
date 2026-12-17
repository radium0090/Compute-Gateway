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
              '--ask-for-approval',
              'never',
              'exec',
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
      return result.status === 'ok'
        ? parseOutput(options.engine, result.stdout)
        : undefined;
    } catch {
      // Do not expose raw CLI output or environment on errors.
      return undefined;
    }
  };
}
