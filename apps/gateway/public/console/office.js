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
      <nav class="office-workspace-nav" id="office-navigation" aria-label="オフィス内の移動" hidden>
        <a id="office-nav-home" href="#office-chat-title" hidden>仕事部屋</a>
        <a id="office-nav-library" href="#office-materials" hidden>資料庫</a>
        <a id="office-nav-settings" href="#office-telegram" hidden>連携設定</a>
      </nav>
      <section class="panel office-panel" id="office-trial" aria-labelledby="office-trial-title" hidden>
        <h2 id="office-trial-title">AI Office を試す</h2>
        <p id="office-trial-status"></p>
        <button class="button" id="office-trial-start" type="button">トライアルを開始</button>
        <button class="button secondary" id="office-trial-unlink" type="button" hidden>Telegram 連携を解除</button>
      </section>
      <div id="office-content" hidden>
        <div class="office-job-summary">
          <span id="office-job-summary-state">依頼を待っています</span>
          <a href="#office-progress" id="office-job-jump" hidden>進捗を見る</a>
          <p class="office-budget" id="office-budget"></p>
        </div>
        <div class="office-hub">
          <section class="panel office-panel office-chat-panel" aria-labelledby="office-chat-title">
            <h2 id="office-chat-title" tabindex="-1">リーダーに頼む</h2>
            <div id="office-chat-modes" class="office-controls office-chat-modes" aria-label="リーダーに頼む内容" role="group" hidden>
              <button class="button secondary" type="button" aria-pressed="true" data-chat-mode="task">仕事を頼む</button>
              <button class="button secondary" type="button" aria-pressed="false" data-chat-mode="material">資料について聞く</button>
            </div>
            <p class="office-assist" id="office-task-hint">まずは返信案を頼んでみましょう。あとから「もう少し丁寧に」と修正できます。</p>
            <div class="office-controls office-examples" id="office-chat-examples" aria-label="メッセージの例" role="group">
              <button class="button secondary" type="button" data-office-example="納期の返信案を作って">納期の返信例を使う</button>
              <button class="button secondary" type="button" data-office-example="请帮我起草报价回复">見積もり返信例（中国語）</button>
            </div>
            <div class="office-chat-log" id="office-chat-log" role="log" aria-label="リーダーとの会話"></div>
            <form id="office-chat" class="form">
              <div class="office-material-mode" id="office-material-mode" hidden>
                <label id="office-material-method" hidden>探し方
                  <select name="lookup"><option value="keyword">キーワードで探す</option><option value="semantic">意味で探す（試験）</option><option value="answer" hidden disabled>出典付きの回答を作る（試験）</option></select>
                </label>
                <p class="office-assist" id="office-material-hint"></p>
                <a href="#office-materials" id="office-add-material" hidden>資料庫を開く</a>
              </div>
              <label><span id="office-message-label">メッセージ</span><textarea name="message" rows="2" maxlength="2000" required></textarea></label>
              <button class="button" type="submit">送る</button>
              <p id="office-compose-feedback" class="office-assist" role="status"></p>
            </form>
            <a class="button secondary" id="office-review-link" href="#office-progress" hidden>下書きと承認を見る</a>
          </section>
          <div class="office-results-column">
            <section class="panel office-panel office-live-room" aria-labelledby="office-room-title">
              <h2 id="office-room-title">あなたのオフィス</h2>
              <p id="office-room-state">依頼を待っています</p>
              <ol class="office-stage-list" aria-label="メンバーの作業状況">
                <li data-stage="leader"><span>リーダー</span><small>待機中</small></li>
                <li data-stage="draft"><span>下書き担当</span><small>待機中</small></li>
                <li data-stage="review"><span>レビュー担当</span><small>待機中</small></li>
              </ol>
            </section>
            <section class="panel office-panel" id="office-progress" tabindex="-1" aria-labelledby="progress-title" hidden>
              <h2 id="progress-title">依頼の結果</h2>
              <p id="office-pinned" hidden><a href="${options.onLogout ? '/console/office?product=office' : '/console/office'}">最新の依頼に戻る</a></p>
              <p id="office-state" role="status"></p>
              <p class="office-draft" id="office-draft" hidden></p>
              <div class="office-controls">
                <button class="button" type="button" data-action="approve" hidden>承認する（送信なし）</button>
                <button class="button secondary" type="button" data-action="return" hidden>差し戻し</button>
                <button class="button secondary" type="button" data-action="cancel" hidden>中止</button>
              </div>
            </section>
          </div>
        </div>
        <details class="panel office-panel office-disclosure">
          <summary>サンプルから選んで試す</summary>
          <form id="office-assign" class="form">
            <label>サンプルを選ぶ <select name="fixture" required></select></label>
            <p id="office-inquiry"></p>
            <button class="button" type="submit">リーダーに依頼する</button>
          </form>
        </details>
        <details class="panel office-panel office-disclosure" id="office-telegram" hidden>
          <summary>設定：Telegram の連携</summary>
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
        </details>
      </div>
      <details class="panel office-panel office-disclosure" id="office-materials" hidden>
        <summary>資料庫：アップロード・検索</summary>
        <p role="status">読み込み中…</p>
      </details>
    </main>`;
  const root = app.querySelector('.office-workspace');
  root.querySelector('#office-logout')?.addEventListener('click', () => {
    options.onLogout().catch(() => {});
  });
  const content = root.querySelector('#office-content');
  const chat = root.querySelector('#office-chat');
  const message = chat.elements.namedItem('message');
  const chatSubmit = chat.querySelector('button[type="submit"]');
  const composeFeedback = root.querySelector('#office-compose-feedback');
  const chatModes = root.querySelector('#office-chat-modes');
  const modeButtons = chatModes.querySelectorAll('[data-chat-mode]');
  const materialMode = root.querySelector('#office-material-mode');
  const method = root.querySelector('#office-material-method');
  const lookup = chat.elements.namedItem('lookup');
  const generationOption = lookup.querySelector('option[value="answer"]');
  const materialHint = root.querySelector('#office-material-hint');
  const materialShortcut = root.querySelector('#office-add-material');
  const messageLabel = root.querySelector('#office-message-label');
  const taskHint = root.querySelector('#office-task-hint');
  const chatExamples = root.querySelector('#office-chat-examples');
  const examples = [...root.querySelectorAll('[data-office-example]')];
  for (const example of examples) {
    example.addEventListener('click', () => {
      // Let users switch between sample messages without replacing their edits.
      const current = message.value.trim();
      if (
        !current ||
        examples.some((entry) => entry.dataset.officeExample === current)
      )
        message.value = example.dataset.officeExample;
      message.focus();
    });
  }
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
  const jobJump = root.querySelector('#office-job-jump');
  const jobState = root.querySelector('#office-job-summary-state');
  const feedback = root.querySelector('#office-feedback');
  const trialPanel = root.querySelector('#office-trial');
  const trialStart = root.querySelector('#office-trial-start');
  const trialUnlink = root.querySelector('#office-trial-unlink');
  const library = root.querySelector('#office-materials');
  const nav = root.querySelector('#office-navigation');
  const navHome = root.querySelector('#office-nav-home');
  const navLibrary = root.querySelector('#office-nav-library');
  const navSettings = root.querySelector('#office-nav-settings');
  let libraryReady = false;
  let libraryController;
  let materialAvailability;
  let materialRevision = 0;
  let compose = 'task';
  const draftMessages = { task: '', material: '' };
  let standardTrial = false;
  const state = root.querySelector('#office-state');
  const roomState = root.querySelector('#office-room-state');
  const draft = root.querySelector('#office-draft');
  const stages = root.querySelectorAll('[data-stage]');
  const buttons = root.querySelectorAll('[data-action]');
  let pinnedId = new URLSearchParams(location.search).get('run');
  let fixtures = [];
  let run;
  let remaining = 0;
  let pending;
  let pendingChat;
  let pendingAnswer;
  let telegramState = 'disabled';
  let mutating = false;
  let poll;
  let version = 0;

  function syncNavigation() {
    navHome.hidden = content.hidden;
    navLibrary.hidden = library.hidden;
    navSettings.hidden = content.hidden || telegram.hidden;
    nav.hidden = navHome.hidden && navLibrary.hidden && navSettings.hidden;
  }

  for (const [link, section] of [
    [navLibrary, library],
    [navSettings, telegram],
    [materialShortcut, library],
  ]) {
    link.addEventListener('click', () => {
      section.open = true;
      section.querySelector('summary').focus({ preventScroll: true });
    });
  }

  function renderComposer() {
    const useMaterials = compose === 'material';
    const hasFiles = Boolean(materialAvailability?.hasFiles);
    const semanticHost = materialAvailability?.semanticHost;
    chatModes.hidden = !materialAvailability || library.hidden;
    for (const button of modeButtons) {
      button.disabled = mutating;
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.chatMode === compose),
      );
    }
    taskHint.hidden = useMaterials;
    chatExamples.hidden = useMaterials;
    materialMode.hidden = !useMaterials;
    method.hidden = !semanticHost;
    const canGenerate = Boolean(
      semanticHost && materialAvailability?.generation,
    );
    generationOption.disabled = !canGenerate;
    generationOption.hidden = !canGenerate;
    materialShortcut.hidden = hasFiles;
    lookup.disabled = mutating;
    if (!semanticHost) lookup.value = 'keyword';
    if (!canGenerate && lookup.value === 'answer')
      lookup.value = semanticHost ? 'semantic' : 'keyword';
    const generate = useMaterials && lookup.value === 'answer';
    const byMeaning = useMaterials && lookup.value !== 'keyword';
    materialHint.textContent = !hasFiles
      ? 'まずは資料庫にテキスト資料を追加してください。'
      : generate
        ? `質問は ${semanticHost}、質問と該当する一部の資料は回答モデルにも送信されます。回答の生成は試用枠を1回使用します。`
        : byMeaning
          ? `質問は ${semanticHost} に送信されます。回答には資料の該当箇所を表示します。`
          : '資料のタイトルや本文に含まれるキーワードを入力してください。外部サービスには送信しません。';
    messageLabel.textContent = !useMaterials
      ? 'メッセージ'
      : byMeaning
        ? '資料への質問'
        : '検索キーワード';
    if (useMaterials)
      message.setAttribute('aria-describedby', 'office-material-hint');
    else message.removeAttribute('aria-describedby');
    message.maxLength = useMaterials ? 120 : 2_000;
    message.disabled = useMaterials && !hasFiles;
    chatSubmit.disabled = mutating || (useMaterials && !hasFiles);
    chatSubmit.textContent = mutating
      ? '処理中…'
      : useMaterials
        ? generate
          ? '回答を作る'
          : '資料から探す'
        : '送る';
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      if (mutating || compose === button.dataset.chatMode) return;
      draftMessages[compose] = message.value;
      compose = button.dataset.chatMode;
      composeFeedback.textContent = '';
      // Never carry a draft between task and document search.
      if (compose === 'material') lookup.value = 'keyword';
      renderComposer();
      message.value = draftMessages[compose];
      if (!message.disabled) message.focus();
    });
  }
  lookup.addEventListener('change', renderComposer);

  function showInquiry() {
    root.querySelector('#office-inquiry').textContent =
      fixtures.find((fixture) => fixture.id === select.value)?.inquiry ?? '';
  }

  function render() {
    select.disabled = mutating;
    renderComposer();
    telegram.hidden = telegramState === 'disabled';
    syncNavigation();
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
    jobJump.hidden = !run;
    jobJump.textContent =
      run?.status === 'awaiting_approval' ? '確認する' : '進捗を見る';
    reviewLink.hidden = !run;
    reviewLink.textContent = run?.draft
      ? '下書きと承認を見る'
      : '依頼の進捗を見る';
    root.querySelector('#office-pinned').hidden = pinnedId === null;
    const nextState = states[run?.status] ?? '依頼を待っています';
    if (jobState.textContent !== nextState) jobState.textContent = nextState;
    jobState.parentElement.dataset.state = run?.status ?? 'idle';
    if (roomState.textContent !== nextState) roomState.textContent = nextState;
    if (state.textContent !== nextState) state.textContent = nextState;
    draft.hidden = !run?.draft;
    draft.textContent = run?.draft || '';
    for (const stage of stages) {
      const complete = run?.stages.includes(stage.dataset.stage) ?? false;
      stage.dataset.complete = String(complete);
      const active =
        (run?.status === 'drafting' && stage.dataset.stage === 'draft') ||
        (run?.status === 'reviewing' && stage.dataset.stage === 'review');
      stage.toggleAttribute('data-active', active);
      stage.querySelector('small').textContent = complete
        ? '完了'
        : active
          ? '作業中'
          : '待機中';
    }
    for (const button of buttons) {
      button.hidden =
        button.dataset.action === 'cancel'
          ? !working(run)
          : run?.status !== 'awaiting_approval';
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
      syncNavigation();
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
    } catch (error) {
      if (options.onError) options.onError(error);
      else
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
    return line;
  }

  function addMaterialReply(results, semantic, generated = false) {
    const first = results.slice(0, 3);
    if (!first.length) {
      addMessage(
        'リーダー · 資料',
        '一致する箇所が見つかりませんでした。別の言葉で探してみてください。',
      );
      return;
    }
    const reply = addMessage(
      'リーダー · 資料',
      generated
        ? '資料に基づく回答（試験）です。根拠の引用と出典を確認できます。'
        : '資料の該当箇所です。出典を開くと前後の文も確認できます。',
    );
    reply.dataset.lookup = semantic ? 'semantic' : 'keyword';
    // Use text nodes for untrusted material, including link labels and excerpts.
    const cards = document.createElement('span');
    cards.className = 'office-citations';
    for (const match of first) {
      const card = document.createElement('span');
      card.className = 'office-citation';
      card.dataset.source = match.id;
      const excerpt = document.createElement('span');
      const characters = Array.from(match.excerpt);
      excerpt.textContent =
        characters.length <= 180
          ? match.excerpt
          : `${characters.slice(0, 180).join('')}…`;
      const source = document.createElement('button');
      source.className = 'button secondary';
      source.type = 'button';
      source.textContent = `${match.title} · ${match.line} 行目`;
      source.addEventListener('click', () =>
        libraryController?.openCitation(match),
      );
      if (generated) {
        const answer = document.createElement('strong');
        answer.textContent = match.answer;
        card.append(answer);
      }
      card.append(excerpt, source);
      cards.append(card);
    }
    reply.append(cards);
    log.scrollTop = log.scrollHeight;
  }

  function onSourceRemoved(id, onlySemantic) {
    materialRevision++;
    for (const reply of log.querySelectorAll('[data-lookup]')) {
      if (onlySemantic && reply.dataset.lookup !== 'semantic') continue;
      const sources = reply.querySelectorAll('[data-source]');
      for (const citation of sources) {
        if (citation.dataset.source === id) citation.remove();
      }
      if (!reply.querySelector('[data-source]')) {
        reply.remove();
      }
    }
  }

  chat.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = message.value.trim();
    if (mutating || text === '') return;
    composeFeedback.textContent = '';
    if (compose === 'material') {
      if (!materialAvailability?.hasFiles || text.length > 120) return;
      const generated = lookup.value === 'answer';
      const semantic = lookup.value !== 'keyword';
      if (semantic && !materialAvailability.semanticHost) return;
      if (
        generated &&
        (!materialAvailability.generation ||
          !window.confirm(
            '質問と関連箇所を回答モデルに送信します。回答の生成を試すと試用枠を1回使用します。続けますか？',
          ))
      )
        return;
      const revision = materialRevision;
      if (generated && pendingAnswer?.phrase !== text) {
        pendingAnswer = {
          phrase: text,
          operation_id: crypto.randomUUID(),
          allow_generation: true,
        };
      }
      await mutate(
        generated
          ? '/materials/semantic/answer'
          : semantic
            ? '/materials/semantic/ask'
            : '/materials/search',
        generated ? pendingAnswer : { phrase: text },
        {
          onError: (error) => {
            composeFeedback.textContent =
              error.status === 403
                ? '現在、この探し方は利用できません。資料庫で利用状況を確認してください。'
                : '資料を検索できませんでした。時間をおいてお試しください。';
          },
          onResult: (response) => {
            if (generated) pendingAnswer = undefined;
            if (revision !== materialRevision) {
              composeFeedback.textContent =
                '資料が更新されました。もう一度検索してください。';
              return;
            }
            addMessage('あなた · 資料', text);
            if (response.status === 'keyword_fallback') {
              composeFeedback.textContent = `意味検索を利用できないため、キーワードで検索しました。${generated ? '回答の生成は行わず、試用枠も使用していません。' : ''}${response.results.length ? '' : '短いキーワードでお試しください。'}`;
              addMaterialReply(response.results, false);
              if (!response.results.length) return;
            } else if (!generated) addMaterialReply(response.results, semantic);
            else if (response.status === 'answered')
              addMaterialReply(
                response.statements.map(({ text: answer, source }) => ({
                  ...source,
                  answer,
                })),
                true,
                true,
              );
            else {
              const status = {
                insufficient:
                  'この資料だけでは答えられません。別の聞き方か、資料を追加してお試しください。',
                unsupported:
                  '出典を確認できる回答を作れませんでした。「意味で探す」に切り替えると原文を確認できます。',
                exhausted:
                  '回答を作るための試用枠が残っていません。資料の検索は引き続き使えます。',
                duplicate:
                  'この回答の生成はすでに処理されました。重複するリクエストは実行しません。',
                revoked: '資料の状態が変わったため、回答を表示しませんでした。',
              };
              addMessage(
                'リーダー · 資料',
                Object.hasOwn(status, response.status)
                  ? status[response.status]
                  : '現在は回答を作れません。',
              );
            }
            if (message.value.trim() === text) message.value = '';
          },
        },
      );
      return;
    }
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
    if (
      trial.materials_enabled &&
      ['active', 'expired'].includes(trial.status)
    ) {
      library.hidden = false;
      syncNavigation();
      if (!libraryReady) {
        libraryReady = true;
        void import('./office-materials.js')
          .then(({ showMaterials }) =>
            showMaterials(library, request, trial.status === 'active', {
              onAvailability: (availability) => {
                materialAvailability = availability;
                renderComposer();
              },
              onSourceRemoved,
            }),
          )
          .then((controller) => {
            libraryController = controller;
          })
          .catch(() => {
            library.querySelector('[role="status"]').textContent =
              '資料庫を開けませんでした。ページを再読み込みしてください。';
          });
      }
    }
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
  for (const link of [reviewLink, jobJump]) {
    link.addEventListener('click', () =>
      progress.focus({ preventScroll: true }),
    );
  }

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
