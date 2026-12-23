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
  const destination = new URL(
    '/console/office?product=office&view=tasks',
    origin,
  );
  if (destination.protocol !== 'https:')
    throw new Error('Invalid Office Telegram origin');
  return {
    send(attempt, signal) {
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
        child.stdin?.end(
          JSON.stringify({ chatId: attempt.chatId, outcome: attempt.outcome }),
        );
      });
    },
  };
}
