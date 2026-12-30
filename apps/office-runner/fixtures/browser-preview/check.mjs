// Exercise the local preview on its own port, never the user's active demo.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const port = '43819';
const origin = 'http://127.0.0.1:' + port;
const service = spawn(
  process.execPath,
  [fileURLToPath(new URL('serve.mjs', import.meta.url))],
  {
    env: { ...process.env, RCG_PREVIEW_PORT: port },
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
let browser;
try {
  await Promise.race([
    once(service.stdout, 'data'),
    once(service, 'exit').then(() => {
      throw new Error('Preview did not start');
    }),
  ]);
  browser = await chromium.launch({
    ...(process.env.RCG_BROWSER_BINARY
      ? { executablePath: process.env.RCG_BROWSER_BINARY }
      : { channel: 'chrome' }),
    chromiumSandbox: true,
  });
  const tab = await browser.newPage();
  tab.setDefaultTimeout(10000);
  const errors = [];
  tab.on('pageerror', (error) => errors.push(error.message));
  const click = (name) => tab.getByRole('button', { name }).click();
  const wait = (text) => tab.getByText(text, { exact: true }).waitFor();
  const fits = async () =>
    assert.equal(
      await tab.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      true,
    );
  for (const [width, height, field, expected] of [
    [1440, 900, 'order-summary', '新增 12 单，3 单待发货'],
    [390, 844, 'inventory-summary', '2 款商品低于安全库存'],
  ]) {
    await tab.setViewportSize({ width, height });
    await tab.goto(origin);
    await fits();
    const begin = () => tab.locator('[data-field="' + field + '"]').click();
    await begin();
    await wait('请先登录体验店铺');
    await click('使用模拟账号登录');
    await wait('已登录 · 等待授权');
    await fits();
    await click('结束并撤销');
    await wait('已撤销 · 浏览器已关闭');
    await begin();
    await click('使用模拟账号登录');
    await wait('已登录 · 等待授权');
    await click('仅授权读取一次');
    await wait(expected);
    await wait('浏览器已关闭');
    await fits();
    await click('再试一个任务');
    await begin();
    await wait('请先登录体验店铺');
    const previous = await tab.evaluate(() =>
      sessionStorage.getItem('rax-browser-preview-cleanup'),
    );
    assert.ok(previous);
    await tab.reload();
    await tab.waitForFunction(
      () => !sessionStorage.getItem('rax-browser-preview-cleanup'),
    );
    const stale = await fetch(origin + '/approve', {
      method: 'POST',
      headers: {
        Origin: origin,
        'X-Office-Preview': '1',
        'X-Preview-Task': previous,
      },
    });
    assert.equal(stale.status, 409);
    await begin();
    await click('结束并撤销');
    await wait('已撤销 · 浏览器已关闭');
    process.stdout.write('Preview passed: ' + width + 'px, ' + field + '\n');
  }
  assert.equal(
    (
      await fetch(origin + '/order-summary', {
        method: 'POST',
        headers: { Origin: 'https://store.example', 'X-Office-Preview': '1' },
      })
    ).status,
    403,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  service.kill('SIGTERM');
}
