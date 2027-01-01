import { language } from './office-locale.js';
import { officeTextAttachment } from './office-files.js';

const t = (zh, ja, en) =>
  language === 'zh' ? zh : language === 'ja' ? ja : en;
const hosted = location.origin === 'https://gateway.rax-digital.com';
const tasks = {
  summary: [
    t('总结重点', '要点をまとめる', 'Summary'),
    t(
      '请根据网页内容总结重点，列出需要我跟进的事项。',
      'このページの要点と、私が対応すべき項目をまとめてください。',
      'Summarize the page and list what I need to follow up on.',
    ),
  ],
  actions: [
    t('整理待办', 'タスクを整理する', 'Action items'),
    t(
      '提取待办、负责人、期限和对应原文。没写明的项标为待确认。',
      '対応事項・担当者・期限と、根拠となる原文を整理してください。記載がない場合は要確認としてください。',
      'List actions, owners and deadlines with supporting quotes. Flag missing details for confirmation.',
    ),
  ],
  reply: [
    t('起草回复', '返信案を作る', 'Draft a reply'),
    t(
      '用原文语言起草简短回复，只问缺失的信息，不承诺未确认的事项。只写草稿，不发送。',
      '原文と同じ言語で簡潔な返信案を作ってください。不足事項だけを尋ね、未確認の内容は約束しないでください。送信は不要です。',
      'Draft a short reply in the original language. Ask only for missing details, make no unconfirmed commitments and do not send.',
    ),
  ],
  translate: [
    t('翻译成中文', '日本語に翻訳する', 'Translate into English'),
    t(
      '翻译成简体中文，保留专有名词、数字和段落结构。',
      '固有名詞・数値・段落構成を保って日本語に翻訳してください。',
      'Translate into English, preserving names, numbers and paragraph structure.',
    ),
  ],
  custom: [t('自定义', '自由に入力', 'Custom'), ''],
};

