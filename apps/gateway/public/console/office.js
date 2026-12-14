const endpoint = '/console/api/office';
const states = {
  drafting: '下書き作成中',
  reviewing: 'レビュー中',
  awaiting_approval: '確認待ち',
  approved: '承認済み（送信なし）',
  returned: '差し戻し済み（送信なし）',
  cancelled: '中止済み',
  failed: '処理を完了できませんでした。時間をおいて、もう一度お試しください。',
  limit_reached: 'トライアルの利用上限に達しました',
};
const working = (run) =>
  run?.status === 'drafting' || run?.status === 'reviewing';

export async function showOffice(app, request, options = {}) {
  app.innerHTML = `
    <main class="workspace office-workspace" lang="ja">
      <header class="workspace-head">
        <div><p class="eyebrow">RAX AI Office${options.onLogout ? '' : ' / 開発用パイロット'}</p><h1>お問い合わせ対応オフィス</h1></div>
        ${options.onLogout ? '<button type="button" class="button secondary" id="office-logout">ログアウト</button>' : '<a class="button secondary" href="/console/">Console に戻る</a>'}
      </header>
      <p class="notice" id="office-mode">固定サンプルのみを処理します。モデル、外部ツール、メール送信は使用しません。</p>
      <p id="office-feedback" role="status"></p>
      <section class="panel office-panel" id="office-trial" aria-labelledby="office-trial-title" hidden>
        <h2 id="office-trial-title">AI Office を試す</h2>
        <p id="office-trial-status"></p>
        <button class="button" id="office-trial-start" type="button">トライアルを開始</button>
        <button class="button secondary" id="office-trial-unlink" type="button" hidden>Telegram 連携を解除</button>
      </section>
      <div id="office-content" hidden>
        <p class="office-budget" id="office-budget"></p>
        <section class="panel office-panel" aria-labelledby="office-chat-title">
          <h2 id="office-chat-title">リーダーとチャット</h2>
          <p>例：「納期の返信案を作って」、その後に「もう少し丁寧に」。中国語でも依頼できます。</p>
          <div class="office-chat-log" id="office-chat-log" role="log" aria-label="リーダーとの会話"></div>
          <form id="office-chat" class="form">
            <label>メッセージ<textarea name="message" rows="2" maxlength="2000" required></textarea></label>
            <button class="button" type="submit">送る</button>
          </form>
          <a class="button secondary" id="office-review-link" href="#office-progress" hidden>下書きと承認を見る</a>
        </section>
        <section class="panel office-panel" id="office-telegram" aria-labelledby="office-telegram-title" hidden>
          <h2 id="office-telegram-title">Telegram で使う</h2>
          <p>連携後は Telegram の個人チャットでも、同じ依頼の進捗や下書きを確認できます。機密情報は送らないでください。</p>
          <p id="office-telegram-state" role="status"></p>
          <div class="office-controls">
            <button class="button secondary" id="office-link" type="button">連携リンクを作る</button>
            <a class="button secondary" id="office-open-telegram" target="_blank" rel="noopener noreferrer" hidden>Telegram を開く</a>
            <button class="button secondary" id="office-unlink" type="button" hidden>連携を解除する</button>
          </div>
          <form id="office-confirm" class="form" hidden>
            <label>Telegram に表示された確認コード<input name="code" inputmode="numeric" pattern="[0-9]{6}" autocomplete="off" required /></label>
            <button class="button" type="submit">連携を確定</button>
          </form>
        </section>
        <section class="panel office-panel" aria-labelledby="assign-title">
          <h2 id="assign-title">リーダーへの依頼</h2>
          <form id="office-assign" class="form">
            <label>サンプルを選ぶ <select name="fixture" required></select></label>
            <p id="office-inquiry"></p>
            <button class="button" type="submit">リーダーに依頼する</button>
          </form>
        </section>
        <section class="panel office-panel" id="office-progress" tabindex="-1" aria-labelledby="progress-title" hidden>
          <h2 id="progress-title">依頼の進捗</h2>
          <p id="office-pinned" hidden><a href="${options.onLogout ? '/console/office?product=office' : '/console/office'}">最新の依頼に戻る</a></p>
          <p id="office-state" role="status"></p>
          <ol class="office-stage-list">
            <li data-stage="leader"><span>リーダーが受付</span><small>未完了</small></li>
            <li data-stage="draft"><span>下書き担当が作成</span><small>未完了</small></li>
            <li data-stage="review"><span>レビュー担当が確認</span><small>未完了</small></li>
          </ol>
          <p class="office-draft" id="office-draft" hidden></p>
          <div class="office-controls">
            <button class="button" type="button" data-action="approve" hidden>承認</button>
            <button class="button secondary" type="button" data-action="return" hidden>差し戻し</button>
            <button class="button secondary" type="button" data-action="cancel" hidden>中止</button>
          </div>
        </section>
      </div>
    </main>`;
  const root = app.querySelector('.office-workspace');
  root.querySelector('#office-logout')?.addEventListener('click', () => {
    options.onLogout().catch(() => {});
  });
  const content = root.querySelector('#office-content');
  const chat = root.querySelector('#office-chat');
  const message = chat.elements.namedItem('message');
  const log = root.querySelector('#office-chat-log');
  const linkButton = root.querySelector('#office-link');
  const linkAnchor = root.querySelector('#office-open-telegram');
  const unlink = root.querySelector('#office-unlink');
  const confirm = root.querySelector('#office-confirm');
  const telegram = root.querySelector('#office-telegram');
  const form = root.querySelector('#office-assign');
  const select = form.elements.namedItem('fixture');
  const submit = form.querySelector('button');
  const progress = root.querySelector('#office-progress');
  const reviewLink = root.querySelector('#office-review-link');
  const feedback = root.querySelector('#office-feedback');
  const trialPanel = root.querySelector('#office-trial');
  const trialStart = root.querySelector('#office-trial-start');
  const trialUnlink = root.querySelector('#office-trial-unlink');
  let standardTrial = false;
  const state = root.querySelector('#office-state');
  const draft = root.querySelector('#office-draft');
  const stages = root.querySelectorAll('[data-stage]');
  const buttons = root.querySelectorAll('[data-action]');
  let pinnedId = new URLSearchParams(location.search).get('run');
  let fixtures = [];
  let run;
  let remaining = 0;
  let pending;
  let pendingChat;
  let telegramState = 'disabled';
  let mutating = false;
  let poll;
  let version = 0;

  function showInquiry() {
    root.querySelector('#office-inquiry').textContent =
      fixtures.find((fixture) => fixture.id === select.value)?.inquiry ?? '';
  }

  function render() {
    select.disabled = mutating;
    chat.querySelector('button').disabled = mutating;
    telegram.hidden = telegramState === 'disabled';
    linkButton.hidden =
      telegramState === 'linked' || telegramState === 'awaiting_console';
    confirm.hidden = telegramState !== 'awaiting_console';
    confirm.querySelector('button').disabled = mutating;
    unlink.hidden =
      telegramState === 'unlinked' || telegramState === 'disabled';
    linkAnchor.hidden =
      telegramState !== 'awaiting_telegram' || !linkAnchor.hasAttribute('href');
    if (telegramState !== 'awaiting_telegram')
      linkAnchor.removeAttribute('href');
    const labels = {
      unlinked: '未連携',
      awaiting_telegram: 'Telegram でボットを開いて開始してください。',
      awaiting_console: 'Telegram に届いたコードを入力してください。',
      linked: 'Telegram と連携済み',
    };
    const telegramStatus = root.querySelector('#office-telegram-state');
    const label = labels[telegramState] ?? '';
    if (telegramStatus.textContent !== label)
      telegramStatus.textContent = label;
    submit.disabled = mutating || working(run) || (remaining === 0 && !pending);
    root.querySelector('#office-budget').textContent = standardTrial
      ? `トライアルの残り: ${remaining} 件`
      : `この時間枠での残り: ${remaining} 件`;
    progress.hidden = !run;
    reviewLink.hidden = !run;
    reviewLink.textContent = run?.draft
      ? '下書きと承認を見る'
      : '依頼の進捗を見る';
    root.querySelector('#office-pinned').hidden = pinnedId === null;
    if (!run) return;
    const nextState = states[run.status];
    if (state.textContent !== nextState) state.textContent = nextState;
    draft.hidden = !run.draft;
    draft.textContent = run.draft || '';
    for (const stage of stages) {
      const complete = run.stages.includes(stage.dataset.stage);
      stage.dataset.complete = String(complete);
      const active =
        (run.status === 'drafting' && stage.dataset.stage === 'draft') ||
        (run.status === 'reviewing' && stage.dataset.stage === 'review');
      stage.toggleAttribute('data-active', active);
      stage.querySelector('small').textContent = complete
        ? '完了'
        : active
          ? '作業中'
          : '未完了';
    }
    for (const button of buttons) {
      button.hidden =
        button.dataset.action === 'cancel'
          ? !working(run)
          : run.status !== 'awaiting_approval';
      button.disabled = mutating;
    }
  }

  async function refresh() {
    const current = ++version;
    clearTimeout(poll);
    try {
      const data = await request(endpoint);
      if (!root.isConnected || current !== version) return;
      if (fixtures.length === 0) {
        fixtures = data.fixtures;
        for (const fixture of fixtures)
          select.add(new Option(fixture.label, fixture.id));
        showInquiry();
      }
      run =
        pinnedId === null
          ? data.runs[0]
          : data.runs.find((entry) => entry.id === pinnedId);
      if (pinnedId !== null && !run) {
        feedback.textContent = 'この依頼は期限切れか、利用できません。';
      }
      telegramState = data.telegram ?? 'disabled';
      if (data.execution_mode === 'gateway_model') {
        root.querySelector('#office-mode').textContent =
          '固定サンプルのみをモデルに送信します。入力したチャット本文、外部ツール、メール送信は使用しません。';
      }
      remaining = data.remaining;
      if (
        pending &&
        (remaining === 0 ||
          data.runs.some((entry) => entry.id === pending.operation_id))
      ) {
        pending = undefined;
      }
      content.hidden = false;
      render();
      if (working(run)) poll = setTimeout(refresh, 700);
      else if (
        telegramState === 'linked' ||
        telegramState === 'awaiting_telegram'
      )
        poll = setTimeout(refresh, 3_000);
    } catch {
      if (!root.isConnected || current !== version) return;
      content.hidden = true;
      feedback.textContent =
        'オフィスを開けません。Console でログインと利用権限を確認してください。';
    }
  }

  async function mutate(path, body, options = {}) {
    if (mutating) return;
    mutating = true;
    ++version;
    clearTimeout(poll);
    render();
    feedback.textContent = '';
    try {
      const response = await request(`${endpoint}${path}`, {
        method: options.method || 'POST',
        mutation: true,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      options.onResult?.(response);
    } catch {
      feedback.textContent =
        '操作を確認できませんでした。最新の状態をご確認ください。';
    } finally {
      mutating = false;
      await refresh();
    }
  }

  function addMessage(author, text) {
    const line = document.createElement('p');
    const name = document.createElement('strong');
    name.textContent = author;
    line.append(name, document.createTextNode(text));
    log.append(line);
    while (log.childElementCount > 16) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  chat.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = message.value.trim();
    if (mutating || text === '') return;
    if (
      !pendingChat ||
      pendingChat.message !== text ||
      (pendingChat.run_id ?? null) !== pinnedId
    ) {
      pendingChat = {
        operation_id: crypto.randomUUID(),
        message: text,
        ...(pinnedId === null ? {} : { run_id: pinnedId }),
      };
    }
    await mutate('/chat', pendingChat, {
      onResult: (response) => {
        addMessage('あなた', text);
        addMessage('リーダー', response.text);
        if (message.value.trim() === text) message.value = '';
        if (response.run && pinnedId !== null && response.run.id !== pinnedId)
          showLatest();
        pendingChat = undefined;
      },
    });
  });

  function showLatest() {
    if (pinnedId === null) return;
    pinnedId = null;
    history.replaceState(
      null,
      '',
      options.onLogout ? '/console/office?product=office' : '/console/office',
    );
  }

  linkButton.addEventListener('click', async () => {
    await mutate('/telegram/link', undefined, {
      onResult: (response) => {
        const url = new URL(response.url);
        if (url.origin === 'https://t.me') linkAnchor.href = url.href;
      },
    });
  });
  confirm.addEventListener('submit', async (event) => {
    event.preventDefault();
    await mutate(
      '/telegram/confirm',
      { code: confirm.elements.namedItem('code').value },
      {
        onResult: () => confirm.reset(),
      },
    );
  });
  unlink.addEventListener('click', async () => {
    await mutate('/telegram/link', undefined, { method: 'DELETE' });
  });

  async function openWorkspace() {
    let trial;
    try {
      trial = await request(`${endpoint}/trial`);
    } catch {
      // The development fixture singular workspace has no trial API.
      return refresh();
    }
    standardTrial = true;
    const copy = {
      eligible:
        '承認済みです。開始日から7日間、返信案の作成・修正を合計5回お試しいただけます。',
      unavailable: '試用の承認をお待ちください。',
      expired: 'トライアル期間が終了しました。',
    };
    if (trial.status === 'active') {
      trialPanel.hidden = true;
      feedback.textContent = '';
      return refresh();
    }
    trialPanel.hidden = false;
    trialStart.hidden = trial.status !== 'eligible';
    trialUnlink.hidden = trial.telegram !== 'linked';
    root.querySelector('#office-trial-status').textContent =
      copy[trial.status] ?? '';
  }

  trialStart.addEventListener('click', async () => {
    trialStart.disabled = true;
    try {
      await request(`${endpoint}/trial`, { method: 'POST', mutation: true });
      await openWorkspace();
    } catch {
      feedback.textContent =
        'トライアルを開始できませんでした。時間をおいて再度お試しください。';
    } finally {
      trialStart.disabled = false;
    }
  });
  trialUnlink.addEventListener('click', async () => {
    await mutate('/telegram/link', undefined, { method: 'DELETE' });
    await openWorkspace();
  });
  reviewLink.addEventListener('click', () => {
    progress.focus({ preventScroll: true });
  });

  select.addEventListener('change', showInquiry);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (mutating) return;
    if (!pending || pending.fixture !== select.value) {
      pending = { operation_id: crypto.randomUUID(), fixture: select.value };
    }
    await mutate('/runs', pending, { onResult: showLatest });
  });
  for (const button of buttons) {
    button.addEventListener('click', async () => {
      if (run)
        await mutate(`/runs/${encodeURIComponent(run.id)}/actions`, {
          action: button.dataset.action,
          revision: run.revision,
        });
    });
  }
  await openWorkspace();
}
