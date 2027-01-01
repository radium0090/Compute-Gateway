// Runs only in the active tab's isolated world. No page instructions, model
// selectors or arbitrary clicks. Existing input values never go to Leader.
function operate(step, nonce, until, values = []) {
  const stale = () => {
    throw new Error('Form unavailable');
  };
  if (
    window !== top ||
    location.protocol !== 'https:' ||
    location.hostname === 'gateway.rax-digital.com' ||
    location.username ||
    location.password ||
    !Number.isSafeInteger(until) ||
    Date.now() >= until ||
    document.forms.length !== 1 ||
    document.querySelector(
      'base,iframe,input[type=password],input[type=file],input[autocomplete~="one-time-code" i],input[autocomplete*="cc-" i]',
    )
  )
    stale();
  const form = document.forms[0];
  // Never use form properties shadowable by named controls.
  const controls = [
    ...Object.getOwnPropertyDescriptor(
      HTMLFormElement.prototype,
      'elements',
    ).get.call(form),
  ];
  if (
    document.querySelector('input[type=image]') ||
    controls.some(
      (el) =>
        !(
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLButtonElement
        ),
    )
  )
    stale();
  if (
    controls.length > 9 ||
    controls.some(
      (el) =>
        el.parentElement?.closest('form') !== form ||
        el.matches(
          ':disabled,[readonly],[hidden],[form],[dirname],[formaction],[formmethod],[formtarget],[formenctype],[formnovalidate]',
        ) ||
        !el.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) ||
        !el.getBoundingClientRect().width ||
        !el.getBoundingClientRect().height ||
        el.closest('[inert],[aria-hidden=true]'),
    )
  )
    stale();
  const submits = controls.filter((el) => el.type === 'submit');
  const fields = controls.filter((el) => el.type !== 'submit');
  const destination = new URL(
    Element.prototype.getAttribute.call(form, 'action') || location.href,
    location.href,
  );
  const attr = (key) => Element.prototype.getAttribute.call(form, key);
  if (
    destination.origin !== location.origin ||
    destination.username ||
    destination.password ||
    destination.search ||
    destination.hash ||
    destination.href.length > 240 ||
    (attr('target') && attr('target').toLowerCase() !== '_self') ||
    !['post', 'get'].includes((attr('method') || 'get').toLowerCase()) ||
    !fields.length ||
    fields.length > 8 ||
    submits.length > 1
  )
    stale();
  const unsafe =
    /pass(word|code)?|secret|token|auth|card|billing|otp|pin\b|cvv|cvc|bank|iban|payment|credit|transfer|checkout|buy|delete|publish|パス|認証|暗証|カード|支払|口座|購入|削除|決済|密码|密碼|口令|验证码|驗證碼|支付|银行卡|信用卡|删除|购买/i;
  const invalid =
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u;
  const button = submits[0];
  const caption = button?.innerText?.trim() || button?.value || '';
  if (
    unsafe.test(decodeURIComponent(destination.pathname)) ||
    unsafe.test(decodeURIComponent(location.pathname)) ||
    (button &&
      (!/^(send|submit|reply|送信|送信する|返信|发送|提交|回复)$/i.test(
        caption,
      ) ||
        button.name ||
        button.formNoValidate))
  )
    stale();
  const labels = fields.map((el) => {
    const label = (
      el.labels?.[0]?.innerText ||
      el.getAttribute('aria-label') ||
      el.placeholder ||
      ''
    ).trim();
    if (
      !(
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && el.type === 'text')
      ) ||
      !label ||
      label.length > 80 ||
      invalid.test(label) ||
      !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(el.name) ||
      unsafe.test(
        [label, el.name, el.id, el.placeholder, el.autocomplete].join(' '),
      ) ||
      !['', 'on', 'off'].includes(el.autocomplete) ||
      el.list ||
      el.hasAttribute('is')
    )
      stale();
    return label;
  });
  if (
    new Set(labels).size !== fields.length ||
    new Set(fields.map((f) => f.name)).size !== fields.length
  )
    stale();
  const signature = JSON.stringify([
    location.href,
    destination.href,
    labels,
    caption,
    [...Element.prototype.getAttributeNames.call(form)].map((name) => [
      name,
      attr(name),
    ]),
    controls.map((el) => [
      el.type,
      ...[...el.attributes].map((a) => [a.name, a.value]),
    ]),
  ]);
  if (step === 'inspect') {
    if (fields.some((el) => el.value !== '')) stale();
    globalThis.raxForm = {
      nonce,
      until,
      form,
      controls,
      signature,
      phase: 'fill',
    };
    const expire = () => {
      if (globalThis.raxForm?.nonce === nonce) delete globalThis.raxForm;
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      expire();
    }, until - Date.now());
    window.addEventListener(
      'pagehide',
      () => {
        clearTimeout(timeout);
        expire();
      },
      { once: true, signal: controller.signal },
    );
    return {
      labels,
      names: fields.map((el) => el.name),
      destination: destination.href,
      caption,
      canSubmit:
        !!button &&
        attr('method')?.toLowerCase() === 'post' &&
        attr('novalidate') === null,
    };
  }
  const bound = globalThis.raxForm;
  if (!bound || nonce !== bound.nonce || until !== bound.until) stale();
  delete globalThis.raxForm;
  if (
    bound.phase !== step ||
    bound.form !== form ||
    signature !== bound.signature ||
    controls.some((el, i) => el !== bound.controls[i]) ||
    !Array.isArray(values) ||
    values.length !== fields.length ||
    !values.some((v) => v.trim()) ||
    values.some(
      (v, i) =>
        typeof v !== 'string' ||
        v.length > 2000 ||
        invalid.test(v) ||
        (fields[i].type === 'text' && v.includes('\n')) ||
        (fields[i].maxLength >= 0 && v.length > fields[i].maxLength),
    )
  )
    stale();
  if (step === 'fill') {
    if (fields.some((el) => el.value !== '')) stale();
    // Only plain native fields. Do not fire synthetic input/change/submit events.
    fields.forEach((el, i) => {
      el.value = values[i];
    });
    globalThis.raxForm = { ...bound, phase: 'submit' };
    return { filled: true, valid: fields.every((el) => el.validity.valid) };
  }
  if (
    step !== 'submit' ||
    !button ||
    attr('method')?.toLowerCase() !== 'post' ||
    attr('novalidate') !== null ||
    fields.some((el, i) => el.value !== values[i] || !el.validity.valid)
  )
    stale();
  HTMLFormElement.prototype.requestSubmit.call(form, button);
  return { requested: true };
}
// Popup memory is the authority. No worker, persistence, implicit retry or
// site-controlled button can advance the preview to the next stage.
const start = $('#form-open');
const panel = $('#form-panel');
const info = $('#form-info');
const instruction = $('#instruction');
const plan = $('#plan');
const fill = $('#fill');
const confirmBox = $('#confirm');
const submitForm = $('#submit-form');
const nonce = crypto.randomUUID();
let sourceId, documentId, connection, schema, inputs, frozen, timer;
let phase = 'idle';
start.textContent = t('填写表单', 'フォーム入力', 'Fill a form');
$('#instruction-label').textContent = t(
  '给 Leader 的指令（不要包含密钥）',
  '依頼内容（機密情報を除く）',
  'Instructions · exclude secrets',
);
plan.textContent = t(
  '生成填写方案 · 1 次',
  '入力案を作る · 1回分',
  'Draft values · 1 request',
);
fill.textContent = t(
  '确认填写到当前网页',
  'このページに入力する',
  'Confirm filling this page',
);
$('#confirm-label span').textContent = t(
  ' 我已核对目标和全部内容',
  ' 送信先と全項目を確認しました',
  ' I reviewed the destination and all values',
);
const failed = t(
  '未能完成。检查网站状态；请勿重复提交。重新打开 Console 网页任务后再试。',
  '処理を確認できません。サイトで状態を確認し、二重送信を避けてください。',
  'Not confirmed. Check the site before retrying. Do not submit twice.',
);
function finish(message) {
  phase = 'closed';
  clearTimeout(timer);
  frozen = undefined;
  panel.hidden = true;
  $('#fields').replaceChildren();
  instruction.value = '';
  feedback.textContent = message;
}
function ensure(ok) {
  if (!ok || phase === 'closed' || Date.now() >= connection.until)
    throw new Error();
}
async function execute(step, values = []) {
  if (step !== 'inspect') {
    const approval = await chrome.tabs.sendMessage(
      connection.id,
      { type: step, ticket: connection.ticket },
      { frameId: 0 },
    );
    ensure(approval?.allowed);
  }
  const [active] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  ensure(active?.id === sourceId);
  const [frame] = await chrome.scripting.executeScript({
    target: {
      tabId: sourceId,
      ...(documentId ? { documentIds: [documentId] } : {}),
    },
    func: operate,
    args: [step, nonce, connection.until, values],
  });
  ensure(
    frame?.frameId === 0 &&
      frame.documentId &&
      (!documentId || frame.documentId === documentId) &&
      frame.result,
  );
  documentId = frame.documentId;
  return frame.result;
}
function onAction(element, stage, run) {
  element.onclick = async (event) => {
    if (!event.isTrusted || phase !== stage || element.disabled) return;
    phase = 'busy';
    element.disabled = true;
    try {
      await run();
    } catch {
      finish(failed);
    }
  };
}
onAction(start, 'idle', async () => {
  $('#actions').hidden = true;
  $('#hint').hidden = true;
  feedback.textContent = '';
  connection = await locate();
  if (!connection?.forms || !Number.isSafeInteger(connection.until))
    return finish(missing);
  timer = setTimeout(
    () => finish(failed),
    Math.max(0, connection.until - Date.now()),
  );
  const [active] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  sourceId = active.id;
  try {
    schema = await execute('inspect');
  } catch {
    return finish(
      t(
        '仅支持单个、空白的普通 HTTPS 文本表单。请在网站上手动操作。',
        '空の単一テキストフォームのみ対応です。このページでは手動で操作してください。',
        'Only a single empty HTTPS text form is supported. Complete this page manually.',
      ),
    );
  }
  $('#title').textContent = start.textContent;
  $('#destination').textContent = schema.destination;
  info.textContent = t(
    '仅将以下字段名和指令交给 Leader，不会读取已填内容。请保持扩展打开。',
    '下記の項目名と依頼文のみを共有します。拡張を開いたままお待ちください。',
    'Only these labels and your instructions go to Leader. Keep this popup open.',
  );
  for (const label of schema.labels) {
    const p = document.createElement('p');
    p.textContent = '· ' + label;
    $('#fields').append(p);
  }
  panel.hidden = false;
  phase = 'ready';
  instruction.focus();
});
onAction(plan, 'ready', async () => {
  if (!instruction.value.trim()) {
    phase = 'ready';
    plan.disabled = false;
    instruction.focus();
    return;
  }
  instruction.readOnly = true;
  const current = await locate();
  ensure(current?.id === connection.id && current.ticket === connection.ticket);
  info.textContent = t(
    '正在生成，尚未填写…',
    '入力案を作成中…',
    'Drafting. Nothing filled yet…',
  );
  const response = await chrome.tabs.sendMessage(
    connection.id,
    {
      type: 'plan',
      ticket: connection.ticket,
      instruction: instruction.value.trim(),
      labels: schema.labels,
    },
    { frameId: 0 },
  );
  ensure(typeof response?.text === 'string' && response.text.length <= 16000);
  const draft = JSON.parse(
    response.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'),
  );
  ensure(
    Array.isArray(draft) &&
      draft.length === schema.labels.length &&
      draft.every((value) => typeof value === 'string' && value.length <= 2000),
  );
  $('#fields').replaceChildren();
  inputs = draft.map((value, index) => {
    const label = document.createElement('label');
    label.textContent = schema.labels[index] + ' · ' + schema.names[index];
    const field = document.createElement('textarea');
    field.value = value;
    field.maxLength = 2000;
    field.autocomplete = 'off';
    field.spellcheck = false;
    label.append(field);
    $('#fields').append(label);
    return field;
  });
  info.textContent = t(
    '核对并编辑。填写后网站可读取或自动保存这些文字。',
    '内容を修正できます。入力後はサイトが読み取り・自動保存する場合があります。',
    'Review and edit. The site may read or autosave values once filled.',
  );
  instruction.hidden = plan.hidden = $('#instruction-label').hidden = true;
  fill.hidden = false;
  phase = 'draft';
});
onAction(fill, 'draft', async () => {
  frozen = inputs.map((input) => {
    input.readOnly = true;
    return input.value;
  });
  const outcome = await execute('fill', frozen);
  ensure(outcome.filled);
  if (!schema.canSubmit || !outcome.valid)
    return finish(
      t(
        '已填写，尚未提交。请在原网页核对并完成。',
        '入力済み・未送信です。サイトでご確認ください。',
        'Filled, not submitted. Review and finish on the site.',
      ),
    );
  fill.hidden = true;
  info.textContent = t(
    '已填写，未提交。关闭扩展将保留填写内容。',
    '入力済み・未送信です。閉じても入力内容は残ります。',
    'Filled, not submitted. Closing leaves the values on the site.',
  );
  submitForm.textContent =
    t('确认提交一次', '確認して一度だけ送信', 'Confirm submission once') +
    ' · ' +
    schema.caption;
  $('#confirm-label').hidden = submitForm.hidden = false;
  confirmBox.checked = false;
  phase = 'filled';
  confirmBox.onchange = (event) => {
    if (event.isTrusted && phase === 'filled')
      submitForm.disabled = !confirmBox.checked;
  };
});
onAction(submitForm, 'filled', async () => {
  ensure(confirmBox.checked);
  confirmBox.disabled = true;
  ensure((await execute('submit', frozen)).requested);
  finish(
    t(
      '已请求提交。请在原网页确认结果，勿重复提交。',
      '送信を要求しました。サイトで結果をご確認ください。',
      'Submission requested. Check the site for the result before retrying.',
    ),
  );
});
