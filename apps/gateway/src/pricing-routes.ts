import type { FastifyInstance } from 'fastify';
import { readFile } from 'node:fs/promises';
import {
  officePlans,
  officeExtras,
  includesPlannedFeature,
  previewOfficePlan,
  type proposedFeatures,
} from '@rax-digital/application';

type Locale = 'ja' | 'zh' | 'en';
type Copy = [string, string, string];
const languages = { ja: '日本語', zh: '中文', en: 'English' };
const descriptions = {
  Solo: [
    'ひとりの仕事に、頼れる相棒。',
    '一位随时待命的工作搭档。',
    'A personal assistant for your daily work.',
  ],
  Team: [
    '下書きから確認まで、チームで。',
    '让起草与复核分工协作。',
    'Share writing and review across a team.',
  ],
  Business: [
    'いつものチャットと業務をつなぐ。',
    '在常用聊天工具里指挥团队。',
    'Bring the team into your existing tools.',
  ],
  Scale: [
    '複数の部署とリーダーをひとつに。',
    '统一管理多个部门与负责人。',
    'Coordinate departments and their leads.',
  ],
} satisfies Record<string, Copy>;
const features: Record<keyof typeof proposedFeatures, Copy> = {
  schedule: [
    '定期タスク・モデル優先設定',
    '定时任务与模型偏好',
    'Schedules & model preferences',
  ],
  knowledge: [
    '資料の意味検索・Gmail・Drive・Notion・GitHub',
    '语义检索、Gmail、Drive、Notion、GitHub',
    'Semantic search, Gmail, Drive, Notion & GitHub',
  ],
  personal: [
    'カスタムスキル・長期記憶・ファイル履歴',
    '自定义技能、长期记忆、文件版本',
    'Custom skills, memory & file versions',
  ],
  team: [
    'チーム連携・共有資料庫・権限管理',
    '分工协作、共享资料库及权限',
    'Delegation, shared library & roles',
  ],
  notify: ['Telegram 通知', 'Telegram 单向通知', 'Telegram alerts'],
  commerce: [
    'Shopify などの業務連携',
    'Shopify 等业务集成',
    'Shopify and business apps',
  ],
  externalChat: [
    '外部チャット連携（双方向）',
    '外部聊天双向对话',
    'Two-way external chat',
  ],
  leaderApi: [
    'Leader API・Webhook・独自 MCP',
    'Leader API、Webhook、自定义 MCP',
    'Leader API, webhooks & custom MCP',
  ],
  byok: [
    'モデルの API キー持ち込み',
    '自带模型 API Key',
    'Bring your own API keys',
  ],
  audit: ['監査ログ・部門予算', '操作审计和部门预算', 'Audit log & budgets'],
  departments: [
    '部門別の資料管理・連携',
    '部门知识权限与协作',
    'Department access & handoffs',
  ],
  hierarchy: [
    '多階層の組織・優先対応',
    '多级组织与优先支持',
    'Multi-level teams & priority support',
  ],
  adFree: ['広告なし（標準）', '默认无广告', 'Ad-free by default'],
};
const extraLabels = {
  agent: ['AI メンバー', '追加 AI 员工', 'Extra AI agents'],
  room: ['オフィス', '追加办公室', 'Extra offices'],
  storage: ['容量 +10 GB', '追加 10 GB', '10 GB storage blocks'],
  seat: ['ユーザー', '追加用户', 'Extra users'],
  noAds: ['広告なし', '去广告', 'Ad-free'],
} satisfies Record<string, Copy>;

