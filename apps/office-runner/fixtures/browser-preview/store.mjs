// Only synthetic pages may be displayed by this local preview.
export const login = 'https://store.example/login';
export const dashboard = 'https://store.example/dashboard';

const shell = (content) => `<!doctype html><html lang="zh">
<meta charset="UTF-8"><style>
*{box-sizing:border-box}body{margin:0;background:#f6f7fa;color:#182b34;font:18px system-ui}
header{background:#163a3b;color:#fff;padding:18px 26px;display:flex;justify-content:space-between}
main{padding:24px 28px}a{background:#18645d;color:white;display:inline-block;border-radius:9px;padding:13px 25px;text-decoration:none}
h1{font-size:26px;margin:4px 0 8px}p{margin:6px 0 18px;color:#576570}small{color:#aececa}article{background:white;border:1px solid #dce3e7;padding:18px;border-radius:12px;display:grid;gap:8px}section{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:20px}b{font-size:22px}span{color:#637579;font-size:16px}
</style><header>木森商店  /  管理后台<small>体验店铺</small></header><main>${content}</main></html>`;

export async function openStore(browser) {
  const context = await browser.newContext({
    viewport: { width: 660, height: 310 },
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  try {
    await context.route('**/*', (route) => {
      const request = route.request();
      if (request.method() !== 'GET' || request.resourceType() !== 'document')
        return route.abort();
      if (request.url() === login)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: shell(
            '<h1>店主登录</h1><p>仅限模拟账号，不需要输入密码。</p><a href="/dashboard">以店主身份进入 →</a>',
          ),
        });
      if (request.url() === dashboard)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: shell(
            '<h1>今日概览</h1><section><article><span>销售 · 订单</span><b data-testid="order-summary">新增 12 单，3 单待发货</b><span>更新于刚刚</span></article><article><span>仓库 · 存货</span><b data-testid="inventory-summary">2 款商品低于安全库存</b><span>更新于刚刚</span></article></section>',
          ),
        });
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(login);
    return page;
  } catch (error) {
    await context.close();
    throw error;
  }
}
