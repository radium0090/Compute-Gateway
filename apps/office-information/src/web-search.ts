import { isIP } from 'node:net';

import {
  fetchInformation,
  label,
  list,
  record,
  type InformationFailure,
} from './upstream.js';

export interface SearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

function publicLink(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 2_048) return undefined;
  const url = URL.parse(raw);
  if (
    url?.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes('.') ||
    isIP(url.hostname) !== 0 ||
    /\.(?:localhost|local|internal|test|invalid)$/iu.test(url.hostname)
  )
    return undefined;
  return url.href;
}

/**
 * Retrieve snippets for an explicitly authorized public query. The worker
 * never follows result links or receives a conversation, file, or tool URL.
 */
export async function searchPublicWeb(
  input: unknown,
  options: {
    readonly key?: string;
    readonly signal: AbortSignal;
    readonly fetcher?: typeof fetch;
  },
): Promise<
  | { readonly status: 'ok'; readonly hits: readonly SearchHit[] }
  | InformationFailure
> {
  const { query, language, ...unknownFields } = record(input);
  if (
    Object.keys(unknownFields).length !== 0 ||
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 240 ||
    /[\p{Cc}\p{Cf}]/u.test(query) ||
    (language !== 'ja' && language !== 'en' && language !== 'zh-hans')
  )
    return { status: 'invalid' };
  if (!options.key) return { status: 'disabled' };
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.search = new URLSearchParams({
    q: query.trim(),
    search_lang: language,
    country: 'ALL',
    count: '4',
    safesearch: 'strict',
    text_decorations: 'false',
    result_filter: 'web',
  }).toString();
  const data = await fetchInformation(
    options.fetcher ?? fetch,
    url,
    options.signal,
    {
      'x-subscription-token': options.key,
    },
  );
  if (data === undefined) return { status: 'unavailable' };
  const hits: SearchHit[] = [];
  for (const item of list(record(record(data.json).web).results)) {
    const result = record(item);
    const url = publicLink(result.url);
    const title = label(result.title, 140);
    const snippet = label(result.description, 300);
    if (!url || !title || !snippet || hits.some((entry) => entry.url === url))
      continue;
    hits.push({ url, title, snippet });
    if (hits.length === 4) break;
  }
  return hits.length ? { status: 'ok', hits } : { status: 'no_data' };
}