// Data enters a local, editable review first, never a direct tool call.
// Only the existing authenticated composer can submit a turn to the model.
export function setupBrowser(root, add, proposeFields) {
  const button = root.querySelector('#office-browser-open');
  button.textContent = t('网页任务', 'ブラウザ', 'Browser');
  const dialog = document.createElement('dialog');
  dialog.id = 'office-browser';
  dialog.setAttribute('aria-labelledby', 'office-browser-title');
  dialog.innerHTML = `<h2 id="office-browser-title">${t('从已登录的网页派任务', 'ログイン済みのページで依頼', 'Work with a signed-in page')}</h2>
  <p>${t('在另一个标签页自行登录。选择需要的文字，点 Chrome 的 RAX 扩展，核对后交给 Console。也可以直接粘贴。', '別タブでログインし、必要な箇所を選択。Chrome の RAX 拡張で内容を確認し、Console に渡します。貼り付けも可能です。', 'Sign in in a separate tab. Select text, open the RAX Chrome extension, review and share it here. You can also paste text.')}</p>
  <details><summary>${t('首次安装与权限', '初回設定と権限', 'Setup and permissions')}</summary>
  <p>${t('桌面 Chrome：解压下载包，在 chrome://extensions 打开开发者模式，选择「加载已解压的扩展程序」，安装后刷新 Console。只安装你信任的版本。', 'PC 版 Chrome で ZIP を解凍し、chrome://extensions のデベロッパーモードから「パッケージ化されていない拡張機能を読み込む」を選択。信頼できる版のみ使用し、Console を再読み込みします。', 'Desktop Chrome: extract the ZIP, open chrome://extensions, enable Developer mode and choose Load unpacked. Only install a version you trust. Reload Console after installing.')}</p>
  <p>${t('仅在信任的网站启用。网站可能在填写时自动保存。不要用于登录、付款或敏感信息。', '信頼できるサイトのみで使用してください。入力時に自動保存される場合があります。ログイン・決済・機密情報には使用しないでください。', 'Use trusted sites only. A site may autosave when filled. Never use for credentials, payments or sensitive data.')}</p>
  <a download href="/console/office-browser.zip">${t('下载 Chrome 扩展', 'Chrome 拡張をダウンロード', 'Download Chrome extension')}</a></details>
  <details data-form-help><summary>${t('让小人填写表单', 'フォーム入力を依頼', 'Ask Leader to fill a form')}</summary>
  <p>${t('在已登录的网站打开扩展，选「填写表单」。核对字段名、输入指令。生成方案消耗 1 次，不保存聊天。填写和提交分开确认。', 'ログイン済みのサイトで拡張のフォーム入力を選び、項目名を確認して依頼します。提案は1回分、履歴には残りません。入力と送信は別々に確認します。', 'In the extension on your signed-in site, choose Fill a form. Review labels and enter instructions. A proposal uses one request without chat history. Filling and submission require separate confirmations.')}</p></details>
  <p data-wait role="status"></p>
  <label>${t('网页内容 · 请删除密码、验证码和隐私信息', 'ページ本文 · パスワードや個人情報は除いてください', 'Page text · remove secrets and personal data')}<textarea rows="6" autocomplete="off" spellcheck="false" aria-describedby="office-browser-size office-browser-error"></textarea></label>
  <p id="office-browser-size" data-count></p>
  <div id="office-browser-error" role="alert"></div>
  <label>${t('任务类型', '依頼の種類', 'Task type')}<select data-preset></select></label>
  <label>${t('交给 Leader 的任务', 'リーダーへの依頼', 'Task for Leader')}<textarea rows="3" maxlength="2000" data-task></textarea></label>
  <p>${t('下一步仅添加到对话。点发送才会交给 AI，消耗 1 次，不存入聊天历史。', '次はチャットに追加のみ。送信時に AI に共有し、利用枠を1回消費します。履歴には保存されません。', 'Review in chat before sending to AI. Sending uses one request. Excluded from chat history.')}</p>
  <div class="office-composer-actions"><button class="button secondary" type="button" data-dismiss>${t('取消', 'キャンセル', 'Cancel')}</button><button class="button" type="button" data-add>${t('添加到对话', 'チャットに追加', 'Add to chat')}</button></div>`;
  root.querySelector('#office-chat').after(dialog);
  const body = dialog.querySelector('textarea');
  const task = dialog.querySelector('[data-task]');
  const preset = dialog.querySelector('[data-preset]');
  for (const [id, [label]] of Object.entries(tasks)) {
    preset.add(new Option(label, id));
  }
  // Edits belong only to this open dialog. Never persist page-related drafts.
  const drafts = new Map();
  preset.onchange = () => {
    task.value = drafts.get(preset.value) ?? tasks[preset.value][1];
    update();
  };
  const submit = dialog.querySelector('[data-add]');
  const status = dialog.querySelector('[data-wait]');
  const count = dialog.querySelector('[data-count]');
  const error = dialog.querySelector('#office-browser-error');
  const encoder = new TextEncoder();
  let limit = 0;
  let timeout;
  function disarm() {
    clearTimeout(timeout);
    delete dialog.dataset.ticket;
    delete dialog.dataset.until;
    status.textContent = '';
  }
  function dismiss() {
    disarm();
    drafts.clear();
    body.value = task.value = '';
    dialog.close();
  }
  function update() {
    if (body.value) disarm();
    const size = encoder.encode(body.value).length;
    const tooLarge = size > limit;
    count.textContent = size + ' / ' + limit + t(' 字节', ' バイト', ' bytes');
    body.setAttribute('aria-invalid', String(tooLarge));
    const warning = tooLarge
      ? t(
          '内容超出上限。请只保留需要处理的段落。',
          '上限を超えています。必要な段落だけを残してください。',
          'Text exceeds the limit. Keep only the paragraphs you need.',
        )
      : '';
    if (error.textContent !== warning) error.textContent = warning;
    submit.disabled = !body.value.trim() || tooLarge || !task.value.trim();
  }
  dialog.querySelector('[data-dismiss]').onclick = dismiss;
  dialog.addEventListener('cancel', dismiss);
  // The extension receives draft strings only. Never pass a session or CSRF token.
  dialog.addEventListener('rax-form-plan', async ({ detail }) => {
    if (!dialog.open || body.value || button.disabled || button.hidden) return;
    let payload;
    try {
      payload = JSON.parse(detail);
    } catch {
      return;
    }
    const { ticket, instruction, labels } = payload ?? {};
    const until = Number(dialog.dataset.until);
    if (
      !ticket ||
      ticket !== dialog.dataset.ticket ||
      !Number.isSafeInteger(until) ||
      Date.now() >= until ||
      typeof instruction !== 'string' ||
      !instruction.trim() ||
      instruction.length > 1200 ||
      !Array.isArray(labels) ||
      !labels.length ||
      labels.length > 8 ||
      labels.some(
        (label) =>
          typeof label !== 'string' || !label.trim() || label.length > 80,
      )
    )
      return;
    dismiss();
    let text;
    try {
      text = await proposeFields(instruction, labels);
    } catch {
      // Never echo model errors or page data back to the popup.
      text = undefined;
    } finally {
      dialog.dispatchEvent(
        new CustomEvent('rax-form-result', {
          detail: JSON.stringify({
            ticket,
            text: Date.now() < until ? text : undefined,
          }),
        }),
      );
    }
  });
  window.addEventListener('pagehide', dismiss);
  body.oninput = update;
  task.oninput = () => {
    drafts.set(preset.value, task.value);
    update();
  };
  submit.onclick = () => {
    if (!dialog.open || button.hidden || button.disabled || submit.disabled)
      return;
    try {
      const request = officeTextAttachment('webpage.txt', body.value);
      const instruction = task.value.trim();
      dismiss();
      add(request, instruction);
    } catch {
      status.textContent = t(
        '请删除无效字符。',
        '無効な文字を削除してください。',
        'Remove invalid characters.',
      );
    }
  };
  return {
    button,
    dismiss,
    open(maxBytes, instruction) {
      window.dispatchEvent(new Event('rax-form-reset'));
      limit = maxBytes;
      preset.value = instruction ? 'custom' : 'summary';
      if (instruction) drafts.set('custom', instruction);
      task.value = instruction || tasks.summary[1];
      if (hosted) {
        dialog.dataset.ticket = crypto.randomUUID();
        dialog.dataset.until = String(Date.now() + 300000);
        status.textContent = t(
          '等待同一窗口的扩展 · 5 分钟内可接收一次',
          '同じウィンドウの拡張から受信待機中 · 5 分間、1 回のみ',
          'Waiting for the extension in this window · one transfer within 5 minutes',
        );
        timeout = setTimeout(() => {
          disarm();
          status.textContent = t(
            '接收已到期，请重新打开。',
            '期限切れです。開き直してください。',
            'Transfer expired. Reopen to connect.',
          );
        }, 300000);
      } else
        dialog.querySelectorAll('details').forEach((el) => (el.hidden = true));
      update();
      dialog.showModal();
    },
  };
}
