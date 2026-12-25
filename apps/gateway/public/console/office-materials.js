import { downloadOfficeFile } from './office-files.js';

const base = '/console/api/office/materials';

const errorLabels = {
  full: '資料の容量または件数の上限です。不要な資料を削除してください。',
  too_large: '1 ファイルの容量上限を超えています。',
  invalid: '対応するファイル形式と UTF-8 の文字コードを確認してください。',
  unavailable: 'トライアルが終了したため、資料を追加できません。',
  not_found: '資料が見つかりません。ページを更新してください。',
  semantic_full:
    '意味検索を使える資料の件数上限です。使わない資料の索引を削除してください。',
  semantic_too_large: 'この資料は意味検索の試用サイズを超えています。',
  semantic_busy:
    'この資料は索引を作成中です。少し時間をおいて確認してください。',
  semantic_revoked: '索引の作成は取り消されました。',
  semantic_unavailable:
    '意味検索は現在利用できません。キーワード検索は利用できます。',
  embedding_unavailable:
    '意味検索のサービスに接続できず、索引を作成できませんでした。原本はそのままです。',
};

function textElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function button(label, action) {
  const element = textElement('button', label);
  element.type = 'button';
  element.className = 'button secondary';
  element.addEventListener('click', action);
  return element;
}

