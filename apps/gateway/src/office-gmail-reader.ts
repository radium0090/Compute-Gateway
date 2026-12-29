import type { GmailReader, MailPreview } from '@rax-digital/application';
import { readJsonBounded } from './bounded-json.js';

const endpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const object = (item: unknown): item is Record<string, unknown> =>
  typeof item === 'object' && item !== null && !Array.isArray(item);

function headers(item: unknown): MailPreview {
  if (
    !object(item) ||
    !object(item.payload) ||
    !Array.isArray(item.payload.headers)
  )
    throw new Error('Invalid header response');
  const entries: unknown[] = item.payload.headers;
  function value(name: string) {
    const header = entries.find(
      (h) =>
        object(h) &&
        typeof h.name === 'string' &&
        h.name.toLowerCase() === name,
    );
    return object(header) && typeof header.value === 'string'
      ? header.value
          .replace(/[\r\n\u202a-\u202e\u2066-\u2069]/gu, ' ')
          .slice(0, 320)
      : '';
  }
  return {
    from: value('from'),
    subject: value('subject'),
    date: value('date'),
  };
}

/** One explicit query, one page. Never fetch bodies, snippets or attachments. */
export function gmailReader(transport: typeof fetch = fetch): GmailReader {
  function client(token: string, query: string, signal: AbortSignal) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    async function get(url: URL) {
      const response = await transport(url, {
        headers: { authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: deadline,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Gmail request failed');
      }
      return readJsonBounded(response, 32768);
    }
    async function ids() {
      const url = new URL(endpoint);
      url.search = new URLSearchParams({
        q: query,
        maxResults: '5',
        fields: 'messages(id)',
      }).toString();
      const list = await get(url);
      if (!object(list)) throw new Error();
      if (list.messages === undefined) return [];
      if (!Array.isArray(list.messages) || list.messages.length > 5)
        throw new Error();
      return list.messages.map((row: unknown) => {
        if (
          !object(row) ||
          typeof row.id !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/u.test(row.id)
        )
          throw new Error();
        return row.id;
      });
    }
    return { ids, get };
  }
  return {
    async matches(token, query, signal) {
      try {
        return await client(token, query, signal).ids();
      } catch {
        throw new Error('Gmail search unavailable');
      }
    },
    async preview(token, query, signal) {
      try {
        const search = client(token, query, signal);
        const ids = await search.ids();
        return await Promise.all(
          ids.map(async (id) => {
            const message = new URL(endpoint + '/' + id);
            message.searchParams.set('format', 'metadata');
            message.searchParams.set('fields', 'payload(headers(name,value))');
            for (const name of ['From', 'Subject', 'Date'])
              message.searchParams.append('metadataHeaders', name);
            return headers(await search.get(message));
          }),
        );
      } catch {
        throw new Error('Gmail preview unavailable');
      }
    },
  };
}
