import type { TenantId } from '@rax-digital/domain';

type Location = 'osaka' | 'tokyo';
type Day = 'today' | 'tomorrow';
type Language = 'ja' | 'zh-hans' | 'en';

export type OfficePublicRequest =
  | {
      readonly name: 'weather_forecast';
      readonly args: { readonly location: Location; readonly day: Day };
    }
  | {
      readonly name: 'web_search';
      readonly args: { readonly query: string; readonly language: Language };
    };

export interface OfficePublicSource {
  readonly title: string;
  readonly url: string;
}

export interface OfficePublicReply {
  readonly status: 'answered';
  readonly text: string;
  readonly sources?: readonly OfficePublicSource[];
}

export interface OfficePublicInformation {
  readonly webSearchEnabled: boolean;
  lookup(
    input: OfficePublicRequest,
    language: Language,
    signal: AbortSignal,
  ): Promise<OfficePublicReply>;
}

interface Turn {
  readonly role: 'member' | 'leader';
  readonly text: string;
}

function simplified(text: string) {
  const normalized = text.normalize('NFKC').trim();
  let end = normalized.length;
  while (end > 0 && '?!。'.includes(normalized.charAt(end - 1))) end--;
  return normalized.slice(0, end).trimEnd();
}

function explicitPublicQuery(text: string) {
  for (const cue of [
    '联网搜索',
    '搜索公开资料',
    'ウェブで検索',
    'search the web for',
  ]) {
    if (!text.toLowerCase().startsWith(cue)) continue;
    const rest = text.slice(cue.length);
    const first = rest.charAt(0);
    if (first !== ':' && first !== ' ' && first !== '\t') continue;
    const words = rest.trimStart();
    return (words.startsWith(':') ? words.slice(1) : words).trim();
  }
  return undefined;
}

function findLocation(text: string): Location | undefined {
  const osaka = /大阪|\bosaka\b/iu.test(text);
  const tokyo = /东京|東京|\btokyo\b/iu.test(text);
  return osaka === tokyo ? undefined : osaka ? 'osaka' : 'tokyo';
}

// Only compact, direct weather questions can send a typed location to the
// worker. A translation, writing task, or quoted tool instruction cannot.
function weatherQuestion(text: string) {
  return (
    /^(?:请(?:帮我)?|帮我)?\s*(?:查(?:一下)?\s*)?(?:(?:大阪|东京|東京)(?:府|市|都)?(?:的)?\s*)?(?:(?:今天|今日|明天)(?:的)?\s*)?(?:天气(?:预报)?|天氣(?:預報)?|会下雨吗|有雨吗)(?:怎么样)?$/u.test(
      text,
    ) ||
    /^(?:(?:大阪|東京)(?:府|市|都)?の?)?(?:(?:今日|明日)の?)?(?:天気(?:予報)?|雨は降りますか)(?:を教えて)?$/u.test(
      text,
    ) ||
    /^(?:what(?:'s| is) the |show me the )?(?:weather(?: forecast)?|will it rain)(?: (?:in|for) (?:osaka|tokyo))?(?: today| tomorrow)?$/iu.test(
      text,
    )
  );
}

function explicitDay(text: string): Day | undefined {
  if (/明天|明日|\btomorrow\b/iu.test(text)) return 'tomorrow';
  if (/今天|今日|\btoday\b/iu.test(text)) return 'today';
  return undefined;
}

function inputLanguage(text: string): Language {
  return /[\p{Script=Hiragana}\p{Script=Katakana}]|^(?:今日|明日)の/u.test(text)
    ? 'ja'
    : /\p{Script=Han}/u.test(text)
      ? 'zh-hans'
      : 'en';
}

type Plan =
  | { readonly type: 'reply'; readonly reply: OfficePublicReply }
  | {
      readonly type: 'lookup';
      readonly request: OfficePublicRequest;
      readonly language: Language;
    };

/** The initial planner grants no capabilities: it selects a fixed read-only
 * operation from an explicit question and uses only nearby user turns. */
export function planOfficePublicLookup(
  message: string,
  history: readonly Turn[],
  allowSearch: boolean,
): Plan | undefined {
  const current = simplified(message);
  const previous = history
    .filter(({ role }) => role === 'member')
    .map(({ text }) => simplified(text));
  const last = previous.at(-1) ?? '';
  const followUp =
    /^(?:今天(?:的|呢)?|明天(?:的|呢)?|(?:今日|明日)(?:の|は)|(?:and )?(?:today|tomorrow))$/iu;
  let reference = last;
  if (followUp.test(last)) reference = previous.at(-2) ?? '';

  if (
    weatherQuestion(current) ||
    (followUp.test(current) && weatherQuestion(reference))
  ) {
    const language = inputLanguage(current);
    const location =
      findLocation(current) ??
      (weatherQuestion(reference) ? findLocation(reference) : undefined);
    if (!location)
      return {
        type: 'reply',
        reply: {
          status: 'answered',
          text: {
            'zh-hans': '想查哪个城市？目前实时预报支持大阪和东京。',
            ja: 'どの地域の天気ですか？現在は大阪と東京の予報を確認できます。',
            en: 'Which city? Live forecasts currently cover Osaka and Tokyo.',
          }[language],
        },
      };
    return {
      type: 'lookup',
      request: {
        name: 'weather_forecast',
        args: { location, day: explicitDay(current) ?? 'today' },
      },
      language,
    };
  }

  // Search is a separate external disclosure. Require an explicit public
  // search request, exclude attachments upstream, and never include history.
  const query = explicitPublicQuery(current);
  if (!query) return undefined;
  const language = inputLanguage(query);
  if (!allowSearch)
    return {
      type: 'reply',
      reply: {
        status: 'answered',
        text: {
          'zh-hans':
            '通用网页搜索在此工作区尚未启用。你可以在聊天里查大阪或东京的实时预报。',
          ja: 'このオフィスではウェブ検索がまだ有効ではありません。大阪・東京の予報は確認できます。',
          en: 'General web search is not enabled for this office. You can ask for a live Osaka or Tokyo forecast.',
        }[language],
      },
    };
  if (query.length > 240 || /[\p{Cc}\p{Cf}]/u.test(query))
    return {
      type: 'reply',
      reply: {
        status: 'answered',
        text: {
          'zh-hans': '请用一行简短的公开搜索词，不要附上私密资料。',
          ja: '機密情報を含まない短い検索語を1行で入力してください。',
          en: 'Use a short, single-line public query without private information.',
        }[language],
      },
    };
  return {
    type: 'lookup',
    request: { name: 'web_search', args: { language, query } },
    language,
  };
}

/** A spawned lookup uses the same verified Office tenant as its initiating
 * turn. Neither anonymous callers nor a connector-supplied scope can opt in. */
export interface ScopedOfficePublicInformation extends OfficePublicInformation {
  readonly tenant?: TenantId;
}
