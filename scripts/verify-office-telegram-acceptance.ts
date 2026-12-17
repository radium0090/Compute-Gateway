import { postOfficeTaskNotice } from '../apps/gateway/src/office-task-telegram-send.js';

const excludedBot = 'rs_demo_helper_bot';

async function main() {
  if (process.env.RCG_OFFICE_TELEGRAM_ACCEPTANCE !== 'true')
    throw new Error('Set the isolated Telegram acceptance flag explicitly.');
  const token = process.env.RCG_TEST_TELEGRAM_BOT_TOKEN ?? '';
  const expected = (process.env.RCG_TEST_TELEGRAM_BOT_USERNAME ?? '')
    .replace(/^@/u, '')
    .toLowerCase();
  const chatId = Number(process.env.RCG_TEST_TELEGRAM_CHAT_ID);
  const origin = URL.parse(process.env.RCG_TEST_CONSOLE_ORIGIN ?? '');
  if (
    !/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/u.test(token) ||
    !/^[a-z0-9_]{5,32}$/u.test(expected) ||
    expected === excludedBot ||
    !Number.isSafeInteger(chatId) ||
    chatId <= 0 ||
    origin?.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.hostname === 'rax-digital.com' ||
    origin.hostname.endsWith('.rax-digital.com')
  )
    throw new Error(
      'Use only a separate test bot, private chat, and non-production Console link.',
    );

  const verified = await fetch(
    'https://api.telegram.org/bot' + token + '/getMe',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(6_000),
    },
  );
  if (!verified.ok) {
    await verified.body?.cancel();
    throw new Error('Test bot identity check failed.');
  }
  const document: unknown = await verified.json();
  if (
    typeof document !== 'object' ||
    document === null ||
    !('result' in document) ||
    typeof document.result !== 'object' ||
    document.result === null ||
    !('username' in document.result) ||
    typeof document.result.username !== 'string' ||
    document.result.username.toLowerCase() !== expected
  )
    throw new Error('Token does not belong to the specified test bot.');

  const url = new URL('/console/office?product=office&view=tasks', origin);
  for (const outcome of ['completed', 'failed'] as const) {
    const ok = await postOfficeTaskNotice({ chatId, outcome }, token, url.href);
    if (!ok)
      throw new Error('Telegram did not confirm the acceptance notification.');
    process.stdout.write(
      'Telegram accepted synthetic ' + outcome + ' notification.\n',
    );
  }
  process.stdout.write(
    'Check both status-only messages in the test bot’s private chat.\n',
  );
}

void main().catch(() => {
  // Never leak the Bot API URL, token, chat ID, or upstream response.
  process.stderr.write(
    'Isolated Telegram acceptance failed or was not configured.\n',
  );
  process.exitCode = 1;
});
