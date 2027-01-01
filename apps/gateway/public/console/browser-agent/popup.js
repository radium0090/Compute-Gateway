const $ = (query) => document.querySelector(query);
const lang = chrome.i18n.getUILanguage().split('-')[0];
document.documentElement.lang = ['zh', 'ja'].includes(lang) ? lang : 'en';
const t = (zh, ja, en) => (lang === 'zh' ? zh : lang === 'ja' ? ja : en);
$('#title').textContent = t(
  '将网页交给 Leader',
  'ページをリーダーに共有',
  'Share with Leader',
);
$('#hint').textContent = t(
  '请先在同一窗口的 Console 打开「网页任务」。请勿分享密码、验证码或客户隐私。',
  '同じウィンドウの Console で「ブラウザ」を開いてください。認証情報や個人情報は除いてください。',
  'Open Browser in your Console in this window first. Exclude credentials and personal data.',
);
$('#selection').textContent = t(
  '读取选中的文字',
  '選択したテキストを読む',
  'Read selection',
);
$('#visible').textContent = t(
  '读取当前可见文字',
  '表示中のテキストを読む',
  'Read visible text',
);
$('#label').textContent = t(
  '核对并删减，尚未发送',
  '共有前に確認・編集',
  'Review and edit before sharing',
);
$('#send').textContent = t(
  '交给 Console 核对',
  'Console で確認',
  'Review in Console',
);
$('#close').textContent = t('关闭', '閉じる', 'Close');
$('#close').onclick = () => window.close();
const feedback = $('#status');
const editor = $('textarea');
const send = $('#send');
const missing = t(
  '请只打开一个等待接收的 Console，并重新连接。',
  '待機中の Console を1つだけ開き、再接続してください。',
  'Open exactly one waiting Console in this window and reconnect.',
);
let receiver;

// Executed in Chrome's isolated world in the top frame only. No form values,
// HTML, URLs, browser storage, network requests or site-provided code.
function collect(mode) {
  if (
    location.protocol !== 'https:' ||
    location.hostname === 'gateway.rax-digital.com' ||
    !document.body
  )
    return null;
  const sensitive =
    'input,textarea,select,option,script,noscript,style,template,iframe,[contenteditable],[role="textbox"],[aria-hidden="true"],[hidden]';
  if (
    document.activeElement?.closest(sensitive) ||
    Array.from(
      document.querySelectorAll(
        'input[type=password],input[autocomplete~="one-time-code" i]',
      ),
    ).some((el) => el.getClientRects().length)
  )
    return null;
  const output = [];
  let size = 0;
  const selection = mode === 'selection' ? window.getSelection() : null;
  if (mode === 'selection' && (!selection || selection.isCollapsed))
    return { text: '' };
  const selected = selection?.getRangeAt(0);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let visited = 0;
  for (let node; (node = walker.nextNode()) && visited++ < 15000;) {
    if (
      !node.parentElement ||
      node.parentElement.closest(sensitive) ||
      !node.data.trim()
    )
      continue;
    if (selected && !selected.intersectsNode(node)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (selected?.startContainer === node)
      range.setStart(node, selected.startOffset);
    if (selected?.endContainer === node) range.setEnd(node, selected.endOffset);
    const el = node.parentElement;
    if (
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      continue;
    const box = range.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (!selected) {
      if (
        box.bottom > innerHeight ||
        box.right > innerWidth ||
        box.top < 0 ||
        box.left < 0
      )
        continue;
      const front = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      if (!front || !el.contains(front)) continue;
    }
    const text = range.toString().trim();
    if (!text) continue;
    if (size + text.length > 12000)
      return {
        text: [...output, text.slice(0, 12000 - size)].join('\n'),
        partial: true,
      };
    size += text.length + 1;
    output.push(text);
  }
  return { text: output.join('\n'), partial: visited >= 15000 };
}
async function locate() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const receivers = await Promise.all(
    tabs
      .filter((tab) => !tab.active)
      .map(async (tab) => {
        try {
          const result = await chrome.tabs.sendMessage(
            tab.id,
            { type: 'probe' },
            { frameId: 0 },
          );
          if (result?.ticket)
            return {
              id: tab.id,
              ticket: result.ticket,
              until: result.until,
              forms: result.forms,
            };
        } catch {
          /* The extension has no receiver in other tabs. */
        }
      }),
  );
  const ready = receivers.filter(Boolean);
  return ready.length === 1 ? ready[0] : undefined;
}
function count() {
  const bytes = new TextEncoder().encode(editor.value).length;
  $('small').textContent = bytes + ' / 6144 bytes';
  send.disabled = !editor.value.trim() || bytes > 6144;
}
editor.oninput = count;
const readButtons = document.querySelectorAll('#actions button');
async function read(mode) {
  for (const button of readButtons) button.disabled = true;
  feedback.textContent = '';
  try {
    const target = await locate();
    if (!target) {
      feedback.textContent = missing;
      return;
    }
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: collect,
      args: [mode],
    });
    if (!result) throw new Error();
    if (!result.text) {
      feedback.textContent = t(
        '请先选中一小段正文再试。',
        '本文の一部を選択してください。',
        'Select a short passage first.',
      );
      return;
    }
    receiver = target;
    $('#actions').hidden = true;
    $('section').hidden = false;
    editor.value = result.text;
    count();
    if (result.partial || send.disabled)
      feedback.textContent = t(
        '内容较长，请只保留所需片段。',
        '長い場合は必要な部分だけ残してください。',
        'Long page. Keep only the relevant passage.',
      );
  } catch {
    feedback.textContent = t(
      '此页不可读取。请登录后关闭敏感表单，在 HTTPS 正文页重试。',
      'このページは対象外です。ログイン後、HTTPS の本文ページでお試しください。',
      'Cannot read this page. Finish login and open an HTTPS content page.',
    );
  } finally {
    for (const button of readButtons) button.disabled = false;
  }
}
$('#selection').onclick = () => read('selection');
$('#visible').onclick = () => read('visible');
send.onclick = async () => {
  send.disabled = true;
  editor.readOnly = true;
  feedback.textContent = '';
  try {
    const target = await locate();
    if (
      !target ||
      target.id !== receiver.id ||
      target.ticket !== receiver.ticket
    )
      throw new Error();
    const ack = await chrome.tabs.sendMessage(
      target.id,
      { type: 'handoff', ticket: target.ticket, text: editor.value },
      { frameId: 0 },
    );
    if (!ack?.received) throw new Error();
    editor.value = '';
    $('section').hidden = true;
    feedback.textContent = t(
      '回到 Console 确认发送。',
      'Console で送信してください。',
      'Confirm in Console.',
    );
    await chrome.tabs.update(target.id, { active: true });
  } catch {
    feedback.textContent = missing;
    editor.readOnly = false;
    count();
  }
};
