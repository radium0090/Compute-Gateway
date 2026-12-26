import { tr, language } from './office-locale.js';
const endpoint = '/console/api/office/conversation/history';

export async function showChatHistory(page, request, onRecent) {
  const status = page.querySelector('[role="status"]');
  const form = page.querySelector('form');
  const toggle = page.querySelector('#office-history-toggle');
  const clear = page.querySelector('#office-history-clear');
  const results = page.querySelector('ol');
  const only = page.querySelector('#office-history-pinned');
  const hint = page.querySelector('#office-pins-hint');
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
  const fmt = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  async function perform(action) {
    if (busy) return;
    busy = true;
    status.textContent = tr('読み込み中…');
    try {
      await action();
    } catch (error) {
      status.textContent =
        error?.status === 409
          ? tr('固定できません。3件の上限または履歴の状態をご確認ください。')
          : tr(
              '会話履歴を更新できませんでした。再読み込みしてお試しください。',
            );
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
      ? tr('保存を停止して履歴を削除')
      : tr('会話の保存を有効にする');
    clear.hidden = !enabled;
    form.hidden = !enabled;
    hint.hidden = !enabled;
    if (!enabled) only.checked = false;
    previous.hidden = !enabled || offset === 0;
    next.hidden = !enabled || !data.more;
    results.replaceChildren();
    status.textContent = !enabled
      ? tr('会話は保存されていません。')
      : data.turns.length
        ? tr('表示中：') + (offset + 1) + ' – ' + (offset + data.turns.length)
        : only.checked
          ? tr('固定メッセージはありません。')
          : query
            ? tr('一致する会話が見つかりませんでした。')
            : tr('保存された会話はありません。');
    for (const turn of data.turns) {
      const time = rowText('time', fmt.format(new Date(turn.created_at)));
      time.dateTime = turn.created_at;
      const remove = rowText('button', tr('このやり取りを削除'));
      remove.type = 'button';
      remove.className = 'button secondary';
      remove.addEventListener('click', () => {
        if (!window.confirm(tr('この質問と回答を削除しますか？'))) return;
        void perform(async () => {
          await mutation('/' + encodeURIComponent(turn.id), 'DELETE');
          await load(true);
        });
      });
      const entry = document.createElement('li');
      entry.append(
        time,
        rowText('strong', tr('あなた')),
        rowText('p', turn.message),
        rowText('strong', tr('リーダー')),
        rowText('p', turn.answer),
        remove,
      );
      if (turn.pinned || turn.can_pin) {
        const pin = rowText(
          'button',
          tr(turn.pinned ? '固定を解除' : '固定する'),
        );
        pin.type = 'button';
        pin.className = 'button secondary';
        pin.setAttribute('aria-pressed', String(Boolean(turn.pinned)));
        pin.addEventListener('click', () => {
          if (
            !turn.pinned &&
            !window.confirm(
              tr(
                'このメッセージを今後の通常チャットで回答モデルに共有しますか？',
              ),
            )
          )
            return;
          void perform(async () => {
            await mutation('/' + encodeURIComponent(turn.id) + '/pin', 'PUT', {
              pinned: !turn.pinned,
            });
            await load(true);
          });
        });
        entry.insertBefore(pin, remove);
      } else if (turn.can_pin === false)
        entry.insertBefore(
          rowText('small', tr('長いメッセージは固定できません。')),
          remove,
        );
      results.append(entry);
    }
  }

  async function load(recent = false) {
    if ((!only.checked && !query && offset === 0) || recent) {
      const latest = await request(endpoint);
      onRecent(latest);
      if (!latest.enabled || (!only.checked && !query && offset === 0)) {
        display(latest);
        return;
      }
    }
    const data = await mutation('/search', 'POST', {
      query,
      offset,
      pinned_only: only.checked,
    });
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
        tr('保存を停止し、このアカウントの会話履歴をすべて削除しますか？'),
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
        tr('すべての会話履歴を削除しますか？ 保存設定は変わりません。'),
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
  only.addEventListener('change', () => {
    if (busy) {
      only.checked = !only.checked;
      return;
    }
    form.requestSubmit();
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
