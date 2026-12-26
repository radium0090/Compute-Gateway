import { setupOperations } from './operations.js';

const state = {
  csrfToken: sessionStorage.getItem('rcg_admin_csrf'),
  user: null,
  tenants: [],
  keys: [],
  customers: [],
  customerActionInFlight: false,
  officeTrialModel: null,
  inquiries: [],
};

const byId = (id) => document.getElementById(id);
const loginView = byId('login-view');
const consoleView = byId('console-view');
const pageError = byId('page-error');

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined)
    headers.set('content-type', 'application/json');
  if (state.csrfToken && options.method && options.method !== 'GET') {
    headers.set('x-rcg-csrf-token', state.csrfToken);
  }
  const response = await fetch(`/admin/api${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || '请求失败，请稍后重试。';
    const error = new Error(message);
    error.code =
      data.error?.code || data.error?.error?.code || 'request_failed';
    error.status = response.status;
    throw error;
  }
  return data;
}

function showError(message) {
  pageError.textContent = message;
  pageError.classList.toggle('hidden', !message);
}

function setSignedOut() {
  ops.reset();
  state.user = null;
  for (const key of ['tenants', 'keys', 'customers', 'inquiries'])
    state[key] = [];
  state.officeTrialModel = null;
  for (const id of [
    'tenant-table',
    'key-table',
    'customer-table',
    'inquiry-table',
    'created-credential',
    'admin-name',
    'admin-email',
  ])
    byId(id).replaceChildren();
  for (const modal of consoleView.ownerDocument.querySelectorAll(
    'dialog[open]',
  ))
    modal.close();
  state.csrfToken = null;
  sessionStorage.removeItem('rcg_admin_csrf');
  consoleView.classList.add('hidden');
  loginView.classList.remove('hidden');
  byId('login-password').value = '';
}

function setSignedIn(user) {
  state.user = user;
  loginView.classList.add('hidden');
  consoleView.classList.remove('hidden');
  byId('admin-name').textContent = user.display_name;
  byId('admin-email').textContent = user.email;
  byId('password-panel').classList.toggle('hidden', !user.must_change_password);
  document.querySelectorAll('.nav-item').forEach((item) => {
    item.disabled = user.must_change_password;
  });
}

function makeCell(text) {
  const cell = document.createElement('td');
  cell.textContent = text;
  return cell;
}

function badge(value) {
  const labels = {
    active: '已启用',
    pending: '待审批',
    suspended: '已暂停',
    disabled: '已停用',
    revoked: '已撤销',
    new: '新咨询',
    in_progress: '处理中',
    closed: '已关闭',
  };
  const element = document.createElement('span');
  element.className = Object.hasOwn(labels, value) ? `badge ${value}` : 'badge';
  element.textContent = Object.hasOwn(labels, value) ? labels[value] : value;
  return element;
}

function formatDate(value) {
  if (!value) return '尚未使用';
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function renderTenants() {
  const body = byId('tenant-table');
  body.replaceChildren();
  const select = byId('key-tenant');
  select.replaceChildren();
  for (const tenant of state.tenants) {
    const row = document.createElement('tr');
    row.append(makeCell(tenant.name));
    const statusCell = document.createElement('td');
    statusCell.append(badge(tenant.status));
    row.append(
      statusCell,
      makeCell(tenant.id),
      makeCell(formatDate(tenant.created_at)),
    );
    body.append(row);

    if (tenant.status === 'active') {
      const option = document.createElement('option');
      option.value = tenant.id;
      option.textContent = tenant.name;
      select.append(option);
    }
  }
}

function renderKeys() {
  const body = byId('key-table');
  body.replaceChildren();
  for (const key of state.keys) {
    const row = document.createElement('tr');
    row.append(
      makeCell(key.name),
      makeCell(key.tenant_name),
      makeCell(key.environment),
    );
    const statusCell = document.createElement('td');
    statusCell.append(badge(key.status));
    row.append(statusCell, makeCell(formatDate(key.last_used_at)));
    const actionCell = document.createElement('td');
    if (key.status !== 'revoked') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'danger-button';
      button.textContent = '撤销';
      button.addEventListener('click', () => revokeKey(key));
      actionCell.append(button);
    }
    row.append(actionCell);
    body.append(row);
  }
}

function entitlementPayload(customer, status) {
  const current = customer.entitlements;
  if (current.plan_code === 'office_trial') {
    return {
      ...officeTrialPayload(current.allowed_model_patterns[0] || 'rax/fast'),
      status,
    };
  }
  return {
    status,
    plan_code: current.plan_code || 'private_beta',
    allowed_model_patterns:
      current.allowed_model_patterns.length > 0
        ? current.allowed_model_patterns
        : ['rax/*'],
    allow_streaming: status === 'active',
    allow_tools: current.allow_tools || false,
    requests_per_minute:
      current.status === 'pending' ? 20 : current.requests_per_minute,
    max_concurrent_requests:
      current.status === 'pending' ? 2 : current.max_concurrent_requests,
    max_request_tokens:
      current.status === 'pending' ? 4096 : current.max_request_tokens,
    max_output_tokens:
      current.status === 'pending' ? 1024 : current.max_output_tokens,
    max_active_api_keys:
      current.status === 'pending' ? 2 : current.max_active_api_keys,
    key_ttl_days: current.status === 'pending' ? 90 : current.key_ttl_days,
  };
}

function officeTrialPayload(model) {
  return {
    status: 'active',
    plan_code: 'office_trial',
    allowed_model_patterns: [model],
    allow_streaming: false,
    allow_tools: false,
    requests_per_minute: 12,
    max_concurrent_requests: 1,
    max_request_tokens: 6144,
    max_output_tokens: 256,
    max_active_api_keys: 1,
    key_ttl_days: 7,
  };
}

async function updateCustomer(customer, status, trial = false) {
  if (state.customerActionInFlight) return;
  const action = trial
    ? '批准 AI Office 试用'
    : status === 'active'
      ? '激活'
      : '暂停';
  if (
    !window.confirm(
      `确认${action}「${customer.tenant_name}」的 ${customer.email} 吗？`,
    )
  )
    return;
  const feedback = byId('customer-feedback');
  state.customerActionInFlight = true;
  feedback.textContent = '正在保存…';
  feedback.classList.remove('error');
  renderCustomers();
  try {
    await api(
      `/customers/${encodeURIComponent(customer.tenant_id)}/entitlements`,
      {
        method: 'PUT',
        body: JSON.stringify(
          trial
            ? officeTrialPayload(state.officeTrialModel)
            : entitlementPayload(customer, status),
        ),
      },
    );
    await refresh();
    feedback.textContent = `已${action}。`;
  } catch (error) {
    if (error.status === 401) return setSignedOut();
    feedback.classList.add('error');
    feedback.textContent = error.message;
  } finally {
    state.customerActionInFlight = false;
    renderCustomers();
  }
}

const ops = setupOperations({
  api,
  state,
  refresh,
  formatDate,
  showError,
  setSignedOut,
  renderInquiries,
});
function renderCustomers() {
  const body = byId('customer-table');
  const filter = byId('customer-filter').value;
  const query = byId('customer-search').value.trim().toLowerCase();
  const pending = state.customers.filter(
    (customer) =>
      customer.email_verified_at && customer.entitlements.status === 'pending',
  ).length;
  const visible = state.customers.filter((customer) => {
    if (
      query &&
      ![customer.tenant_name, customer.display_name, customer.email].some(
        (value) => value.toLowerCase().includes(query),
      )
    )
      return false;
    if (filter === 'review')
      return (
        customer.email_verified_at && customer.entitlements.status === 'pending'
      );
    if (filter === 'unverified') return !customer.email_verified_at;
    return filter === 'all' || customer.entitlements.status === filter;
  });
  const count = byId('customer-count');
  const summary = `显示 ${visible.length} / ${state.customers.length} 个账号 · ${pending} 个待审批`;
  if (count.textContent !== summary) count.textContent = summary;
  const empty = byId('customer-empty');
  empty.classList.toggle('hidden', visible.length > 0);
  byId('customer-list').classList.toggle('hidden', visible.length === 0);
  empty.textContent = state.customers.length
    ? '没有符合条件的账号。可以清空搜索或切换筛选。'
    : '还没有客户账号。';
  body.replaceChildren();
  for (const customer of visible) {
    const row = document.createElement('tr');
    const organization = makeCell(customer.tenant_name);
    organization.dataset.label = '组织';
    const contact = makeCell(customer.display_name);
    contact.dataset.label = '联系人';
    const email = document.createElement('small');
    email.textContent = customer.email;
    contact.append(email);
    const verified = makeCell(customer.email_verified_at ? '已验证' : '待验证');
    verified.dataset.label = '邮箱';
    row.append(organization, contact, verified);
    const statusCell = document.createElement('td');
    statusCell.dataset.label = '服务状态';
    statusCell.append(badge(customer.entitlements.status));
    const plan = makeCell(
      customer.entitlements.plan_code === 'office_trial'
        ? 'AI Office 试用'
        : customer.entitlements.plan_code,
    );
    plan.dataset.label = '计划';
    row.append(statusCell, plan);
    const action = document.createElement('td');
    action.dataset.label = '操作';
    const controls = document.createElement('div');
    controls.className = 'customer-actions';
    const button = document.createElement('button');
    button.type = 'button';
    button.className =
      customer.entitlements.status === 'active'
        ? 'danger-button'
        : 'button primary';
    button.textContent =
      customer.entitlements.status === 'active'
        ? '暂停'
        : customer.entitlements.plan_code === 'office_trial'
          ? '恢复试用资格'
          : '激活 Beta';
    button.disabled =
      !customer.email_verified_at || state.customerActionInFlight;
    button.addEventListener('click', () =>
      updateCustomer(
        customer,
        customer.entitlements.status === 'active' ? 'suspended' : 'active',
      ),
    );
    if (
      state.officeTrialModel &&
      customer.email_verified_at &&
      customer.entitlements.status === 'pending'
    ) {
      const approve = document.createElement('button');
      approve.type = 'button';
      approve.className = 'button primary';
      approve.textContent = '批准 AI Office 试用';
      approve.disabled = state.customerActionInFlight;
      approve.addEventListener('click', () =>
        updateCustomer(customer, 'active', true),
      );
      controls.append(approve);
      button.className = 'button secondary';
    }
    controls.prepend(ops.details(customer));
    controls.append(button);
    action.append(controls);
    row.append(action);
    body.append(row);
  }
}

byId('customer-search').addEventListener('input', renderCustomers);
byId('customer-filter').addEventListener('change', renderCustomers);
byId('refresh-customers').addEventListener('click', refresh);

async function updateInquiry(inquiry, status) {
  try {
    await api(`/inquiries/${encodeURIComponent(inquiry.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await refresh();
  } catch (error) {
    if (error.status === 401) setSignedOut();
    else showError(error.message);
  }
}

function renderInquiries() {
  const body = byId('inquiry-table');
  body.replaceChildren();
  for (const inquiry of state.inquiries.filter(ops.visible)) {
    const row = document.createElement('tr');
    row.append(
      makeCell(`${inquiry.name}\n${inquiry.email}`),
      makeCell(inquiry.company || '—'),
      makeCell(inquiry.message),
    );
    const statusCell = document.createElement('td');
    statusCell.append(badge(inquiry.status));
    row.append(statusCell, makeCell(formatDate(inquiry.created_at)));
    const action = document.createElement('td');
    ops.ticket(inquiry, action, statusCell);
    if (inquiry.status === 'new') {
      const progress = document.createElement('button');
      progress.type = 'button';
      progress.className = 'text-button';
      progress.textContent = '开始处理';
      progress.addEventListener('click', () =>
        updateInquiry(inquiry, 'in_progress'),
      );
      action.append(progress);
    } else if (inquiry.status === 'in_progress') {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'text-button';
      close.textContent = '关闭';
      close.addEventListener('click', () => updateInquiry(inquiry, 'closed'));
      action.append(close);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger-button';
    remove.textContent = '删除';
    remove.addEventListener('click', () => {
      if (window.confirm('确认删除这条商务咨询记录吗？'))
        void updateInquiry(inquiry, 'deleted');
    });
    action.append(remove);
    row.append(action);
    body.append(row);
  }
}

function renderDashboard(data) {
  const summary = data.summary;
  byId('metric-tenants').textContent = summary.tenant_count;
  byId('metric-active-tenants').textContent =
    `${summary.active_tenant_count} 个启用`;
  byId('metric-keys').textContent = summary.api_key_count;
  byId('metric-active-keys').textContent =
    `${summary.active_api_key_count} 个有效`;
  byId('metric-used-keys').textContent = summary.api_keys_used_24h;
  const health = byId('health-pill');
  health.className = `health-pill ${data.health.ready ? 'ok' : 'error'}`;
  health.textContent = data.health.ready ? '服务正常' : '服务降级';
  const list = byId('dependency-list');
  list.replaceChildren();
  for (const [name, status] of Object.entries(data.health.checks)) {
    const item = document.createElement('div');
    item.className = 'dependency';
    const label = document.createElement('strong');
    label.textContent = name === 'postgres' ? 'PostgreSQL' : 'Redis';
    const dot = document.createElement('span');
    dot.className = `status-dot ${status === 'ok' ? 'ok' : 'error'}`;
    dot.title = status;
    item.append(label, dot);
    list.append(item);
  }
}

async function refresh() {
  const current = state.user;
  if (!current || current.must_change_password) return;
  showError('');
  try {
    const [dashboard, tenants, keys, customers, inquiries] = await Promise.all([
      api('/dashboard'),
      api('/tenants'),
      api('/api-keys'),
      api('/customers'),
      api('/inquiries'),
    ]);
    if (current !== state.user) return;
    state.tenants = tenants.data;
    state.keys = keys.data;
    state.customers = customers.data;
    state.officeTrialModel = customers.office_trial_model || null;
    state.inquiries = inquiries.data;
    renderDashboard(dashboard);
    renderTenants();
    renderKeys();
    await ops.refresh();
    if (current !== state.user) return;
    renderCustomers();
    renderInquiries();
  } catch (error) {
    if (error.status === 401) return setSignedOut();
    showError(error.message);
  }
}

async function revokeKey(key) {
  if (!window.confirm(`确认撤销 “${key.name}” 吗？此操作立即生效。`)) return;
  try {
    await api(`/api-keys/${encodeURIComponent(key.id)}/revoke`, {
      method: 'POST',
    });
    await refresh();
  } catch (error) {
    showError(error.message);
  }
}

byId('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorLabel = byId('login-error');
  errorLabel.textContent = '';
  try {
    const result = await api('/login', {
      method: 'POST',
      body: JSON.stringify({
        email: byId('login-email').value,
        password: byId('login-password').value,
      }),
    });
    state.csrfToken = result.csrf_token;
    sessionStorage.setItem('rcg_admin_csrf', result.csrf_token);
    setSignedIn(result.user);
    await refresh();
  } catch (error) {
    errorLabel.textContent = error.message;
  }
});

byId('logout-button').addEventListener('click', async () => {
  try {
    await api('/logout', { method: 'POST' });
  } catch {
    /* clear locally */
  }
  setSignedOut();
});

byId('password-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  showError('');
  try {
    await api('/password', {
      method: 'POST',
      body: JSON.stringify({
        current_password: byId('current-password').value,
        new_password: byId('new-password').value,
      }),
    });
    window.alert('密码已更新，请使用新密码重新登录。');
    setSignedOut();
  } catch (error) {
    showError(error.message);
  }
});

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((nav) => {
      nav.classList.remove('active');
      nav.removeAttribute('aria-current');
    });
    item.classList.add('active');
    item.setAttribute('aria-current', 'page');
    const section = item.dataset.section;
    const titles = {
      overview: '运营概览',
      accounts: '用量与积分',
      sponsors: '广告管理',
      audit: '操作记录',
      tenants: '租户管理',
      keys: 'API Key 管理',
      customers: '客户账号',
      inquiries: '商务咨询',
    };
    byId('section-title').textContent = titles[section];
    document
      .querySelectorAll('.section-view')
      .forEach((view) => view.classList.add('hidden'));
    byId(`${section}-section`).classList.remove('hidden');
  });
});

