import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyOfficeProviders } from './verify-xserver-office-providers.mjs';

const commit = 'a'.repeat(40);
const image = `ghcr.io/radium0090/compute-gateway:v0.4.1@sha256:${'c'.repeat(64)}`;
const key = 'rcg_prod_synthetic_key_not_for_external_use';
const mappings = {
  'rax/fast': ['openai', 'gpt-5.6-terra'],
  'rax/anthropic': ['anthropic', 'claude-sonnet-4-6'],
  'rax/gemini': ['gemini', 'gemini-3.5-flash'],
};

function createFixture({ wrongBuild, wrongTag, fallback, partialTool } = {}) {
  const probes = [];
  const output = [];
  const requests = [];
  const http = async (url, options) => {
    requests.push(url);
    if (url.endsWith('/health/ready')) return new Response('ready');
    if (url.endsWith('/metrics')) {
      return new Response(
        `rcg_build_info{commit="${wrongBuild ? 'b'.repeat(40) : commit}",version="${wrongTag ? 'v0.4.0' : 'v0.4.1'}"} 1\n`,
      );
    }
    assert.equal(url, 'http://127.0.0.1:18192/v1/chat/completions');
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    const request = JSON.parse(options.body);
    probes.push(request);
    const [provider, model] = mappings[request.model];
    const rax = {
      provider,
      provider_model: model,
      attempts: fallback && request.model === 'rax/fast' ? 2 : 1,
    };
    const common = { model: request.model, rax };
    if (!request.stream)
      return Response.json({
        ...common,
        object: 'chat.completion',
        choices: [{ message: { content: 'READY' }, finish_reason: 'stop' }],
      });
    const tool = request.tools?.[0].function.name;
    const deltas = tool
      ? [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'test-call',
                  function: { name: tool, arguments: '{"status":' },
                },
              ],
            },
            finish_reason: null,
          },
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: '"ready"}' } }],
            },
            finish_reason: null,
          },
          { delta: {}, finish_reason: 'tool_calls' },
        ]
      : [
          { delta: { content: 'REA' }, finish_reason: null },
          { delta: { content: 'DY' }, finish_reason: 'stop' },
        ];
    const frames = deltas.map(
      (choice) =>
        `data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [choice] })}\n\n`,
    );
    if (!(partialTool && tool && request.model === 'rax/gemini'))
      frames.push('data: [DONE]\n\n');
    return new Response(frames.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return {
    probes,
    output,
    requests,
    run: (expectedImage = image) =>
      verifyOfficeProviders({
        image: expectedImage,
        commit,
        key,
        http,
        report: (line) => output.push(line),
      }),
  };
}

test('checks text and split-frame tool streaming for three real routes', async () => {
  const fixture = createFixture();
  assert.equal(await fixture.run(), true);
  assert.equal(fixture.probes.length, 9);
  assert.equal(fixture.probes.filter((probe) => probe.tools).length, 3);
  assert.equal(
    fixture.output.filter((line) => line.includes(': ok')).length,
    9,
  );
  assert.ok(fixture.output.every((line) => !line.includes(key)));
});

test('a successful fallback or incomplete tool stream does not pass', async () => {
  const fixture = createFixture({ fallback: true, partialTool: true });
  assert.equal(await fixture.run(), false);
  assert.equal(
    fixture.output.filter((line) => line.includes(': failed')).length,
    4,
  );
  assert.ok(
    fixture.output.some((line) =>
      line.startsWith('rax/gemini tool-stream: failed'),
    ),
  );
});

test('a mismatched build stops before sending any provider request', async () => {
  const fixture = createFixture({ wrongBuild: true });
  await assert.rejects(
    () => fixture.run(),
    /does not match the expected release tag and commit/u,
  );
  assert.equal(fixture.probes.length, 0);
});

test('rejects the wrong tag even when the commit matches', async () => {
  const fixture = createFixture({ wrongTag: true });
  await assert.rejects(
    () => fixture.run(),
    /does not match the expected release tag and commit/u,
  );
  assert.equal(fixture.probes.length, 0);
});

test('rejects a mutable or foreign image ref before sending any request', async () => {
  const fixture = createFixture();
  for (const invalid of [
    image.split('@')[0],
    image.replace('radium0090', 'another-owner'),
  ]) {
    await assert.rejects(
      () => fixture.run(invalid),
      /expected an immutable XServer release image/u,
    );
  }
  assert.deepEqual(fixture.requests, []);
});
