import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkTelegramPolling,
  describeTelegramUpdates,
  findPrivateChatId,
  verifiedTestUsername,
  waitForPrivateChat,
} from './identify-office-runner-telegram.mjs';

const challenge = 'RAX-test-challenge';
const update = (id, text = challenge, type = 'private', sender = id) => ({
  message: { text, chat: { type, id }, from: { id: sender, is_bot: false } },
});

test('uses a bot username, never a display name or the existing production bot', () => {
  assert.equal(
    verifiedTestUsername({ username: 'rax_testing_bot', is_bot: true }),
    'rax_testing_bot',
  );
  assert.equal(
    verifiedTestUsername({ username: 'Temp test bot 0090', is_bot: true }),
    undefined,
  );
  assert.equal(
    verifiedTestUsername({ username: 'RS_DEMO_HELPER_BOT', is_bot: true }),
    undefined,
  );
});

test('prints only the one privately confirmed numeric recipient', () => {
  const id = 234567;
  assert.equal(
    findPrivateChatId(
      [
        update(42, '/start'),
        update(-7, challenge, 'group'),
        update(95, challenge, 'private', 27),
        update(id),
        update(id),
      ],
      challenge,
    ),
    id,
  );
  assert.equal(
    findPrivateChatId([update(42), update(id)], challenge),
    undefined,
  );
  assert.equal(findPrivateChatId([update(42, '/start')], challenge), undefined);
  assert.equal(
    findPrivateChatId([update(id, ' ' + challenge + '\n')], challenge),
    id,
  );
  assert.equal(
    findPrivateChatId([update(id, '/start ' + challenge)], challenge),
    id,
  );
});

test('diagnostics never return IDs or content, even for an unmatched private message', () => {
  const sample = [
    update(234567, '/start RAX-0123456789abcdef01234567'),
    update(981217, 'private text that must stay local'),
    { edited_message: { chat: { id: 87544 } } },
  ];
  assert.equal(
    describeTelegramUpdates(sample, 3),
    '[diagnostic] pending=3 updates=3 messages=2 private=2 human=2 plainText=2 start=1 rax=1',
  );
});

test('reports a webhook, disabled message delivery, and a full unread queue without changing settings', () => {
  assert.equal(
    checkTelegramPolling({ url: 'https://test.invalid/private' }),
    'webhook',
  );
  assert.equal(
    checkTelegramPolling({ url: '', allowed_updates: ['callback_query'] }),
    'filters',
  );
  assert.equal(
    checkTelegramPolling({ url: '', pending_update_count: 100 }),
    'crowded',
  );
  assert.equal(
    checkTelegramPolling({ url: '', allowed_updates: [] }),
    undefined,
  );
});

test('retries briefly for delayed delivery and returns a specific reason on timeout', async () => {
  let attempts = 0;
  const wait = () => Promise.resolve();
  const id = await waitForPrivateChat(
    challenge,
    () => Promise.resolve(++attempts < 3 ? [] : [update(234567)]),
    wait,
  );
  assert.equal(id, 234567);
  assert.equal(attempts, 3);
  await assert.rejects(
    waitForPrivateChat(challenge, () => Promise.resolve([]), wait),
    { code: 'no_match' },
  );
});
