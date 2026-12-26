const $ = (id) => document.getElementById(id);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, click) {
  const b = el('button', text, 'button secondary');
  b.type = 'button';
  b.onclick = click;
  return b;
}
function line(name, value, action) {
  const row = el('div', undefined, 'op-line');
  row.append(el('strong', name), el('span', value));
  if (action) row.append(action);
  return row;
}
function list(id, items) {
  $(id).replaceChildren(
    ...(items.length ? items : [el('p', '暂无记录', 'muted')]),
  );
}
function panel(title, items) {
  const p = el('section', undefined, 'panel');
  p.append(el('h2', title), ...items);
  return p;
}
function field(label, name, attrs = {}) {
  const l = el('label', label);
  const input = el(name === 'text' ? 'textarea' : 'input');
  Object.assign(input, { name, required: true, ...attrs });
  l.append(input);
  return l;
}
const actions = {
  'office.credits': '积分变更',
  'office.trial': '试用额度',
  'office.sponsor': '广告草稿',
  'office.placement': '广告状态',
  'office.reply': '回复请求',
};
export function setupOperations({
  api,
  state,
  refresh,
  formatDate,
  showError,
  setSignedOut,
  renderInquiries,
}) {
  const dialog = $('ops-dialog'),
    form = $('ops-form'),
    body = $('ops-body'),
    submit = $('ops-save');
  let data,
    build,
    busy = false;
  const office = (id) => data?.offices.find((o) => o.tenant === id);
  const org = (id) =>
    state.customers.find((c) => c.tenant_id === id)?.tenant_name ?? id;
  const quota = (o) =>
    o.ceiling === null
      ? '未开通试用'
      : `已用 ${o.used} / ${o.ceiling} 次 · ${formatDate(o.expires)} 到期`;
  function open(title, nodes, label, create) {
    $('ops-title').textContent = title;
    body.replaceChildren(...nodes);
    $('ops-status').textContent = '';
    submit.hidden = !create;
    submit.textContent = label ?? '保存';
    build = create;
    if (!dialog.open) dialog.showModal();
  }
  $('ops-close').onclick = () => dialog.close();
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  dialog.onclose = () => {
    body.replaceChildren();
    build = null;
  };
  async function apply(command) {
    if (busy) return;
    busy = true;
    submit.disabled = true;
    $('ops-close').disabled = true;
    $('ops-status').textContent = '正在提交…';
    try {
      await api('/operations', {
        method: 'POST',
        body: JSON.stringify({ ...command, id: crypto.randomUUID() }),
      });
      dialog.close();
      await refresh();
    } catch (err) {
      if (err.status === 401) return setSignedOut();
      const msg = err.status
        ? err.message
        : '状态不明，请刷新核实，不要重复提交。';
      if (dialog.open) $('ops-status').textContent = msg;
      else showError(msg);
    } finally {
      busy = false;
      submit.disabled = false;
      $('ops-close').disabled = false;
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!build || busy) return;
    const cmd = build(Object.fromEntries(new FormData(form)));
    if (
      cmd &&
      window.confirm(
        $('ops-title').textContent + ' · ' + submit.textContent + '？',
      )
    )
      void apply(cmd);
  };
  function details(c) {
    const tenant = c.tenant_id;
    return button('详情', () => {
      const o = office(tenant),
        p = c.entitlements;
      const rows = [
        line('账号', c.email + ' · ' + c.user_status),
        line('方案', p.plan_code + ' · ' + p.status),
        line('模型', p.allowed_model_patterns.join(' / ') || '未授权'),
        line(
          '每分钟 / 并发',
          p.requests_per_minute + ' / ' + p.max_concurrent_requests,
        ),
        line(
          'API Keys',
          String(
            state.keys.filter(
              (k) => k.tenant_id === tenant && k.status === 'active',
            ).length,
          ) + ' 个有效',
        ),
      ];
      if (o) {
        const trial =
          o.ceiling && Date.parse(o.expires) > Date.now()
            ? button('调整上限', () =>
                open(
                  c.tenant_name + ' · 试用上限',
                  [
                    el('p', quota(o)),
                    field('总次数（不延长有效期）', 'limit', {
                      type: 'number',
                      min: Math.max(1, o.used),
                      max: 999,
                      value: o.ceiling,
                    }),
                  ],
                  '更新上限',
                  (v) => ({
                    kind: 'trial',
                    tenant,
                    expected: o.ceiling,
                    limit: Number(v.limit),
                  }),
                ),
              )
            : null;
        const edit = button('登记变动', () =>
          open(
            c.tenant_name + ' · Credits',
            [
              el(
                'p',
                '当前 ' +
                  o.credits +
                  ' · 非现金，不影响试用。正数赠送，负数冲减。',
              ),
              field('调整数', 'delta', {
                type: 'number',
                min: -Math.min(o.credits, 100000),
                max: 100000,
              }),
            ],
            '登记积分',
            (v) => ({
              kind: 'credits',
              tenant,
              expected: o.credits,
              delta: Number(v.delta),
              reason: Number(v.delta) > 0 ? 'grant' : 'correction',
            }),
          ),
        );
        rows.push(
          line('试用', quota(o), trial),
          line('Credits', o.credits, edit),
          line(
            '资料库',
            `${o.files} 件 · ${(o.bytes / 1048576).toFixed(2)} MiB`,
          ),
          line('保留任务', o.jobs + ' · 失败 ' + o.failed),
          line('Telegram', o.linked ? '已绑定' : '未绑定'),
        );
      }
      open(c.tenant_name, rows);
    });
  }
  function ticket(inquiry, cell, status) {
    const receipt = data?.replies.find((x) => x.inquiry === inquiry.id);
    if (receipt)
      status.append(
        el(
          'small',
          {
            pending: '发送待核实',
            accepted: '邮件已受理',
            failed: '拒收',
            unknown: '请核实投递',
          }[receipt.status] +
            ' · ' +
            formatDate(receipt.created),
        ),
      );
    if (
      inquiry.status === 'closed' ||
      !data?.mailEnabled ||
      ['unknown', 'pending'].includes(receipt?.status)
    )
      return;
    cell.append(
      button('回复', () =>
        open(
          '回复 ' + inquiry.email,
          [
            el('p', inquiry.message, 'op-original'),
            field('回复正文 · 只发给原咨询人', 'text', {
              maxLength: 4000,
              rows: 7,
            }),
            el(
              'small',
              '通过 Resend 发送。后台只保留状态与时间，不保存回复正文。',
            ),
          ],
          '确认发送',
          (v) => ({ kind: 'reply', inquiry: inquiry.id, text: v.text }),
        ),
      ),
    );
  }
  $('ticket-search').oninput = renderInquiries;
  $('ticket-filter').onchange = renderInquiries;
  function visible(i) {
    const q = $('ticket-search').value.trim().toLowerCase(),
      s = $('ticket-filter').value;
    return (
      (!s || s === i.status) &&
      [i.name, i.email, i.company, i.message].some((v) =>
        v?.toLowerCase().includes(q),
      )
    );
  }

  $('new-ad').onclick = () => {
    const language = el('label', '显示语言'),
      select = el('select');
    select.name = 'locale';
    for (const [code, name] of [
      ['ja', '日本語'],
      ['zh', '中文'],
      ['en', 'English'],
    ])
      select.add(new Option(name, code));
    language.append(select);
    open(
      '新建赞助位',
      [
        field('广告主', 'advertiser', { maxLength: 60 }),
        field('展示文案', 'headline', { maxLength: 90 }),
        field('HTTPS 链接', 'destination', {
          type: 'url',
          pattern: 'https://.+',
          maxLength: 512,
        }),
        language,
        field('开始 · 本地时间', 'startsAt', { type: 'datetime-local' }),
        field('结束 · 本地时间', 'endsAt', { type: 'datetime-local' }),
      ],
      '保存为草稿',
      (v) => ({
        kind: 'sponsor',
        draft: {
          ...v,
          startsAt: new Date(v.startsAt).toISOString(),
          endsAt: new Date(v.endsAt).toISOString(),
        },
      }),
    );
  };
  function campaign(c) {
    const ended = Date.parse(c.endsAt) <= Date.now();
    const status = ended
      ? '已结束'
      : !c.enabled
        ? '未启用'
        : Date.parse(c.startsAt) > Date.now()
          ? '待投放'
          : '投放中';
    return panel(c.advertiser, [
      line(
        status,
        c.locale +
          ' · ' +
          formatDate(c.startsAt) +
          ' — ' +
          formatDate(c.endsAt),
      ),
      el('p', c.headline),
      el('p', c.destination, 'muted'),
      ...(!ended || c.enabled
        ? [
            button(c.enabled ? '暂停' : '启用投放', () => {
              if (
                window.confirm(
                  (c.enabled ? '暂停' : '向有效试用用户展示') +
                    '：' +
                    c.headline +
                    '？',
                )
              )
                void apply({
                  kind: 'placement',
                  campaign: c.id,
                  enabled: !c.enabled,
                });
            }),
          ]
        : []),
    ]);
  }
  const groups = [
    'activity',
    'ops-summary',
    'balances',
    'ledger',
    'events',
    'campaigns',
  ];
  function reset() {
    data = null;
    dialog.close();
    $('forecast').reset();
    $('margin').textContent = '';
    for (const id of groups) $(id).replaceChildren();
  }
  function forecast() {
    if (!data) return;
    const form = $('forecast'),
      fields = form.elements;
    const plan = data.plans[fields.plan.selectedIndex],
      currency = fields.currency.value;
    if (!plan) return;
    fields.ad.disabled = plan.id === 'Scale';
    const ads = fields.ad.disabled ? 0 : fields.ad.valueAsNumber;
    const cost = fields.cost.valueAsNumber,
      revenue = plan[currency] + ads;
    const money = new Intl.NumberFormat('zh-CN', {
      style: 'currency',
      currency,
    });
    const info = '计划月费 ' + money.format(plan[currency]);
    $('margin').textContent =
      Number.isFinite(cost) && cost >= 0 && ads >= 0 && Number.isFinite(revenue)
        ? info +
          ' · 预计毛利 ' +
          money.format(revenue - cost) +
          ' · ' +
          (((revenue - cost) / revenue) * 100).toFixed(1) +
          '%'
        : info + ' · 请填写非负成本和收入';
  }
  $('forecast').oninput = forecast;
  $('forecast').onsubmit = (e) => e.preventDefault();
  function draw() {
    const plans = $('forecast').elements.plan;
    if (!plans.length)
      for (const plan of data.plans) plans.add(new Option(plan.id, plan.id));
    forecast();
    const pending = state.customers.filter(
      (c) => c.email_verified_at && c.entitlements.status === 'pending',
    );
    const newTickets = state.inquiries.filter((i) => i.status === 'new');
    const active = data.offices.filter(
      (o) =>
        Date.parse(o.expires) > Date.now() &&
        state.customers.some(
          (c) => c.tenant_id === o.tenant && c.entitlements.status === 'active',
        ),
    );
    const count = (key) => data.offices.reduce((s, o) => s + o[key], 0);
    function jump(section) {
      if (section === 'customers') {
        $('customer-filter').value = 'review';
        $('customer-search').value = '';
        $('customer-filter').dispatchEvent(new Event('change'));
      }
      if (section === 'inquiries') {
        $('ticket-filter').value = 'new';
        $('ticket-search').value = '';
        renderInquiries();
      }
      document.querySelector(`[data-section="${section}"]`).click();
    }
    list(
      'ops-summary',
      [
        ['待审核', pending.length, 'customers'],
        ['新咨询', newTickets.length, 'inquiries'],
        ['有效试用', active.length, 'accounts'],
        ['累计试用次数', count('used'), 'accounts'],
      ].map(([label, n, section]) => {
        const b = button('', () => jump(section));
        b.className = 'ops-stat';
        b.append(el('span', label), el('strong', n), el('small', '查看 →'));
        return b;
      }),
    );
    list('activity', [
      panel('需要跟进', [
        line(
          '审批',
          pending.length + ' 位已验证',
          button('查看', () => jump('customers')),
        ),
        line(
          '咨询',
          newTickets.length + ' 条未处理',
          button('查看', () => jump('inquiries')),
        ),
      ]),
      panel('服务与计费', [
        line('Stripe', '未启用 · 无扣款'),
        line('咨询邮件', data.mailEnabled ? '已配置' : '未配置'),
        line('保留任务', count('jobs') + ' 件 · 失败 ' + count('failed')),
      ]),
    ]);
    list(
      'balances',
      state.customers.map((c) => {
        const o = office(c.tenant_id);
        return line(
          c.tenant_name,
          o ? quota(o) + ' · ' + o.credits + ' Credits' : '—',
          details(c),
        );
      }),
    );
    list(
      'ledger',
      data.ledger.map((l) =>
        line(
          org(l.tenant),
          (l.delta > 0 ? '+' : '') +
            l.delta +
            ' → ' +
            l.balance +
            ' · ' +
            formatDate(l.created),
        ),
      ),
    );
    list(
      'events',
      data.events.map((e) =>
        line(
          actions[e.action] ?? e.action,
          formatDate(e.created) + ' · ' + org(e.target),
        ),
      ),
    );
    list('campaigns', data.campaigns.map(campaign));
  }
  return {
    reset,
    details,
    visible,
    ticket,
    async refresh() {
      const current = state.user;
      try {
        const report = await api('/operations');
        if (!current || current !== state.user) return;
        data = report;
        draw();
      } catch (error) {
        if (current !== state.user) return;
        reset();
        if (error.status === 401) return setSignedOut();
        showError('运营统计暂不可用，基础管理仍可使用。');
      }
    },
  };
}
