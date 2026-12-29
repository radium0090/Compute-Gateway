import { tr } from './office-locale.js';

// Search is a manual preview. Never put the query or results in a URL,
// local storage, a task, the conversation, or the material library.
export function setupMailbox(panel, request, active) {
  const base = '/console/api/office/gmail';
  const status = panel.querySelector('[role="status"]');
  const connect = panel.querySelector('[data-connect]');
  const disconnect = panel.querySelector('[data-disconnect]');
  const form = panel.querySelector('form');
  const list = panel.querySelector('ul');
  let generation = 0;
  let search;
  let connected = false;
  const reminder = setupReminder(panel, request, base, form.elements.query);
  const say = (text) => {
    status.textContent = tr(text);
  };
  function clear() {
    generation++;
    search?.abort();
    list.replaceChildren();
    form.elements.query.value = '';
    reminder.reset();
    if (connected && active) say('連携済み・読み取り専用');
  }
  function render(value) {
    connected = value;
    connect.hidden = connected || !active;
    disconnect.hidden = !connected;
    form.hidden = !connected || !active;
    say(
      !active
        ? '試用期間が終了しました。'
        : connected
          ? '連携済み・読み取り専用'
          : '未連携',
    );
  }
  async function load() {
    try {
      const result = await request(base);
      render(result.connected);
      reminder.show(active && result.connected ? result.reminder : null);
      if (
        !connected &&
        new URLSearchParams(location.search).get('gmail') === 'failed'
      )
        say('連携できませんでした。もう一度お試しください。');
    } catch {
      say('連携状態を確認できません。再読み込みしてください。');
    }
  }
  connect.onclick = async () => {
    if (
      connect.disabled ||
      !window.confirm(
        tr('読み取り専用で連携し、解除まで認証情報を暗号化して保存しますか？'),
      )
    )
      return;
    connect.disabled = true;
    try {
      const { url } = await request(base + '/connect', {
        mutation: true,
        method: 'POST',
        body: JSON.stringify({ consent: true }),
      });
      const dest = new URL(url);
      if (
        dest.origin !== 'https://accounts.google.com' ||
        dest.pathname !== '/o/oauth2/v2/auth'
      )
        throw new Error();
      location.assign(dest.href);
    } catch {
      connect.disabled = false;
      say('連携できませんでした。もう一度お試しください。');
    }
  };
  disconnect.onclick = async () => {
    if (
      disconnect.disabled ||
      !window.confirm(tr('Gmail の連携を解除しますか？'))
    )
      return;
    clear();
    disconnect.disabled = true;
    form.hidden = true;
    try {
      const result = await request(base, { method: 'DELETE', mutation: true });
      render(false);
      reminder.show(null);
      if (result.status !== 'revoked')
        say(
          'ローカルの連携は解除されました。Google アカウントでもアクセス権をご確認ください。',
        );
    } catch {
      say('連携状態を確認できません。再読み込みしてください。');
    } finally {
      disconnect.disabled = false;
    }
  };
  form.onreset = clear;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const query = form.elements.query.value.trim();
    const button = form.querySelector('[type="submit"]');
    if (!query || button.disabled || form.hidden) return;
    const current = ++generation;
    search = new AbortController();
    button.disabled = true;
    list.replaceChildren();
    say('検索中…');
    try {
      const { messages } = await request(base + '/preview', {
        signal: search.signal,
        method: 'POST',
        mutation: true,
        body: JSON.stringify({ query }),
      });
      if (current !== generation || !panel.isConnected) return;
      reminder.preview(query);
      for (const mail of messages) {
        const item = document.createElement('li');
        for (const [tag, value] of [
          ['strong', mail.subject],
          ['span', mail.from],
          ['small', mail.date],
        ]) {
          const line = document.createElement(tag);
          line.textContent = value;
          item.append(line);
        }
        list.append(item);
      }
      say(
        messages.length
          ? '検索結果（最大5件）'
          : '該当するメールはありません。',
      );
    } catch {
      if (current === generation)
        say('検索できません。検索条件や連携状態をご確認ください。');
    } finally {
      search = undefined;
      button.disabled = false;
    }
  };
  // Clear private data before the browser may cache a page for Back/Forward.
  window.addEventListener('pagehide', clear);
  void load();
  return { clear, load };
}

