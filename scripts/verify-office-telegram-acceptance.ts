import { postOfficeTaskNotice } from '../apps/gateway/src/office-task-telegram-send.js';

const excludedBot = 'rs_demo_helper_bot';

type FailureStage =
  | 'disabled'
  | 'invalid_token_format'
  | 'invalid_test_bot_name'
  | 'invalid_private_chat_id'
  | 'invalid_test_origin'
  | 'bot_identity_network'
  | 'bot_identity_http'
  | 'bot_identity_mismatch'
  | 'send_completed'
  | 'send_failed';

class CheckFailed extends Error {
  constructor(
    readonly stage: FailureStage,
    readonly status?: number,
  ) {
    super('Telegram acceptance check failed');
  }
}

async function main() {
  if (process.env.RCG_OFFICE_TELEGRAM_ACCEPTANCE !== 'true')
    throw new CheckFailed('disabled');
  const token = process.env.RCG_TEST_TELEGRAM_BOT_TOKEN ?? '';
  const expected = (process.env.RCG_TEST_TELEGRAM_BOT_USERNAME ?? '')
    .replace(/^@/u, '')
    .toLowerCase();
  const chatId = Number(process.env.RCG_TEST_TELEGRAM_CHAT_ID);
  const origin = URL.parse(process.env.RCG_TEST_CONSOLE_ORIGIN ?? '');
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/u.test(token))
    throw new CheckFailed('invalid_token_format');
  if (!/^[a-z0-9_]{5,32}$/u.test(expected) || expected === excludedBot)
    throw new CheckFailed('invalid_test_bot_name');
  if (!Number.isSafeInteger(chatId) || chatId <= 0)
    throw new CheckFailed('invalid_private_chat_id');
  if (
    origin?.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.hostname === 'rax-digital.com' ||
    origin.hostname.endsWith('.rax-digital.com')
  )
    throw new CheckFailed('invalid_test_origin');

  const verified = await fetch(
    'https://api.telegram.org/bot' + token + '/getMe',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(6_000),
    },
  ).catch(() => {
    throw new CheckFailed('bot_identity_network');
  });
  if (!verified.ok) {
    await verified.body?.cancel();
    throw new CheckFailed('bot_identity_http', verified.status);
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
    throw new CheckFailed('bot_identity_mismatch');

  const url = new URL('/console/office?product=office&view=tasks', origin);
  for (const outcome of ['completed', 'failed'] as const) {
    let status: number | undefined;
    const ok = await postOfficeTaskNotice(
      { chatId, outcome },
      token,
      url.href,
      async (...args) => {
        const response = await fetch(...args);
        status = response.status;
        return response;
      },
    );
    if (!ok)
      throw new CheckFailed(
        outcome === 'completed' ? 'send_completed' : 'send_failed',
        status,
      );
    process.stdout.write(
      'Telegram accepted synthetic ' + outcome + ' notification.\n',
    );
  }
  process.stdout.write(
    'Check both status-only messages in the test bot’s private chat.\n',
  );
}

void main().catch((error: unknown) => {
  // Never report arbitrary error text, the Bot API URL, or the response body.
  const diagnostic =
    error instanceof CheckFailed
      ? error.stage +
        (error.status === undefined
          ? ''
          : ' (HTTP ' + String(error.status) + ')')
      : 'unexpected_error';
  process.stderr.write(
    'Isolated Telegram acceptance failed: ' + diagnostic + '\n',
  );
  process.exitCode = 1;
});
