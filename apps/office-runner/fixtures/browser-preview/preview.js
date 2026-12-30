const $ = (selector) => document.querySelector(selector);
let current;
let tick;
let busy = false;
const pendingTask = 'rax-browser-preview-cleanup';
const labels = { 'order-summary': '今日订单', 'inventory-summary': '库存预警' };
const image = $('img');
const action = $('#action');
const cancel = $('#cancel');

function render(view) {
  clearInterval(tick);
  if (view?.id) sessionStorage.setItem(pendingTask, view.id);
  else sessionStorage.removeItem(pendingTask);
  current = view;
  const login = view?.state === 'login';
  const review = view?.state === 'review';
  const done = view?.state === 'done';
  $('#choose').hidden = !!view;
  $('#steps').hidden = !view;
  $('#empty').hidden = !!view?.image;
  image.hidden = !view?.image;
  if (view?.image) image.src = 'data:image/png;base64,' + view.image;
  else image.removeAttribute('src');
  $('#timer').textContent = '';
  $('#guard').textContent = done
    ? '授权已用完'
    : review
      ? '已登录 · 等待授权'
      : '尚未授权';
  $('#status').textContent = done
    ? '读取完成'
    : review
      ? '等待你的确认'
      : login
        ? '浏览器由你控制'
        : '等待你选择任务';
  $('#screen-title').textContent = done ? '浏览器已关闭' : '木森商店';
  $('#screen-note').textContent = done
    ? '本次任务已结束，授权已失效'
    : '选择任务后打开独立浏览器';
  if (!view) return;
  const field = labels[view.field];
  $('#question').textContent = '任务 / ' + field;
  $('#heading').textContent = login
    ? '请先登录体验店铺'
    : review
      ? '只允许读取「' + field + '」？'
      : view.text;
  $('#explain').textContent = login
    ? '使用模拟店主账号打开后台。这一步不会把页面交给助手。'
    : review
      ? '右侧或下方是你自己的店铺视图。助手只会收到所选摘要，无法操作其他内容。'
      : '来自木森商店 · ' + field + '。结果仅在当前页面显示。';
  cancel.hidden = done;
  action.textContent = login
    ? '使用模拟账号登录'
    : review
      ? '仅授权读取一次'
      : '再试一个任务';
  $('#heading').focus({ preventScroll: true });
  if (view.id) {
    const update = () => {
      const seconds = Math.ceil((view.expiresAt - Date.now()) / 1000);
      if (seconds <= 0) {
        render(null);
        $('#error').textContent = '授权已到期，请重新选择任务。';
        return;
      }
      $('#timer').textContent =
        Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    };
    tick = setInterval(update, 1000);
    update();
  }
}

function post(path, task = current?.id) {
  return fetch('/' + path, {
    method: 'POST',
    credentials: 'omit',
    keepalive: true,
    headers: {
      'X-Office-Preview': '1',
      ...(task ? { 'X-Preview-Task': task } : {}),
    },
  });
}

async function perform(path) {
  if (busy) return;
  busy = true;
  $('#error').textContent = '';
  $('#status').textContent =
    path === 'approve'
      ? '正在读取选中的摘要…'
      : path === 'cancel'
        ? '正在撤销…'
        : '正在打开店铺…';
  document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    const response = await post(path);
    if (!response.ok) {
      render(null);
      $('#error').textContent =
        response.status === 409
          ? '任务已过期或其他标签页正在体验，请结束原任务后重试。'
          : '未能完成任务。请检查本地浏览器后重试。';
      return;
    }
    const view = await response.json();
    if (view.state === 'cancelled') {
      render(null);
      $('#status').textContent = '已撤销 · 浏览器已关闭';
      $('#guard').textContent = '授权已失效';
    } else render(view);
  } catch {
    render(null);
    $('#error').textContent = '本机体验服务未连接，请检查服务后重试。';
  } finally {
    document.querySelectorAll('button').forEach((b) => (b.disabled = false));
    busy = false;
  }
}
document
  .querySelectorAll('[data-field]')
  .forEach((b) => (b.onclick = () => perform(b.dataset.field)));
action.onclick = () =>
  current.state === 'done'
    ? render(null)
    : perform(current.state === 'login' ? 'login' : 'approve');
cancel.onclick = () => perform('cancel');
// A keepalive request can be lost during a reload. Retain only its opaque
// cleanup handle in this tab until the next page has retried cancellation.
window.addEventListener('pagehide', () => {
  if (current?.id) void post('cancel').catch(() => {});
  clearInterval(tick);
});
async function resume() {
  const previous = sessionStorage.getItem(pendingTask);
  if (!previous || busy) return;
  busy = true;
  try {
    await post('cancel', previous);
    render(null);
  } catch {
    $('#error').textContent = '请检查本机体验服务后刷新页面。';
  } finally {
    busy = false;
  }
}
window.addEventListener('pageshow', () => {
  void resume();
});