byId('refresh-button').addEventListener('click', refresh);
byId('tenant-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/tenants', {
      method: 'POST',
      body: JSON.stringify({ name: byId('tenant-name').value }),
    });
    byId('tenant-name').value = '';
    await refresh();
  } catch (error) {
    showError(error.message);
  }
});

const keyDialog = byId('key-dialog');
byId('open-key-dialog').addEventListener('click', () => keyDialog.showModal());
byId('close-key-dialog').addEventListener('click', () => keyDialog.close());
byId('cancel-key-dialog').addEventListener('click', () => keyDialog.close());
byId('key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  byId('key-form-error').textContent = '';
  try {
    const result = await api('/api-keys', {
      method: 'POST',
      body: JSON.stringify({
        tenant_id: byId('key-tenant').value,
        name: byId('key-name').value,
        environment: byId('key-environment').value,
        allowed_model_patterns: byId('key-models')
          .value.split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        allow_streaming: byId('key-streaming').checked,
        allow_tools: byId('key-tools').checked,
        requests_per_minute: Number(byId('key-rpm').value),
        max_concurrent_requests: Number(byId('key-concurrency').value),
        expires_at: null,
      }),
    });
    keyDialog.close();
    byId('created-credential').textContent = result.credential;
    byId('credential-dialog').showModal();
    byId('key-form').reset();
    await refresh();
  } catch (error) {
    byId('key-form-error').textContent = error.message;
  }
});

byId('credential-dialog').addEventListener('close', () => {
  byId('created-credential').textContent = '';
});
byId('copy-credential').addEventListener('click', async () => {
  await navigator.clipboard.writeText(byId('created-credential').textContent);
  byId('copy-credential').textContent = '已复制';
});
byId('close-credential').addEventListener('click', () => {
  byId('created-credential').textContent = '';
  byId('credential-dialog').close();
});

(async () => {
  if (!state.csrfToken) return setSignedOut();
  try {
    const result = await api('/session');
    setSignedIn(result.user);
    await refresh();
  } catch {
    setSignedOut();
  }
})();