export async function showMaterials(root, request, canUpload, options = {}) {
  root.innerHTML = `
    <summary>資料庫：アップロード・検索</summary>
    <p class="office-assist">${options.hosted ? 'アップロードした資料はこのオフィスの資料庫に保管されます。キーワード検索は外部に送信されません。' : '開発用です。テスト資料のみを保存してください。キーワード検索は外部に送信されません。'}</p>
    <div class="materials-summary" id="materials-summary" hidden>
      <p id="materials-space"></p>
      <meter min="0" max="1" value="0" aria-label="保存容量の使用率" aria-describedby="materials-space"></meter>
    </div>
    <p id="materials-quota"></p>
    <p role="status" id="materials-feedback"></p>
    <details class="materials-upload" id="materials-upload-section" hidden>
      <summary>資料を追加する</summary>
      <form class="form" id="materials-upload">
        <label>資料ファイル<input name="file" type="file" aria-describedby="materials-formats" required></label>
        <small id="materials-formats"></small>
        <label>プロジェクト名（任意）<input name="project" maxlength="100"></label>
        ${options.hosted ? '<label class="check"><input name="allow_storage" type="checkbox" required><span>この資料を保管する権限があり、このオフィスに保存することに同意します。</span></label>' : ''}
        <button class="button" type="submit">資料庫に保存する</button>
      </form>
    </details>
    <form class="form" id="materials-search">
      <div class="materials-search-actions">
        <label id="materials-mode-label" hidden>探し方
          <select name="mode"><option value="keyword">キーワードで探す</option><option value="semantic" disabled>意味で探す（試験）</option><option value="answer" hidden disabled>出典付きの回答を作る（試験）</option></select>
        </label>
        <label><span id="materials-phrase-label">検索キーワード</span><input name="phrase" maxlength="120" aria-describedby="materials-search-note" required></label>
        <button class="button" type="submit">検索する</button>
      </div>
      <small class="materials-search-note" id="materials-search-note"></small>
    </form>
    <ul id="materials-results" class="materials-list" aria-label="検索結果" hidden></ul>
    <h3>保存した資料</h3>
    <ul id="materials-files" class="materials-list" aria-label="保存済みの資料"></ul>
    <section id="materials-open" hidden aria-labelledby="materials-title">
      <h3 id="materials-title" tabindex="-1"></h3>
      <pre class="material-preview"></pre>
      <div class="materials-actions">
        <button class="button secondary" type="button" id="materials-show-text" hidden>全文プレビュー</button>
        <button class="button secondary" type="button" id="materials-download">テキストを保存</button>
      </div>
    </section>`;
  const feedback = root.querySelector('#materials-feedback');
  const quota = root.querySelector('#materials-quota');
  const upload = root.querySelector('#materials-upload');
  const uploadSection = root.querySelector('#materials-upload-section');
  const fileInput = upload.elements.namedItem('file');
  const search = root.querySelector('#materials-search');
  const modeLabel = root.querySelector('#materials-mode-label');
  const mode = search.elements.namedItem('mode');
  const semanticOption = mode.querySelector('option[value="semantic"]');
  const answerOption = mode.querySelector('option[value="answer"]');
  const phraseInput = search.elements.namedItem('phrase');
  const phraseLabel = root.querySelector('#materials-phrase-label');
  const searchNote = root.querySelector('#materials-search-note');
  const files = root.querySelector('#materials-files');
  const results = root.querySelector('#materials-results');
  const open = root.querySelector('#materials-open');
  const title = root.querySelector('#materials-title');
  const preview = root.querySelector('.material-preview');
  const download = root.querySelector('#materials-download');
  const showText = root.querySelector('#materials-show-text');
  const size = (bytes) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KiB`;
    return `${Number((bytes / (1024 * 1024)).toFixed(1))} MiB`;
  };
  let snapshot;
  let current;
  let busy = false;
  let pendingAnswer;

  function setControls() {
    const full =
      snapshot &&
      (snapshot.usedBytes >= snapshot.limits.maxBytes ||
        snapshot.files.length >= snapshot.limits.maxFiles);
    uploadSection.hidden = !canUpload || !snapshot;
    upload.querySelector('button').disabled = busy || Boolean(full);
    search.querySelector('button').disabled = busy || !snapshot;
    const semantic =
      canUpload && snapshot?.semantic?.available
        ? snapshot.semantic
        : undefined;
    modeLabel.hidden = !semantic;
    semanticOption.disabled = !semantic?.files.length;
    if (semanticOption.disabled && mode.value === 'semantic')
      mode.value = 'keyword';
    answerOption.disabled = semanticOption.disabled || !semantic?.generation;
    answerOption.hidden = answerOption.disabled;
    if (answerOption.disabled && mode.value === 'answer')
      mode.value = semanticOption.disabled ? 'keyword' : 'semantic';
    mode.disabled = busy;
    const byAnswer = mode.value === 'answer';
    const byMeaning = mode.value !== 'keyword';
    phraseLabel.textContent = byMeaning ? '資料への質問' : '検索キーワード';
    search.querySelector('button').textContent = byAnswer
      ? '回答を作る'
      : '検索する';
    searchNote.textContent = byAnswer
      ? `質問は ${semantic.host} に、質問と資料の一部は回答モデルにも送信されます。利用枠を1回使います。`
      : byMeaning
        ? `質問は ${semantic.host} に送信され、索引を有効にした資料の中から探します。`
        : semantic
          ? `キーワードは外部に送信されません。意味検索は索引済み ${semantic.files.length} / ${semantic.limits.files} 件（1 件 ${size(semantic.limits.bytes)} まで）。`
          : '資料の名前と本文をキーワードで探せます。';
    quota.textContent = !canUpload
      ? 'トライアル終了後も、保存済み資料の閲覧・保存・削除ができます。'
      : full
        ? errorLabels.full
        : '';
    quota.hidden = quota.textContent === '';
  }

  async function attempt(fn) {
    if (busy) return;
    busy = true;
    setControls();
    feedback.textContent = '';
    try {
      await fn();
    } catch (error) {
      feedback.textContent =
        errorLabels[error.code] ||
        '資料を処理できませんでした。時間をおいてお試しください。';
    } finally {
      busy = false;
      setControls();
    }
  }

  function requestJSON(path, body) {
    return request(`${base}${path}`, {
      method: 'POST',
      mutation: true,
      body: JSON.stringify(body),
    });
  }

  async function openFile(id, line, excerpt) {
    await attempt(async () => {
      current = await request(`${base}/${encodeURIComponent(id)}`);
      title.textContent =
        line === undefined ? current.title : `${current.title} · ${line} 行目`;
      showFullPreview();
      if (Number.isInteger(line) && line > 0) {
        const lines = current.content.split(/\r\n|\r|\n/u);
        if (line <= lines.length) {
          const first = Math.max(0, line - 4);
          const excerptStart = excerpt?.split(/\r\n|\r|\n/u)[0]?.trim();
          preview.replaceChildren();
          for (
            let index = first;
            index < Math.min(lines.length, line + 3);
            index++
          ) {
            const cited = index + 1 === line;
            const row = lines[index];
            const start =
              cited && excerptStart
                ? Math.max(0, row.indexOf(excerptStart) - 16)
                : 0;
            const end = Math.min(row.length, start + 320);
            const text = `${String(index + 1).padStart(3)}  ${start ? '…' : ''}${row.slice(start, end)}${end < row.length ? '…' : ''}\n`;
            preview.append(
              cited ? textElement('mark', text) : document.createTextNode(text),
            );
          }
          showText.hidden = false;
        }
      }
      open.hidden = false;
      title.focus();
    });
  }

  function showFullPreview() {
    if (!current) return;
    // Keep the page responsive for large tables; export keeps the full text.
    preview.textContent =
      current.content.length <= 80_000
        ? current.content
        : `${current.content.slice(0, 80_000)}\n\n… 全文は「テキストを保存」から取得できます。`;
    showText.hidden = true;
  }
  showText.addEventListener('click', () => {
    showFullPreview();
    title.focus();
  });

  async function remove(file) {
    if (busy || !window.confirm(`「${file.title}」を資料庫から削除しますか？`))
      return;
    await attempt(async () => {
      await request(`${base}/${encodeURIComponent(file.id)}`, {
        method: 'DELETE',
        mutation: true,
      });
      if (current?.id === file.id) {
        current = undefined;
        preview.textContent = '';
        title.textContent = '';
        open.hidden = true;
      }
      results.replaceChildren();
      results.hidden = true;
      await refresh();
      feedback.textContent = '資料を削除しました。';
    });
  }

  async function updateIndex(file, removeIndex) {
    if (busy) return;
    const path = `/${encodeURIComponent(file.id)}/semantic`;
    if (
      !removeIndex &&
      !window.confirm(
        `「${file.title}」の内容を ${snapshot.semantic.host} に送って意味検索の索引を作りますか？`,
      )
    )
      return;
    await attempt(async () => {
      if (removeIndex) {
        await request(`${base}${path}`, { method: 'DELETE', mutation: true });
      } else await requestJSON(path, { allow_embedding: true });
      results.replaceChildren();
      results.hidden = true;
      await refresh();
      feedback.textContent = removeIndex
        ? '索引を削除しました。原本は残っています。'
        : '意味検索が使えるようになりました。';
    });
  }

  async function refresh() {
    snapshot = await request(base);
    const { files: entries, usedBytes, limits, extensions } = snapshot;
    fileInput.accept = extensions.join(',');
    root.querySelector('#materials-formats').textContent =
      `対応形式：${extensions.join('、')}（UTF-8）`;
    root.querySelector('#materials-space').textContent =
      `${size(usedBytes)} / ${size(limits.maxBytes)} · ${entries.length} / ${limits.maxFiles} 件 · 1 件につき ${size(limits.maxFileBytes)} まで`;
    const meter = root.querySelector('#materials-summary meter');
    meter.max = limits.maxBytes;
    meter.value = usedBytes;
    root.querySelector('#materials-summary').hidden = false;
    files.replaceChildren();
    for (const file of entries) {
      const item = textElement(
        'li',
        file.project ? `${file.project} · ${file.title}` : file.title,
      );
      const controls = document.createElement('div');
      controls.className = 'office-controls';
      controls.append(
        button('開く', () => openFile(file.id)),
        button('削除', () => remove(file)),
      );
      const semanticState = snapshot.semantic;
      if (semanticState?.enabled.includes(file.id)) {
        // Revocation must still work if pgvector or the upstream is unavailable.
        controls.append(button('索引を削除', () => updateIndex(file, true)));
        if (
          semanticState.available &&
          canUpload &&
          !semanticState.files.includes(file.id) &&
          file.bytes <= semanticState.limits.bytes
        )
          controls.append(
            button('索引を再作成', () => updateIndex(file, false)),
          );
      } else if (
        semanticState?.available &&
        canUpload &&
        file.bytes <= semanticState.limits.bytes
      ) {
        controls.append(
          button('意味検索を有効にする', () => updateIndex(file, false)),
        );
      }
      item.append(controls);
      files.append(item);
    }
    if (entries.length === 0)
      files.append(textElement('li', '保存された資料はありません。'));
  }

  upload.addEventListener('submit', async (event) => {
    event.preventDefault();
    await attempt(async () => {
      const data = new FormData(upload);
      const file = data.get('file');
      if (
        !(file instanceof File) ||
        !snapshot.extensions.some((extension) =>
          file.name.toLowerCase().endsWith(extension),
        )
      )
        throw Object.assign(new Error(), { code: 'invalid' });
      if (file.size > snapshot.limits.maxFileBytes)
        throw Object.assign(new Error(), { code: 'too_large' });
      let content;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(
          await file.arrayBuffer(),
        );
      } catch {
        throw Object.assign(new Error(), { code: 'invalid' });
      }
      await requestJSON('', {
        title: file.name,
        project: data.get('project'),
        content,
        ...(options.hosted && data.has('allow_storage')
          ? { allow_storage: true }
          : {}),
      });
      upload.reset();
      await refresh();
      feedback.textContent = '資料を保存しました。';
    });
  });

  mode.addEventListener('change', () => {
    results.replaceChildren();
    results.hidden = true;
    setControls();
  });

  search.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || !snapshot) return;
    const generated = mode.value === 'answer' && !answerOption.disabled;
    const phrase = phraseInput.value.trim();
    if (!phrase) return;
    if (
      generated &&
      !window.confirm(
        '質問と資料の一部を回答モデルに送ります。試用枠を1回使って回答を作りますか？',
      )
    )
      return;
    if (generated && pendingAnswer?.phrase !== phrase) {
      pendingAnswer = {
        phrase,
        operation_id: crypto.randomUUID(),
        allow_generation: true,
      };
    }
    const path = generated
      ? '/semantic/answer'
      : mode.value === 'semantic' && !semanticOption.disabled
        ? '/semantic/ask'
        : '/search';
    await attempt(async () => {
      const data = await requestJSON(
        path,
        generated ? pendingAnswer : { phrase },
      );
      if (generated) pendingAnswer = undefined;
      results.replaceChildren();
      results.hidden = true;
      if (
        generated &&
        data.status !== 'answered' &&
        data.status !== 'keyword_fallback'
      ) {
        const labels = {
          insufficient:
            'この資料だけでは回答を作れません。別の聞き方か、資料の追加をお試しください。',
          unsupported:
            '出典を確認できる回答を作れませんでした。「意味で探す」で原文を確認できます。',
          exhausted: '回答を作る試用枠がありません。検索は引き続き使えます。',
          duplicate: 'この回答の生成はすでに処理されました。',
          revoked: '資料の状態が変わったため、回答を表示しませんでした。',
        };
        feedback.textContent = Object.hasOwn(labels, data.status)
          ? labels[data.status]
          : '現在は回答を作れません。';
        return;
      }
      const matches =
        generated && data.status === 'answered'
          ? data.statements.map(({ text, source }) => ({
              ...source,
              answer: text,
            }))
          : data.results;
      for (const match of matches) {
        const item = textElement('li', `${match.title} · ${match.line} 行目`);
        if (match.answer) item.append(textElement('p', match.answer));
        item.append(
          textElement('p', match.excerpt),
          button('出典を開く', () =>
            openFile(match.id, match.line, match.excerpt),
          ),
        );
        results.append(item);
      }
      results.hidden = false;
      const summary = matches.length
        ? `${matches.length} 件見つかりました。`
        : '一致する資料はありません。';
      feedback.textContent =
        data.status === 'keyword_fallback'
          ? `キーワード検索に切り替えました。${generated ? '回答は生成せず、試用枠も使っていません。' : ''}${summary}`
          : generated
            ? '回答の根拠は「出典を開く」で確認できます。'
            : summary;
    });
  });

  download.addEventListener('click', () => {
    if (!current) return;
    downloadOfficeFile(current.content, current.title);
  });
  await attempt(refresh);
  return { openFile };
}
