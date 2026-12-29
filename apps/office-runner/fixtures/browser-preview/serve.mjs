import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createSession } from './session.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/preview.css', ['preview.css', 'text/css']],
  ['/preview.js', ['preview.js', 'text/javascript']],
]);
const host = '127.0.0.1';
const port = Number(process.env.RCG_PREVIEW_PORT ?? 43817);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Invalid preview port');
const origin = 'http://' + host + ':' + port;
let session, expiry, browser;
let busy = false;

async function clear() {
  clearTimeout(expiry);
  const current = session;
  session = undefined;
  await current?.close();
}

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const reject = (code) => {
    res.writeHead(code);
    res.end();
  };
  if (req.headers.host !== host + ':' + port) return reject(403);
  const asset = assets.get(req.url);
  if (req.method === 'GET' && asset) {
    const body = await readFile(new URL(asset[0], import.meta.url));
    res
      .writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' })
      .end(body);
    return;
  }
  if (
    req.method !== 'POST' ||
    req.headers.origin !== origin ||
    req.headers['x-office-preview'] !== '1'
  )
    return reject(403);
  const start =
    req.url === '/order-summary' || req.url === '/inventory-summary';
  if (!start && !['/login', '/approve', '/cancel'].includes(req.url))
    return reject(404);
  if (!start && (!session || req.headers['x-preview-task'] !== session.id))
    return reject(409);
  if (busy) return reject(409);
  busy = true;
  try {
    let result;
    if (start) {
      if (session) return reject(409);
      if (!browser?.isConnected())
        browser = await chromium.launch({
          ...(process.env.RCG_BROWSER_BINARY
            ? { executablePath: process.env.RCG_BROWSER_BINARY }
            : { channel: 'chrome' }),
          chromiumSandbox: true,
        });
      session = await createSession(browser, req.url.slice(1));
      expiry = setTimeout(
        () => {
          void clear();
        },
        Math.max(0, session.expiresAt - Date.now()),
      );
      result = await session.view();
    } else if (req.url === '/login') {
      result = await session.signIn();
    } else {
      result =
        req.url === '/approve'
          ? await session.approve()
          : { state: 'cancelled' };
      await clear();
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(result));
  } catch {
    await clear();
    reject(503);
  } finally {
    busy = false;
  }
}
const server = createServer((req, res) => {
  void handle(req, res).catch(() => {
    res.writeHead(500).end();
  });
});
server.listen(port, host, () =>
  process.stdout.write('RAX Browser Agent · local preview: ' + origin + '\n'),
);
async function shutdown() {
  server.close();
  await clear();
  await browser?.close();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
