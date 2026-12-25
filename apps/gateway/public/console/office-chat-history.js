const endpoint = '/console/api/office/conversation/history';

export async function showChatHistory(page, request, onRecent) {
  const status = page.querySelector('[role="status"]');
  const form = page.querySelector('form');
  const toggle = page.querySelector('#office-history-toggle');
  const clear = page.querySelector('#office-history-clear');
  const results = page.querySelector('ol');
  const previous = page.querySelector('#office-history-prev');
  const next = page.querySelector('#office-history-next');
  let enabled = false;
  let busy = false;
  let query = '';
  let offset = 0;
  let limit = 12;
  const mutation = (path, method, payload) =>
    request(endpoint + path, {
      mutation: true,
      method,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
  const fmt = new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  async function perform(action) {
    if (busy) return;
    busy = true;
    status.textContent = '読み込み中…';
    try {
      await action();
    } catch {
      status.textContent =
        '会話履歴を更新できませんでした。再読み込みしてお試しください。';
    } finally {
      busy = false;
    }
  }

  function rowText(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }

  function display(data) {
    enabled = data.enabled;
    limit = data.retention.page;
    toggle.disabled = false;
    toggle.textContent = enabled
      ? '保存を停止して履歴を削除'
      : '会話の保存を有効にする';
    clear.hidden = !enabled;
    form.hidden = !enabled;
    previous.hidden = !enabled || offset === 0;
    next.hidden = !enabled || !data.more;
    results.replaceChildren();
    status.textContent = !enabled
      ? '会話は保存されていません。'
      : data.turns.length
        ? `表示中：${offset + 1}〜${offset + data.turns.length} 件`
        : query
          ? '一致する会話が見つかりませんでした。'
          : '保存された会話はありません。';
    for (const turn of data.turns) {
      const time = rowText('time', fmt.format(new Date(turn.created_at)));
      time.dateTime = turn.created_at;
      const remove = rowText('button', 'このやり取りを削除');
      remove.type = 'button';
      remove.className = 'button secondary';
      remove.addEventListener('click', () => {
        if (!window.confirm('この質問と回答を削除しますか？')) return;
        void perform(async () => {
          await mutation('/' + encodeURIComponent(turn.id), 'DELETE');
          await load(true);
        });
      });
      const entry = document.createElement('li');
      entry.append(
        time,
        rowText('strong', 'あなた'),
        rowText('p', turn.message),
        rowText('strong', 'リーダー'),
        rowText('p', turn.answer),
        remove,
      );
      results.append(entry);
    }
  }

  async function load(recent = false) {
    if ((!query && offset === 0) || recent) {
      const latest = await request(endpoint);
      onRecent(latest);
      if (!latest.enabled || (!query && offset === 0)) {
        display(latest);
        return;
      }
    }
    const data = await mutation('/search', 'POST', { query, offset });
    if (!data.turns.length && offset > 0) {
      offset = Math.max(0, offset - limit);
      return load();
    }
    display(data);
  }

  toggle.addEventListener('click', () => {
    if (
      enabled &&
      !window.confirm(
        '保存を停止し、このアカウントの会話履歴をすべて削除しますか？',
      )
    )
      return;
    void perform(async () => {
      await mutation('', 'PUT', { enabled: !enabled });
      query = '';
      offset = 0;
      form.reset();
      await load(true);
    });
  });
  clear.addEventListener('click', () => {
    if (
      !window.confirm(
        'すべての会話履歴を削除しますか？ 保存設定は変わりません。',
      )
    )
      return;
    void perform(async () => {
      await mutation('', 'DELETE');
      query = '';
      offset = 0;
      form.reset();
      await load(true);
    });
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void perform(async () => {
      query = form.elements.namedItem('query').value.trim();
      offset = 0;
      await load();
    });
  });
  for (const [button, direction] of [
    [previous, -1],
    [next, 1],
  ]) {
    button.addEventListener('click', () => {
      void perform(async () => {
        offset = Math.max(0, offset + direction * limit);
        await load();
      });
    });
  }
  await perform(() => load(true));
  return { refresh: () => perform(() => load(true)) };
}
