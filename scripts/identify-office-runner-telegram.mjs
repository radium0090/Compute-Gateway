import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const productionBot = 'rs_demo_helper_bot';
const botToken = /^\d{5,20}:[A-Za-z0-9_-]{20,100}$/u;
const reasons = Object.freeze({
  terminal: 'Run this helper in your private local terminal.',
  token: 'The test Bot Token is missing or invalid.',
  bot: 'The credential must belong to a separate test bot.',
  webhook:
    'A webhook is configured on this test bot. The helper has not changed it.',
  filters: 'The test bot is configured not to receive ordinary messages.',
  busy: 'Telegram reports a conflicting update reader. Close other polling tools for this test bot before retrying.',
  rate: 'Telegram is rate-limiting requests. Wait a minute and retry.',
  transport:
    'Could not reach the Telegram Bot API. Check your connection and retry.',
  reply:
    'Telegram returned an unexpected response. No private ID was displayed.',
  crowded:
    'The test bot has at least 100 pending updates. The helper did not discard any updates.',
  no_match:
    'No matching private message arrived. Send the new RAX message as plain text to the bot, wait for its send checkmark, then press Enter.',
});

class ChatCheckError extends Error {
  constructor(code) {
    super(reasons[code]);
    this.code = code;
  }
}

export function verifiedTestUsername(result) {
  const username = result?.username;
  if (
    result?.is_bot !== true ||
    typeof username !== 'string' ||
    !/^[a-z0-9_]{5,32}$/iu.test(username) ||
    username.toLowerCase() === productionBot
  )
    return undefined;
  return username;
}

export function findPrivateChatId(updates, challenge) {
  if (!Array.isArray(updates) || typeof challenge !== 'string' || !challenge)
    return undefined;
  const matching = new Set();
  for (const entry of updates) {
    const message = entry?.message;
    const chat = message?.chat;
    if (
      typeof message?.text !== 'string' ||
      message.text.trim() !== challenge ||
      chat?.type !== 'private' ||
      !Number.isSafeInteger(chat.id) ||
      chat.id <= 0 ||
      message.from?.is_bot !== false ||
      message.from.id !== chat.id
    )
      continue;
    matching.add(chat.id);
  }
  return matching.size === 1 ? [...matching][0] : undefined;
}

export function checkTelegramPolling(info) {
  if (typeof info?.url !== 'string') return 'reply';
  if (info.url !== '') return 'webhook';
  if (
    Array.isArray(info.allowed_updates) &&
    info.allowed_updates.length > 0 &&
    !info.allowed_updates.includes('message')
  )
    return 'filters';
  if (
    Number.isSafeInteger(info.pending_update_count) &&
    info.pending_update_count >= 100
  )
    return 'crowded';
  return undefined;
}

export async function waitForPrivateChat(
  challenge,
  readUpdates,
  pause = delay,
) {
  // A Telegram client can show the message before it reaches the update queue.
  // This bounded retry neither advances the offset nor changes allowed_updates.
  for (let attempt = 0; attempt < 6; attempt++) {
    const updates = await readUpdates();
    if (!Array.isArray(updates)) throw new ChatCheckError('reply');
    const id = findPrivateChatId(updates, challenge);
    if (id !== undefined) return id;
    if (attempt < 5) await pause(1_500);
  }
  throw new ChatCheckError('no_match');
}

async function telegramRead(token, method, args) {
  const response = await fetch(
    'https://api.telegram.org/bot' + token + '/' + method,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(args),
    },
  ).catch(() => {
    throw new ChatCheckError('transport');
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 404)
      throw new ChatCheckError('token');
    if (response.status === 409) throw new ChatCheckError('busy');
    if (response.status === 429) throw new ChatCheckError('rate');
    throw new ChatCheckError('reply');
  }
  const result = await response.json();
  if (result?.ok !== true) throw new ChatCheckError('reply');
  return result.result;
}

async function main() {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.env.GITHUB_ACTIONS === 'true'
  )
    throw new ChatCheckError('terminal');
  const token = process.env.RCG_TEST_TELEGRAM_BOT_TOKEN ?? '';
  if (!botToken.test(token)) throw new ChatCheckError('token');
  const username = verifiedTestUsername(await telegramRead(token, 'getMe', {}));
  if (!username) throw new ChatCheckError('bot');
  const problem = checkTelegramPolling(
    await telegramRead(token, 'getWebhookInfo', {}),
  );
  if (problem) throw new ChatCheckError(problem);
  const challenge = 'RAX-' + randomBytes(12).toString('hex');
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    process.stdout.write(
      `Send exactly this message to @${username} in a private Telegram chat:\n${challenge}\n`,
    );
    await prompt.question(
      'After it shows a send checkmark in Telegram, press Enter here: ',
    );
  } finally {
    prompt.close();
  }
  // No offset or webhook change; display only the uniquely confirmed private ID.
  const id = await waitForPrivateChat(challenge, () =>
    telegramRead(token, 'getUpdates', { timeout: 0, limit: 100 }),
  );
  process.stdout.write(
    `\nTest Bot username: ${username}\nPrivate chat ID: ${id}\n`,
  );
}

if (import.meta.main) {
  void main().catch((error) => {
    // An upstream error/URL can contain the bot token. Never print it.
    const code = error instanceof ChatCheckError ? error.code : 'reply';
    process.stderr.write(`[${code}] ${reasons[code]}\n`);
    process.exitCode = 1;
  });
}
