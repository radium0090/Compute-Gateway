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
  const say = (text) => {
    status.textContent = tr(text);
  };
  function clear() {
    generation++;
    search?.abort();
    list.replaceChildren();
    form.elements.query.value = '';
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
      render((await request(base)).connected);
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
  return { clear };
}