// Only allow listed literals or bounded integers to reach the HTML.
function render(params: URLSearchParams, trial: boolean, login: boolean) {
  const lang = params.get('lang');
  const locale: Locale = lang === 'zh' || lang === 'en' ? lang : 'ja';
  const currency = params.get('currency') === 'USD' ? 'USD' : 'JPY';
  const t = (...copy: Copy) =>
    copy[locale === 'ja' ? 0 : locale === 'zh' ? 1 : 2];
  const money = (price: number) =>
    (currency === 'USD' ? '$' : '¥') + price.toLocaleString('en-US');
  const id = officePlans.find((p) => p.id === params.get('plan'))?.id ?? 'Team';
  const amounts = Object.fromEntries(
    officeExtras.map(({ id: key }) => {
      const raw = params.get(key) ?? '0';
      return [key, /^(?:[0-9]|10)$/u.test(raw) ? Number(raw) : -1];
    }),
  );
  const estimate = previewOfficePlan(id, currency, amounts);
  const quote = estimate ?? previewOfficePlan(id, currency);
  if (!quote) throw new Error('Invalid pricing catalog');
  const base = `/site/pricing?lang=${locale}&amp;currency=${currency}`;
  const inputs = `<input type="hidden" name="lang" value="${locale}"><input type="hidden" name="currency" value="${currency}">`;
  const switches = (
    items: Record<string, string>,
    selected: string,
    parameter: string,
  ) =>
    Object.entries(items)
      .map(([value, label]) => {
        const next = new URLSearchParams({ lang: locale, currency, plan: id });
        for (const e of quote.extras)
          if (e.count) next.set(e.id, String(e.count));
        next.set(parameter, value);
        return `<a data-switch href="?${next.toString().replaceAll('&', '&amp;')}" ${selected === value ? 'aria-current="true"' : ''}>${label}</a>`;
      })
      .join('');
  const pending = '<span class="soon" lang="en">Coming Soon</span>';
  const contact = t('導入相談', '咨询方案', 'Contact sales');
  const monthly = t('/月', '/月', '/mo');
  const cta = `<a class="button button-quiet" href="/ai-office#contact">${contact} ↗</a>`;
  const cells = (fn: (plan: (typeof officePlans)[number]) => string | number) =>
    officePlans.map((plan) => `<td>${String(fn(plan))}</td>`).join('');
  const row = (
    name: string,
    fn: (plan: (typeof officePlans)[number]) => string | number,
  ) => `<tr><th scope="row">${name}</th>${cells(fn)}</tr>`;
  const capacity = (p: (typeof officePlans)[number]) =>
    p.storageMB >= 1000
      ? String(p.storageMB / 1000) + ' GB'
      : String(p.storageMB) + ' MB';
  const distribution = (p: (typeof officePlans)[number]) =>
    Array.from(
      { length: p.rooms },
      (_, i) =>
        Math.floor(p.agents / p.rooms) + (i < p.agents % p.rooms ? 1 : 0),
    );
  const title = t('料金プラン', '价格方案', 'Pricing');
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · RAX AI Office</title><link rel="stylesheet" href="/site/app.css"><link rel="stylesheet" href="/site/pricing.css"><script type="module" src="/site/pricing.js"></script></head>
<body class="pricing"><header><a class="brand" href="/ai-office"><span class="brand-mark">R</span>RAX AI Office</a>
<nav aria-label="Language">${switches(languages, locale, 'lang')}</nav>
${login ? `<a class="login" href="/console/login?product=office">${t('ログイン', '登录', 'Sign in')} ↗</a>` : ''}</header>
<main><section class="intro"><small>RAX DIGITAL &nbsp; / &nbsp; AI OFFICE &nbsp; / &nbsp; PRICING</small>
<h1>${t('仕事に合うチームを選ぶ。', '选一支适合你的 AI 团队。', 'Find your AI team.')}</h1>
<p>${t('ひとりの相棒から、部署をまたぐチームまで。表示は予定月額です。現在、契約・決済はありません。', '从个人搭档到跨部门协作。以下是计划月价，暂不接受付费订阅，也不会扣费。', 'From a solo assistant to multiple departments. Preview prices only. No paid signups or charges.')}</p></section>
<section class="trial"><div><strong>${trial ? t('無料トライアル', '免费试用', 'Free trial') : t('オフィス体験', '办公室演示', 'Office demo')}</strong>
${trial ? t('メール確認・承認後、7日間、合計5回。カード不要。', '邮箱验证和审核后，7 天内共 5 次。无需信用卡。', '7 days, 5 requests total after email verification and approval. No card.') : t('現在はデモをご覧いただけます。', '目前可体验演示。', 'Explore the demo without signing up.')}</div>
<a href="${trial ? '/console/register?product=office' : '/ai-office#office-preview'}">${trial ? t('申し込む', '申请试用', 'Apply') : t('デモを見る', '查看演示', 'View demo')} →</a></section>
<div class="toolbar"><h2>${title}</h2><nav aria-label="Currency">${switches({ JPY: 'JPY', USD: 'USD' }, currency, 'currency')}</nav></div>
<div class="cards">${officePlans
    .map(
      (p) => `<article class="card ${p.id === 'Team' ? 'recommend' : ''}">
<h3>${p.id} ${p.id === 'Team' ? `<small>${t('おすすめ', '推荐', 'Top pick')}</small>` : ''}</h3>
<p>${t(...descriptions[p.id])}</p>
<div class="amount">${money(p[currency])}<small>${monthly}</small></div>
${pending}
<div class="tour"><div class="room" aria-hidden="true"><canvas hidden></canvas></div>
<div class="floor-pick" role="group" aria-label="${t('オフィスを選択', '选择办公室', 'Select office')}">
${distribution(p)
  .map((count, i) => {
    return `<button type="button" data-people="${String(count)}" aria-pressed="${String(i === 0)}" aria-label="${t('オフィス', '办公室', 'Office')} ${String(i + 1)} · ${String(count)} AI" disabled>${String(i + 1).padStart(2, '0')}</button>`;
  })
  .join('')}</div>
<small class="distribution">${t('各室の人数', '各办公室人数', 'Agents per office')} · ${p.rooms > 1 && p.agents % p.rooms === 0 ? String(p.agents / p.rooms) + ' × ' + String(p.rooms) : distribution(p).join(' / ')}</small></div>
<ul><li>${t('AI メンバー', 'AI 员工', 'AI agents')} <b>${String(p.agents)}</b></li><li>${t('オフィス', '办公室', 'Offices')} <b>${String(p.rooms)}</b></li><li>Credits <b>${p.credits.toLocaleString('en-US')}</b></li><li>${t('資料庫', '资料库', 'Storage')} <b>${capacity(p)}</b></li></ul>
<a class="button ${p.id === 'Team' ? '' : 'button-quiet'}" href="${base}&amp;plan=${p.id}#estimate">${t('月額を試算', '估算月费', 'Estimate cost')} →</a>
<a class="ask" href="/ai-office#contact">${contact} ↗</a></article>`,
    )
    .join('')}</div>
<div class="footnote"><span>${currency === 'JPY' ? t('日本向け税込予定価格。', '日本市场预计含税价。', 'Proposed tax-inclusive prices in Japan.') : t('米ドルの予定価格。', '美元计划价。', 'Proposed USD prices.')} ${t('画面はイメージです。', '动画仅为示意。', 'Illustrative scenes.')} <a href="/site/pixel-agents/license">Pixel Agents · MIT</a></span><button id="motion" hidden data-play="${t('再生', '播放', 'Play')}" data-pause="${t('一時停止', '暂停', 'Pause')}"></button></div>
<section class="enterprise"><div><h2>Enterprise</h2><p>${t('専用環境・SSO・データ保持・SLA などの個別相談', '私有部署、专属 Runner、SSO、数据保留与 SLA 按需洽谈', 'Discuss dedicated infrastructure, private hosting, SSO, retention and SLA requirements.')}</p></div>${cta}</section>
<section><h2>${t('プラン比較', '套餐对比', 'Compare plans')} ${pending}</h2>
<p>${t('AI メンバーにはリーダーを含みます。利用枠はチームで共有します。現在の試用権限に変更はありません。', 'AI 员工含 Leader，额度全团队共享。以下是规划，不改变现有试用权限。', 'AI headcounts include the Leader. Credits are shared. Planned features do not change existing trial access.')}</p>
<div class="scrollable" role="region" aria-label="${title}" tabindex="0"><table><thead><tr><th>${t('機能', '功能', 'Features')}</th>${officePlans.map((p) => `<th scope="col">${p.id}</th>`).join('')}</tr></thead><tbody>
${row(t('ユーザー数', '成员席位', 'People'), (p) => p.seats)}
${row(t('同時タスク', '并行任务', 'Parallel tasks'), (p) => p.concurrent)}
${row(t('ファイル上限', '单文件', 'File limit'), (p) => String(p.fileMB) + ' MB')}
${row(t('履歴の日数', '聊天保留天数', 'History (days)'), (p) => p.historyDays)}
${(Object.keys(features) as (keyof typeof features)[]).map((key) => row(t(...features[key]), (p) => (includesPlannedFeature(p.id, key) ? '✓' : '—'))).join('')}
</tbody></table></div>
<p>${t('双方向の Telegram・LINE・Slack・Discord 連携は Business 以上。Team は Telegram 通知のみの予定です。', 'Telegram、LINE、Slack、Discord 双向接入从 Business 开始。Team 仅计划支持 Telegram 通知。', 'Two-way Telegram, LINE, Slack and Discord start at Business. Team is planned for Telegram alerts only.')}</p></section>
<section id="estimate"><h2>${t('月額シミュレーター', '月费试算', 'Monthly estimate')} ${pending}</h2>
<p>${t('追加分だけ入力してください。プラン変更で追加分はリセットされます。', '只填额外需要的数量。切换套餐会重置加购。', 'Enter extra units only. Switching plans resets add-ons.')}</p>
<nav aria-label="Plan">${officePlans.map((p) => `<a href="${base}&amp;plan=${p.id}#estimate" ${id === p.id ? 'aria-current="true"' : ''}>${p.id}</a>`).join('')}</nav>
${estimate ? '' : `<p role="alert">${t('対象外の追加項目をリセットしました。', '不适用或无效的加购已重置。', 'Invalid or ineligible extras were reset.')}</p>`}
<form method="get" action="/site/pricing#estimate">${inputs}<input type="hidden" name="plan" value="${id}">
<div class="extras">${quote.extras
    .filter((e) => e.max > 0)
    .map(
      (e) =>
        `<label>${t(...extraLabels[e.id])} · ${money(e.price)}<select name="${e.id}" data-fee="${String(e.price)}">${Array.from({ length: e.max + 1 }, (_, i) => `<option ${i === e.count ? 'selected' : ''}>${String(i)}</option>`).join('')}</select></label>`,
    )
    .join('')}</div>
<div class="subtotal"><div>${id} <output aria-live="polite" data-base="${String(quote.plan[currency])}" data-currency="${currency}">${money(quote.monthly)}</output>${monthly}</div>
<button class="button" type="submit">${t('再計算', '重新计算', 'Update')}</button>${cta}</div></form>
<p>${t('試算のみ。上位機能は追加されません。従量課金は別途。専用ベクトル DB・Runner は個別見積もりです。', '仅试算，不解锁更高档权限。按量费用另计。专属向量库和 Runner 单独报价。', 'Estimate only. Extras never unlock higher tiers. Usage fees excluded. Dedicated vector storage and runners are quoted separately.')}</p></section>
<section><h2>${t('よくある質問', '常见问题', 'Questions')}</h2>
<details open><summary>${t('今すぐ料金がかかりますか？', '现在会收费吗？', 'Will I be charged today?')}</summary>
<p>${t('いいえ。現在は無料体験とご相談のみです。自動更新・課金はありません。', '不会。目前仅开放体验和咨询，无扣款或自动续费。', 'No. This is a preview, with no checkout, billing or auto-renewal.')}</p></details>
<details><summary>${t('体験版の今後の予定は？', '试用版后续计划？', 'What is planned for the trial?')} ${pending}</summary>
<p>${t('1名・AI メンバー1名・30 Credits・資料庫10 MB（1件2 MBまで）。動画解析は対象外です。現行の申込条件とは異なります。', '计划提供 1 位用户、1 位 AI 员工、30 Credits 和 10 MB 资料库（单文件 2 MB），不含视频解析。这不是当前试用额度。', 'Planned, not the current trial: one user, one AI agent, 30 credits, 10 MB storage, 2 MB per file. No video processing.')}</p></details>
<details><summary>${t('Credits とは？', 'Credits 怎么用？', 'What are credits?')} ${pending}</summary>
<p>${t('日常の会話や文書作成に使う予定の月間枠です。月をまたぐ繰り越しはなく、残量 30%・10% で通知し、使い切ると新規処理は停止します。', '日常对话、起草与资料查询使用月度额度。赠送额度不结转，剩余 30% 和 10% 时提醒，用尽后暂停新增计算。', 'Monthly credits cover routine work like writing and research. Included credits expire each cycle. Alerts at 30% and 10% remaining, then compute pauses at zero.')}</p>
<p>${t('追加購入予定', '计划加购', 'Planned top-ups')}: 500 · ${money(currency === 'USD' ? 19 : 2980)} / 1,500 · ${money(currency === 'USD' ? 49 : 7480)} / 5,000 · ${money(currency === 'USD' ? 149 : 22800)}</p></details>
<details><summary>${t('高度なツールの利用料は？', '高级工具另收费吗？', 'Are advanced tools included?')} ${pending}</summary>
<p>${t('Codex、Claude Code、画像・動画生成、ブラウザ操作は月額とは別のプリペイド制を予定しています。実行前に見積もりを提示し、承認した上限で停止します。現在は残高の購入はできません。', 'Codex、Claude Code、图片与视频生成、浏览器操作计划使用独立预付钱包。执行前报价，到批准上限暂停。当前无法充值。', 'Codex, Claude Code, image and video generation, and browser automation are planned as prepaid extras. See an estimate first. Work stops at your approved cap. Wallets are not yet available.')}</p></details>
<details><summary>${t('広告は表示されますか？', '广告会出现在哪里？', 'Where could ads appear?')} ${pending}</summary><p>${t('Scale 以外ではオフィス内のスポンサー表示を検討中です。会話や資料を広告に利用しません。', '低于 Scale 的套餐计划在办公室环境中展示赞助位。不会利用聊天或文件定向投放。', 'Sponsored placements are planned below Scale. No ads in conversations or targeting based on chats or documents.')}</p></details>
<details id="gateway"><summary>RAX Compute Gateway ${t('の料金', '独立定价', 'pricing')} ${pending}</summary>
<p>${t('セルフホストは無料。ホスト版は別契約で、モデル料金は含みません。', '开源自托管免费。托管 API 独立订阅，不含模型费。', 'Self-host for free. Hosted API plans are separate and exclude model costs.')} Developer $29 ${monthly} · Business $99+ ${monthly} · Enterprise <a href="/#contact">${contact}</a></p></details>
</section></main><footer><a href="/ai-office">AI Office</a><a href="/">Compute Gateway</a><a href="/legal/privacy">Privacy</a><a href="/legal/service">Service</a></footer></body></html>`;
}

/** No account lookup or writes. Published terms never enable paid service. */
export async function registerPricing(
  app: FastifyInstance,
  trial: boolean,
  login: boolean,
) {
  for (const name of ['pricing.css', 'pricing.js']) {
    const body = await readFile(
      new URL('../public/site/' + name, import.meta.url),
      'utf8',
    );
    app.get('/site/' + name, async (_request, reply) =>
      reply
        .type(name.endsWith('css') ? 'text/css' : 'text/javascript')
        .send(body),
    );
  }
  app.get('/site/pricing', async (request, reply) => {
    const params = new URLSearchParams(request.url.split('?')[1] ?? '');
    return reply
      .header('cache-control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(render(params, trial, login));
  });
}
