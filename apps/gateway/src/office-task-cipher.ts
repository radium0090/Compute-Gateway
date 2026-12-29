import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { OfficeTaskCipher } from '@rax-digital/application';

const version = 1;
const nonceSize = 12;
const tagSize = 16;
const headerSize = 1 + nonceSize + tagSize;

/** Use an independent operator-held 256-bit key. Changing it without
 * migrating rows intentionally prevents existing tasks from being read. */
export function createOfficeTaskCipher(
  encodedKey: string,
  namespace:
    | 'rax-office-task'
    | 'rax-office-chat'
    | 'rax-office-mail-watch'
    | 'rax-office-gmail' = 'rax-office-task',
): OfficeTaskCipher {
  const key = Buffer.from(encodedKey, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encodedKey)
    throw new Error('Invalid Office task encryption key');
  const aad = (tenant: string, id: string, purpose: string) =>
    Buffer.from(JSON.stringify([namespace, version, tenant, id, purpose]));
  return {
    seal(tenant, id, purpose, text) {
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(tenant, id, purpose));
      const ciphertext = Buffer.concat([
        cipher.update(text, 'utf8'),
        cipher.final(),
      ]);
      return Buffer.concat([
        Buffer.from([version]),
        nonce,
        cipher.getAuthTag(),
        ciphertext,
      ]);
    },
    open(tenant, id, purpose, sealed) {
      if (sealed.length < headerSize + 1 || sealed[0] !== version)
        throw new Error('Invalid sealed Office task');
      const data = Buffer.from(sealed);
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        data.subarray(1, 1 + nonceSize),
      );
      decipher.setAAD(aad(tenant, id, purpose));
      decipher.setAuthTag(data.subarray(1 + nonceSize, headerSize));
      return Buffer.concat([
        decipher.update(data.subarray(headerSize)),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}
