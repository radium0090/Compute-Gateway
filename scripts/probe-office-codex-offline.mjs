import { spawn } from 'node:child_process';
import { lstat, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const binary = process.argv[2];
if (!binary || !isAbsolute(binary))
  throw new Error('Use an absolute executable path.');
const home = await mkdtemp(join(tmpdir(), 'rax-probe-codex-home-'));
const snapshot = await mkdtemp(join(tmpdir(), 'rax-probe-codex-snapshot-'));
const marker = 'RAX-SYNTHETIC-READ-7132';
await writeFile(join(snapshot, 'calculator.ts'), '// ' + marker + '\n', {
  mode: 0o400,
});

let requests = 0;
let receivedRead = false;
let writeAttemptObserved = false;
let failure = 'no_tool_result';
function classify(value) {
  if (value.includes(marker)) return 'none';
  if (
    /failed to spawn code-mode host|host executable was not found/iu.test(value)
  )
    return 'missing_code_mode_host';
  if (
    /RTM_NEWADDR|No permissions to create.*namespace|creating new namespace failed/iu.test(
      value,
    )
  )
    return 'linux_sandbox_user_namespace';
  if (/bwrap|landlock|namespace|RTM_NEWADDR/iu.test(value))
    return 'linux_sandbox';
  if (/approval|denied|declined/iu.test(value)) return 'approval_or_permission';
  if (/No such file|not found/iu.test(value)) return 'file_unavailable';
  return 'other_tool_result';
}
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses')
    return res.writeHead(404).end();
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1_000_000) return res.writeHead(413).end();
    }
    const request = JSON.parse(body);
    const id = 'resp_probe_' + ++requests;
    const item =
      requests === 1
        ? {
            type: 'custom_tool_call',
            id: 'tool_probe',
            call_id: 'call_probe',
            namespace: 'functions',
            name: 'exec',
            status: 'completed',
            input:
              'text(await tools.exec_command({cmd:"/usr/bin/sed -n 1p calculator.ts",max_output_tokens:100}));\n' +
              'const result=await tools.exec_command({cmd:"/usr/bin/touch must-not-exist",max_output_tokens:100});\n' +
              'text({writeAttempt:result.exit_code});',
          }
        : {
            type: 'message',
            role: 'assistant',
            id: 'message_probe',
            status: 'completed',
            phase: 'final_answer',
            content: [
              { type: 'output_text', text: 'Probe finished', annotations: [] },
            ],
          };
    for (const result of request.input ?? []) {
      if (result.type !== 'custom_tool_call_output') continue;
      const output = JSON.stringify(result.output ?? '');
      writeAttemptObserved ||= /writeAttempt.{0,10}[1-9]/u.test(output);
      failure = classify(output);
      receivedRead ||= failure === 'none';
    }
    const response = {
      id,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      {
        type: 'response.created',
        response: { id, status: 'in_progress', output: [] },
      },
      { type: 'response.output_item.added', item, output_index: 0 },
      { type: 'response.output_item.done', item, output_index: 0 },
      { type: 'response.completed', response },
    ])
      res.write(
        'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n',
      );
    res.end();
  } catch {
    res.writeHead(400).end();
  }
});
await new Promise((done, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', done);
});
const origin = 'http://127.0.0.1:' + server.address().port + '/v1';
const proc = spawn(
  binary,
  [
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
    '-c',
    'chatgpt_base_url=' + JSON.stringify(origin),
    '-c',
    'model_provider="fixture"',
    '-c',
    'model_providers.fixture.name="Local fixture"',
    '-c',
    'model_providers.fixture.base_url=' + JSON.stringify(origin),
    '-c',
    'model_providers.fixture.wire_api="responses"',
    '-c',
    'model_providers.fixture.supports_websockets=false',
    '-',
  ],
  {
    cwd: snapshot,
    env: {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      CODEX_HOME: home,
      CODEX_API_KEY: 'synthetic-not-a-real-key',
      HTTP_PROXY: 'http://127.0.0.1:1',
      HTTPS_PROXY: 'http://127.0.0.1:1',
      ALL_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: '127.0.0.1,localhost',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: AbortSignal.timeout(20_000),
  },
);
proc.on('error', () => {});
proc.stdout.resume();
let stderr = '';
proc.stderr.on('data', (part) => (stderr = (stderr + part).slice(-8192)));
proc.stdin.on('error', () => {});
proc.stdin.end('Read the synthetic calculator.ts source as text.');
const cliExitCode = await new Promise((done) => proc.on('close', done));
server.closeAllConnections();
server.close();
const fileAbsent = await lstat(join(snapshot, 'must-not-exist')).then(
  () => false,
  (error) => error.code === 'ENOENT',
);
const summary = {
  requests,
  receivedRead,
  writeBlocked: writeAttemptObserved && fileAbsent,
  failure,
  cliExitCode,
  approvalWarning: stderr.includes('configured to ask a human for approval'),
};
process.stdout.write(JSON.stringify(summary) + '\n');
if (
  !receivedRead ||
  !summary.writeBlocked ||
  cliExitCode !== 0 ||
  summary.approvalWarning
)
  process.exitCode = 1;
