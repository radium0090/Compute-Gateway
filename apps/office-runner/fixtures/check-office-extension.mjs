// End-to-end check of the exact unpacked MV3 assets. Use a new empty profile,
// mock both sites before navigation and never interact with personal Chrome.
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const assets = new URL('../../gateway/public/console/', import.meta.url);
// Leave the default locale implicit so a changed fallback is also detected.
for (const scenario of [
  {
    lang: 'ja',
    summary: /要点/,
    reply: /返信案/,
    actions: /期限/,
    translate: /日本語/,
  },
  {
    lang: 'zh',
    summary: /总结重点/,
    reply: /草稿/,
    actions: /期限/,
    translate: /简体中文/,
  },
  {
    lang: 'en',
    summary: /Summarize/,
    reply: /do not send/,
    actions: /deadlines/,
    translate: /into English/,
  },
]) {
  await checkHandoff(scenario);
}

async function checkHandoff(scenario) {
  const context = await chromium.launchPersistentContext('', {
    executablePath: chromium.executablePath(),
    channel: 'chromium',
    chromiumSandbox: true,
    headless: true,
    serviceWorkers: 'block',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-first-run'],
  });
  const office =
    'https://gateway.rax-digital.com/console/office?product=office' +
    (scenario.lang === 'ja' ? '' : '&lang=' + scenario.lang);
  const source = 'https://example.org/orders';
  const requests = [];
  try {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith('chrome-extension://')) return route.continue();
      if (url === office)
        return route.fulfill({
          contentType: 'text/html',
          body: '<meta charset="utf-8"><main id="app"></main><script type="module" src="/start.js"></script>',
        });
      if (url === source)
        return route.fulfill({
          contentType: 'text/html',
          body: '<meta charset="utf-8"><p>受注 42 件</p><p hidden>hidden text</p><input value="personal"><p>库存 10</p>',
        });
      if (url === new URL('/start.js', office).href)
        return route.fulfill({
          contentType: 'text/javascript',
          body: `
      import {showOffice} from '/console/office.js';
      await showOffice(document.querySelector('#app'),async(path,options)=>{
        if(path.endsWith('/trial'))return {status:'active',remaining:9,operationLimit:9,usedOperations:0,expiresAt:new Date(Date.now()+86400000).toISOString()};
        if(path==='/console/api/office')return {fixtures:[],runs:[],remaining:9,conversation_enabled:true,conversation_attachment:{extensions:['.txt'],max_bytes:6144}};
        if(path.endsWith('/conversation')){
          await fetch('/record',{method:'POST',body:options.body});
          return {text:'Leader reply'};
        }
        return {};
      });
    `,
        });
      if (url === new URL('/record', office).href) {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ status: 204 });
      }
      if (url.startsWith('https://gateway.rax-digital.com/console/')) {
        const filename = new URL(url).pathname.slice('/console/'.length);
        if (/^[a-z-]+\.js$/.test(filename))
          return route.fulfill({
            contentType: 'text/javascript',
            body: await readFile(new URL(filename, assets)),
          });
      }
      return route.abort();
    });
    context.setDefaultTimeout(6000);
    const tab = context.pages()[0];
    tab.on('pageerror', (error) => process.stderr.write(error.message + '\n'));
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', {
      path: fileURLToPath(new URL('browser-agent/', assets)),
    });
    await tab.goto(office);
    const composer = tab.locator('#office-chat [name=message]');
    await composer.fill('请提取订单数量');
    await tab.locator('#office-browser-open').click();
    const dialog = tab.locator('#office-browser');
    const preset = dialog.locator('[data-preset]');
    const task = dialog.locator('[data-task]');
    assert.equal(await preset.inputValue(), 'custom');
    await preset.selectOption('reply');
    assert.match(await task.inputValue(), scenario.reply);
    await task.fill('edited reply');
    await preset.selectOption('actions');
    assert.match(await task.inputValue(), scenario.actions);
    await preset.selectOption('translate');
    assert.match(await task.inputValue(), scenario.translate);
    await preset.selectOption('reply');
    assert.equal(await task.inputValue(), 'edited reply');
    await preset.selectOption('custom');
    assert.equal(await task.inputValue(), '请提取订单数量');
    const store = await context.newPage();
    await store.goto(source);
    await store.bringToFront();
    const { targetInfos } = await cdp.send('Target.getTargets', {
      filter: [{ type: 'tab' }],
    });
    const targetInfo = targetInfos.find((info) => info.url === source);
    assert.ok(
      targetInfo,
      JSON.stringify(targetInfos.map((t) => [t.type, t.url])),
    );
    async function popup() {
      await cdp.send('Extensions.triggerAction', {
        id,
        targetId: targetInfo.targetId,
      });
      // Exercise the same popup document as a test tab, keeping the source
      // tab active. Native Chrome toolbar popups are not Playwright pages.
      const result = await context.newPage();
      result.on('pageerror', (error) =>
        process.stderr.write(error.message + '\\n'),
      );
      result.on('console', (message) => {
        if (message.type() === 'error')
          process.stderr.write(message.text() + '\\n');
      });
      await result.goto('chrome-extension://' + id + '/popup.html');
      await store.bringToFront();
      return result;
    }
    const first = await popup();
    await first.locator('#visible').click();
    await first
      .locator('#review')
      .waitFor()
      .catch(async (error) => {
        throw new Error(await first.locator('body').innerText(), {
          cause: error,
        });
      });
    const text = await first.locator('#review').inputValue();
    assert.match(text, /受注 42 件/);
    assert.match(text, /库存 10/);
    assert.doesNotMatch(text, /hidden|personal/);
    assert.equal(requests.length, 0);
    await first.locator('#send').click();
    await tab.waitForFunction(() =>
      document.querySelector('#office-browser textarea').value.includes('受注'),
    );
    await dialog.locator('textarea').first().fill('受注 42 件');
    await dialog.locator('[data-add]').click();
    assert.equal(requests.length, 0);
    await tab.locator('#office-chat button[type=submit]').click();
    await tab.getByText('Leader reply').waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].attachment.text, '受注 42 件');
    assert.equal(requests[0].message, '请提取订单数量');
    assert.deepEqual(requests[0].history, []);
    assert.equal(requests[0].attachment.allow_model_processing, true);
    await first.close();
    await tab.locator('#office-browser-open').click();
    assert.equal(await preset.inputValue(), 'summary');
    assert.match(await task.inputValue(), scenario.summary);
    await preset.selectOption('reply');
    assert.match(await task.inputValue(), scenario.reply);
    await preset.selectOption('custom');
    assert.equal(await task.inputValue(), '');
    await preset.selectOption('summary');
    await store.bringToFront();
    await store.locator('p').first().selectText();
    const second = await popup();
    await second.locator('#selection').click();
    await second.locator('#review').waitFor();
    assert.equal(await second.locator('#review').inputValue(), '受注 42 件');
    // A transfer prepared before cancellation cannot reach a later dialog.
    await dialog.locator('[data-dismiss]').click();
    await tab.locator('#office-browser-open').click();
    await second.locator('#send').click();
    await second.locator('#status:not(:empty)').waitFor();
    assert.equal(await dialog.locator('textarea').first().inputValue(), '');
    await second.close();

    // An OTP form may use a named autofill section. Do not collect its page.
    await store.evaluate(() => {
      const otp = document.createElement('input');
      otp.autocomplete = 'section-login one-time-code';
      document.body.append(otp);
    });
    const blocked = await popup();
    await blocked.locator('#visible').click();
    await blocked.locator('#status:not(:empty)').waitFor();
    assert.equal(await blocked.locator('#review').isVisible(), false);
    await blocked.close();
    await store.locator('input[autocomplete]').evaluate((el) => el.remove());

    // Change the receiving context while a user reviews a selection.
    const review = await popup();
    await review.locator('#visible').click();
    await review.locator('#review').waitFor();
    const other = await context.newPage();
    await other.goto(office);
    await other.locator('#office-browser-open').click();
    await store.bringToFront();
    async function expectRejected() {
      await review.locator('#send').click();
      await review.locator('#status:not(:empty)').waitFor();
      assert.equal(await dialog.locator('textarea').first().inputValue(), '');
      assert.equal(await review.locator('#send').isEnabled(), true);
      assert.equal(requests.length, 1);
    }
    await expectRejected();
    assert.equal(
      await other.locator('#office-browser textarea').first().inputValue(),
      '',
    );
    await other.close();
    await dialog.evaluate((el) => delete el.dataset.until);
    await expectRejected();
    await dialog.evaluate((el) => (el.dataset.until = String(Date.now() - 1)));
    await expectRejected();
    await review.close();
    await dialog.locator('[data-dismiss]').click();
    assert.equal(requests.length, 1);
    process.stdout.write(
      scenario.lang +
        ': Chrome extension → Console → single authorized chat turn passed.\n',
    );
  } finally {
    await context.close();
  }
}
