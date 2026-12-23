import { postOfficeTaskNotice } from './office-task-telegram-send.js';

try {
  let body = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    if (typeof chunk !== 'string' || body.length + chunk.length > 256)
      throw new Error('Invalid notice input');
    body += chunk;
  }
  const notice: unknown = JSON.parse(body);
  const token = process.env.RCG_OFFICE_TASK_TELEGRAM_TOKEN;
  const link = process.env.RCG_OFFICE_TASK_TELEGRAM_LINK;
  if (
    token !== undefined &&
    link !== undefined &&
    (await postOfficeTaskNotice(notice, token, link))
  )
    process.stdout.write('ok\n');
} catch {
  // An unconfirmed attempt is not retried. The Console remains authoritative.
}
