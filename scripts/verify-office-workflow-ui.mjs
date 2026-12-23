import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// A real Chromium smoke of the Console assets with a synthetic authenticated
// request port. No production sessions, cookies, models or Telegram calls.
const chrome = process.env.RCG_BROWSER_BINARY;
if (!chrome)
  throw new Error('Set RCG_BROWSER_BINARY to a local Chromium executable');
const assets = fileURLToPath(
  new URL('../apps/gateway/public/console/', import.meta.url),
);
const html =
  '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/console/app.css"><main id="app"></main><script type="module" src="/fixture.js"></script></html>';
const fixture = `
import { showOffice } from '/console/office.js';
const app = document.querySelector('#app');
const params = new URLSearchParams(location.search);
const enabled = params.get('features') !== 'off';
let calls = 0;
let queued = false;
let id;
const base = '/console/api/office';
const trial = {
  status: 'active', remaining: 9, operationLimit: 9, usedOperations: 0,
  expiresAt: '2028-01-01T00:00:00Z',
  ...(enabled ? { background_tasks: { workflow_enabled: true, telegram_enabled: true } } : {}),
};
const view = {
  fixtures: [], runs: [], remaining: 9, conversation_enabled: enabled,
  telegram: enabled ? 'unlinked' : 'disabled',
  conversation_information: enabled ? { weather: true, web_search: false } : undefined,
};
const runSteps = [
  { position: 0, role: 'writer', action: 'draft', status: 'working', tries: 1 },
  { position: 1, role: 'reviewer', action: 'review', status: 'waiting', tries: 0 },
];
async function request(path, options) {
  if (path === base + '/trial') return trial;
  if (path === base) return view;
  if (path === base + '/tasks' && options?.method === 'POST') {
    const body = JSON.parse(options.body);
    if (!body.allow_store || body.message !== 'Write a draft for the customer') throw new Error('Bad admission');
    id = body.operation_id;
    queued = true;
    return { task: { id, status: 'queued' } };
  }
  if (path === base + '/tasks/' + id) {
    calls++;
    if (calls < 2) return { task: { status: 'running' }, steps: runSteps };
    return { task: { status: 'completed' }, text: 'Synthetic reviewed draft',
      steps: runSteps.map((step) => ({ ...step, status: 'completed' })) };
  }
  throw new Error('Unexpected request ' + path);
}
const assert = (condition, text) => { if (!condition) throw new Error(text); };
try {
  await showOffice(app, request);
  const composer = document.querySelector('#office-chat');
  const text = composer.elements.namedItem('message');
  assert(composer.querySelectorAll('textarea').length === 1, 'expected one composer');
  document.querySelector('[data-office-view="settings"]').click();
  const capability = (name) => document.querySelector('[data-office-capability="' + name + '"]').textContent;
  assert(capability('lookup') === (enabled ? '気象庁の天気' : '未提供'), 'incorrect public information access');
  assert(capability('background') === (enabled ? '利用可能' : '未提供'), 'incorrect background access');
  assert(capability('team') === (enabled ? '利用可能' : '未提供'), 'incorrect team access');
  assert(capability('notification') === (enabled ? 'Telegram の連携が必要' : '未提供'), 'unlinked bot cannot send notices');
  assert(capability('materials') === '未提供', 'materials flag must be granted separately');
  document.querySelector('[data-office-view="room"]').click();
  assert(document.querySelector('#office-background').hidden !== enabled, 'background control disagrees with entitlement');
  if (enabled) {
    document.querySelector('#office-background').open = true;
    document.querySelector('#office-save-task').click();
    text.value = 'Write a draft for the customer';
    text.dispatchEvent(new InputEvent('input', { bubbles: true }));
    composer.requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 3600));
    assert(queued && calls >= 2, 'background work was not tracked');
    assert(document.querySelector('.office-work-card')?.textContent.includes('完了'), 'missing foreground progress');
    assert(document.querySelector('#office-chat-log').textContent.includes('Synthetic reviewed draft'), 'missing result');
  }
  assert(innerWidth === Number(params.get('width')), 'unexpected viewport size');
  assert(document.documentElement.scrollWidth <= innerWidth + 1, 'page overflows viewport');
  document.documentElement.dataset.test = 'passed';
} catch (error) {
  document.documentElement.dataset.test = 'failed';
  document.documentElement.dataset.problem = String(error);
}
parent.postMessage({
  test: document.documentElement.dataset.test,
  problem: document.documentElement.dataset.problem,
}, location.origin);
`;

const served = new Map([
  ['/console/app.css', ['app.css', 'text/css']],
  ...[
    'office.js',
    'office-files.js',
    'office-pixel.js',
    'pixel-agents/engine.js',
  ].map((name) => ['/console/' + name, [name, 'text/javascript']]),
  [
    '/console/pixel-agents/assets.json',
    ['pixel-agents/assets.json.gz', 'application/json', 'gzip'],
  ],
]);
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/') {
      const desktop = url.searchParams.get('width') === '1440';
      const features =
        url.searchParams.get('features') === 'off' ? 'off' : 'on';
      const [width, height] = desktop ? [1440, 940] : [390, 844];
      const runner = `<!doctype html><html><script>
        addEventListener('message', (event) => {
          if (event.origin !== location.origin) return;
          document.documentElement.dataset.test = event.data.test;
          if (event.data.problem) document.documentElement.dataset.problem = event.data.problem;
        });
      </script><iframe title="Office preview" width="${width}" height="${height}" src="/console/office?width=${width}&amp;features=${features}"></iframe></html>`;
      return response
        .writeHead(200, { 'content-type': 'text/html' })
        .end(runner);
    }
    if (path === '/console/office')
      return response.writeHead(200, { 'content-type': 'text/html' }).end(html);
    if (path === '/fixture.js')
      return response
        .writeHead(200, { 'content-type': 'text/javascript' })
        .end(fixture);
    const file = served.get(path);
    if (!file) return response.writeHead(404).end();
    const [name, type, encoding] = file;
    const bytes = await readFile(resolve(assets, name));
    response.writeHead(200, {
      'content-type': type,
      ...(encoding ? { 'content-encoding': encoding } : {}),
    });
    return response.end(bytes);
  })().catch(() => response.writeHead(500).end());
});

const profile = await mkdtemp(join(tmpdir(), 'rax-office-ui-'));
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const run = promisify(execFile);
  for (const [size, features] of [
    ['1440,940', 'on'],
    ['390,844', 'on'],
    ['390,844', 'off'],
  ]) {
    const { stdout } = await run(
      chrome,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-sync',
        '--user-data-dir=' + profile,
        '--window-size=' + size,
        '--virtual-time-budget=9000',
        '--dump-dom',
        'http://127.0.0.1:' +
          String(port) +
          '/?width=' +
          size.split(',')[0] +
          '&features=' +
          features,
      ],
      { maxBuffer: 400_000, timeout: 25_000 },
    );
    if (!stdout.includes('data-test="passed"'))
      throw new Error(
        'Console UI smoke failed at ' +
          size +
          ' (features ' +
          features +
          ')' +
          ': ' +
          (stdout.match(/data-problem="([^"]+)"/u)?.[1] ??
            'fixture did not settle'),
      );
    process.stdout.write(
      'Console UI smoke passed at ' + size + ' (features ' + features + ')\n',
    );
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
