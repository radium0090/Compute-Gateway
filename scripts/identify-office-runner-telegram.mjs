import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

const productionBot = 'rs_demo_helper_bot';
const botToken = /^\d{5,20}:[A-Za-z0-9_-]{20,100}$/u;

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
      message?.text !== challenge ||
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
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Telegram did not accept the request.');
  }
  const result = await response.json();
  if (result?.ok !== true)
    throw new Error('Telegram did not confirm the request.');
  return result.result;
}

async function main() {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.env.GITHUB_ACTIONS === 'true'
  )
    throw new Error('Run this helper only in a private local terminal.');
  const token = process.env.RCG_TEST_TELEGRAM_BOT_TOKEN ?? '';
  if (!botToken.test(token)) throw new Error('Use the new test Bot Token.');
  const username = verifiedTestUsername(await telegramRead(token, 'getMe', {}));
  if (!username)
    throw new Error('The credential must belong to a separate test bot.');
  const challenge = 'RAX-' + randomBytes(12).toString('hex');
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    process.stdout.write(
      `Send exactly this message to @${username} in a private Telegram chat:\n${challenge}\n`,
    );
    await prompt.question('After sending it, press Enter here: ');
  } finally {
    prompt.close();
  }
  // No offset or webhook change; display only the uniquely confirmed private ID.
  const updates = await telegramRead(token, 'getUpdates', {
    timeout: 0,
    limit: 100,
  });
  const id = findPrivateChatId(updates, challenge);
  if (id === undefined)
    throw new Error('No unique private challenge message found.');
  process.stdout.write(
    `\nTest Bot username: ${username}\nPrivate chat ID: ${id}\n`,
  );
}

if (import.meta.main) {
  void main().catch(() => {
    // An upstream error/URL can contain the bot token. Never print it.
    process.stderr.write(
      'Could not verify the private test chat. Check the new bot, send the exact challenge, and make sure it has no webhook.\n',
    );
    process.exitCode = 1;
  });
}