function setupReminder(panel, request, base, query) {
  const box = panel.querySelector('[data-reminder]');
  const state = box.querySelector('[data-state]');
  const form = box.querySelector('form');
  const start = form.querySelector('button');
  const stop = box.querySelector('[data-stop]');
  const use = box.querySelector('[data-use]');
  const existing = box.querySelector('[data-existing]');
  const first = form.elements.firstAt;
  const frequency = form.elements.cadence;
  const url = base + '/reminder';
  const outcomes = {
    scheduled: '予約済み',
    empty: '該当なし',
    unchanged: '変化なし',
    sent: '通知済み',
    unconfirmed: '結果未確認',
    failed: '検索失敗・停止中',
    stopped: '停止中',
    exhausted: '利用枠不足・停止中',
  };
  const local = (d) =>
    new Date(d.getTime() - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  const date = (value) =>
    new Date(value).toLocaleString(document.documentElement.lang);
  let rule, previewed;
  function bounds() {
    const now = Date.now();
    first.min = local(new Date(now + 60000));
    first.max = local(
      new Date(now + (frequency.value === 'weekly' ? 7 : 1) * 86400000),
    );
  }
  frequency.onchange = bounds;
  function reset() {
    previewed = undefined;
    start.disabled = true;
    form.reset();
    bounds();
  }
  query.addEventListener('input', reset);
  function show(data) {
    box.hidden = !data;
    rule = data?.rule;
    reset();
    if (!data) return;
    existing.hidden = !rule;
    form.hidden = Boolean(rule) || !data.linked;
    if (!rule) {
      state.textContent = tr(
        data.linked
          ? '上で検索を試してから日時を指定してください。'
          : '本人確認のため、Telegram をこのアカウントで連携し直してください。',
      );
      return;
    }
    use.disabled = !rule.query;
    const next =
      rule.nextAt && !['stopped', 'exhausted', 'failed'].includes(rule.outcome);
    state.textContent = [
      tr(rule.cadence === 'daily' ? '毎日' : '毎週') +
        ' · ' +
        tr(outcomes[rule.outcome]),
      rule.checkedAt ? tr('前回') + ' · ' + date(rule.checkedAt) : '',
      next ? tr('次回') + ' · ' + date(rule.nextAt) : tr('次回の予定なし'),
      tr('終了期限') + ' · ' + date(rule.expiresAt),
    ]
      .filter(Boolean)
      .join('\n');
  }
  use.onclick = () => {
    panel.querySelector('form').reset();
    query.value = rule.query;
    query.focus();
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    bounds();
    if (
      start.disabled ||
      !previewed ||
      query.value.trim() !== previewed ||
      !form.reportValidity()
    )
      return;
    const firstAt = new Date(first.value).toISOString();
    if (
      !window.confirm(
        [
          tr('検索条件を保存し、Telegram 通知を開始しますか？'),
          previewed,
          frequency.selectedOptions[0].textContent + ' · ' + date(firstAt),
        ].join('\n'),
      )
    )
      return;
    start.disabled = true;
    try {
      const result = await request(url, {
        method: 'POST',
        mutation: true,
        body: JSON.stringify({
          query: previewed,
          firstAt,
          cadence: frequency.value,
          consent: true,
        }),
      });
      if (!panel.querySelector('[data-disconnect]').hidden) show(result);
    } catch {
      state.textContent = tr(
        '保存できません。初回日時・試用期限・連携状態を確認し、再読み込みしてください。',
      );
      start.disabled = !previewed;
    }
  };
  stop.onclick = async () => {
    if (
      !rule ||
      stop.disabled ||
      !window.confirm(tr('通知を停止し、保存した検索条件を削除しますか？'))
    )
      return;
    stop.disabled = true;
    try {
      await request(url + '/' + rule.id, { method: 'DELETE', mutation: true });
      panel.querySelector('form').reset();
      show((await request(base)).reminder);
    } catch {
      state.textContent = tr(
        '連携状態を確認できません。再読み込みしてください。',
      );
    } finally {
      stop.disabled = false;
    }
  };
  return {
    show,
    reset,
    preview(value) {
      if (!box.hidden && !form.hidden && value === query.value.trim()) {
        previewed = value;
        bounds();
        start.disabled = false;
        state.textContent = tr('確認日時を指定してください。');
      }
    },
  };
}
