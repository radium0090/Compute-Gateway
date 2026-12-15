import { error, log } from 'node:console';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const gateway = 'http://127.0.0.1:18192';
const immutableRelease =
  /^ghcr\.io\/radium0090\/compute-gateway:(v[0-9]+\.[0-9]+\.[0-9]+)@sha256:[0-9a-f]{64}$/u;
const providers = [
  ['rax/fast', 'openai', 'gpt-5.6-terra'],
  ['rax/anthropic', 'anthropic', 'claude-sonnet-4-6'],
  ['rax/gemini', 'gemini', 'gemini-3.5-flash'],
];
const toolName = 'report_probe_status';
const tool = {
  type: 'function',
  function: {
    name: toolName,
    parameters: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['ready'] } },
      required: ['status'],
    },
  },
};

function check(ok, label) {
  if (!ok) throw new Error(label);
}

function checkRoute(payload, alias, provider, model) {
  check(
    payload?.model === alias &&
      payload.rax?.provider === provider &&
      payload.rax?.provider_model === model &&
      payload.rax?.attempts === 1,
    'unexpected upstream, model, or fallback',
  );
}

function streamFrames(body) {
  const data = body
    .trimEnd()
    .split(/\r?\n\r?\n/u)
    .map((frame) => {
      check(
        frame.startsWith('data: ') && !frame.includes('\n'),
        'invalid SSE frame',
      );
      return frame.slice(6);
    });
  check(
    data.at(-1) === '[DONE]' && !data.slice(0, -1).includes('[DONE]'),
    'missing or repeated SSE terminator',
  );
  check(data.length >= 2, 'empty SSE stream');
  return data.slice(0, -1).map((frame) => JSON.parse(frame));
}

function verifyOutput(mode, payloads) {
  const choices = payloads.flatMap((payload) => payload.choices);
  const terminal = choices.filter((choice) => choice?.finish_reason != null);
  if (mode !== 'tool-stream') {
    const output = choices
      .map((choice) => choice?.message?.content ?? choice?.delta?.content ?? '')
      .join('');
    check(
      terminal.length === 1 && terminal[0].finish_reason === 'stop',
      'missing text finish',
    );
    check(/^ready[.!]?$/iu.test(output.trim()), 'unexpected probe text');
    return;
  }
  check(
    terminal.length === 1 && terminal[0].finish_reason === 'tool_calls',
    'missing tool finish',
  );
  const calls = choices.flatMap((choice) => choice?.delta?.tool_calls ?? []);
  const names = calls.flatMap((call) => call.function?.name ?? []);
  const ids = calls.flatMap((call) => call.id ?? []);
  check(
    calls.every((call) => call.index === 0) &&
      ids.length > 0 &&
      new Set(ids).size === 1 &&
      names.length > 0 &&
      names.every((name) => name === toolName),
    'missing or unexpected tool call',
  );
  const args = JSON.parse(
    calls.map((call) => call.function?.arguments ?? '').join(''),
  );
  check(
    args?.status === 'ready' && Object.keys(args).length === 1,
    'unexpected tool arguments',
  );
}

export async function verifyOfficeProviders({
  image,
  commit,
  key,
  http = fetch,
  report = log,
}) {
  const tag =
    typeof image === 'string' ? immutableRelease.exec(image)?.[1] : undefined;
  check(tag !== undefined, 'expected an immutable XServer release image');
  check(/^[0-9a-f]{40}$/u.test(commit), 'expected a full signed commit SHA');
  check(
    /^rcg_prod_[A-Za-z0-9_-]+$/u.test(key),
    'expected an acceptance-only production-format key',
  );
  const readiness = await http(`${gateway}/health/ready`, {
    signal: AbortSignal.timeout(10_000),
  });
  check(readiness.ok, 'isolated gateway not ready');
  const metrics = await http(`${gateway}/metrics`, {
    signal: AbortSignal.timeout(10_000),
  });
  check(metrics.ok, 'private build metrics unavailable');
  const build = (await metrics.text())
    .split('\n')
    .filter((line) => line.startsWith('rcg_build_info{'));
  check(
    build.length === 1 &&
      build[0].includes(`commit="${commit}"`) &&
      build[0].includes(`version="${tag}"`),
    'private gateway build does not match the expected release tag and commit',
  );

  let failures = 0;
  for (const [alias, provider, model] of providers) {
    for (const mode of ['text', 'text-stream', 'tool-stream']) {
      const tools = mode === 'tool-stream';
      const stream = mode !== 'text';
      const label = `${alias} ${mode}`;
      try {
        const response = await http(`${gateway}/v1/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(65_000),
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: alias,
            messages: [
              {
                role: 'user',
                content: tools
                  ? 'Call report_probe_status with status ready.'
                  : 'Reply with the single word READY.',
              },
            ],
            max_tokens: 256,
            stream,
            ...(tools
              ? {
                  tools: [tool],
                  tool_choice: {
                    type: 'function',
                    function: { name: toolName },
                  },
                }
              : {}),
          }),
        });
        if (response.status !== 200) {
          report(`${label}: failed (HTTP ${response.status})`);
          failures += 1;
          await response.body?.cancel();
          continue;
        }
        check(
          response.headers
            .get('content-type')
            ?.startsWith(stream ? 'text/event-stream' : 'application/json'),
          'unexpected media type',
        );
        const payloads = stream
          ? streamFrames(await response.text())
          : [await response.json()];
        for (const payload of payloads) {
          check(
            payload?.object ===
              (stream ? 'chat.completion.chunk' : 'chat.completion'),
            'unexpected response object',
          );
          checkRoute(payload, alias, provider, model);
        }
        verifyOutput(mode, payloads);
        report(`${label}: ok (${provider}/${model})`);
      } catch {
        // Never print upstream bodies, headers, or parser errors containing payloads.
        report(`${label}: failed (transport, routing, or response contract)`);
        failures += 1;
      }
    }
  }
  return failures === 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const input = createInterface({ input: process.stdin, terminal: false });
  try {
    let key = '';
    for await (const line of input) {
      key = line;
      break;
    }
    if (
      !(await verifyOfficeProviders({
        image: process.argv[2],
        commit: process.argv[3],
        key,
      }))
    )
      process.exitCode = 1;
  } catch {
    error(
      'Office provider smoke could not verify the immutable image reference, key format, readiness, or build identity.',
    );
    process.exitCode = 1;
  } finally {
    input.close();
  }
}
