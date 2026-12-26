import { languagePicker, translateShell, tr } from './office-locale.js';
const login = '/console/login?product=office';
const register = '/console/register?product=office';
const workspace = '/console/office?product=office';

const errors = {
  invalid_credentials:
    'メールアドレスとパスワードを確認してください。登録直後の場合は先にメールを確認してください。',
  registration_closed: '現在、新規申込みを受け付けていません。',
  email_delivery_failed:
    'アカウントは作成されましたが、メールを送れませんでした。確認メールを再送してください。',
  rate_limit_exceeded:
    '操作が集中しています。少し時間をおいて再度お試しください。',
  token_invalid:
    'リンクが無効か、期限が切れています。新しいリンクを発行してください。',
};

const emailField =
  '<label>メールアドレス<input name="email" type="email" autocomplete="email" required /></label>';
const passwordField =
  '<label>パスワード<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required /><small>12文字以上</small></label>';

/** Keep the ordinary Office onboarding separate from developer API-key management. */
export async function showOfficeEntry(app, request, saveSession) {
  const query = new URLSearchParams(location.search);
  const historyView = query.get('view') === 'history';
  const signedInDestination = historyView
    ? workspace + '&view=history'
    : workspace;
  const token = query.get('token');
  const path = location.pathname;
  document.documentElement.lang = 'ja';
  document.title = 'RAX AI Office · お客様ページ';

  function view(title, copy, content, footer = '') {
    app.innerHTML = `
      <div class="auth-shell"><aside class="auth-story">
        <a class="brand" href="/ai-office"><span class="logo" aria-hidden="true">R</span><span>RAX AI Office</span></a>
        <div class="story-copy"><p>お問い合わせ対応</p><h1>いつもの仕事を、ひとつずつ。</h1><p>返信案づくりをリーダーに依頼し、最後はご自身で確認できます。</p></div>
        <p class="story-foot">RAX Digital</p>
      </aside><main class="auth-main"><section class="card" aria-labelledby="office-entry-title">
        <p class="eyebrow">RAX AI Office</p><h2 id="office-entry-title" tabindex="-1">${title}</h2>
        <p class="sub">${copy}</p>${content}<p class="form-status" id="office-entry-status" role="status" tabindex="-1"></p>${footer}
      </section></main></div>`;
    translateShell(app);
    if (!token) languagePicker(app.querySelector('.card'));
    if (document.activeElement !== document.body)
      app.querySelector('#office-entry-title').focus({ preventScroll: true });
  }

  function status(message, failed = false) {
    const output = app.querySelector('#office-entry-status');
    output.textContent = tr(message);
    output.classList.toggle('error', failed);
    if (failed) output.focus();
  }

  function post(url, body, mutation = false) {
    return request(`${url}?product=office`, {
      method: 'POST',
      mutation,
      body: JSON.stringify(body),
    });
  }

  function form(fields, button, handler) {
    const entry = app.querySelector('#office-entry-form');
    if (!entry) return;
    entry.innerHTML = `${fields}<button type="submit" class="button">${button}</button>`;
    translateShell(entry);
    entry.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = entry.querySelector('button');
      if (submit.disabled) return;
      submit.disabled = true;
      status('処理中…');
      try {
        await handler(Object.fromEntries(new FormData(entry)));
      } catch (error) {
        status(
          errors[error.code] ||
            '処理できませんでした。少し時間をおいて再度お試しください。',
          true,
        );
      } finally {
        submit.disabled = false;
      }
    });
  }

  function loginView() {
    view(
      'ログイン',
      '確認済みのメールアドレスでログインしてください。',
      '<form id="office-entry-form" class="form"></form>',
      `<p class="switch"><a href="${register}">新規登録</a> · <a href="${login}&mode=resend">確認メールを再送</a> · <a href="${login}&mode=recover">パスワードを忘れた</a></p>`,
    );
    form(
      `${emailField}<label>パスワード<input name="password" type="password" autocomplete="current-password" required /></label>`,
      'ログイン',
      async ({ email, password }) => {
        const result = await post('/console/api/login', { email, password });
        saveSession(result.csrf_token);
        location.replace(signedInDestination);
      },
    );
  }

  if (path === '/console/office') {
    try {
      await request('/console/api/session');
    } catch (error) {
      if (error.status === 401) {
        history.replaceState(
          {},
          '',
          historyView ? login + '&view=history' : login,
        );
        return loginView();
      }
      view(
        'オフィスを開けませんでした',
        '通信状況を確認してからお試しください。',
        `<a class="button" href="${workspace}">もう一度試す</a>`,
      );
      return;
    }
    const { showOffice } = await import('./office.js');
    return showOffice(app, request, {
      onLogout: async () => {
        try {
          await post('/console/api/logout', {}, true);
        } finally {
          saveSession('');
          location.replace(login);
        }
      },
    });
  }

  if (path === '/console/register') {
    view(
      'トライアルを申し込む',
      'メール確認後に運営が審査します。無料トライアルにクレジットカードは不要です。',
      '<form id="office-entry-form" class="form"></form>',
      `<p class="switch">登録済みの方は <a href="${login}">ログイン</a></p>`,
    );
    form(
      `<label>お名前<input name="display_name" maxlength="100" autocomplete="name" required /></label>
      <label>会社・チーム名（任意）<input name="organization_name" maxlength="160" autocomplete="organization" /></label>
      ${emailField}${passwordField}<label class="check"><input type="checkbox" name="accepted_terms" required /><span><a href="/legal/service" target="_blank" rel="noreferrer">利用条件</a>と<a href="/legal/privacy" target="_blank" rel="noreferrer">プライバシー通知</a>を確認しました。</span></label>`,
      '確認メールを送る',
      async (data) => {
        await post('/console/api/register', {
          email: data.email,
          display_name: data.display_name,
          password: data.password,
          organization_name: data.organization_name.trim() || data.display_name,
          accepted_terms: data.accepted_terms === 'on',
        });
        view(
          '確認メールをご確認ください',
          'メール内のリンクで確認すると、審査状況を確認できます。',
          `<a class="button" href="${login}">ログインへ</a>`,
          `<p class="switch">見つからない場合は迷惑メールを確認するか、<a href="${login}&mode=resend">再送</a>してください。</p>`,
        );
      },
    );
    return;
  }

  if (path === '/console/verify') {
    history.replaceState({}, '', '/console/verify?product=office');
    view('メールアドレスを確認', 'しばらくお待ちください。', '');
    try {
      if (!token) throw Object.assign(new Error(), { code: 'token_invalid' });
      await post('/console/api/verification/confirm', { token });
      view(
        'メール確認が完了しました',
        'ログインすると、トライアルの審査状況を確認できます。',
        `<a class="button" href="${login}">ログインへ</a>`,
      );
    } catch (error) {
      view(
        'メールを確認できませんでした',
        errors[error.code] || '通信状況を確認してから再度お試しください。',
        `<a class="button" href="${login}&mode=resend">確認メールを再送</a>`,
      );
    }
    return;
  }

  if (path === '/console/reset-password') {
    history.replaceState({}, '', '/console/reset-password?product=office');
    if (!token) {
      view(
        '再設定リンクが見つかりません',
        '新しい再設定リンクを発行してください。',
        `<a class="button" href="${login}&mode=recover">再設定メールを送る</a>`,
      );
      return;
    }
    view(
      'パスワードの再設定',
      '新しいパスワードを入力してください。',
      '<form id="office-entry-form" class="form"></form>',
    );
    form(passwordField, 'パスワードを変更', async ({ password }) => {
      await post('/console/api/password-reset/confirm', { token, password });
      view(
        'パスワードを変更しました',
        '新しいパスワードでログインできます。',
        `<a class="button" href="${login}">ログインへ</a>`,
      );
    });
    return;
  }

  if (query.get('mode') === 'resend' || query.get('mode') === 'recover') {
    const reset = query.get('mode') === 'recover';
    view(
      reset ? 'パスワードを再設定' : '確認メールを再送',
      '登録したメールアドレスを入力してください。',
      '<form id="office-entry-form" class="form"></form>',
      `<p class="switch"><a href="${login}">ログインに戻る</a></p>`,
    );
    form(emailField, 'メールを送る', async ({ email }) => {
      await post(
        reset
          ? '/console/api/password-reset/request'
          : '/console/api/verification/resend',
        { email },
      );
      status('対象のアカウントがある場合は、メールを送信します。');
    });
    return;
  }
  return loginView();
}
