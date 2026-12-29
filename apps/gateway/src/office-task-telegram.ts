import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import type { OfficeTaskNotifier } from '@rax-digital/application';

const executable = fileURLToPath(
  new URL('./office-task-telegram-child.js', import.meta.url),
);

/** Telegram places its credential in the path. Use a minimal child process
 * environment rather than an instrumented HTTP client in the Gateway. */
export function createOfficeTaskTelegramNotifier(
  origin: string,
  botToken: string,
): OfficeTaskNotifier {
  const send = telegramDelivery(origin, botToken, 'tasks');
  return {
    send: (attempt, signal) => send(attempt.chatId, attempt.outcome, signal),
  };
}
export function createMailNotifier(origin: string, botToken: string) {
  const send = telegramDelivery(origin, botToken, 'settings');
  return (chatId: number, signal: AbortSignal) => send(chatId, 'mail', signal);
}
function telegramDelivery(
  origin: string,
  botToken: string,
  view: 'tasks' | 'settings',
) {
  const destination = new URL(
    '/console/office?product=office&view=' + view,
    origin,
  );
  if (destination.protocol !== 'https:')
    throw new Error('Invalid Office Telegram origin');
  return (
    chatId: number,
    outcome: 'completed' | 'failed' | 'mail',
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [executable],
        {
          signal,
          encoding: 'utf8',
          timeout: 6_000,
          maxBuffer: 128,
          env: {
            RCG_OFFICE_TASK_TELEGRAM_TOKEN: botToken,
            RCG_OFFICE_TASK_TELEGRAM_LINK: destination.href,
          },
        },
        (error, output) => {
          resolve(!error && output.trim() === 'ok');
        },
      );
      child.stdin?.on('error', () => {
        /* execFile reports failed delivery. */
      });
      child.stdin?.end(JSON.stringify({ chatId, outcome }));
    });
  };
}
