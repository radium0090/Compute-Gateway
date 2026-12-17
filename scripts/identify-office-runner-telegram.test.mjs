import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  findPrivateChatId,
  verifiedTestUsername,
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
});
